import mongoose, { Types, type ClientSession, type HydratedDocument } from 'mongoose';
import { QueueSession, type IQueueSession } from '../models/QueueSession';
import { QueueEntry, type EntryStatus, type IQueueEntry } from '../models/QueueEntry';
import { AppError, isDuplicateKey } from '../utils/AppError';
import { canManageDoctor, visibleDoctorIds, type AuthUser } from '../auth/access';
import { assertDoctorApproved } from '../integrations/doctorGateway';
import { queueEvents } from '../events/queueEvents';

/* ------------------------------------------------------------------ helpers */

type SessionDoc = HydratedDocument<IQueueSession>;
type LeanSession = IQueueSession & { _id: Types.ObjectId };
type EntryCounts = Record<EntryStatus, number>;

const emptyCounts = (): EntryCounts => ({
  waiting: 0,
  called: 0,
  skipped: 0,
  completed: 0,
  cancelled: 0,
});

export const todayInDhaka = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());

function oid(id: string, label = 'id'): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw new AppError(400, 'INVALID_ID', `Invalid ${label}`);
  return new Types.ObjectId(id);
}

/** Normalizes common Bangladesh phone formats (+88017..., +880 017..., 0088017..., 17...) -> 01712345678. */
export function normalizePhone(raw?: string): string | undefined {
  if (!raw) return undefined;
  let digits = raw.replace(/\D/g, '');
  if (!digits) return undefined;
  if (digits.startsWith('00880')) digits = digits.slice(2);
  if (digits.startsWith('8800')) digits = digits.slice(3);
  else if (digits.startsWith('880')) digits = '0' + digits.slice(3);
  else if (/^1[3-9]\d{8}$/.test(digits)) digits = '0' + digits;
  return digits;
}

function normalizeName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

function isTokenNumberConflict(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const kp = (err as { keyPattern?: Record<string, unknown> }).keyPattern;
  return Boolean(kp && 'tokenNumber' in kp);
}

function isCompletedAppointmentConflict(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const kp = (err as { keyPattern?: Record<string, unknown> }).keyPattern;
  return Boolean(kp && 'appointmentId' in kp && 'status' in kp);
}

/**
 * Runs a unit of work inside a MongoDB transaction (supported on MongoDB Atlas / replica sets).
 * Returns the callback result via an outer variable for driver compatibility.
 */
async function withTransaction<T>(fn: (tx: ClientSession) => Promise<T>): Promise<T> {
  const tx = await mongoose.startSession();
  let result!: T;
  try {
    await tx.withTransaction(async () => {
      result = await fn(tx);
    });
    return result;
  } finally {
    await tx.endSession();
  }
}

async function lockOpenSession(sessionId: Types.ObjectId, tx: ClientSession): Promise<SessionDoc> {
  const session = await QueueSession.findOneAndUpdate(
    { _id: sessionId, status: 'open' },
    { $inc: { version: 1 } },
    { new: true, session: tx },
  );
  if (!session) throw new AppError(409, 'SESSION_CLOSED', 'This session is closed');
  return session;
}

async function loadSession(sessionId: string): Promise<SessionDoc> {
  const session = await QueueSession.findById(oid(sessionId, 'session id'));
  if (!session) throw new AppError(404, 'SESSION_NOT_FOUND', 'Session not found');
  return session;
}

async function loadManagedSession(user: AuthUser, sessionId: string, opts: { mustBeOpen?: boolean } = {}) {
  const session = await loadSession(sessionId);
  if (!canManageDoctor(user, String(session.doctorId))) {
    throw new AppError(403, 'FORBIDDEN', 'You are not allowed to manage this queue');
  }
  if (opts.mustBeOpen && session.status !== 'open') {
    throw new AppError(409, 'SESSION_CLOSED', 'This session is closed');
  }
  return session;
}

/* ----------------------------------------------------------------- sessions */

export async function openSession(
  user: AuthUser,
  input: { doctorId?: string; practiceId?: string; title?: string; avgConsultMinutes?: number },
) {
  const doctorId = user.role === 'doctor' ? user.doctorId : input.doctorId;
  if (!doctorId) throw new AppError(400, 'DOCTOR_REQUIRED', 'doctorId is required');
  const doctorOid = oid(doctorId, 'doctor id');
  if (!canManageDoctor(user, doctorId)) {
    throw new AppError(403, 'FORBIDDEN', 'You are not allowed to open a session for this doctor');
  }
  await assertDoctorApproved(doctorId);

  try {
    const session = await QueueSession.create({
      doctorId: doctorOid,
      practiceId: input.practiceId ? oid(input.practiceId, 'practice id') : undefined,
      clinicDate: todayInDhaka(),
      title: input.title,
      avgConsultMinutes: input.avgConsultMinutes ?? 10,
      openedBy: oid(user.id),
    });
    queueEvents.changed(String(session._id));
    return session;
  } catch (err) {
    if (isDuplicateKey(err)) {
      throw new AppError(409, 'SESSION_ALREADY_OPEN', 'This doctor already has an open session');
    }
    throw err;
  }
}

export async function closeSession(user: AuthUser, sessionId: string) {
  const initial = await loadManagedSession(user, sessionId);
  if (initial.status === 'closed') throw new AppError(409, 'SESSION_CLOSED', 'This session is already closed');

  const by = oid(user.id);
  const closed = await withTransaction(async (tx) => {
    const now = new Date();
    const updated = await QueueSession.findOneAndUpdate(
      { _id: initial._id, status: 'open' },
      { $set: { status: 'closed', closedAt: now, closedBy: by }, $inc: { version: 1 } },
      { new: true, session: tx },
    );
    if (!updated) throw new AppError(409, 'SESSION_CLOSED', 'This session is already closed');

    if (await QueueEntry.exists({ sessionId: initial._id, status: 'called' }).session(tx)) {
      throw new AppError(409, 'TOKEN_IN_PROGRESS', 'Complete or skip the token in consultation before closing');
    }

    // Anyone still waiting or skipped leaves with the session atomically.
    await QueueEntry.updateMany(
      { sessionId: initial._id, isActive: true },
      {
        $set: { status: 'cancelled', isActive: false, cancelledAt: now, cancelReason: 'session_closed' },
        $push: { history: { status: 'cancelled', at: now, by, note: 'session_closed' } },
      },
      { session: tx },
    );
    return updated;
  });

  queueEvents.changed(String(closed._id));
  return closed;
}

/* ----------------------------------------------------------------- check-in */

interface NewEntry {
  source: 'walk-in' | 'appointment';
  displayName: string;
  phone?: string;
  patientId?: Types.ObjectId;
  appointmentId?: Types.ObjectId;
  bookingReference?: string;
  dedupeKey?: string;
}

async function createEntry(user: AuthUser, sessionId: Types.ObjectId, data: NewEntry) {
  const by = oid(user.id);

  const entry = await withTransaction(async (tx) => {
    // Atomically lock session, increment token counter and version.
    // Rolls back cleanly if duplicate check-in or any validation error occurs.
    const session = await QueueSession.findOneAndUpdate(
      { _id: sessionId, status: 'open' },
      { $inc: { lastTokenNumber: 1, version: 1 } },
      { new: true, session: tx },
    );
    if (!session) throw new AppError(409, 'SESSION_CLOSED', 'This session is closed');

    if (data.appointmentId) {
      const completed = await QueueEntry.exists({
        appointmentId: data.appointmentId,
        status: 'completed',
      }).session(tx);
      if (completed) {
        throw new AppError(409, 'APPOINTMENT_ALREADY_COMPLETED', 'This appointment has already been completed');
      }
    }

    // Friendly pre-check inside the serialized transaction (partial unique indexes remain the hard guarantee).
    const identity: Record<string, unknown>[] = [];
    if (data.patientId) identity.push({ patientId: data.patientId });
    if (data.appointmentId) identity.push({ appointmentId: data.appointmentId });
    if (data.dedupeKey) identity.push({ dedupeKey: data.dedupeKey });
    if (identity.length) {
      const existing = await QueueEntry.findOne({ sessionId, isActive: true, $or: identity })
        .select('tokenNumber')
        .session(tx);
      if (existing) {
        throw new AppError(409, 'DUPLICATE_CHECKIN', `Already checked in with token ${existing.tokenNumber}`);
      }
    }

    const now = new Date();
    try {
      const [created] = await QueueEntry.create(
        [
          {
            ...data,
            sessionId,
            tokenNumber: session.lastTokenNumber,
            registeredBy: by,
            checkedInAt: now,
            history: [{ status: 'waiting', at: now, by, note: data.source }],
          },
        ],
        { session: tx },
      );
      return created;
    } catch (err) {
      if (isDuplicateKey(err)) {
        if (isTokenNumberConflict(err)) {
          throw new AppError(409, 'TOKEN_CONFLICT', 'Could not allocate a token number. Please retry.');
        }
        if (isCompletedAppointmentConflict(err)) {
          throw new AppError(409, 'APPOINTMENT_ALREADY_COMPLETED', 'This appointment has already been completed');
        }
        throw new AppError(409, 'DUPLICATE_CHECKIN', 'This patient is already in the queue');
      }
      throw err;
    }
  });

  queueEvents.changed(String(sessionId));
  return entry;
}

export async function registerWalkIn(
  user: AuthUser,
  sessionId: string,
  input: { name: string; phone?: string; patientId?: string },
) {
  const session = await loadManagedSession(user, sessionId, { mustBeOpen: true });
  const rawPhone = input.phone?.trim();
  const phone = normalizePhone(rawPhone);
  if (rawPhone && (!phone || phone.length < 7)) {
    throw new AppError(400, 'INVALID_PHONE', 'Please enter a valid phone number');
  }
  const name = normalizeName(input.name);
  if (name.length < 2) {
    throw new AppError(400, 'INVALID_NAME', 'Patient name must be at least 2 characters');
  }
  const patientId = input.patientId ? oid(input.patientId, 'patient id') : undefined;
  return createEntry(user, session._id, {
    source: 'walk-in',
    displayName: name,
    phone,
    patientId,
    dedupeKey: !patientId && phone ? `${phone}|${name.toLowerCase()}` : undefined,
  });
}

export async function checkInAppointment(
  user: AuthUser,
  sessionId: string,
  input: { appointmentId?: string; bookingReference?: string },
) {
  const session = await loadManagedSession(user, sessionId, { mustBeOpen: true });
  // Lazily import so walk-in check-in never loads F07 appointment code at runtime.
  const { resolveAppointmentForCheckIn } = await import('../integrations/appointmentGateway');
  const appt = (await resolveAppointmentForCheckIn(input)) as {
    id: string;
    doctorId: string;
    practiceId?: string;
    date: string;
    status: string;
    patientId: string;
    patientName: string;
    phone?: string;
    bookingReference?: string;
  };

  if (appt.doctorId !== String(session.doctorId)) {
    throw new AppError(409, 'APPOINTMENT_WRONG_DOCTOR', 'This appointment belongs to a different doctor');
  }
  if (appt.practiceId && session.practiceId && appt.practiceId !== String(session.practiceId)) {
    throw new AppError(409, 'APPOINTMENT_WRONG_PRACTICE', 'This appointment belongs to a different clinic location');
  }
  if (appt.date !== session.clinicDate) {
    throw new AppError(409, 'APPOINTMENT_WRONG_DATE', `This appointment is for ${appt.date}, not today's session`);
  }
  if (!['confirmed', 'booked'].includes(appt.status)) {
    throw new AppError(409, 'APPOINTMENT_NOT_ELIGIBLE', `A ${appt.status} appointment cannot be checked in`);
  }

  return createEntry(user, session._id, {
    source: 'appointment',
    displayName: normalizeName(appt.patientName),
    phone: normalizePhone(appt.phone),
    patientId: oid(appt.patientId, 'appointment patient id'),
    appointmentId: oid(appt.id, 'appointment id'),
    bookingReference: appt.bookingReference,
  });
}

/* -------------------------------------------------------------- transitions */

export type EntryAction = 'call' | 'recall' | 'skip' | 'complete' | 'cancel';

async function move(
  entryId: Types.ObjectId,
  from: EntryStatus[],
  set: Partial<IQueueEntry> & { status: EntryStatus },
  by: Types.ObjectId,
  now: Date,
  tx: ClientSession,
  extra: { inc?: Record<string, number>; note?: string } = {},
) {
  return QueueEntry.findOneAndUpdate(
    { _id: entryId, status: { $in: from } },
    {
      $set: set,
      ...(extra.inc ? { $inc: extra.inc } : {}),
      $push: { history: { status: set.status, at: now, by, note: extra.note } },
    },
    { new: true, session: tx },
  );
}

export async function applyEntryAction(user: AuthUser, entryId: string, action: EntryAction, reason?: string) {
  const id = oid(entryId, 'entry id');
  const existing = await QueueEntry.findById(id).select('sessionId');
  if (!existing) throw new AppError(404, 'ENTRY_NOT_FOUND', 'Queue entry not found');
  const managedSession = await loadManagedSession(user, String(existing.sessionId), { mustBeOpen: true });

  const by = oid(user.id);
  const updated = await withTransaction(async (tx) => {
    await lockOpenSession(managedSession._id, tx);

    const current = await QueueEntry.findById(id).select('status').session(tx);
    if (!current) throw new AppError(404, 'ENTRY_NOT_FOUND', 'Queue entry not found');

    const now = new Date();
    let result: Awaited<ReturnType<typeof move>> = null;

    try {
      switch (action) {
        case 'call':
          if (current.status !== 'waiting') {
            throw new AppError(409, 'INVALID_TRANSITION', `Cannot call a token that is ${current.status}`);
          }
          if (await QueueEntry.exists({ sessionId: managedSession._id, status: 'called' }).session(tx)) {
            throw new AppError(409, 'ANOTHER_TOKEN_CALLED', 'Another token is already in consultation. Complete or skip it first.');
          }
          result = await move(id, ['waiting'], { status: 'called', calledAt: now }, by, now, tx);
          break;
        case 'recall':
          if (current.status === 'called') {
            result = await move(id, ['called'], { status: 'called', lastRecalledAt: now }, by, now, tx, {
              inc: { recallCount: 1 },
              note: 'recalled',
            });
          } else if (current.status === 'skipped') {
            result = await move(id, ['skipped'], { status: 'waiting', lastRecalledAt: now }, by, now, tx, {
              inc: { recallCount: 1 },
              note: 'recalled',
            });
          } else {
            throw new AppError(409, 'INVALID_TRANSITION', `Cannot recall a token that is ${current.status}`);
          }
          break;
        case 'skip':
          result = await move(id, ['called'], { status: 'skipped', skippedAt: now }, by, now, tx);
          break;
        case 'complete':
          result = await move(id, ['called'], { status: 'completed', isActive: false, completedAt: now }, by, now, tx);
          break;
        case 'cancel':
          result = await move(
            id,
            ['waiting', 'called', 'skipped'],
            { status: 'cancelled', isActive: false, cancelledAt: now, cancelReason: reason ?? 'staff_cancelled' },
            by,
            now,
            tx,
            { note: reason },
          );
          break;
      }
    } catch (err) {
      if (isDuplicateKey(err)) {
        if (isCompletedAppointmentConflict(err)) {
          throw new AppError(409, 'APPOINTMENT_ALREADY_COMPLETED', 'This appointment has already been completed');
        }
        throw new AppError(409, 'ANOTHER_TOKEN_CALLED', 'Another token is already in consultation. Complete or skip it first.');
      }
      throw err;
    }

    if (!result) {
      throw new AppError(409, 'INVALID_TRANSITION', `Cannot ${action} a token that is ${current.status}`);
    }
    return result;
  });

  queueEvents.changed(String(managedSession._id));
  return updated;
}

export async function callNext(user: AuthUser, sessionId: string) {
  const managedSession = await loadManagedSession(user, sessionId, { mustBeOpen: true });
  const by = oid(user.id);

  const next = await withTransaction(async (tx) => {
    await lockOpenSession(managedSession._id, tx);

    if (await QueueEntry.exists({ sessionId: managedSession._id, status: 'called' }).session(tx)) {
      throw new AppError(409, 'ANOTHER_TOKEN_CALLED', 'Another token is already in consultation. Complete or skip it first.');
    }

    const now = new Date();
    try {
      const updated = await QueueEntry.findOneAndUpdate(
        { sessionId: managedSession._id, status: 'waiting' },
        {
          $set: { status: 'called', calledAt: now },
          $push: { history: { status: 'called', at: now, by, note: 'call-next' } },
        },
        { sort: { tokenNumber: 1 }, new: true, session: tx },
      );
      if (!updated) throw new AppError(404, 'QUEUE_EMPTY', 'No patients are waiting');
      return updated;
    } catch (err) {
      if (isDuplicateKey(err)) {
        throw new AppError(409, 'ANOTHER_TOKEN_CALLED', 'Another token is already in consultation. Complete or skip it first.');
      }
      throw err;
    }
  });

  queueEvents.changed(String(managedSession._id));
  return next;
}

/** Patients may leave their own queue place while waiting or after being skipped. */
export async function leaveQueue(user: AuthUser, entryId: string) {
  const id = oid(entryId, 'entry id');
  const patientOid = oid(user.id, 'user id');

  const updated = await withTransaction(async (tx) => {
    const existing = await QueueEntry.findOne({ _id: id, patientId: patientOid })
      .select('sessionId status')
      .session(tx);
    if (!existing) throw new AppError(404, 'ENTRY_NOT_FOUND', 'Queue entry not found');
    if (existing.status !== 'waiting' && existing.status !== 'skipped') {
      throw new AppError(409, 'INVALID_TRANSITION', 'You cannot leave this queue entry');
    }

    await lockOpenSession(existing.sessionId, tx);

    const now = new Date();
    const res = await QueueEntry.findOneAndUpdate(
      { _id: id, patientId: patientOid, status: { $in: ['waiting', 'skipped'] } },
      {
        $set: { status: 'cancelled', isActive: false, cancelledAt: now, cancelReason: 'patient_left' },
        $push: { history: { status: 'cancelled', at: now, by: patientOid, note: 'patient_left' } },
      },
      { new: true, session: tx },
    );
    if (!res) throw new AppError(409, 'INVALID_TRANSITION', 'You cannot leave this queue entry');
    return res;
  });

  queueEvents.changed(String(updated.sessionId));
  return updated;
}

/* -------------------------------------------------------------------- views */

export interface PatientQueueView {
  entryId: string;
  sessionId: string;
  doctorId: string;
  clinicDate: string;
  sessionStatus: 'open' | 'closed';
  tokenNumber: number;
  source: 'walk-in' | 'appointment';
  status: EntryStatus;
  nowServingToken: number | null;
  /** Waiting patients with a lower token. null when not waiting. */
  patientsAhead: number | null;
  /** Approximate only: (patientsAhead + one in consultation) x average consult time. */
  estimatedWaitMinutes: number | null;
  checkedInAt: Date;
}

type PatientViewEntry = Pick<
  IQueueEntry,
  'tokenNumber' | 'source' | 'status' | 'isActive' | 'patientId' | 'checkedInAt' | 'completedAt' | 'cancelledAt'
> & { _id: Types.ObjectId };

function toPatientViews(
  session: Pick<IQueueSession, 'doctorId' | 'clinicDate' | 'status' | 'avgConsultMinutes'> & { _id: Types.ObjectId },
  entries: PatientViewEntry[],
): Map<string, PatientQueueView> {
  const waiting = entries
    .filter((e) => e.status === 'waiting')
    .sort((a, b) => a.tokenNumber - b.tokenNumber);
  const waitingIndex = new Map<string, number>();
  waiting.forEach((w, i) => waitingIndex.set(String(w._id), i));

  const called = entries.find((e) => e.status === 'called');
  const views = new Map<string, PatientQueueView>();

  for (const e of entries) {
    const id = String(e._id);
    const idx = waitingIndex.get(id);
    const patientsAhead = e.status === 'waiting' && idx !== undefined ? idx : e.status === 'called' ? 0 : null;
    views.set(id, {
      entryId: id,
      sessionId: String(session._id),
      doctorId: String(session.doctorId),
      clinicDate: session.clinicDate,
      sessionStatus: session.status,
      tokenNumber: e.tokenNumber,
      source: e.source,
      status: e.status,
      nowServingToken: called?.tokenNumber ?? null,
      patientsAhead,
      estimatedWaitMinutes:
        e.status === 'waiting' && idx !== undefined
          ? (idx + (called ? 1 : 0)) * session.avgConsultMinutes
          : e.status === 'called'
            ? 0
            : null,
      checkedInAt: e.checkedInAt,
    });
  }
  return views;
}

function buildSnapshotFromDocs(
  session: LeanSession,
  entries: Array<IQueueEntry & { _id: Types.ObjectId }>,
) {
  const counts = emptyCounts();
  for (const e of entries) counts[e.status] += 1;
  return {
    session,
    entries,
    counts,
    nowServingToken: entries.find((e) => e.status === 'called')?.tokenNumber ?? null,
  };
}

/** Full live queue for staff: every entry of the session in token order, plus counts. */
export async function getSessionSnapshot(sessionId: string) {
  const session = await loadSession(sessionId);
  const entries = await QueueEntry.find({ sessionId: session._id })
    .select('-dedupeKey')
    .sort({ tokenNumber: 1 })
    .lean();
  return buildSnapshotFromDocs(session.toObject() as LeanSession, entries);
}

/** Single-query bundle used by Socket.IO broadcast so session + entries are fetched only once. */
export async function getBroadcastData(sessionId: string) {
  const session = await loadSession(sessionId);
  const entries = await QueueEntry.find({ sessionId: session._id })
    .select('-dedupeKey')
    .sort({ tokenNumber: 1 })
    .lean();
  const snapshot = buildSnapshotFromDocs(session.toObject() as LeanSession, entries);
  const views = toPatientViews(session, entries);
  const patientViews = entries
    .filter((e) => e.patientId)
    .map((e) => ({
      patientId: String(e.patientId),
      isActive: e.isActive,
      completedAt: e.completedAt,
      cancelledAt: e.cancelledAt,
      view: views.get(String(e._id))!,
    }));
  return { snapshot, patientViews };
}

export async function getManagedSnapshot(user: AuthUser, sessionId: string) {
  const session = await loadSession(sessionId);
  if (user.role !== 'admin' && !canManageDoctor(user, String(session.doctorId))) {
    throw new AppError(403, 'FORBIDDEN', 'You are not allowed to view this queue');
  }
  const entries = await QueueEntry.find({ sessionId: session._id })
    .select('-dedupeKey')
    .sort({ tokenNumber: 1 })
    .lean();
  return buildSnapshotFromDocs(session.toObject() as LeanSession, entries);
}

/** Per-patient views for everyone with an account in the session (finished entries let open screens clear themselves). */
export async function getPatientViewsForSession(sessionId: string) {
  const session = await loadSession(sessionId);
  const entries = await QueueEntry.find({ sessionId: session._id })
    .select('_id sessionId tokenNumber source status isActive patientId checkedInAt completedAt cancelledAt')
    .lean();
  const views = toPatientViews(session, entries);
  return entries
    .filter((e) => e.patientId)
    .map((e) => ({ patientId: String(e.patientId), view: views.get(String(e._id))! }));
}

/** A patient's own active queue places (never fetches other patients' PII). */
export async function getMyQueue(user: AuthUser): Promise<PatientQueueView[]> {
  const mine = await QueueEntry.find({ patientId: oid(user.id), isActive: true })
    .select('_id sessionId checkedInAt')
    .sort({ checkedInAt: -1 })
    .lean();
  if (!mine.length) return [];

  const sessionIds = [...new Set(mine.map((e) => String(e.sessionId)))].map((s) => new Types.ObjectId(s));
  const [sessions, allEntries] = await Promise.all([
    QueueSession.find({ _id: { $in: sessionIds } })
      .select('_id doctorId clinicDate status avgConsultMinutes')
      .lean(),
    QueueEntry.find({ sessionId: { $in: sessionIds } })
      .select('_id sessionId tokenNumber source status isActive patientId checkedInAt completedAt cancelledAt')
      .lean(),
  ]);

  const sessionMap = new Map(sessions.map((s) => [String(s._id), s]));
  const entriesBySession = new Map<string, typeof allEntries>();
  for (const e of allEntries) {
    const key = String(e.sessionId);
    const list = entriesBySession.get(key);
    if (list) list.push(e);
    else entriesBySession.set(key, [e]);
  }

  const viewsByEntry = new Map<string, PatientQueueView>();
  for (const [sid, session] of sessionMap.entries()) {
    const views = toPatientViews(session, entriesBySession.get(sid) ?? []);
    for (const [eid, view] of views.entries()) {
      viewsByEntry.set(eid, view);
    }
  }

  const out: PatientQueueView[] = [];
  for (const e of mine) {
    const v = viewsByEntry.get(String(e._id));
    if (v) out.push(v);
  }
  return out;
}

/** Past tokens of the current patient, newest first. */
export async function getMyHistory(user: AuthUser, limit = 20) {
  return QueueEntry.find({ patientId: oid(user.id), isActive: false })
    .sort({ checkedInAt: -1 })
    .limit(limit)
    .select('sessionId tokenNumber status source checkedInAt completedAt cancelledAt cancelReason')
    .lean();
}

/** Session history for staff, with consistent zero-filled per-status counts. */
export async function listSessions(
  user: AuthUser,
  q: { status?: 'open' | 'closed'; doctorId?: string; from?: string; to?: string; page: number; pageSize: number },
) {
  const allowed = visibleDoctorIds(user);
  const filter: Record<string, unknown> = {};
  if (q.doctorId) {
    const doctorOid = oid(q.doctorId, 'doctor id');
    if (allowed && !allowed.includes(q.doctorId)) {
      throw new AppError(403, 'FORBIDDEN', 'Not allowed to view this doctor');
    }
    filter.doctorId = doctorOid;
  } else if (allowed) {
    filter.doctorId = { $in: allowed.map((d) => oid(d, 'doctor id')) };
  }
  if (q.status) filter.status = q.status;
  if (q.from || q.to) {
    filter.clinicDate = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  }

  const [total, sessions] = await Promise.all([
    QueueSession.countDocuments(filter),
    QueueSession.find(filter)
      .sort({ clinicDate: -1, openedAt: -1 })
      .skip((q.page - 1) * q.pageSize)
      .limit(q.pageSize)
      .lean(),
  ]);

  const countsBySession = new Map<string, EntryCounts>();
  if (sessions.length) {
    const grouped = await QueueEntry.aggregate<{ _id: { s: Types.ObjectId; st: EntryStatus }; n: number }>([
      { $match: { sessionId: { $in: sessions.map((s) => s._id) } } },
      { $group: { _id: { s: '$sessionId', st: '$status' }, n: { $sum: 1 } } },
    ]);
    for (const g of grouped) {
      const key = String(g._id.s);
      const bucket = countsBySession.get(key) ?? emptyCounts();
      bucket[g._id.st] = g.n;
      countsBySession.set(key, bucket);
    }
  }

  return {
    total,
    page: q.page,
    pageSize: q.pageSize,
    sessions: sessions.map((s) => ({ ...s, counts: countsBySession.get(String(s._id)) ?? emptyCounts() })),
  };
}

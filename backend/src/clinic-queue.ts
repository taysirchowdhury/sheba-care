import { createHash, randomUUID } from 'node:crypto';
import type { ErrorRequestHandler } from 'express';
import { Schema, type ClientSession, type Connection } from 'mongoose';
import { z } from 'zod';
import { handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import type { createAppointments } from './appointments.ts';
import { dhakaClock } from './pickup-rules.ts';
import { admitInput, codeDigest, isActiveToken, maxSessionTokens, newCheckinCode, pageInput, passLifetimeMs, queueAhead, queueId, sessionCloseInput, sessionOpenInput, tokenInput, transitionQueue, type QueueState } from './clinic-queue-rules.ts';

interface ClinicSession {
  _id: string; doctorId: string; doctorName: string; clinic: string; date: string; state: 'open' | 'closed';
  nextNumber: number; nextRank: number; revision: number; openedAt: Date; closedAt?: Date;
}
interface QueueToken {
  _id: string; sessionId: string; doctorId: string; patientId: string; patientName: string; number: number; rank: number;
  source: 'walk-in' | 'appointment'; appointmentId?: string; appointmentReference?: string;
  state: QueueState; active: boolean; revision: number; admittedAt: Date; updatedAt: Date;
}
interface QueueEvent {
  sessionId: string; sessionRevision: number; tokenId?: string; number?: number; action: string; state?: QueueState;
  actorId: string; at: Date; reason?: string;
}
interface Pass { _id: string; digest: string; expiresAt: Date }
interface Receipt { doctorId: string; key: string; fingerprint: string; sessionId: string; tokenId?: string }
const sessionsSchema = new Schema<ClinicSession>({
  _id: String, doctorId: String, doctorName: String, clinic: String, date: String,
  state: { type: String, enum: ['open', 'closed'], required: true },
  nextNumber: Number, nextRank: Number, revision: Number, openedAt: Date, closedAt: Date,
}, { versionKey: false });
sessionsSchema.index({ doctorId: 1 }, { unique: true, partialFilterExpression: { state: 'open' } });
sessionsSchema.index({ doctorId: 1, openedAt: -1, _id: 1 });
const tokensSchema = new Schema<QueueToken>({
  _id: String, sessionId: String, doctorId: String, patientId: String, patientName: String,
  number: Number, rank: Number, source: { type: String, enum: ['walk-in', 'appointment'] },
  appointmentId: String, appointmentReference: String,
  state: { type: String, enum: ['waiting', 'called', 'skipped', 'completed', 'dismissed'] },
  active: Boolean, revision: Number, admittedAt: Date, updatedAt: Date,
}, { versionKey: false });
tokensSchema.index({ sessionId: 1, number: 1 }, { unique: true });
tokensSchema.index({ doctorId: 1, patientId: 1 }, { unique: true, partialFilterExpression: { active: true } });
tokensSchema.index({ appointmentId: 1 }, { unique: true, partialFilterExpression: { appointmentId: { $type: 'string' } } });
tokensSchema.index({ sessionId: 1, state: 1, rank: 1 });
tokensSchema.index({ patientId: 1, admittedAt: -1, _id: 1 });
tokensSchema.index({ sessionId: 1, state: 1 }, { unique: true, partialFilterExpression: { state: 'called' }, name: 'one_called_per_session' });
const eventSchema = new Schema<QueueEvent>({
  sessionId: String, sessionRevision: Number, tokenId: String, number: Number, action: String, state: String, actorId: String, at: Date, reason: String,
}, { versionKey: false });
eventSchema.index({ sessionId: 1, sessionRevision: -1 }, { unique: true });
const passSchema = new Schema<Pass>({ _id: String, digest: { type: String, unique: true }, expiresAt: { type: Date, expires: 0 } }, { versionKey: false });
const receiptSchema = new Schema<Receipt>({ doctorId: String, key: String, fingerprint: String, sessionId: String, tokenId: String }, { versionKey: false });
receiptSchema.index({ doctorId: 1, key: 1 }, { unique: true });

class QueueError extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
const conflict = (message = 'The queue changed. Refresh and try again.') => new QueueError(409, message);
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new QueueError(422, 'Check the queue information and try again.');
  return result.data;
}
const approved = { role: 'doctor', 'provider.status': 'approved' } as const;
const pageSize = 20;
const sessionView = (row: ClinicSession) => ({
  id: row._id, doctorName: row.doctorName, clinic: row.clinic, date: row.date, state: row.state,
  issued: row.nextNumber, revision: row.revision, openedAt: row.openedAt, closedAt: row.closedAt,
});
const staffToken = (row: QueueToken) => ({
  id: row._id, number: row.number, rank: row.rank, patientName: row.patientName, source: row.source, appointmentReference: row.appointmentReference,
  state: row.state, revision: row.revision, admittedAt: row.admittedAt, updatedAt: row.updatedAt,
});

export async function createClinicQueue(db: Connection, accounts: AccountStore,
  bookings: Pick<Awaited<ReturnType<typeof createAppointments>>, 'Appointments' | 'Events'>, getNow = () => new Date()) {
  const Sessions = db.model('ClinicSession', sessionsSchema, 'clinic_sessions');
  const Tokens = db.model('ClinicQueueToken', tokensSchema, 'clinic_queue_tokens');
  const Events = db.model('ClinicQueueEvent', eventSchema, 'clinic_queue_events');
  const Passes = db.model('ClinicQueuePass', passSchema, 'clinic_queue_passes');
  const Receipts = db.model('ClinicQueueReceipt', receiptSchema, 'clinic_queue_receipts');
  for (const model of [Sessions, Tokens, Events, Passes, Receipts]) { await model.createCollection(); await model.createIndexes(); }
  const doctor = writeProtectedRouter(), patient = writeProtectedRouter();
  for (const [router, role] of [[doctor, 'doctor'], [patient, 'patient']] as const) {
    router.use(async (req, res, next) => {
      const account = await accounts.findSignedInAccount(req);
      if (!account) throw new QueueError(401, 'Sign in to access your clinic queue.');
      if (account.role !== role || role === 'doctor' && account.provider?.status !== 'approved') throw new QueueError(403, 'Your account cannot access this queue workspace.');
      res.locals.actorId = account._id.toString(); next();
    });
  }

  async function command(doctorId: string, key: string, details: object,
    perform: (tx: ClientSession, now: Date) => Promise<{ sessionId: string; tokenId?: string }>) {
    const fingerprint = createHash('sha256').update(JSON.stringify(details)).digest('hex');
    async function replay(tx?: ClientSession) {
      const row = await Receipts.findOne({ doctorId, key }).session(tx ?? null).lean();
      if (!row) return null;
      if (row.fingerprint !== fingerprint) throw conflict('This request key was already used for different queue details.');
      return { sessionId: row.sessionId, tokenId: row.tokenId, replay: true };
    }
    try {
      return await db.transaction(async tx => {
        // Serialize all operations of this doctor, including approval changes and practice edits.
        const locked = await accounts.accounts.updateOne({ _id: doctorId, ...approved }, { $inc: { clinicQueueEpoch: 1 } }, { session: tx, timestamps: false });
        if (!locked.matchedCount) throw new QueueError(403, 'Doctor access has changed.');
        const previous = await replay(tx);
        if (previous) return previous;
        const result = await perform(tx, getNow());
        await Receipts.create([{ doctorId, key, fingerprint, ...result }], { session: tx });
        return { ...result, replay: false };
      });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const saved = await replay();
      if (saved) return saved;
      throw conflict('A session or active check-in already exists. Refresh the queue.');
    }
  }
  async function ownedSession(id: string, doctorId: string, tx?: ClientSession) {
    const row = await Sessions.findOne({ _id: id, doctorId }).session(tx ?? null).lean();
    if (!row) throw new QueueError(404, 'Clinic session not found.');
    return row;
  }
  async function changeSession(row: ClinicSession, update: Partial<ClinicSession>, tx: ClientSession) {
    const result = await Sessions.updateOne({ _id: row._id, doctorId: row.doctorId, revision: row.revision, state: 'open' },
      { $set: { ...update, revision: row.revision + 1 } }, { session: tx });
    if (!result.matchedCount) throw conflict('This clinic session is no longer open or has changed.');
    return row.revision + 1;
  }
  async function log(row: ClinicSession, revision: number, action: string, now: Date, tx: ClientSession, token?: QueueToken, reason?: string) {
    await Events.create([{ sessionId: row._id, sessionRevision: revision, actorId: row.doctorId, action, at: now,
      ...(token && { tokenId: token._id, number: token.number, state: token.state }), ...(reason && { reason }) }], { session: tx });
  }

  doctor.get('/', async (req, res) => {
    const doctorId: string = res.locals.actorId, { page } = parse(pageInput, req.query);
    const [active, history] = await Promise.all([
      Sessions.findOne({ doctorId, state: 'open' }).lean(),
      Sessions.find({ doctorId, state: 'closed' }).sort({ openedAt: -1, _id: 1 }).skip((page - 1) * pageSize).limit(pageSize + 1).lean(),
    ]);
    res.json({ active: active ? sessionView(active) : null, history: history.slice(0, pageSize).map(sessionView), hasMore: history.length > pageSize, today: dhakaClock(getNow()).dateKey });
  });
  doctor.post('/', async (req, res) => {
    const doctorId: string = res.locals.actorId, { requestKey: key } = parse(sessionOpenInput, req.body);
    const result = await command(doctorId, key, { action: 'open' }, async (tx, now) => {
      const owner = await accounts.accounts.findOne({ _id: doctorId, ...approved }).select('name doctorPractice').session(tx).lean();
      if (!owner?.doctorPractice) throw conflict('Confirm your practice listing before opening a clinic session.');
      if (await Sessions.exists({ doctorId, state: 'open' }).session(tx)) throw conflict('Close your existing clinic session before opening another.');
      const row: ClinicSession = { _id: randomUUID(), doctorId, doctorName: owner.name, clinic: owner.doctorPractice.clinic, date: dhakaClock(now).dateKey,
        state: 'open', nextNumber: 0, nextRank: 0, revision: 1, openedAt: now };
      await Sessions.create([row], { session: tx });
      await log(row, 1, 'opened', now, tx);
      return { sessionId: row._id };
    });
    res.status(result.replay ? 200 : 201).json(result);
  });
  doctor.get('/:id', async (req, res) => {
    const row = await ownedSession(parse(queueId, req.params.id), res.locals.actorId);
    const tokens = await Tokens.find({ sessionId: row._id }).sort({ number: 1 }).limit(maxSessionTokens).lean();
    res.json({ session: sessionView(row), tokens: tokens.map(staffToken), today: dhakaClock(getNow()).dateKey });
  });
  doctor.get('/:id/events', async (req, res) => {
    const row = await ownedSession(parse(queueId, req.params.id), res.locals.actorId);
    const { page } = parse(pageInput, req.query);
    const events = await Events.find({ sessionId: row._id, sessionRevision: { $lte: row.revision } })
      .sort({ sessionRevision: -1 }).skip((page - 1) * pageSize).limit(pageSize + 1)
      .select('sessionRevision number action state at reason -_id').lean();
    res.json({ events: events.slice(0, pageSize), hasMore: events.length > pageSize });
  });
  doctor.post('/:id/close', async (req, res) => {
    const doctorId: string = res.locals.actorId, id = parse(queueId, req.params.id);
    const { requestKey: key, expectedRevision } = parse(sessionCloseInput, req.body);
    const result = await command(doctorId, key, { action: 'close', id, expectedRevision }, async (tx, now) => {
      const row = await ownedSession(id, doctorId, tx);
      if (row.state !== 'open' || row.revision !== expectedRevision) throw conflict();
      if (await Tokens.exists({ sessionId: id, active: true }).session(tx)) throw conflict('Resolve all waiting, called and skipped tokens before closing.');
      const revision = await changeSession(row, { state: 'closed', closedAt: now }, tx);
      await log(row, revision, 'closed', now, tx);
      return { sessionId: id };
    });
    res.json(result);
  });
  doctor.post('/:id/tokens', async (req, res) => {
    const doctorId: string = res.locals.actorId, id = parse(queueId, req.params.id);
    const { requestKey: key, ...input } = parse(admitInput, req.body);
    // Hash the code rather than storing it in the receipt fingerprint input.
    const details = input.source === 'walk-in' ? { action: 'admit', id, source: input.source, code: codeDigest(input.code) } : { action: 'admit', id, ...input };
    const result = await command(doctorId, key, details, async (tx, now) => {
      const row = await ownedSession(id, doctorId, tx);
      if (row.state !== 'open' || row.date !== dhakaClock(now).dateKey) throw conflict('Open a clinic session for today before admitting patients.');
      if (row.nextNumber >= maxSessionTokens) throw conflict('This session has reached its token limit. Resolve and close it before opening a new session.');
      let patientId: string, appointmentId: string | undefined, appointmentReference: string | undefined;
      if (input.source === 'walk-in') {
        const pass = await Passes.findOne({ digest: codeDigest(input.code), expiresAt: { $gt: now } }).session(tx).lean();
        if (!pass) throw conflict('The patient check-in code is invalid, expired or already used.');
        patientId = pass._id;
        const used = await Passes.deleteOne({ _id: pass._id, digest: pass.digest }, { session: tx });
        if (used.deletedCount !== 1) throw conflict('The check-in code has changed.');
      } else {
        const appointment = await bookings.Appointments.findOne({ reference: input.reference, doctorId }).session(tx).lean();
        if (!appointment) throw new QueueError(404, 'Appointment not found in your clinic.');
        if (appointment.status !== 'confirmed' || appointment.queueCheckedInAt || dhakaClock(appointment.startAt).dateKey !== row.date) throw conflict('Only an unchecked confirmed appointment for today can be admitted.');
        patientId = appointment.patientId; appointmentId = appointment._id; appointmentReference = appointment.reference;
        const updated = await bookings.Appointments.updateOne({ _id: appointmentId, doctorId, revision: appointment.revision, status: 'confirmed', queueCheckedInAt: null },
          { $set: { queueCheckedInAt: now, updatedAt: now }, $inc: { revision: 1 } }, { session: tx });
        if (!updated.matchedCount) throw conflict('Appointment information changed.');
        await bookings.Events.create([{ appointmentId, revision: appointment.revision + 1, action: 'checked-in', actorRole: 'doctor',
          at: now, startAt: appointment.startAt, endAt: appointment.endAt }], { session: tx });
      }
      const owner = await accounts.accounts.findOne({ _id: patientId, role: 'patient' }).select('name').session(tx).lean();
      if (!owner) throw conflict('Patient account unavailable.');
      if (await Tokens.exists({ doctorId, patientId, active: true }).session(tx)) throw conflict('This patient already has an active token in your clinic.');
      const token: QueueToken = { _id: randomUUID(), sessionId: id, doctorId, patientId, patientName: owner.name,
        number: row.nextNumber + 1, rank: row.nextRank + 1, source: input.source, ...(appointmentId && { appointmentId, appointmentReference }),
        state: 'waiting', active: true, revision: 1, admittedAt: now, updatedAt: now };
      const revision = await changeSession(row, { nextNumber: token.number, nextRank: token.rank }, tx);
      await Tokens.create([token], { session: tx });
      await log(row, revision, 'admitted', now, tx, token);
      return { sessionId: id, tokenId: token._id };
    });
    res.status(result.replay ? 200 : 201).json(result);
  });
  doctor.post('/:id/tokens/:tokenId', async (req, res) => {
    const doctorId: string = res.locals.actorId, id = parse(queueId, req.params.id), tokenId = parse(queueId, req.params.tokenId);
    const { requestKey: key, ...input } = parse(tokenInput, req.body);
    const result = await command(doctorId, key, { id, tokenId, ...input }, async (tx, now) => {
      const row = await ownedSession(id, doctorId, tx);
      if (row.state !== 'open') throw conflict('This clinic session is closed.');
      const token = await Tokens.findOne({ _id: tokenId, sessionId: id, doctorId }).session(tx).lean();
      if (!token) throw new QueueError(404, 'Queue token not found.');
      if (token.revision !== input.expectedRevision) throw conflict();
      const state = transitionQueue(token.state, input.action);
      if (!state) throw conflict('That action is not allowed for the current token state.');
      if (input.action === 'call') {
        if (await Tokens.exists({ sessionId: id, state: 'called' }).session(tx)) throw conflict('Complete or skip the current called token first.');
        const next = await Tokens.findOne({ sessionId: id, state: 'waiting' }).sort({ rank: 1 }).session(tx).lean();
        if (next?._id !== tokenId) throw conflict('Call the next waiting token in order.');
      }
      const returned = input.action === 'return';
      const change = { state, active: isActiveToken(state), revision: token.revision + 1, updatedAt: now,
        ...(returned && { rank: row.nextRank + 1 }) };
      const revision = await changeSession(row, returned ? { nextRank: row.nextRank + 1 } : {}, tx);
      const saved = await Tokens.updateOne({ _id: tokenId, sessionId: id, revision: token.revision }, { $set: change }, { session: tx });
      if (!saved.matchedCount) throw conflict();
      await log(row, revision, input.action, now, tx, { ...token, ...change }, input.reason);
      return { sessionId: id, tokenId };
    });
    res.json(result);
  });

  patient.post('/pass', async (req, res) => {
    parse(z.strictObject({}), req.body);
    const code = newCheckinCode(), expiresAt = new Date(getNow().getTime() + passLifetimeMs);
    await Passes.updateOne({ _id: res.locals.actorId }, { $set: { digest: codeDigest(code), expiresAt } }, { upsert: true });
    res.status(201).json({ code, expiresAt });
  });
  patient.get('/', async (req, res) => {
    const patientId: string = res.locals.actorId, { page } = parse(pageInput, req.query);
    const [active, history] = await Promise.all([
      Tokens.find({ patientId, active: true }).sort({ admittedAt: -1, _id: 1 }).limit(maxSessionTokens).lean(),
      Tokens.find({ patientId, active: false }).sort({ admittedAt: -1, _id: 1 }).skip((page - 1) * pageSize).limit(pageSize + 1).lean(),
    ]);
    const selected = [...active, ...history.slice(0, pageSize)];
    const sessions = await Sessions.find({ _id: { $in: [...new Set(selected.map(t => t.sessionId))] } }).lean();
    const bySession = new Map(sessions.map(row => [row._id, row]));
    const waiting = await Tokens.find({ sessionId: { $in: active.map(t => t.sessionId) }, state: { $in: ['called', 'waiting'] } }).select('sessionId state rank -_id').lean();
    const view = (token: QueueToken) => {
      const row = bySession.get(token.sessionId);
      return { id: token._id, number: token.number, state: token.state, source: token.source, appointmentReference: token.appointmentReference,
        admittedAt: token.admittedAt, updatedAt: token.updatedAt, session: row ? { doctorName: row.doctorName, clinic: row.clinic, date: row.date, state: row.state } : null,
        ahead: queueAhead(token, waiting.filter(item => item.sessionId === token.sessionId)) };
    };
    res.json({ active: active.map(view), history: history.slice(0, pageSize).map(view), hasMore: history.length > pageSize });
  });
  const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
    if (error instanceof QueueError) { res.status(error.status).json({ message: error.message }); return; }
    handleServiceError(error, req, res, next);
  };
  doctor.use(errorHandler); patient.use(errorHandler);
  return { doctor, patient, Sessions, Tokens, Events, Passes, Receipts };
}

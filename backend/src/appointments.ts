import { createHash, randomUUID } from 'node:crypto';
import { type ErrorRequestHandler } from 'express';
import { Schema, type ClientSession, type Connection } from 'mongoose';
import { z } from 'zod';
import { handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import { appointmentInterval, appointmentReference, appointmentStage, bookingInput, cancelInput, newAppointmentReference, rescheduleInput } from './appointment-rules.ts';
import { availableConsultationSlots, consultationDate, consultationTimeZone } from './consultation-rules.ts';
import type { createConsultationSchedules } from './doctor-schedule.ts';
import { dhakaClock, dhakaInstant } from './pickup-rules.ts';

type ScheduleStore = Pick<Awaited<ReturnType<typeof createConsultationSchedules>>, 'Schedules' | 'Commitments'>;
type Actor = { id: string; role: 'patient' | 'doctor' };
type Status = 'confirmed' | 'cancelled';
type Practice = { name: string; clinic: string; specialty: string; area: string; address: string; feePoisha: number };
interface Appointment {
  _id: string; reference: string; patientId: string; patientName: string; doctorId: string;
  practice: Practice; startAt: Date; endAt: Date; status: Status; queueCheckedInAt?: Date; revision: number; createdAt: Date; updatedAt: Date;
}
interface AppointmentEvent {
  appointmentId: string; revision: number; action: 'booked' | 'rescheduled' | 'cancelled' | 'checked-in';
  actorRole: Actor['role']; at: Date; startAt: Date; endAt: Date; previousStartAt?: Date; previousEndAt?: Date; reason?: string;
}
interface Command { actorId: string; key: string; fingerprint: string; appointmentId: string; createdAt: Date }
const practiceSchema = new Schema<Practice>({
  name: String, clinic: String, specialty: String, area: String, address: String, feePoisha: Number,
}, { _id: false });
const appointmentSchema = new Schema<Appointment>({
  _id: String, reference: { type: String, required: true, unique: true },
  patientId: { type: String, required: true }, patientName: { type: String, required: true },
  doctorId: { type: String, required: true }, practice: { type: practiceSchema, required: true },
  startAt: { type: Date, required: true }, endAt: { type: Date, required: true },
  status: { type: String, enum: ['confirmed', 'cancelled'], required: true },
  revision: { type: Number, required: true }, queueCheckedInAt: Date, createdAt: Date, updatedAt: Date,
}, { versionKey: false });
appointmentSchema.index({ patientId: 1, startAt: -1, _id: 1 });
appointmentSchema.index({ doctorId: 1, startAt: 1, _id: 1 });
appointmentSchema.index({ patientId: 1, doctorId: 1, startAt: 1, endAt: 1 }, {
  unique: true, partialFilterExpression: { status: 'confirmed' },
});
const eventSchema = new Schema<AppointmentEvent>({
  appointmentId: String, revision: Number, action: String, actorRole: String, at: Date,
  startAt: Date, endAt: Date, previousStartAt: Date, previousEndAt: Date, reason: String,
}, { versionKey: false });
eventSchema.index({ appointmentId: 1, revision: -1 }, { unique: true });
const commandSchema = new Schema<Command>({
  actorId: String, key: String, fingerprint: String, appointmentId: String, createdAt: Date,
}, { versionKey: false });
commandSchema.index({ actorId: 1, key: 1 }, { unique: true });

class AppointmentError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const conflict = (message = 'Appointment information changed. Refresh and try again.') => new AppointmentError(409, message);
const approved = { role: 'doctor', 'provider.status': 'approved' } as const;
const patientQuery = z.strictObject({
  status: z.enum(['upcoming', 'past', 'cancelled', 'all']).default('upcoming'),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
const doctorQuery = z.strictObject({
  date: consultationDate.optional(), status: z.enum(['all', 'confirmed', 'cancelled']).default('all'),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
const eventQuery = z.strictObject({ page: z.coerce.number().int().min(1).max(1000).default(1) });
const pageSize = 15;
const scope = (actor: Actor) => actor.role === 'patient' ? { patientId: actor.id } : { doctorId: actor.id };
function validate<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new AppointmentError(422, 'Check the appointment information and try again.');
  return result.data;
}
function view(row: Appointment, actor: Actor, now: Date) {
  const stage = appointmentStage(row.status, row.startAt, row.endAt, now);
  return { reference: row.reference, doctorId: row.doctorId, practice: row.practice,
    ...(actor.role === 'doctor' && { patientName: row.patientName }), startAt: row.startAt, endAt: row.endAt,
    status: row.status, stage, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
    queueCheckedInAt: row.queueCheckedInAt, canCancel: stage === 'upcoming' && !row.queueCheckedInAt, canReschedule: actor.role === 'patient' && stage === 'upcoming' && !row.queueCheckedInAt };
}

export async function createAppointments(db: Connection, accounts: AccountStore, { Schedules, Commitments }: ScheduleStore, getNow = () => new Date()) {
  const Appointments = db.model('Appointment', appointmentSchema, 'doctor_appointments');
  const Events = db.model('AppointmentEvent', eventSchema, 'doctor_appointment_events');
  const Commands = db.model('AppointmentCommand', commandSchema, 'doctor_appointment_commands');
  await Promise.all([Appointments.createCollection(), Events.createCollection(), Commands.createCollection()]);
  await Promise.all([Appointments.createIndexes(), Events.createIndexes(), Commands.createIndexes()]);
  const patient = writeProtectedRouter();
  const doctor = writeProtectedRouter();
  for (const [router, role] of [[patient, 'patient'], [doctor, 'doctor']] as const) {
    router.use(async (req, res, next) => {
      const user = await accounts.findSignedInAccount(req);
      if (!user) throw new AppointmentError(401, 'Sign in to view appointments.');
      if (user.role !== role || (role === 'doctor' && user.provider?.status !== 'approved')) {
        throw new AppointmentError(403, 'This appointment workspace is not available to your account.');
      }
      res.locals.actor = { id: user._id.toString(), role } satisfies Actor;
      next();
    });
  }
  // This write conflicts with concurrent practice edits and provider approval changes on the same account.
  // No patient information is placed on the public doctor profile.
  async function lockDoctor(id: string, session: ClientSession, requireVisible: boolean) {
    const match = { _id: id, ...approved, ...(requireVisible && { 'doctorPractice.active': true }) };
    const owner = await accounts.accounts.findOne(match).select('name doctorPractice').session(session).lean();
    if (!owner) throw conflict('This doctor is no longer available.');
    const result = await accounts.accounts.updateOne(match, { $inc: { consultationBookingEpoch: 1 } }, { session, timestamps: false });
    if (!result.matchedCount) throw conflict('This doctor is no longer available.');
    return owner;
  }
  async function bumpSchedule(id: string, session: ClientSession) {
    const schedule = await Schedules.findById(id).session(session).lean();
    if (!schedule) throw conflict('The consultation schedule is unavailable.');
    const updated = await Schedules.updateOne({ _id: id, revision: schedule.revision, bookingEpoch: schedule.bookingEpoch },
      { $inc: { bookingEpoch: 1 } }, { session });
    if (!updated.matchedCount) throw conflict();
    return schedule;
  }
  async function reserve(id: string, doctorId: string, patientId: string, input: { startAt: string; endAt: string },
    now: Date, session: ClientSession) {
    const requested = appointmentInterval(input.startAt, input.endAt, now);
    if (!requested) throw conflict('Choose a future consultation within the booking period.');
    const schedule = await bumpSchedule(doctorId, session);
    const commitments = await Commitments.find({ doctorId, _id: { $ne: id },
      startAt: { $gte: dhakaInstant(requested.date, 0), $lt: dhakaInstant(requested.date, 1440) },
    }).session(session).lean();
    const slot = availableConsultationSlots(schedule, requested.date, now, commitments)
      .find(candidate => +candidate.startAt === +requested.startAt && +candidate.endAt === +requested.endAt);
    if (!slot) throw conflict('That consultation is no longer available. Choose another time.');
    if (await Appointments.exists({ _id: { $ne: id }, doctorId, patientId, status: 'confirmed',
      startAt: slot.startAt, endAt: slot.endAt }).session(session)) {
      throw conflict('You already have an appointment for that time.');
    }
    return slot;
  }
  async function command(actor: Actor, key: string, payload: object,
    perform: (session: ClientSession, now: Date) => Promise<Appointment>) {
    const fingerprint = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const findReceipt = async (session?: ClientSession) => {
      const saved = await Commands.findOne({ actorId: actor.id, key }).session(session ?? null).lean();
      if (!saved) return null;
      if (saved.fingerprint !== fingerprint) throw conflict('This request key was already used for different appointment details.');
      const row = await Appointments.findOne({ _id: saved.appointmentId, ...scope(actor) }).session(session ?? null).lean();
      if (!row) throw new AppointmentError(404, 'Appointment not found.');
      return row;
    };
    try {
      return await db.transaction(async session => {
        const currentActor = await accounts.accounts.exists({ _id: actor.id, role: actor.role,
          ...(actor.role === 'doctor' && { 'provider.status': 'approved' }) }).session(session);
        if (!currentActor) throw new AppointmentError(403, 'Your appointment access has changed.');
        const existing = await findReceipt(session);
        if (existing) return { row: existing, replay: true };
        const now = getNow();
        const row = await perform(session, now);
        await Commands.create([{ actorId: actor.id, key, fingerprint, appointmentId: row._id, createdAt: now }], { session });
        return { row, replay: false };
      });
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      const existing = await findReceipt();
      if (existing) return { row: existing, replay: true };
      throw conflict('An appointment request conflicted. Refresh and try again.');
    }
  }

  patient.post('/', async (req, res) => {
    const actor: Actor = res.locals.actor;
    const { requestKey: key, ...input } = validate(bookingInput, req.body);
    const outcome = await command(actor, key, { action: 'book', ...input }, async (session, now) => {
      const owner = await lockDoctor(input.doctorId, session, true);
      const listing = owner.doctorPractice!;
      if (listing.feePoisha !== input.expectedFeePoisha) throw conflict('The consultation fee has changed. Review the current fee before booking.');
      const account = await accounts.accounts.findById(actor.id).select('name').session(session).lean();
      if (!account) throw new AppointmentError(403, 'Patient account unavailable.');
      const id = randomUUID();
      const slot = await reserve(id, input.doctorId, actor.id, input, now, session);
      const { clinic, specialty, area, address, feePoisha } = listing;
      const row: Appointment = { _id: id, reference: newAppointmentReference(), patientId: actor.id, patientName: account.name,
        doctorId: input.doctorId, practice: { name: owner.name, clinic, specialty, area, address, feePoisha },
        startAt: slot.startAt, endAt: slot.endAt, status: 'confirmed', revision: 1, createdAt: now, updatedAt: now };
      await Appointments.create([row], { session });
      await Commitments.create([{ _id: id, doctorId: row.doctorId, startAt: row.startAt, endAt: row.endAt, seats: 1 }], { session });
      await Events.create([{ appointmentId: id, revision: 1, action: 'booked', actorRole: actor.role,
        at: now, startAt: row.startAt, endAt: row.endAt }], { session });
      return row;
    });
    res.status(outcome.replay ? 200 : 201).json({ appointment: view(outcome.row, actor, getNow()) });
  });

  patient.get('/', async (req, res) => {
    const actor: Actor = res.locals.actor;
    const { status, page } = validate(patientQuery, req.query);
    const now = getNow();
    const filter = status === 'cancelled' ? { status: 'cancelled' as const } : status === 'upcoming'
      ? { status: 'confirmed' as const, startAt: { $gt: now } } : status === 'past'
        ? { status: 'confirmed' as const, startAt: { $lte: now } } : {};
    const rows = await Appointments.find({ ...scope(actor), ...filter })
      .sort({ startAt: status === 'upcoming' ? 1 : -1, _id: 1 }).skip((page - 1) * pageSize).limit(pageSize + 1).lean();
    res.json({ appointments: rows.slice(0, pageSize).map(row => view(row, actor, now)), hasMore: rows.length > pageSize && page < 1000, timeZone: consultationTimeZone });
  });
  doctor.get('/', async (req, res) => {
    const actor: Actor = res.locals.actor;
    const query = validate(doctorQuery, req.query);
    const now = getNow();
    const date = query.date ?? dhakaClock(now).dateKey;
    const rows = await Appointments.find({ ...scope(actor), startAt: { $gte: dhakaInstant(date, 0), $lt: dhakaInstant(date, 1440) },
      ...(query.status !== 'all' && { status: query.status }) })
      .sort({ startAt: 1, _id: 1 }).skip((query.page - 1) * pageSize).limit(pageSize + 1).lean();
    res.json({ appointments: rows.slice(0, pageSize).map(row => view(row, actor, now)), hasMore: rows.length > pageSize && query.page < 1000,
      date, today: dhakaClock(now).dateKey, timeZone: consultationTimeZone });
  });

  for (const router of [patient, doctor]) {
    router.get('/:reference', async (req, res) => {
      const actor: Actor = res.locals.actor;
      const reference = validate(appointmentReference, req.params.reference);
      const { page } = validate(eventQuery, req.query);
      const row = await Appointments.findOne({ reference, ...scope(actor) }).lean();
      if (!row) throw new AppointmentError(404, 'Appointment not found.');
      const events = await Events.find({ appointmentId: row._id, revision: { $lte: row.revision } }).select('-_id -appointmentId')
        .sort({ revision: -1 }).skip((page - 1) * pageSize).limit(pageSize + 1).lean();
      res.json({ appointment: view(row, actor, getNow()), events: events.slice(0, pageSize), hasMore: events.length > pageSize && page < 1000 });
    });
    router.post('/:reference/cancel', async (req, res) => {
      const actor: Actor = res.locals.actor;
      const reference = validate(appointmentReference, req.params.reference);
      const { requestKey: key, ...input } = validate(cancelInput, req.body);
      if (actor.role === 'doctor' && !input.reason) throw new AppointmentError(422, 'Enter a cancellation reason.');
      const outcome = await command(actor, key, { action: 'cancel', reference, ...input }, async (session, now) => {
        const row = await Appointments.findOne({ reference, ...scope(actor) }).session(session).lean();
        if (!row) throw new AppointmentError(404, 'Appointment not found.');
        if (row.status === 'cancelled') return row;
        if (row.queueCheckedInAt || row.revision !== input.expectedRevision || +row.startAt <= +now) throw conflict('This appointment can no longer be cancelled as requested.');
        if (actor.role === 'doctor') await lockDoctor(row.doctorId, session, false);
        await bumpSchedule(row.doctorId, session);
        const released = await Commitments.deleteOne({ _id: row._id, doctorId: row.doctorId }, { session });
        if (released.deletedCount !== 1) throw conflict('The appointment reservation requires review.');
        const revision = row.revision + 1;
        const change = { status: 'cancelled' as const, revision, updatedAt: now };
        const saved = await Appointments.updateOne({ _id: row._id, revision: row.revision, status: 'confirmed' }, { $set: change }, { session });
        if (!saved.matchedCount) throw conflict();
        await Events.create([{ appointmentId: row._id, revision, action: 'cancelled', actorRole: actor.role, at: now,
          startAt: row.startAt, endAt: row.endAt, reason: input.reason }], { session });
        return { ...row, ...change };
      });
      res.json({ appointment: view(outcome.row, actor, getNow()) });
    });
  }

  patient.post('/:reference/reschedule', async (req, res) => {
    const actor: Actor = res.locals.actor;
    const reference = validate(appointmentReference, req.params.reference);
    const { requestKey: key, ...input } = validate(rescheduleInput, req.body);
    const outcome = await command(actor, key, { action: 'reschedule', reference, ...input }, async (session, now) => {
      const row = await Appointments.findOne({ reference, ...scope(actor) }).session(session).lean();
      if (!row) throw new AppointmentError(404, 'Appointment not found.');
      if (row.status !== 'confirmed' || row.queueCheckedInAt || row.revision !== input.expectedRevision || +row.startAt <= +now) {
        throw conflict('This appointment can no longer be rescheduled as requested.');
      }
      if (+row.startAt === +new Date(input.startAt) && +row.endAt === +new Date(input.endAt)) {
        throw conflict('Choose a different consultation time.');
      }
      const owner = await lockDoctor(row.doctorId, session, true);
      const slot = await reserve(row._id, row.doctorId, actor.id, input, now, session);
      const { clinic, specialty, area, address } = owner.doctorPractice!;
      const change = { revision: row.revision + 1, startAt: slot.startAt, endAt: slot.endAt, updatedAt: now,
        practice: { name: owner.name, clinic, specialty, area, address, feePoisha: row.practice.feePoisha } };
      const moved = await Commitments.updateOne({ _id: row._id, doctorId: row.doctorId }, { $set: { startAt: slot.startAt, endAt: slot.endAt } }, { session });
      if (!moved.matchedCount) throw conflict('The appointment reservation requires review.');
      const saved = await Appointments.updateOne({ _id: row._id, revision: row.revision, status: 'confirmed' }, { $set: change }, { session });
      if (!saved.matchedCount) throw conflict();
      await Events.create([{ appointmentId: row._id, revision: change.revision, action: 'rescheduled', actorRole: actor.role,
        at: now, startAt: slot.startAt, endAt: slot.endAt, previousStartAt: row.startAt, previousEndAt: row.endAt }], { session });
      return { ...row, ...change };
    });
    res.json({ appointment: view(outcome.row, actor, getNow()) });
  });

  const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
    if (error instanceof AppointmentError) { res.status(error.status).json({ message: error.message }); return; }
    handleServiceError(error, req, res, next);
  };
  patient.use(errorHandler);
  doctor.use(errorHandler);
  return { patient, doctor, Appointments, Events, Commands };
}

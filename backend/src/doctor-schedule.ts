import { Router, type ErrorRequestHandler } from 'express';
import { Schema, Types, type Connection } from 'mongoose';
import { z } from 'zod';
import { handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import { dhakaClock, dhakaInstant } from './pickup-rules.ts';
import {
  availabilityHorizonDays, availableConsultationSlots, consultationDate, consultationDateAfter, consultationTimeZone,
  normalizeConsultationPlan, preservesConsultationCommitments, scheduleInput,
  type ConsultationClosure, type ConsultationPlan, type ConsultationWindow, type SlotCommitment,
} from './consultation-rules.ts';

export class ConsultationScheduleError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const windowSchema = new Schema<ConsultationWindow>({
  day: Number, start: String, end: String, slotMinutes: Number, capacity: Number,
}, { _id: false });
const closureSchema = new Schema<ConsultationClosure>({
  fromDate: String, fromTime: String, toDate: String, toTime: String, reason: String,
}, { _id: false });
const planFields = { published: { type: Boolean, required: true }, windows: [windowSchema], closures: [closureSchema] };
interface Schedule extends ConsultationPlan { _id: string; revision: number; bookingEpoch: number; updatedAt: Date }
const scheduleSchema = new Schema<Schedule>({
  _id: String, ...planFields, revision: { type: Number, required: true },
  bookingEpoch: { type: Number, required: true, default: 0 }, updatedAt: { type: Date, required: true },
}, { versionKey: false });
interface History {
  doctorId: string; actorId: string; revision: number; reason: string; createdAt: Date;
  before: ConsultationPlan; after: ConsultationPlan;
}
const planSchema = new Schema<ConsultationPlan>(planFields, { _id: false });
const historySchema = new Schema<History>({
  doctorId: String, actorId: String, revision: Number, reason: String, createdAt: Date,
  before: planSchema, after: planSchema,
}, { versionKey: false });
historySchema.index({ doctorId: 1, revision: -1 }, { unique: true });

/** F07 should update the schedule's bookingEpoch and write its commitment in the same transaction. */
interface Commitment extends SlotCommitment { _id: string; doctorId: string }
const commitmentSchema = new Schema<Commitment>({
  _id: String, doctorId: { type: String, required: true }, startAt: { type: Date, required: true },
  endAt: { type: Date, required: true }, seats: { type: Number, required: true, min: 1 },
}, { versionKey: false });
commitmentSchema.index({ doctorId: 1, startAt: 1 });
commitmentSchema.index({ doctorId: 1, endAt: 1 });

const doctorId = z.string().regex(/^[a-f\d]{24}$/i);
const publicQuery = z.strictObject({ date: consultationDate.optional() });
const historyQuery = z.strictObject({ page: z.coerce.number().int().min(1).max(1000).default(1) });
const historyPageSize = 15;
const eligible = { role: 'doctor', 'provider.status': 'approved', 'doctorPractice.active': true } as const;
const emptyPlan: ConsultationPlan = { published: false, windows: [], closures: [] };

function publicSchedule(schedule: Schedule | null) {
  if (!schedule) return { ...emptyPlan, revision: 0, updatedAt: null };
  return { ...normalizeConsultationPlan(schedule), revision: schedule.revision, updatedAt: schedule.updatedAt };
}

const scheduleError: ErrorRequestHandler = (error, req, res, next) => {
  if (error instanceof ConsultationScheduleError) {
    res.status(error.status).json({ message: error.message });
    return;
  }
  handleServiceError(error, req, res, next);
};

export async function createConsultationSchedules(db: Connection, accounts: AccountStore, getNow = () => new Date()) {
  const Schedules = db.model('DoctorConsultationSchedule', scheduleSchema, 'doctor_consultation_schedules');
  const History = db.model('DoctorConsultationScheduleHistory', historySchema, 'doctor_consultation_schedule_history');
  const Commitments = db.model('DoctorConsultationSlotCommitment', commitmentSchema, 'doctor_consultation_slot_commitments');
  await Promise.all([Schedules.createCollection(), History.createCollection(), Commitments.createCollection()]);
  await Promise.all([History.createIndexes(), Commitments.createIndexes()]);
  // A full schedule with 28 windows and 40 closures can exceed 30 KiB with UTF-8 reasons.
  const doctor = writeProtectedRouter({ jsonLimit: '40kb' });
  const availability = Router();
  doctor.use(async (req, res, next) => {
    const account = await accounts.findSignedInAccount(req);
    if (account?.role !== 'doctor' || account.provider?.status !== 'approved') {
      throw new ConsultationScheduleError(account ? 403 : 401, 'Sign in with an approved doctor account to manage consultation hours.');
    }
    res.locals.ownerId = account._id.toString();
    res.locals.hasPractice = Boolean(account.doctorPractice);
    res.locals.practiceVisible = account.doctorPractice?.active === true;
    next();
  });

  doctor.get('/', async (_req, res) => {
    const schedule = await Schedules.findById(res.locals.ownerId).lean();
    res.json({ schedule: publicSchedule(schedule), timeZone: consultationTimeZone,
      hasPractice: res.locals.hasPractice, practiceVisible: res.locals.practiceVisible });
  });

  doctor.get('/history', async (req, res) => {
    const input = historyQuery.safeParse(req.query);
    if (!input.success) throw new ConsultationScheduleError(400, 'Invalid history page.');
    const rows = await History.find({ doctorId: res.locals.ownerId }).select('-_id -doctorId -actorId')
      .sort({ revision: -1 }).skip((input.data.page - 1) * historyPageSize).limit(historyPageSize + 1).lean();
    res.json({ entries: rows.slice(0, historyPageSize), hasMore: rows.length > historyPageSize && input.data.page < 1000 });
  });

  doctor.patch('/', async (req, res) => {
    const parsed = scheduleInput.safeParse(req.body);
    if (!parsed.success) {
      throw new ConsultationScheduleError(422, parsed.error.issues.find(issue => issue.code === 'custom')?.message ??
        'Check the consultation windows, slot lengths, capacity, closure dates and reason.');
    }
    const input = parsed.data;
    const nextPlan = normalizeConsultationPlan(input);
    const ownerId: string = res.locals.ownerId;
    const conflict = () => new ConsultationScheduleError(409, 'Consultation information changed. Reload before saving.');
    try {
      const saved = await db.transaction(async session => {
        const owner = await accounts.accounts.findOne({ _id: ownerId, role: 'doctor', 'provider.status': 'approved' })
          .select('doctorPractice.active').session(session).lean();
        if (!owner) throw new ConsultationScheduleError(403, 'Your doctor account is no longer approved.');
        if (input.published && !owner.doctorPractice) {
          throw new ConsultationScheduleError(422, 'Save a verified practice location before publishing consultation hours.');
        }
        const current = await Schedules.findById(ownerId).session(session).lean();
        if ((current?.revision ?? 0) !== input.expectedRevision) throw conflict();
        const before = current ? normalizeConsultationPlan(current) : emptyPlan;
        if (JSON.stringify(before) === JSON.stringify(nextPlan)) return current;
        const now = getNow();
        const commitments = await Commitments.find({ doctorId: ownerId, endAt: { $gt: now } })
          .select('startAt endAt seats -_id').session(session).lean();
        if (!preservesConsultationCommitments(nextPlan, commitments)) {
          throw new ConsultationScheduleError(409, 'This change would remove a confirmed consultation or reduce its reserved capacity.');
        }
        const revision = input.expectedRevision + 1;
        const update = { ...nextPlan, revision, updatedAt: now };
        if (current) {
          const result = await Schedules.updateOne({ _id: ownerId, revision: current.revision, bookingEpoch: current.bookingEpoch },
            { $set: update }, { session });
          if (!result.matchedCount) throw conflict();
        } else {
          await Schedules.create([{ _id: ownerId, bookingEpoch: 0, ...update }], { session });
        }
        await History.create([{ doctorId: ownerId, actorId: ownerId, revision, reason: input.reason, createdAt: now,
          before, after: nextPlan }], { session });
        return { _id: ownerId, bookingEpoch: current?.bookingEpoch ?? 0, ...update };
      });
      res.json({ schedule: publicSchedule(saved) });
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) throw conflict();
      throw error;
    }
  });

  availability.get('/:doctorId', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const id = doctorId.safeParse(req.params.doctorId);
    const query = publicQuery.safeParse(req.query);
    if (!id.success || !query.success) throw new ConsultationScheduleError(400, 'Choose a valid doctor and Dhaka calendar date.');
    const now = getNow();
    const today = dhakaClock(now).dateKey;
    const lastDate = consultationDateAfter(today, availabilityHorizonDays);
    const date = query.data.date ?? today;
    if (date < today || date > lastDate) {
      throw new ConsultationScheduleError(400, `Choose a date from today through the next ${availabilityHorizonDays} days.`);
    }
    const match = { _id: new Types.ObjectId(id.data), ...eligible };
    const owner = await accounts.accounts.findOne(match).select('name doctorPractice').lean();
    if (!owner?.doctorPractice) throw new ConsultationScheduleError(404, 'This doctor’s practice is unavailable.');
    const schedule = await Schedules.findById(owner._id.toString()).lean();
    const commitments = schedule?.published ? await Commitments.find({
      doctorId: owner._id.toString(), startAt: { $gte: dhakaInstant(date, 0), $lt: dhakaInstant(date, 1440) },
    }).select('startAt endAt seats -_id').lean() : [];
    const { clinic, specialty, area, address, feePoisha } = owner.doctorPractice;
    res.json({ doctor: { id: owner._id.toString(), name: owner.name, clinic, specialty, area, address, feePoisha },
      date, today, lastDate, timeZone: consultationTimeZone, published: Boolean(schedule?.published),
      slots: schedule ? availableConsultationSlots(schedule, date, now, commitments) : [] });
  });

  doctor.use(scheduleError);
  availability.use(scheduleError);
  return { doctor, availability, Schedules, Commitments };
}

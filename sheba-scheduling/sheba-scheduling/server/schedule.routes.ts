import { Router, RequestHandler } from 'express';
import mongoose, { isValidObjectId } from 'mongoose';
import type { Server } from 'socket.io';
import { Schedule, ScheduleHistory, ScheduleLock } from './schedule.model';
import { scheduleInput, findOverlap, deriveSlots, confirmedAppointments, stillCovered, dhakaNow } from './schedule.service';
// Adjust these imports to your project's auth middleware and models.
import { requireAuth } from '../middleware/auth';   // sets req.user = { id, role }
import { Doctor } from '../models/Doctor';          // _id = user id, verified: boolean
import { Practice } from '../models/Practice';      // doctorId, name, address, phone, active

class HttpError extends Error { constructor(public status: number, message: string, public extra = {}) { super(message); } }
const handle = (fn: RequestHandler): RequestHandler => async (req, res, next) => {
  try { await fn(req, res, next); } catch (e) {
    if (e instanceof HttpError) res.status(e.status).json({ message: e.message, ...e.extra });
    else next(e);
  }
};

const ownPractice: RequestHandler = handle(async (req, _res, next) => {
  const user = (req as any).user;
  if (user.role !== 'doctor' || !(await Doctor.exists({ _id: user.id, verified: true })))
    throw new HttpError(403, 'Only verified doctors can manage schedules');
  const { practiceId } = req.params;
  if (!isValidObjectId(practiceId) || !(await Practice.exists({ _id: practiceId, doctorId: user.id })))
    throw new HttpError(404, 'Practice not found');
  next();
});

export function scheduleRouter(io: Server) {
  const r = Router();
  const mine = '/doctor/schedules/:practiceId';

  r.get('/doctor/practices', requireAuth, handle(async (req, res) => {
    res.json(await Practice.find({ doctorId: (req as any).user.id }).lean());
  }));

  r.get(mine, requireAuth, ownPractice, handle(async (req, res) => {
    const q = { doctorId: (req as any).user.id, practiceId: req.params.practiceId };
    const [schedule, history] = await Promise.all([
      Schedule.findOne(q).lean(),
      ScheduleHistory.find(q).sort({ createdAt: -1 }).limit(20).lean(),
    ]);
    res.json({ schedule: schedule ?? { weekly: [], exceptions: [], closures: [], version: 0 }, history });
  }));

  r.put(mine, requireAuth, ownPractice, handle(async (req, res) => {
    const parsed = scheduleInput.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
    const { version, acknowledgeConflicts, ...data } = parsed.data;
    const doctorId: string = (req as any).user.id;
    const practiceId = String(req.params.practiceId);

    const saved = await mongoose.connection.transaction(async session => {
      await ScheduleLock.updateOne({ _id: doctorId }, { $inc: { n: 1 } }, { upsert: true, session });
      const all = await Schedule.find({ doctorId }).session(session).lean();
      const current = all.find(s => String(s.practiceId) === practiceId);
      if ((current?.version ?? 0) !== version) throw new HttpError(409, 'Schedule changed elsewhere. Reload and try again.');

      const others = all.filter(s => String(s.practiceId) !== practiceId);
      const problem = findOverlap([...(others as any[]), data]);
      if (problem) throw new HttpError(422, problem);

      // Appointments are never edited or deleted here; the doctor must see which fall outside.
      const affected = (await confirmedAppointments(doctorId, practiceId, dhakaNow().date))
        .filter(a => !stillCovered(data, a));
      if (affected.length && !acknowledgeConflicts)
        throw new HttpError(409, 'Confirmed appointments fall outside the new hours', { affected });

      const next = await Schedule.findOneAndUpdate({ doctorId, practiceId },
        { ...data, version: version + 1 }, { upsert: true, new: true, session }).lean();
      await ScheduleHistory.create([{ doctorId, practiceId, changedBy: doctorId, version: version + 1,
        before: current ?? null, after: data, affectedAppointmentIds: affected.map(a => a.id) }], { session });
      return next;
    });

    io.to(`availability:${doctorId}`).emit('schedule:updated', { doctorId, practiceId });
    res.json(saved);
  }));

  // Public: published availability with current practice details.
  r.get('/doctors/:doctorId/availability', handle(async (req, res) => {
    const { doctorId } = req.params;
    if (!isValidObjectId(doctorId) || !(await Doctor.exists({ _id: doctorId, verified: true })))
      throw new HttpError(404, 'Doctor not found');
    const days = Math.min(Math.max(Number(req.query.days) || 14, 1), 60);
    const [schedules, practices] = await Promise.all([
      Schedule.find({ doctorId }).lean(),
      Practice.find({ doctorId, active: true }).select('name address phone').lean(),
    ]);
    res.json(practices.map(practice => {
      const s = schedules.find(x => String(x.practiceId) === String(practice._id));
      return { practice, days: s ? deriveSlots(s as any, days) : [] };
    }));
  }));
  return r;
}

export function scheduleSockets(io: Server) {
  io.on('connection', socket => {
    socket.on('availability:watch', async (doctorId: unknown) => {
      if (typeof doctorId === 'string' && isValidObjectId(doctorId) && await Doctor.exists({ _id: doctorId, verified: true }))
        socket.join(`availability:${doctorId}`);
    });
  });
}

import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../utils/http';
import { AppError } from '../utils/AppError';
import { isStaffRole, type AuthUser } from '../auth/access';
import * as svc from '../services/queueService';

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser; // set by your existing authenticate middleware
  }
}

const me = (req: Request): AuthUser => {
  if (!req.user) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in required');
  return req.user;
};

const staffOnly: RequestHandler = (req, _res, next) => {
  const user = me(req);
  if (!isStaffRole(user) && user.role !== 'admin') return next(new AppError(403, 'FORBIDDEN', 'Staff access only'));
  next();
};
/** Admins may read, but never operate, a clinic queue. */
const operatorsOnly: RequestHandler = (req, _res, next) => {
  if (!isStaffRole(me(req))) {
    return next(new AppError(403, 'FORBIDDEN', 'Only doctors and clinic staff can operate the queue'));
  }
  next();
};
const patientOnly: RequestHandler = (req, _res, next) => {
  if (me(req).role !== 'patient') return next(new AppError(403, 'FORBIDDEN', 'Patients only'));
  next();
};

const optionalTrimmed = (schema: z.ZodString) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema.optional());

const isValidCalendarDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

const openSessionBody = z.object({
  doctorId: optionalTrimmed(z.string().trim().min(1)),
  practiceId: optionalTrimmed(z.string().trim().min(1)),
  title: optionalTrimmed(z.string().trim().max(120)),
  avgConsultMinutes: z.number().int().min(1).max(120).optional(),
});
const walkInBody = z.object({
  name: z.string().trim().min(2).max(120),
  phone: optionalTrimmed(z.string().trim().max(20)),
  patientId: optionalTrimmed(z.string().trim().min(1)),
});
const appointmentBody = z
  .object({
    appointmentId: optionalTrimmed(z.string().trim().min(1)),
    bookingReference: optionalTrimmed(z.string().trim().min(4).max(40)),
  })
  .refine((b) => Boolean(b.appointmentId || b.bookingReference), {
    message: 'appointmentId or bookingReference is required',
  });
const cancelBody = z.object({ reason: optionalTrimmed(z.string().trim().max(200)) });
const listQuery = z
  .object({
    status: z.enum(['open', 'closed']).optional(),
    doctorId: optionalTrimmed(z.string().trim().min(1)),
    from: z.string().refine(isValidCalendarDate, { message: 'Invalid from date (expected YYYY-MM-DD)' }).optional(),
    to: z.string().refine(isValidCalendarDate, { message: 'Invalid to date (expected YYYY-MM-DD)' }).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: 'from date must not be after to date',
  });

export const queueRouter = Router(); // mount behind your auth middleware: app.use('/api/queue', authenticate, queueRouter)

/* ---- staff: sessions ---- */
queueRouter.post('/sessions', operatorsOnly, asyncHandler(async (req, res) => {
  const session = await svc.openSession(me(req), openSessionBody.parse(req.body ?? {}));
  res.status(201).json({ session });
}));
queueRouter.get('/sessions', staffOnly, asyncHandler(async (req, res) => {
  res.json(await svc.listSessions(me(req), listQuery.parse(req.query)));
}));
queueRouter.get('/sessions/:id', staffOnly, asyncHandler(async (req, res) => {
  res.json(await svc.getManagedSnapshot(me(req), String(req.params.id)));
}));
queueRouter.post('/sessions/:id/close', operatorsOnly, asyncHandler(async (req, res) => {
  res.json({ session: await svc.closeSession(me(req), String(req.params.id)) });
}));

/* ---- staff: check-in ---- */
queueRouter.post('/sessions/:id/walk-ins', operatorsOnly, asyncHandler(async (req, res) => {
  const entry = await svc.registerWalkIn(me(req), String(req.params.id), walkInBody.parse(req.body));
  res.status(201).json({ entry });
}));
queueRouter.post('/sessions/:id/check-in/appointment', operatorsOnly, asyncHandler(async (req, res) => {
  const entry = await svc.checkInAppointment(me(req), String(req.params.id), appointmentBody.parse(req.body));
  res.status(201).json({ entry });
}));

/* ---- staff: token actions ---- */
queueRouter.post('/sessions/:id/call-next', operatorsOnly, asyncHandler(async (req, res) => {
  res.json({ entry: await svc.callNext(me(req), String(req.params.id)) });
}));
for (const action of ['call', 'recall', 'skip', 'complete', 'cancel'] as const) {
  queueRouter.post(`/entries/:id/${action}`, operatorsOnly, asyncHandler(async (req, res) => {
    const { reason } = action === 'cancel' ? cancelBody.parse(req.body ?? {}) : { reason: undefined };
    res.json({ entry: await svc.applyEntryAction(me(req), String(req.params.id), action, reason) });
  }));
}

/* ---- patient: own status only ---- */
queueRouter.get('/me', patientOnly, asyncHandler(async (req, res) => {
  res.json({ entries: await svc.getMyQueue(me(req)) });
}));
queueRouter.get('/me/history', patientOnly, asyncHandler(async (req, res) => {
  res.json({ entries: await svc.getMyHistory(me(req)) });
}));
queueRouter.post('/me/entries/:id/leave', patientOnly, asyncHandler(async (req, res) => {
  await svc.leaveQueue(me(req), String(req.params.id));
  res.status(204).end();
}));

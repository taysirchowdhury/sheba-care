import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { availabilityHorizonDays, consultationDateAfter } from './consultation-rules.ts';
import { dhakaClock } from './pickup-rules.ts';

const instant = z.iso.datetime({ offset: true }).transform(value => new Date(value).toISOString());
const interval = { startAt: instant, endAt: instant };
const requestKey = z.uuid();
const expectedRevision = z.number().int().min(1);
const reason = z.string().trim().min(3).max(240).refine(value => !/[\p{Cc}\p{Cf}]/u.test(value));
export const appointmentReference = z.string().regex(/^SC-A-[A-F0-9]{16}$/);
export const bookingInput = z.strictObject({
  doctorId: z.string().regex(/^[a-f\d]{24}$/i).transform(value => value.toLowerCase()),
  ...interval, expectedFeePoisha: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), requestKey,
});
export const rescheduleInput = z.strictObject({ ...interval, expectedRevision, requestKey });
export const cancelInput = z.strictObject({ expectedRevision, requestKey, reason: reason.optional() });

export function appointmentInterval(startAt: string, endAt: string, now: Date) {
  const start = new Date(startAt), end = new Date(endAt);
  if (!Number.isFinite(+start) || !Number.isFinite(+end) || !Number.isFinite(+now)) return null;
  const date = dhakaClock(start).dateKey;
  const today = dhakaClock(now).dateKey;
  return +start > +now && +end > +start && date >= today && date <= consultationDateAfter(today, availabilityHorizonDays)
    ? { startAt: start, endAt: end, date } : null;
}

export function appointmentStage(status: 'confirmed' | 'cancelled', startAt: Date, endAt: Date, now: Date) {
  return status === 'cancelled' ? 'cancelled' : +endAt <= +now ? 'past' : +startAt <= +now ? 'started' : 'upcoming';
}

export function newAppointmentReference() {
  return 'SC-A-' + randomBytes(8).toString('hex').toUpperCase();
}

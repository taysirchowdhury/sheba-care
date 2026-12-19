import { z } from 'zod';
import { dhakaClock, dhakaInstant, toMinutes } from './pickup-rules.ts';

export const consultationTimeZone = 'Asia/Dhaka';
export const availabilityHorizonDays = 90;
const dayMs = 86_400_000;
const minuteMs = 60_000;
export const consultationWeekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const wallTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use a time between 00:00 and 23:59.');
const endTime = z.union([wallTime, z.literal('24:00')]);
export const consultationDate = z.iso.date();
const note = z.string().trim().min(3, 'Enter a reason of at least three characters.').max(240)
  .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value), 'The reason contains an unsupported character.');
const windowInput = z.strictObject({
  day: z.number().int().min(0).max(6), start: wallTime, end: endTime,
  slotMinutes: z.number().int().min(5).max(120).multipleOf(5),
  capacity: z.number().int().min(1).max(20),
});
const closureInput = z.strictObject({
  fromDate: consultationDate, fromTime: wallTime, toDate: consultationDate, toTime: endTime, reason: note,
});
export type ConsultationWindow = z.infer<typeof windowInput>;
export type ConsultationClosure = z.infer<typeof closureInput>;
export interface ConsultationPlan { published: boolean; windows: ConsultationWindow[]; closures: ConsultationClosure[] }
export interface ConsultationSlot { startAt: Date; endAt: Date; capacity: number }
export interface SlotCommitment { startAt: Date; endAt: Date; seats: number }
const windowOrder = (left: ConsultationWindow, right: ConsultationWindow) =>
  left.day - right.day || left.start.localeCompare(right.start);
const begins = (closure: ConsultationClosure) => dhakaInstant(closure.fromDate, toMinutes(closure.fromTime));
const ends = (closure: ConsultationClosure) => dhakaInstant(closure.toDate, toMinutes(closure.toTime));
const closureOrder = (left: ConsultationClosure, right: ConsultationClosure) => +begins(left) - +begins(right);

export const scheduleInput = z.strictObject({
  expectedRevision: z.number().int().nonnegative(), published: z.boolean(),
  windows: z.array(windowInput).max(28),
  closures: z.array(closureInput).max(40),
  reason: note,
}).superRefine((plan, context) => {
  if (plan.published && !plan.windows.length) {
    context.addIssue({ code: 'custom', path: ['windows'], message: 'Add a weekly consultation window before publishing.' });
  }
  const windows = [...plan.windows].sort(windowOrder);
  windows.forEach((entry, index) => {
    const length = toMinutes(entry.end) - toMinutes(entry.start);
    const name = consultationWeekdays[entry.day];
    let problem: string | undefined;
    if (length < entry.slotMinutes) problem = `${name}: the window must fit at least one complete slot.`;
    else if (length % entry.slotMinutes) problem = `${name}: the window length must divide evenly into the selected slot length.`;
    else if (index > 0 && windows[index - 1].day === entry.day && entry.start < windows[index - 1].end) {
      problem = `${name}: consultation windows cannot overlap.`;
    }
    if (problem) context.addIssue({ code: 'custom', path: ['windows'], message: problem });
  });
  const closures = [...plan.closures].sort(closureOrder);
  closures.forEach((entry, index) => {
    const start = +begins(entry);
    const length = +ends(entry) - start;
    let problem: string | undefined;
    if (length <= 0) problem = 'A closure must end after it starts.';
    else if (length > 31 * dayMs) problem = 'A temporary closure can last at most 31 days.';
    else if (index > 0 && start < +ends(closures[index - 1])) problem = 'Temporary closures cannot overlap.';
    if (problem) context.addIssue({ code: 'custom', path: ['closures'], message: problem });
  });
});

export function normalizeConsultationPlan(plan: ConsultationPlan): ConsultationPlan {
  return {
    published: plan.published,
    windows: [...plan.windows].sort(windowOrder).map(({ day, start, end, slotMinutes, capacity }) => ({ day, start, end, slotMinutes, capacity })),
    closures: [...plan.closures].sort(closureOrder).map(({ fromDate, fromTime, toDate, toTime, reason }) => ({ fromDate, fromTime, toDate, toTime, reason })),
  };
}

export function consultationDateAfter(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * dayMs).toISOString().slice(0, 10);
}

/** Derive half-open slots on the Dhaka calendar. Closure intervals suppress any slot they touch. */
export function slotsForConsultationDate(plan: ConsultationPlan, date: string): ConsultationSlot[] {
  if (!plan.published) return [];
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  const blocked = plan.closures.map(closure => ({ start: +begins(closure), end: +ends(closure) }));
  const slots: ConsultationSlot[] = [];
  for (const window of plan.windows.filter(entry => entry.day === day).sort(windowOrder)) {
    const start = toMinutes(window.start);
    const end = toMinutes(window.end);
    for (let cursor = start; cursor + window.slotMinutes <= end; cursor += window.slotMinutes) {
      const startAt = dhakaInstant(date, cursor);
      const endAt = new Date(+startAt + window.slotMinutes * minuteMs);
      if (blocked.some(closure => +startAt < closure.end && +endAt > closure.start)) continue;
      slots.push({ startAt, endAt, capacity: window.capacity });
    }
  }
  return slots;
}

const slotKey = ({ startAt, endAt }: Pick<ConsultationSlot, 'startAt' | 'endAt'>) => `${+startAt}/${+endAt}`;

function reservedSeats(commitments: SlotCommitment[]) {
  const used = new Map<string, number>();
  for (const item of commitments) {
    const key = slotKey(item);
    used.set(key, (used.get(key) ?? 0) + item.seats);
  }
  return used;
}

/** Keep each committed interval unchanged, including all seats already granted to it. */
export function preservesConsultationCommitments(plan: ConsultationPlan, commitments: SlotCommitment[]) {
  const used = reservedSeats(commitments);
  const dates = new Set(commitments.map(item => dhakaClock(item.startAt).dateKey));
  for (const date of dates) {
    for (const slot of slotsForConsultationDate(plan, date)) {
      const key = slotKey(slot);
      if ((used.get(key) ?? 0) <= slot.capacity) used.delete(key);
    }
  }
  return used.size === 0;
}

export function availableConsultationSlots(plan: ConsultationPlan, date: string, now: Date, commitments: SlotCommitment[]) {
  const used = reservedSeats(commitments);
  return slotsForConsultationDate(plan, date)
    .filter(slot => slot.startAt > now)
    .map(slot => ({ ...slot, remaining: Math.max(0, slot.capacity - (used.get(slotKey(slot)) ?? 0)) }))
    .filter(slot => slot.remaining > 0);
}

import { randomInt } from 'node:crypto';
import { z } from 'zod';

// F05: rules for pharmacy pickup schedules, the patient cart and checkout. No database code, so they can be unit tested.

/** Bangladesh has no daylight saving time, so Dhaka is always UTC+6. */
const dhakaOffset = 6 * 60 * 60_000;
export const slotMinutes = 30;
const minute = 60_000;

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Use HH:MM');
const range = z.strictObject({ start: time, end: time });
type Range = z.infer<typeof range>;
const text = (min: number, max: number) => z.string().trim().min(min).max(max)
  .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value));

export const toMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

const dayEntry = z.strictObject({
  day: z.number().int().min(0).max(6), // 0 = Sunday
  open: range.nullable(),
  pickup: z.array(range).max(4),
});
export type DaySchedule = z.infer<typeof dayEntry>;

/** Checks one week of opening hours and pickup windows; returns a readable problem or null. */
export function scheduleProblem(week: DaySchedule[]): string | null {
  const days = new Set(week.map(entry => entry.day));
  if (week.length !== 7 || days.size !== 7) return 'Enter opening hours for each day of the week.';
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  for (const { day, open, pickup } of week) {
    const name = names[day];
    if (!open) {
      if (pickup.length) return `${name}: pickup windows need opening hours.`;
      continue;
    }
    if (toMinutes(open.start) >= toMinutes(open.end)) return `${name}: closing time must be after opening time.`;
    const sorted = [...pickup].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
    for (const [index, window] of sorted.entries()) {
      const start = toMinutes(window.start);
      const end = toMinutes(window.end);
      if (end - start < slotMinutes) return `${name}: each pickup window must be at least ${slotMinutes} minutes.`;
      if (start < toMinutes(open.start) || end > toMinutes(open.end)) return `${name}: pickup windows must be within opening hours.`;
      if (index > 0 && start < toMinutes(sorted[index - 1].end)) return `${name}: pickup windows overlap.`;
    }
  }
  return null;
}

export const pickupSettingsInput = z.strictObject({
  revision: z.number().int().min(0).max(1_000_000_000),
  area: text(2, 60),
  address: text(5, 160),
  leadTimeMinutes: z.number().int().min(0).max(1440).multipleOf(5),
  week: z.array(dayEntry).length(7),
}).superRefine((value, context) => {
  const problem = scheduleProblem(value.week);
  if (problem) context.addIssue({ code: 'custom', message: problem, path: ['week'] });
});

export const closureInput = z.strictObject({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  reason: text(3, 240),
}).refine(({ from, to }) => new Date(from) < new Date(to), { message: 'The closure must end after it starts.' })
  .refine(({ from, to }) => new Date(to).getTime() - new Date(from).getTime() <= 60 * 24 * 60 * minute,
    { message: 'A temporary closure can last at most 60 days.' });

export interface Closure { _id: string; from: Date; to: Date; reason: string }
export interface Schedule { leadTimeMinutes: number; week: DaySchedule[]; closures: Closure[] }

/** Dhaka calendar date and minutes after midnight for an instant. */
export function dhakaClock(at: Date) {
  const local = new Date(at.getTime() + dhakaOffset);
  return {
    dateKey: local.toISOString().slice(0, 10),
    day: local.getUTCDay(),
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
}

export const dhakaInstant = (dateKey: string, minutes: number) =>
  new Date(Date.parse(`${dateKey}T00:00:00Z`) - dhakaOffset + minutes * minute);

const overlapsClosure = (from: Date, to: Date, closures: Closure[]) =>
  closures.find(closure => from < closure.to && to > closure.from);

/** A pharmacy takes pickup orders only once it has published at least one pickup window. */
export const isParticipating = (week: DaySchedule[] | undefined) => Boolean(week?.some(day => day.pickup.length));

/**
 * Pickup slots a patient may choose: 30-minute periods inside the pickup windows, starting no sooner than
 * the preparation lead time, and never during a temporary closure.
 */
export function pickupSlots({ leadTimeMinutes, week, closures }: Schedule, now: Date, days = 7) {
  const earliest = now.getTime() + leadTimeMinutes * minute;
  const today = dhakaClock(now).dateKey;
  const slots: Date[] = [];
  for (let offset = 0; offset < days; offset += 1) {
    const dateKey = new Date(Date.parse(`${today}T00:00:00Z`) + offset * 24 * 60 * minute).toISOString().slice(0, 10);
    const entry = week.find(day => day.day === new Date(`${dateKey}T00:00:00Z`).getUTCDay());
    for (const window of [...entry?.pickup ?? []].sort((a, b) => toMinutes(a.start) - toMinutes(b.start))) {
      for (let start = toMinutes(window.start); start + slotMinutes <= toMinutes(window.end); start += slotMinutes) {
        const from = dhakaInstant(dateKey, start);
        const to = new Date(from.getTime() + slotMinutes * minute);
        if (from.getTime() >= earliest && !overlapsClosure(from, to, closures)) slots.push(from);
      }
    }
  }
  return slots;
}

export const isValidSlot = (schedule: Schedule, at: Date, now: Date) =>
  pickupSlots(schedule, now).some(slot => slot.getTime() === at.getTime());

/** Whether the pharmacy is open right now, and the closure that explains it if not. */
export function openStatus({ week, closures }: Pick<Schedule, 'week' | 'closures'>, now: Date) {
  const clock = dhakaClock(now);
  const hours = week.find(day => day.day === clock.day)?.open ?? null;
  const closure = closures.find(item => now >= item.from && now < item.to);
  const withinHours = Boolean(hours && clock.minutes >= toMinutes(hours.start) && clock.minutes < toMinutes(hours.end));
  return { open: withinHours && !closure, todayHours: hours as Range | null, closure: closure ?? null };
}

// --- Cart and checkout -------------------------------------------------------------------------

export const maxCartItems = 20;
const quantity = z.number().int().min(1).max(100);
const productId = z.string().regex(/^[a-zA-Z0-9-]{1,100}$/);
export const pharmacyId = z.string().regex(/^[a-zA-Z0-9-]{1,100}$/);
export const addToCart = z.strictObject({ pharmacyId, productId, quantity, replaceCart: z.boolean().optional() });
export const setQuantity = z.strictObject({ quantity });
export const choosePickup = z.strictObject({ pickupAt: z.iso.datetime({ offset: true }) });
export const checkoutInput = z.strictObject({
  checkoutId: z.uuid(),
  cartVersion: z.uuid(),
  confirmedPrices: z.record(productId, z.number().int().min(1).max(1_000_000_000)),
});
export { productId as cartProductId };

export interface CartItem { productId: string; quantity: number; seenPricePoisha: number }
export interface LiveOffer { pricePoisha: number; available: number }
export type LineStatus = 'ok' | 'unavailable' | 'insufficient';

/** Compares the saved cart with live offers: current price, availability and whether the price moved. */
export function reviewCart(items: CartItem[], live: Map<string, LiveOffer>) {
  const lines = items.map(item => {
    const offer = live.get(item.productId);
    const status: LineStatus = !offer ? 'unavailable' : offer.available < item.quantity ? 'insufficient' : 'ok';
    return {
      ...item,
      unitPricePoisha: offer?.pricePoisha ?? null,
      available: offer?.available ?? 0,
      status,
      priceChanged: Boolean(offer && offer.pricePoisha !== item.seenPricePoisha),
      lineTotalPoisha: offer ? offer.pricePoisha * item.quantity : 0,
    };
  });
  return { lines, totalPoisha: lines.reduce((sum, line) => sum + line.lineTotalPoisha, 0) };
}
export type CartLine = ReturnType<typeof reviewCart>['lines'][number];

/** Lines whose live price differs from the price the patient confirmed at checkout. */
export const unconfirmedPrices = (lines: CartLine[], confirmed: Record<string, number>) =>
  lines.filter(line => line.unitPricePoisha !== null && confirmed[line.productId] !== line.unitPricePoisha)
    .map(line => ({ productId: line.productId, confirmedPricePoisha: confirmed[line.productId] ?? null, currentPricePoisha: line.unitPricePoisha! }));

const referenceAlphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I/L, easy to read at the counter
export const pickupReference = () => `SC-${Array.from({ length: 8 }, () => referenceAlphabet[randomInt(referenceAlphabet.length)]).join('')}`;

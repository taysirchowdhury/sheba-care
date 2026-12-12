import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkoutInput, closureInput, dhakaClock, isParticipating, isValidSlot, openStatus, pickupReference, pickupSettingsInput,
  pickupSlots, reviewCart, scheduleProblem, unconfirmedPrices, type DaySchedule,
} from './pickup-rules.ts';

const everyDay = (pickup = [{ start: '10:00', end: '12:00' }]): DaySchedule[] =>
  Array.from({ length: 7 }, (_, day) => ({ day, open: { start: '09:00', end: '21:00' }, pickup }));
// Wednesday 3 June 2026, 09:00 in Dhaka (03:00 UTC).
const wednesday9am = new Date('2026-06-03T03:00:00Z');

test('Dhaka time is UTC+6 for dates and weekdays', () => {
  assert.deepEqual(dhakaClock(new Date('2026-06-02T19:30:00Z')), { dateKey: '2026-06-03', day: 3, minutes: 90 });
});

test('a valid week is accepted and broken schedules are explained', () => {
  assert.equal(scheduleProblem(everyDay()), null);
  assert.match(scheduleProblem(everyDay().slice(0, 6))!, /each day/);
  assert.match(scheduleProblem(everyDay([{ start: '08:00', end: '10:00' }]))!, /within opening hours/);
  assert.match(scheduleProblem(everyDay([{ start: '10:00', end: '10:15' }]))!, /at least 30 minutes/);
  assert.match(scheduleProblem(everyDay([{ start: '10:00', end: '12:00' }, { start: '11:00', end: '13:00' }]))!, /overlap/);
  const closedWithPickup = everyDay().map(day => day.day === 5 ? { ...day, open: null } : day);
  assert.match(scheduleProblem(closedWithPickup)!, /need opening hours/);
});

test('settings require a lead time in 5-minute steps and a real address', () => {
  const settings = { revision: 0, area: 'Mohakhali', address: '12 Example Road', leadTimeMinutes: 45, week: everyDay() };
  assert.equal(pickupSettingsInput.safeParse(settings).success, true);
  assert.equal(pickupSettingsInput.safeParse({ ...settings, leadTimeMinutes: 7 }).success, false);
  assert.equal(pickupSettingsInput.safeParse({ ...settings, address: ' ' }).success, false);
  assert.equal(pickupSettingsInput.safeParse({ ...settings, week: everyDay([{ start: '25:00', end: '26:00' }]) }).success, false);
});

test('pickup slots respect the windows and the preparation lead time', () => {
  const slots = pickupSlots({ leadTimeMinutes: 90, week: everyDay(), closures: [] }, wednesday9am, 1);
  // Window 10:00–12:00 gives 10:00, 10:30, 11:00, 11:30; the 90-minute lead time rules out 10:00.
  assert.deepEqual(slots.map(slot => dhakaClock(slot).minutes / 60), [10.5, 11, 11.5]);
  assert.equal(pickupSlots({ leadTimeMinutes: 0, week: everyDay(), closures: [] }, wednesday9am, 7).length, 28);
});

test('temporary closures remove the slots they overlap', () => {
  const closure = { _id: 'c1', from: new Date('2026-06-03T04:45:00Z'), to: new Date('2026-06-03T05:15:00Z'), reason: 'Stock count' };
  const slots = pickupSlots({ leadTimeMinutes: 0, week: everyDay(), closures: [closure] }, wednesday9am, 1);
  // Closed 10:45–11:15 Dhaka time, so 10:30 and 11:00 are gone.
  assert.deepEqual(slots.map(slot => dhakaClock(slot).minutes / 60), [10, 11.5]);
});

test('only listed slots are accepted as a pickup time', () => {
  const schedule = { leadTimeMinutes: 0, week: everyDay(), closures: [] };
  assert.equal(isValidSlot(schedule, new Date('2026-06-03T04:00:00Z'), wednesday9am), true);
  assert.equal(isValidSlot(schedule, new Date('2026-06-03T04:10:00Z'), wednesday9am), false);
  assert.equal(isValidSlot(schedule, new Date('2026-06-02T04:00:00Z'), wednesday9am), false);
});

test('open status reflects hours and closures', () => {
  const week = everyDay();
  assert.equal(openStatus({ week, closures: [] }, wednesday9am).open, true);
  assert.equal(openStatus({ week, closures: [] }, new Date('2026-06-03T16:00:00Z')).open, false);
  const closure = { _id: 'c1', from: new Date('2026-06-03T02:00:00Z'), to: new Date('2026-06-03T05:00:00Z'), reason: 'Holiday' };
  assert.equal(openStatus({ week, closures: [closure] }, wednesday9am).closure?.reason, 'Holiday');
  assert.equal(isParticipating(week), true);
  assert.equal(isParticipating(everyDay([])), false);
});

test('the cart review uses live prices and flags missing stock and price changes', () => {
  const live = new Map([['a', { pricePoisha: 250, available: 10 }], ['b', { pricePoisha: 100, available: 1 }]]);
  const { lines, totalPoisha } = reviewCart([
    { productId: 'a', quantity: 2, seenPricePoisha: 200 },
    { productId: 'b', quantity: 3, seenPricePoisha: 100 },
    { productId: 'c', quantity: 1, seenPricePoisha: 100 },
  ], live);
  assert.deepEqual(lines.map(line => [line.status, line.priceChanged]), [['ok', true], ['insufficient', false], ['unavailable', false]]);
  assert.equal(totalPoisha, 2 * 250 + 3 * 100);
  assert.deepEqual(unconfirmedPrices(lines.slice(0, 1), { a: 200 }), [{ productId: 'a', confirmedPricePoisha: 200, currentPricePoisha: 250 }]);
  assert.deepEqual(unconfirmedPrices(lines.slice(0, 1), { a: 250 }), []);
});

test('checkout needs a checkout id and confirmed prices; closures need a sensible range', () => {
  assert.equal(checkoutInput.safeParse({ checkoutId: 'f37d549f-761a-4311-b4f9-39b45fc26474', cartVersion: 'f37d549f-761a-4311-b4f9-39b45fc26474', confirmedPrices: { a: 250 } }).success, true);
  assert.equal(checkoutInput.safeParse({ checkoutId: 'x', confirmedPrices: {} }).success, false);
  const closure = { from: '2026-06-03T10:00:00+06:00', to: '2026-06-03T09:00:00+06:00', reason: 'Inventory count' };
  assert.equal(closureInput.safeParse(closure).success, false);
  assert.equal(closureInput.safeParse({ ...closure, to: '2026-06-03T12:00:00+06:00' }).success, true);
});

test('pickup references are short, readable and unique enough', () => {
  const references = new Set(Array.from({ length: 2000 }, pickupReference));
  assert.equal(references.size, 2000);
  for (const reference of references) assert.match(reference, /^SC-[A-HJ-NP-Z2-9]{8}$/);
});

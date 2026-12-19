import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  availableConsultationSlots, consultationDateAfter, preservesConsultationCommitments, scheduleInput, slotsForConsultationDate,
  type ConsultationClosure, type ConsultationWindow,
} from './consultation-rules.ts';

const saturday = '2026-12-19';
const weekly: ConsultationWindow = { day: 6, start: '09:00', end: '11:00', slotMinutes: 30, capacity: 2 };
const closure: ConsultationClosure = {
  fromDate: saturday, fromTime: '09:30', toDate: saturday, toTime: '10:00', reason: 'Clinic maintenance',
};
const plan = { published: true, windows: [weekly], closures: [] };
const input = { ...plan, expectedRevision: 0, reason: 'Set Saturday clinic hours' };

test('a published schedule requires valid, nonoverlapping windows with whole slots', () => {
  assert.equal(scheduleInput.safeParse(input).success, true);
  for (const windows of [
    [],
    [{ ...weekly, end: '09:00' }],
    [{ ...weekly, end: '10:50' }],
    [{ ...weekly, capacity: 0 }],
    [weekly, { ...weekly, start: '10:00', end: '12:00' }],
  ]) {
    assert.equal(scheduleInput.safeParse({ ...input, windows }).success, false);
  }
  assert.equal(scheduleInput.safeParse({ ...input, windows: [weekly, { ...weekly, start: '11:00', end: '12:00' }] }).success, true);
});

test('closures have real dates and limited duration, and consecutive closures can touch', () => {
  for (const closures of [
    [{ ...closure, fromDate: '2026-02-30' }],
    [{ ...closure, toTime: '09:30' }],
    [{ ...closure, toDate: '2027-02-19' }],
    [closure, { ...closure, fromTime: '09:45', toTime: '10:30' }],
  ]) {
    assert.equal(scheduleInput.safeParse({ ...input, closures }).success, false);
  }
  assert.equal(scheduleInput.safeParse({
    ...input, closures: [closure, { ...closure, fromTime: '10:00', toTime: '11:00' }],
  }).success, true);
});

test('slots use Dhaka dates and a closure removes exactly the slots it overlaps', () => {
  assert.equal(consultationDateAfter('2026-12-31', 1), '2027-01-01');
  assert.deepEqual(slotsForConsultationDate(plan, '2026-12-20'), []);
  const open = slotsForConsultationDate({ ...plan, closures: [closure] }, saturday);
  assert.deepEqual(open.map(slot => slot.startAt.toISOString()), [
    '2026-12-19T03:00:00.000Z', '2026-12-19T04:00:00.000Z', '2026-12-19T04:30:00.000Z',
  ]);
  assert.deepEqual(slotsForConsultationDate({ ...plan, closures: [{ ...closure, fromTime: '00:00', toTime: '24:00' }] }, saturday), []);
  const [midnight] = slotsForConsultationDate({ ...plan, windows: [{ ...weekly, start: '00:00', end: '00:30' }] }, saturday);
  assert.equal(midnight.startAt.toISOString(), '2026-12-18T18:00:00.000Z');
});

test('availability skips elapsed and fully reserved slots and totals reserved seats', () => {
  const slots = slotsForConsultationDate(plan, saturday);
  const commitments = [{ ...slots[1], seats: 1 }, { ...slots[1], seats: 1 }, { ...slots[2], seats: 1 }];
  const available = availableConsultationSlots(plan, saturday, slots[0].startAt, commitments);
  assert.deepEqual(available.map(({ startAt, remaining }) => [+startAt, remaining]), [[+slots[2].startAt, 1], [+slots[3].startAt, 2]]);
});

test('confirmed intervals and their reserved seats survive only compatible schedule changes', () => {
  const slot = slotsForConsultationDate(plan, saturday)[1];
  const commitments = [{ ...slot, seats: 1 }, { ...slot, seats: 1 }];
  assert.equal(preservesConsultationCommitments(plan, commitments), true);
  assert.equal(preservesConsultationCommitments({ ...plan, closures: [closure] }, commitments), false);
  assert.equal(preservesConsultationCommitments({ ...plan, published: false }, commitments), false);
  assert.equal(preservesConsultationCommitments({ ...plan, windows: [{ ...weekly, capacity: 1 }] }, commitments), false);
  assert.equal(preservesConsultationCommitments({ ...plan, windows: [{ ...weekly, slotMinutes: 15 }] }, commitments), false);
});

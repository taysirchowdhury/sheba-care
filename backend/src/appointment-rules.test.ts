import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { appointmentInterval, appointmentReference, appointmentStage, bookingInput, cancelInput, newAppointmentReference, rescheduleInput } from './appointment-rules.ts';
import { dhakaInstant } from './pickup-rules.ts';

const now = new Date('2026-12-18T12:00:00.000Z');
const startAt = '2026-12-19T03:00:00.000Z';
const endAt = '2026-12-19T03:30:00.000Z';
test('booking accepts an exact normalized instant pair and integer confirmed fee, not client status or identity', () => {
  const body = { doctorId: '0123456789abcdef01234567', startAt: '2026-12-19T09:00:00+06:00', endAt, expectedFeePoisha: 100000, requestKey: randomUUID() };
  assert.equal(bookingInput.parse(body).startAt, startAt);
  for (const invalid of [{ ...body, patientId: body.doctorId }, { ...body, status: 'confirmed' }, { ...body, expectedFeePoisha: 0.5 },
    { ...body, requestKey: 'not-a-uuid' }, { ...body, startAt: '2026-12-19 09:00' }]) assert.equal(bookingInput.safeParse(invalid).success, false);
});
test('booking horizon and elapsed slots use authoritative Dhaka date and reject invalid intervals', () => {
  assert.equal(appointmentInterval(startAt, endAt, now)?.date, '2026-12-19');
  assert.equal(appointmentInterval(now.toISOString(), endAt, now), null);
  assert.equal(appointmentInterval(endAt, startAt, now), null);
  assert.equal(appointmentInterval('bad', endAt, now), null);
  assert.ok(appointmentInterval(dhakaInstant('2027-03-18', 60).toISOString(), dhakaInstant('2027-03-18', 90).toISOString(), now));
  assert.equal(appointmentInterval(dhakaInstant('2027-03-19', 60).toISOString(), dhakaInstant('2027-03-19', 90).toISOString(), now), null);
});
test('appointment stage never incorrectly marks an elapsed visit completed', () => {
  const start = new Date(startAt), end = new Date(endAt);
  assert.equal(appointmentStage('confirmed', start, end, now), 'upcoming');
  assert.equal(appointmentStage('confirmed', start, end, start), 'started');
  assert.equal(appointmentStage('confirmed', start, end, end), 'past');
  assert.equal(appointmentStage('cancelled', start, end, now), 'cancelled');
});
test('mutation bodies require optimistic revision and a unique request key', () => {
  const requestKey = randomUUID();
  assert.ok(cancelInput.safeParse({ expectedRevision: 1, requestKey }).success);
  assert.equal(cancelInput.safeParse({ expectedRevision: 1, requestKey, reason: '  ' }).success, false);
  assert.equal(rescheduleInput.safeParse({ startAt, endAt, expectedRevision: 0, requestKey }).success, false);
  assert.equal(rescheduleInput.safeParse({ startAt, endAt, expectedRevision: 1, requestKey, doctorId: 'other' }).success, false);
});
test('appointment references are opaque and use a distinct prefix', () => {
  const refs = Array.from({ length: 500 }, newAppointmentReference);
  assert.equal(new Set(refs).size, refs.length);
  assert.ok(refs.every(ref => appointmentReference.safeParse(ref).success));
});

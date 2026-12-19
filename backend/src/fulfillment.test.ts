import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkTransition, handoverInput, handoverProblem, isActive, orderListQuery, orderStatuses, rejectInput, releasesStock,
  type OrderStatus, type Transition,
} from './fulfillment-rules.ts';

const now = new Date('2026-12-20T10:00:00Z');
const later = new Date('2026-12-20T12:00:00Z');
const earlier = new Date('2026-12-20T08:00:00Z');
const step = (transition: Transition, from: OrderStatus, actor: 'pharmacy' | 'patient' = 'pharmacy', pickupAt = earlier) =>
  checkTransition(transition, from, actor, now, pickupAt);

test('the pharmacy moves an order through confirm, prepare, ready and handover', () => {
  assert.deepEqual(step('confirm', 'pending'), { to: 'confirmed' });
  assert.deepEqual(step('prepare', 'confirmed'), { to: 'preparing' });
  assert.deepEqual(step('ready', 'preparing'), { to: 'ready' });
  assert.deepEqual(step('ready', 'confirmed'), { to: 'ready' });
  assert.deepEqual(step('handover', 'ready'), { to: 'collected' });
});

test('steps cannot be skipped, repeated or taken from a finished order', () => {
  for (const [transition, from] of [
    ['prepare', 'pending'], ['ready', 'pending'], ['handover', 'preparing'], ['confirm', 'confirmed'],
    ['handover', 'collected'], ['confirm', 'rejected'], ['reject', 'collected'],
  ] as const) {
    const result = step(transition, from);
    assert.ok('problem' in result && result.status === 409, `${transition} from ${from}`);
  }
});

test('patients can cancel until the order is ready, and only patients can cancel', () => {
  for (const from of ['pending', 'confirmed', 'preparing'] as const) assert.deepEqual(step('cancel', from, 'patient'), { to: 'cancelled' });
  const ready = step('cancel', 'ready', 'patient');
  assert.ok('problem' in ready && ready.status === 409 && /ready for pickup/.test(ready.problem));
  const pharmacy = step('cancel', 'pending', 'pharmacy');
  assert.ok('problem' in pharmacy && pharmacy.status === 403);
  const patientConfirm = step('confirm', 'pending', 'patient');
  assert.ok('problem' in patientConfirm && patientConfirm.status === 403);
});

test('an order can be marked not collected only after its pickup time', () => {
  const early = step('not-collected', 'ready', 'pharmacy', later);
  assert.ok('problem' in early && early.status === 422);
  for (const from of ['pending', 'confirmed', 'preparing', 'ready'] as const) {
    assert.deepEqual(step('not-collected', from, 'pharmacy', earlier), { to: 'not-collected' });
  }
  const finished = step('not-collected', 'collected');
  assert.ok('problem' in finished && finished.status === 409);
});

test('rejection, cancellation and non-collection release stock; collection does not', () => {
  assert.deepEqual(orderStatuses.filter(releasesStock), ['rejected', 'cancelled', 'not-collected']);
  assert.deepEqual(orderStatuses.filter(isActive), ['pending', 'confirmed', 'preparing', 'ready']);
});

test('a rejection needs a reason, and requests are validated', () => {
  assert.equal(rejectInput.safeParse({ revision: 0 }).success, false);
  assert.equal(rejectInput.safeParse({ revision: 0, reason: 'no' }).success, false);
  assert.equal(rejectInput.safeParse({ revision: 0, reason: 'Out of stock today' }).success, true);
  assert.equal(handoverInput.safeParse({ reference: 'sc-abcd2345', revision: 0 }).data?.reference, 'SC-ABCD2345');
  assert.equal(handoverInput.safeParse({ reference: 'SC-1' }).success, false);
  assert.equal(handoverInput.safeParse({ reference: 'SC-ABCD2345', revision: 0, payment: { method: 'cheque', amountPoisha: 100 } }).success, false);
  assert.equal(orderListQuery.parse({}).status, 'active');
  assert.equal(orderListQuery.safeParse({ status: 'lost' }).success, false);
});

test('handover checks the reference, the prescription and the exact payment', () => {
  const order = { reference: 'SC-ABCD2345', totalPoisha: 2500, items: [{ prescriptionRequired: false }] };
  const rx = { ...order, items: [{}, { prescriptionRequired: true }] };
  const paid = { method: 'cash' as const, amountPoisha: 2500 };
  assert.match(handoverProblem(order, { reference: 'SC-ZZZZ2345', payment: paid }) ?? '', /does not match/);
  assert.match(handoverProblem(order, { reference: order.reference }) ?? '', /Record the payment/);
  assert.match(handoverProblem(order, { reference: order.reference, payment: { ...paid, amountPoisha: 2400 } }) ?? '', /BDT 25\.00/);
  assert.equal(handoverProblem(order, { reference: order.reference, payment: paid }), null);
  assert.match(handoverProblem(rx, { reference: order.reference, payment: paid }) ?? '', /prescription/);
  assert.equal(handoverProblem(rx, { reference: order.reference, payment: paid, prescriptionChecked: true }), null);
  assert.equal(handoverProblem(order, { reference: order.reference }, false), null);
});

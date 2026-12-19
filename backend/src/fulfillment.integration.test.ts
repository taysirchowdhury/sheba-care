import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore, createAuthRouter } from './auth.ts';
import { connectDatabase } from './database.ts';
import { seedDemo, demoActor, demoProduct } from './fixtures.ts';
import { changeBatch } from './batches.ts';
import { changeInventory } from './inventory.ts';
import { ensureInventoryCollections, inventoryModels } from './models.ts';
import { createCartRouter, createPharmacyDiscoveryRouter, createPharmacyPickupRouter, createPickupOrderRouter, createPickupStore } from './pickup.ts';

// F10: order lifecycle against a real replica set: stock release and handover, payments, scoping and races.

test('pickup orders move through fulfillment, release or consume reserved stock exactly once, and stay scoped', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) throw new Error('Use an isolated loopback replica set.');
  const db = await connectDatabase(uri, 'sheba_care_fulfillment_it_' + randomUUID().slice(0, 8));
  try {
    const models = inventoryModels(db);
    const accounts = await createAccountStore(db);
    await ensureInventoryCollections(models);
    await seedDemo(models);
    await models.Product.updateOne({ _id: demoProduct }, { $set: { prescriptionRequired: true } });
    await changeInventory(db, models, { ...demoActor, productId: demoProduct, commandId: randomUUID(), expectedRevision: 0,
      action: { type: 'publish', openingUnits: 10, pricePoisha: 135 } });
    const provider = (name: string) => ({ organization: name, registration: 'TEST' + name.length, status: 'approved' as const, location: 'Test area', reviews: [] });
    const operator = await accounts.addAccount({ name: 'Test pharmacy', email: 'ph@example.test', password: 'TestOnly12345!' }, 'pharmacy', provider('Test Pharmacy'));
    await models.Membership.create({ pharmacyId: demoActor.pharmacyId, actorId: operator._id.toString(), active: true });
    await models.Pharmacy.create({ _id: 'other-pharmacy', name: 'Other Pharmacy', verified: true, active: true });
    const other = await accounts.addAccount({ name: 'Other pharmacy', email: 'ph2@example.test', password: 'TestOnly12345!' }, 'pharmacy', provider('Other'));
    await models.Membership.create({ pharmacyId: 'other-pharmacy', actorId: other._id.toString(), active: true });

    const pickup = await createPickupStore(db, models, accounts);
    const app = express();
    app.use('/auth', createAuthRouter(accounts)); app.use('/cart', createCartRouter(pickup));
    app.use('/pharmacies', createPharmacyDiscoveryRouter(pickup)); app.use('/pickup-orders', createPickupOrderRouter(pickup));
    app.use('/pharmacy-pickup', createPharmacyPickupRouter(pickup));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      const base = 'http://127.0.0.1:' + address.port;
      async function call(path: string, cookie = '', body?: object, status?: number) {
        const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Cookie: cookie, 'X-Sheba-Request': '1', 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
        const data = response.status === 204 ? null : await response.json();
        if (status !== undefined) assert.equal(response.status, status, `${path}: ${JSON.stringify(data)}`);
        return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '', data };
      }
      const ph = (await call('/auth/login/pharmacy', '', { email: 'ph@example.test', password: 'TestOnly12345!' }, 200)).cookie;
      const ph2 = (await call('/auth/login/pharmacy', '', { email: 'ph2@example.test', password: 'TestOnly12345!' }, 200)).cookie;
      const a = (await call('/auth/signup', '', { name: 'Test A', email: 'a@example.test', password: 'TestOnly12345!' }, 201)).cookie;
      const b = (await call('/auth/signup', '', { name: 'Test B', email: 'b@example.test', password: 'TestOnly12345!' }, 201)).cookie;
      const week = Array.from({ length: 7 }, (_, day) => ({ day, open: { start: '00:00', end: '24:00' }, pickup: [{ start: '00:00', end: '24:00' }] }));
      await call('/pharmacy-pickup/settings', ph, { revision: 0, area: 'Dhaka', address: 'Test address', leadTimeMinutes: 15, week }, 200);
      const slots: string[] = (await call('/pharmacies/' + demoActor.pharmacyId, '', undefined, 200)).data.pickupSlots;

      async function order(cookie: string, quantity: number) {
        await call('/cart/items', cookie, { pharmacyId: demoActor.pharmacyId, productId: demoProduct, quantity }, 200);
        const cart = (await call('/cart/pickup-time', cookie, { pickupAt: slots[0] }, 200)).data;
        return (await call('/cart/checkout', cookie, { checkoutId: randomUUID(), cartVersion: cart.version, confirmedPrices: { [demoProduct]: 135 } }, 201)).data.order;
      }
      const stock = async () => {
        const offer = await models.Offer.findOne({ pharmacyId: demoActor.pharmacyId, productId: demoProduct }).lean();
        return { onHand: offer!.onHand, reserved: offer!.reserved };
      };
      const step = (ref: string, name: string, body: object, cookie = ph, status = 200) => call(`/pharmacy-pickup/orders/${ref}/${name}`, cookie, body, status);

      const first = await order(a, 3);
      const second = await order(b, 2);
      const third = await order(a, 1);
      assert.deepEqual(await stock(), { onHand: 10, reserved: 6 });
      assert.equal(first.items[0].prescriptionRequired, true);
      assert.equal(first.revision, 0);
      assert.equal(first.paymentStatus, 'unpaid');

      // Another pharmacy and another patient can neither see nor change this order.
      assert.equal((await call('/pharmacy-pickup/orders?status=all&reference=' + first.reference, ph2, undefined, 200)).data.orders.length, 0);
      await step(first.reference, 'confirm', { revision: 0 }, ph2, 404);
      await call(`/pickup-orders/${first.reference}/cancel`, b, { revision: 0 }, 404);
      await call(`/pickup-orders/${first.reference}/cancel`, ph, { revision: 0 }, 403);

      // Confirm → prepare → ready, with revision checks.
      await step(first.reference, 'confirm', { revision: 5 }, ph, 409);
      assert.equal((await step(first.reference, 'confirm', { revision: 0 })).data.order.status, 'confirmed');
      await step(first.reference, 'confirm', { revision: 1 }, ph, 409);
      assert.equal((await step(first.reference, 'prepare', { revision: 1 })).data.order.status, 'preparing');
      const ready = (await step(first.reference, 'ready', { revision: 2 })).data.order;
      assert.equal(ready.status, 'ready');
      assert.equal(ready.revision, 3);
      await call(`/pickup-orders/${first.reference}/cancel`, a, { revision: 3 }, 409);

      // Handover: reference, prescription check and exact counter payment are required.
      const payment = { method: 'cash', amountPoisha: 405 };
      await call('/pharmacy-pickup/orders/handover', ph, { reference: first.reference, revision: 3, payment }, 422);
      await call('/pharmacy-pickup/orders/handover', ph, { reference: first.reference, revision: 3, prescriptionChecked: true, payment: { ...payment, amountPoisha: 400 } }, 422);
      await call('/pharmacy-pickup/orders/handover', ph, { reference: first.reference, revision: 3, prescriptionChecked: true }, 422);
      await call('/pharmacy-pickup/orders/handover', ph2, { reference: first.reference, revision: 3, prescriptionChecked: true, payment }, 404);
      await call('/pharmacy-pickup/orders/handover', ph, { reference: second.reference, revision: 0, prescriptionChecked: true, payment: { ...payment, amountPoisha: 270 } }, 409);
      const collected = (await call('/pharmacy-pickup/orders/handover', ph, { reference: first.reference, revision: 3, prescriptionChecked: true, payment: { ...payment, receiptNumber: 'R-1' } }, 200)).data.order;
      assert.equal(collected.status, 'collected');
      assert.equal(collected.paymentStatus, 'paid-at-counter');
      assert.ok(collected.collectedAt);
      assert.deepEqual(await stock(), { onHand: 7, reserved: 3 });
      await call('/pharmacy-pickup/orders/handover', ph, { reference: first.reference, revision: 3, prescriptionChecked: true, payment }, 409);
      const payments = await pickup.Payments.find({ orderReference: first.reference }).lean();
      assert.equal(payments.length, 1);
      assert.equal(payments[0].amountPoisha, 405);
      assert.equal(payments[0].recordedBy, operator._id.toString());
      assert.equal(await models.Movement.countDocuments({ 'action.type': 'pickup-handover', 'action.reference': first.reference }), 1);

      // Reject needs a reason and gives the stock back; the patient sees the reason.
      await step(second.reference, 'reject', { revision: 0, reason: 'x' }, ph, 400);
      await step(second.reference, 'reject', { revision: 0, reason: 'Out of stock after damage' });
      assert.deepEqual(await stock(), { onHand: 7, reserved: 1 });
      const rejected = (await call('/pickup-orders/' + second.reference, b, undefined, 200)).data.order;
      assert.equal(rejected.rejectionReason, 'Out of stock after damage');
      assert.equal(rejected.statusHistory.at(-1).reason, 'Out of stock after damage');
      assert.equal(rejected.statusHistory.at(-1).by, undefined);
      assert.equal(rejected.accountId, undefined);

      // A patient cancel racing a pharmacy confirm: exactly one wins on the same revision.
      const race = await Promise.all([
        call(`/pickup-orders/${third.reference}/cancel`, a, { revision: 0 }),
        call(`/pharmacy-pickup/orders/${third.reference}/confirm`, ph, { revision: 0 }),
      ]);
      assert.deepEqual(race.map(result => result.status).sort(), [200, 409]);
      if (race[1].status === 200) await call(`/pickup-orders/${third.reference}/cancel`, a, { revision: 1 }, 200);
      const cancelled = (await call('/pickup-orders/' + third.reference, a, undefined, 200)).data.order;
      assert.equal(cancelled.status, 'cancelled');
      assert.equal(cancelled.statusHistory.at(-1).actor, 'patient');
      assert.deepEqual(await stock(), { onHand: 7, reserved: 0 });
      await call(`/pickup-orders/${third.reference}/cancel`, a, { revision: cancelled.revision }, 409);

      // Not collected: only after the pickup time, then the stock is released.
      const fourth = await order(b, 2);
      await step(fourth.reference, 'confirm', { revision: 0 });
      await step(fourth.reference, 'not-collected', { revision: 1 }, ph, 422);
      await pickup.Orders.updateOne({ reference: fourth.reference }, { $set: { pickupAt: new Date(Date.now() - 31 * 60_000) } });
      await step(fourth.reference, 'not-collected', { revision: 1, reason: 'Called twice, no answer' });
      assert.deepEqual(await stock(), { onHand: 7, reserved: 0 });
      assert.equal(await models.Movement.countDocuments({ 'action.type': 'pickup-release' }), 3);

      // The board lists every order without internal identifiers; no order is open any more.
      const all = (await call('/pharmacy-pickup/orders?status=all', ph, undefined, 200)).data;
      assert.equal(all.orders.length, 4);
      assert.ok(all.orders.every((row: Record<string, unknown>) => !('accountId' in row) && !('checkoutId' in row) && !('checkoutFingerprint' in row)));
      assert.equal((await call('/pharmacy-pickup/orders', ph, undefined, 200)).data.orders.length, 0);
      await call('/pharmacy-pickup/orders?status=unknown', ph, undefined, 400);

      // Stock can be sold again once released: a walk-in sale of all 7 units works.
      await changeInventory(db, models, { ...demoActor, productId: demoProduct, commandId: randomUUID(),
        expectedRevision: (await models.Offer.findOne({ productId: demoProduct }).lean())!.revision, action: { type: 'walk-in-sale', units: 7 } });

      // F08 tracked stock: allocate two different lots, release quarantine without exposing it, and consume only the actual held lot.
      const key = { pharmacyId: demoActor.pharmacyId, productId: demoProduct };
      const actor = { ...key, actorId: operator._id.toString() };
      const batch = async (action: object) => changeBatch(db, models, actor, { productId: demoProduct, commandId: randomUUID(),
        expectedRevision: (await models.Offer.findOne(key).lean())!.revision, action });
      await batch({ type: 'batch-enable', reason: 'Start tracking' });
      await batch({ type: 'batch-register', batchNumber: 'LOT-A', expiryDate: '2099-01-01', quantity: 2, source: 'receipt', reason: 'Restock' });
      await batch({ type: 'batch-register', batchNumber: 'LOT-B', expiryDate: '2099-02-01', quantity: 5, source: 'receipt', reason: 'Restock' });
      const tracked = await order(a, 3);
      const held = await pickup.Orders.findOne({ reference: tracked.reference }).lean();
      assert.equal(held!.items[0].batchAllocations!.length, 2);
      assert.equal(tracked.items[0].batchAllocations, undefined);
      await step(tracked.reference, 'confirm', { revision: 0 });
      await step(tracked.reference, 'ready', { revision: 1 });
      const lotA = (await models.Batch.findOne({ ...key, batchNumber: 'LOT-A' }).lean())!;
      await batch({ type: 'batch-quarantine', batchId: lotA._id, expectedBatchRevision: lotA.revision, reason: 'Damaged lot' });
      await call('/pharmacy-pickup/orders/handover', ph, { reference: tracked.reference, revision: 2, prescriptionChecked: true, payment }, 409);
      assert.deepEqual(await stock(), { onHand: 7, reserved: 3 });
      await step(tracked.reference, 'reject', { revision: 2, reason: 'Batch quarantined' });
      assert.deepEqual(await stock(), { onHand: 7, reserved: 0 });
      assert.equal((await models.Batch.findById(lotA._id).lean())!.reserved, 0);
      const next = await order(b, 2);
      await step(next.reference, 'confirm', { revision: 0 });
      await step(next.reference, 'ready', { revision: 1 });
      const competing = await order(a, 1);
      const nextInput = { reference: next.reference, revision: 2, prescriptionChecked: true, payment: { method: 'cash', amountPoisha: 270 } };
      const attempts = await Promise.all([call('/pharmacy-pickup/orders/handover', ph, nextInput), call('/pharmacy-pickup/orders/handover', ph, nextInput)]);
      assert.deepEqual(attempts.map(x => x.status).sort(), [200, 409]);
      assert.deepEqual(await stock(), { onHand: 5, reserved: 1 });
      const lotB = (await models.Batch.findOne({ ...key, batchNumber: 'LOT-B' }).lean())!;
      assert.deepEqual({ quantity: lotB.quantity, reserved: lotB.reserved }, { quantity: 3, reserved: 1 });
      const movement = await models.Movement.findOne({ 'action.reference': next.reference, 'action.type': 'pickup-handover' }).lean();
      assert.equal(movement!.batchChanges![0].after.reserved, 1);
      // Tampered/missing audit proof must not free another order's hold.
      await models.Movement.deleteOne({ 'action.reference': competing.reference, 'action.type': 'pickup-reservation' });
      await call('/pickup-orders/' + competing.reference + '/cancel', a, { revision: 0 }, 409);
      assert.deepEqual(await stock(), { onHand: 5, reserved: 1 });
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  } finally { try { await db.dropDatabase(); } finally { await db.close(); } }
});

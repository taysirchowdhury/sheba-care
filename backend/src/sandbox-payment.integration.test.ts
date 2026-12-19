import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore, createAuthRouter } from './auth.ts';
import { connectDatabase } from './database.ts';
import { seedDemo, demoActor, demoProduct } from './fixtures.ts';
import { changeInventory } from './inventory.ts';
import { ensureInventoryCollections, inventoryModels } from './models.ts';
import { createCartRouter, createPharmacyDiscoveryRouter, createPharmacyPickupRouter, createPickupOrderRouter, createPickupStore } from './pickup.ts';
import { SandboxGatewayError, type InitiateRequest, type RawVerification, type SandboxGateway } from './shurjopay-sandbox.ts';

// F09: sandbox test payments end to end against a real replica set, with a fake shurjoPay gateway.

test('sandbox test payments are verified on the server, are idempotent, and replace the counter payment at handover', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) throw new Error('Use an isolated loopback replica set.');
  const db = await connectDatabase(uri, 'sheba_care_sandbox_it_' + randomUUID().slice(0, 8));
  try {
    const models = inventoryModels(db);
    const accounts = await createAccountStore(db);
    await ensureInventoryCollections(models);
    await seedDemo(models);
    await changeInventory(db, models, { ...demoActor, productId: demoProduct, commandId: randomUUID(), expectedRevision: 0,
      action: { type: 'publish', openingUnits: 10, pricePoisha: 135 } });
    const operator = await accounts.addAccount({ name: 'Test pharmacy', email: 'ph@example.test', password: 'TestOnly12345!' }, 'pharmacy',
      { organization: 'Test Pharmacy', registration: 'TEST123', status: 'approved', location: 'Test area', reviews: [] });
    await models.Membership.create({ pharmacyId: demoActor.pharmacyId, actorId: operator._id.toString(), active: true });

    // Fake shurjoPay: remembers what it was asked and answers verification from a table.
    const started: InitiateRequest[] = [];
    const verifications = new Map<string, RawVerification>();
    let verifyCalls = 0;
    let down = false;
    const gateway: SandboxGateway = {
      async initiate(request) {
        if (down) throw new SandboxGatewayError(503, 'The shurjoPay Sandbox is not responding. Try the test payment again shortly.');
        started.push(request);
        const spOrderId = 'sp' + started.length;
        return { spOrderId, checkoutUrl: `https://sandbox.securepay.shurjopayment.com/spaycheckout/?token=t&order_id=${spOrderId}` };
      },
      async verify(id) { verifyCalls++; return verifications.get(id) ?? null; },
    };

    const pickup = await createPickupStore(db, models, accounts);
    const app = express();
    app.use('/auth', createAuthRouter(accounts)); app.use('/cart', createCartRouter(pickup));
    app.use('/pharmacies', createPharmacyDiscoveryRouter(pickup)); app.use('/pickup-orders', createPickupOrderRouter(pickup, gateway));
    app.use('/pharmacy-pickup', createPharmacyPickupRouter(pickup));
    app.use('/off/pickup-orders', createPickupOrderRouter(pickup));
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
      const a = (await call('/auth/signup', '', { name: 'Test A', email: 'a@example.test', password: 'TestOnly12345!' }, 201)).cookie;
      const b = (await call('/auth/signup', '', { name: 'Test B', email: 'b@example.test', password: 'TestOnly12345!' }, 201)).cookie;
      const week = Array.from({ length: 7 }, (_, day) => ({ day, open: { start: '00:00', end: '24:00' }, pickup: [{ start: '00:00', end: '24:00' }] }));
      await call('/pharmacy-pickup/settings', ph, { revision: 0, area: 'Mohakhali', address: 'Test address', leadTimeMinutes: 15, week }, 200);
      const slots: string[] = (await call('/pharmacies/' + demoActor.pharmacyId, '', undefined, 200)).data.pickupSlots;
      async function order(cookie: string, quantity: number) {
        await call('/cart/items', cookie, { pharmacyId: demoActor.pharmacyId, productId: demoProduct, quantity }, 200);
        const cart = (await call('/cart/pickup-time', cookie, { pickupAt: slots[0] }, 200)).data;
        return (await call('/cart/checkout', cookie, { checkoutId: randomUUID(), cartVersion: cart.version, confirmedPrices: { [demoProduct]: 135 } }, 201)).data.order;
      }
      const first = await order(a, 3);
      const pay = (ref: string, cookie: string, phone = '01712345678', status?: number) => call(`/pickup-orders/${ref}/sandbox-payments`, cookie, { phone }, status);
      const verify = (orderId: string, cookie: string, status = 200) => call('/pickup-orders/sandbox-payments/verify', cookie, { orderId }, status);

      // Off unless configured; phone and ownership are checked first.
      await call(`/off/pickup-orders/${first.reference}/sandbox-payments`, a, { phone: '01712345678' }, 503);
      await pay(first.reference, a, '12345', 400);
      await pay(first.reference, b, '01712345678', 404);

      const starts = await Promise.all([pay(first.reference, a, '+880 1712-345678'), pay(first.reference, a, '+880 1712-345678')]);
      assert.equal(starts.filter(r => r.status === 201).length, 1);
      assert.ok(starts.every(r => [200, 201, 409].includes(r.status)));
      const startedA = starts.find(r => r.status === 201)!.data;
      assert.equal(startedA.environment, 'sandbox');
      assert.match(startedA.checkoutUrl, /^https:\/\/sandbox\.securepay\.shurjopayment\.com\//);
      const sent = started[0];
      const reused = (await pay(first.reference, a, '01712345678', 200)).data;
      assert.equal(reused.checkoutUrl, startedA.checkoutUrl);
      assert.equal(started.length, 1);
      assert.equal((await call('/pickup-orders/' + first.reference + '/sandbox-payments', a, undefined, 200)).data.attempt.orderId, 'sp1');
      assert.equal(sent.amountPoisha, 405);
      assert.equal(sent.customer.phone, '01712345678');
      assert.match(sent.customer.email, /^sandbox\+.*@example\.test$/);
      assert.equal(sent.customer.address, 'Sandbox test address');
      assert.equal(sent.customer.city, 'Dhaka');
      assert.match(sent.customerOrderId, new RegExp('^' + first.reference.replace('-', '') + '[0-9A-F]{8}$'));
      assert.equal(sent.returnUrl, 'http://127.0.0.1:5173/orders/payment-return');
      const attempt = await pickup.SandboxAttempts.findOne({ spOrderId: 'sp1' }).lean();
      assert.equal(attempt?.status, 'initiated');
      assert.equal(attempt?.environment, 'sandbox');
      assert.ok(!JSON.stringify(attempt).includes('1712345678'), 'the phone number is not stored');

      // Verification belongs to the patient, and only an exact, matching 1000 counts.
      await verify('sp1', b, 404);
      await verify('sp404', a, 404);
      await verify('bad id!', a, 400);
      const record = { sp_code: '1000', order_id: 'sp1', customer_order_id: sent.customerOrderId, amount: '4.0500', currency: 'BDT', bank_trx_id: 'BTX1' };
      verifications.set('sp1', { ...record, amount: '4.0000' });
      assert.equal((await verify('sp1', a)).data.result, 'unverified');
      assert.equal((await call('/pickup-orders/' + first.reference, a, undefined, 200)).data.order.paymentStatus, 'unpaid');
      verifications.set('sp1', record);
      const results = await Promise.all([verify('sp1', a), verify('sp1', a)]);
      assert.ok(results.every(r => r.data.result === 'paid' && r.data.appliedToOrder));
      const paid = results[0].data;
      assert.equal(paid.result, 'paid');
      assert.equal(paid.reference, first.reference);
      assert.match(paid.message, /No real money/);
      const paidOrder = (await call('/pickup-orders/' + first.reference, a, undefined, 200)).data.order;
      assert.equal(paidOrder.paymentStatus, 'sandbox-test-paid');
      assert.equal(paidOrder.revision, 1);
      assert.ok(paidOrder.sandboxPaidAt);
      const callsBefore = verifyCalls;
      assert.equal((await verify('sp1', a)).data.result, 'paid');
      assert.equal(verifyCalls, callsBefore, 'a settled attempt is not re-checked');
      assert.equal((await pickup.SandboxAttempts.findOne({ spOrderId: 'sp1' }).lean())?.bankTrxId, 'BTX1');
      await pay(first.reference, a, '01712345678', 409);

      // Declined is final for that attempt; a new attempt can start.
      const second = await order(b, 2);
      await pay(second.reference, b, '01812345678', 201);
      verifications.set('sp2', { sp_code: '1001', order_id: 'sp2', customer_order_id: started[1].customerOrderId, amount: '2.70', currency: 'BDT' });
      assert.equal((await verify('sp2', b)).data.result, 'failed');
      assert.equal((await verify('sp2', b)).data.result, 'failed');
      assert.equal((await call('/pickup-orders/' + second.reference, b, undefined, 200)).data.order.paymentStatus, 'unpaid');
      down = true;
      await pay(second.reference, b, '01812345678', 503);
      assert.equal(await pickup.SandboxAttempts.countDocuments({ orderReference: second.reference, status: 'error' }), 1);
      down = false;

      // Handover of a sandbox-paid order takes no counter payment and keeps the test label.
      await call(`/pharmacy-pickup/orders/${first.reference}/confirm`, ph, { revision: 1 }, 200);
      await call(`/pharmacy-pickup/orders/${first.reference}/ready`, ph, { revision: 2 }, 200);
      const board = (await call('/pharmacy-pickup/orders?status=ready', ph, undefined, 200)).data.orders;
      assert.equal(board[0].paymentStatus, 'sandbox-test-paid');
      await call('/pharmacy-pickup/orders/handover', ph, { reference: first.reference, revision: 3, payment: { method: 'cash', amountPoisha: 405 } }, 422);
      const collected = (await call('/pharmacy-pickup/orders/handover', ph, { reference: first.reference, revision: 3 }, 200)).data.order;
      assert.equal(collected.status, 'collected');
      assert.equal(collected.paymentStatus, 'sandbox-test-paid');
      assert.equal(await pickup.Payments.countDocuments({ orderReference: first.reference }), 0);
      const offer = await models.Offer.findOne({ productId: demoProduct }).lean();
      assert.deepEqual({ onHand: offer?.onHand, reserved: offer?.reserved }, { onHand: 7, reserved: 2 });

      // An unpaid order still needs its counter payment.
      await call(`/pharmacy-pickup/orders/${second.reference}/confirm`, ph, { revision: 0 }, 200);
      await call(`/pharmacy-pickup/orders/${second.reference}/ready`, ph, { revision: 1 }, 200);
      await call('/pharmacy-pickup/orders/handover', ph, { reference: second.reference, revision: 2 }, 422);
      // A sandbox payment returned after counter collection is historical only; repeated verification never marks the order paid in both ways.
      await pay(second.reference, b, '01812345678', 201);
      const late = started.at(-1)!;
      await call('/pharmacy-pickup/orders/handover', ph, { reference: second.reference, revision: 2, payment: { method: 'cash', amountPoisha: 270 } }, 200);
      verifications.set('sp3', { sp_code: '1000', order_id: 'sp3', customer_order_id: late.customerOrderId, amount: '2.70', currency: 'BDT', bank_trx_id: 'BTX3' });
      for (let i = 0; i < 2; i++) {
        const result = (await verify('sp3', b)).data;
        assert.equal(result.result, 'paid');
        assert.equal(result.appliedToOrder, false);
      }
      assert.equal((await call('/pickup-orders/' + second.reference, b, undefined, 200)).data.order.paymentStatus, 'paid-at-counter');
      assert.equal(await pickup.Payments.countDocuments({ orderReference: second.reference }), 1);
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  } finally { try { await db.dropDatabase(); } finally { await db.close(); } }
});

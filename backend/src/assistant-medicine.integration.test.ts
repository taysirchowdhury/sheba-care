import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore, createAuthRouter } from './auth.ts';
import { createAssistantRouter } from './assistant.ts';
import { connectDatabase } from './database.ts';
import { inventoryModels, ensureInventoryCollections } from './models.ts';
import { listComparablePublicOffers, listPublicOffers } from './inventory.ts';
import type { ReplyContext } from './assistant-gemini.ts';

test('assistant grounds inventory replies and booking guidance in platform facts', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) {
    throw new Error('SHEBA_TEST_URI must point to an isolated loopback replica set.');
  }
  const db = await connectDatabase(uri, 'sheba_care_ai_it_' + randomUUID().slice(0, 8));
  try {
    const models = inventoryModels(db);
    const store = await createAccountStore(db);
    await ensureInventoryCollections(models);
    await models.Pharmacy.insertMany([
      { _id: 'a', name: 'Pharmacy A', verified: true, active: true },
      { _id: 'b', name: 'Pharmacy B', verified: true, active: true },
      { _id: 'c', name: 'Private pharmacy', verified: false, active: true },
      { _id: 'd', name: 'Inactive pharmacy', verified: true, active: false },
    ]);
    const identity = { brand: 'Demo Medicine', generic: 'Test generic', strength: '50 mg', form: 'Tablet', packageLabel: '10 tablets', sellingUnit: 'tablet', active: true };
    await models.Product.insertMany([
      { ...identity, _id: 'p-a', ownerPharmacyId: 'a' },
      { ...identity, _id: 'p-b', ownerPharmacyId: 'b' },
      { ...identity, _id: 'p-other', strength: '100 mg' },
      { ...identity, _id: 'p-unit', sellingUnit: 'strip' },
      { ...identity, _id: 'p-private', brand: 'Unlisted medicine' },
      { ...identity, _id: 'p-removed', brand: 'Removed medicine' },
      { ...identity, _id: 'p-inactive', brand: 'Inactive medicine', active: false },
      { ...identity, _id: 'p-public' },
    ]);
    const offer = (pharmacyId: string, productId: string, pricePoisha: number, onHand: number, reserved = 0, listed = true, removed = false) =>
      ({ pharmacyId, productId, pricePoisha, onHand, reserved, listed, removed, revision: 1, updatedAt: new Date() });
    await models.Offer.insertMany([
      offer('a', 'p-a', 135, 15, 3), offer('b', 'p-b', 120, 0),
      offer('a', 'p-other', 200, 4), offer('b', 'p-unit', 1000, 7),
      offer('a', 'p-private', 1, 10, 0, false),
      offer('a', 'p-removed', 1, 10, 0, true, true),
      offer('a', 'p-inactive', 1, 10), offer('c', 'p-public', 1, 10), offer('d', 'p-public', 1, 10),
      // An offer belonging to someone else's pharmacy-owned catalog is not public.
      offer('b', 'p-a', 1, 10),
    ]);
    const all = await listPublicOffers(models);
    assert.equal(all.length, 4);
    const compare = await listComparablePublicOffers(models, [], 4);
    assert.deepEqual(compare.offers.map(o => [o.pharmacyName, o.pricePoisha, o.available]), [['Pharmacy B', 120, 0], ['Pharmacy A', 135, 12]]);
    assert.ok(compare.offers.every(o => !Object.hasOwn(o, 'pharmacyId')));
    assert.equal((await listComparablePublicOffers(models, ['100 mg'], 4)).offers.length, 0);
    assert.equal((await listPublicOffers(models, { patterns: [], inStockOnly: true, limit: 8 })).length, 3);
    const captured: ReplyContext[] = [];
    const app = express();
    app.use('/auth', createAuthRouter(store));
    app.use('/assistant', await createAssistantRouter(db, store, models,
      async question => question.includes('a consultation') ? { topic: 'booking', search: '' } :
        question.includes('100 mg') ? { topic: 'medicine', search: 'Demo Medicine 100 mg', medicineMode: 'compare' } :
        question.startsWith('How') ? { topic: 'medicine', search: '', medicineMode: 'guide' } : { topic: 'medicine', search: 'medicine', medicineMode: 'guide' },
      async context => {
        captured.push(context);
        return { text: 'Test provider response', followUps: [] };
      }));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const base = 'http://127.0.0.1:' + address.port;
      let cookie = '';
      const post = async (path: string, body: object) => {
        const response = await fetch(base + path, {
          method: 'POST', headers: { 'X-Sheba-Request': '1', 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify(body),
        });
        cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
        assert.equal(response.status, 201, path);
        return await response.json();
      };
      await post('/auth/signup', { name: 'Test patient', email: 'assistant-test@example.test', password: 'DemoOnly1234!' });
      const conversation = await post('/assistant/conversations', {});
      const ask = async (message: string) => {
        const response = await post('/assistant/conversations/' + conversation.conversation._id + '/messages', { message, requestId: randomUUID() });
        return response.exchange.answer;
      };
      const available = await ask('Which medicines are available now?');
      assert.equal(available.records.length, 3);
      assert.ok(available.records.every((o: { available: number }) => o.available > 0));
      assert.equal(captured.at(-1)?.decision.medicineMode, 'available');
      assert.ok(captured.at(-1)?.publicListings?.every(o => Number(o.availableUnits) > 0));
      assert.ok(captured.at(-1)?.publicFacts.every(fact => !fact.includes('Use Medicines in the navigation')));
      const listed = await ask('Which medicines are listed?');
      assert.equal(listed.records.length, 4);
      const comparisons = await ask('Compare medicine price');
      assert.deepEqual(comparisons.records.map((o: { pricePoisha: number }) => o.pricePoisha), [120, 135]);
      assert.equal(comparisons.records[0].lowestComparable, 1);
      assert.equal(comparisons.records[0].available, 0);
      assert.deepEqual(captured.at(-1)?.publicListings?.map(o => o.unitPriceBDT), [1.2, 1.35]);
      assert.ok(captured.at(-1)?.publicListings?.every(o => !Object.hasOwn(o, '_id') && !Object.hasOwn(o, 'pharmacyId')));
      const single = await ask('Compare Demo Medicine 100 mg price');
      assert.equal(single.records.length, 1);
      assert.equal(single.records[0].pricePoisha, 200);
      assert.ok(captured.at(-1)?.publicFacts.some(fact => fact.includes('No exact matching product')));
      const guide = await ask('How do I search for medicine?');
      assert.deepEqual(guide.records, []);
      assert.ok(captured.at(-1)?.publicFacts.some(fact => fact.includes('Use Medicines in the navigation')));

      const booking = await ask('How do I book a consultation?');
      assert.deepEqual(booking.actions, ['doctors']);
      assert.deepEqual(booking.records, []);
      const bookingFacts = captured.at(-1)?.publicFacts.join(' ') ?? '';
      assert.match(bookingFacts, /View availability to browse published consultation hours by date/);
      assert.match(bookingFacts, /select a free slot and confirm the appointment/);
      assert.match(bookingFacts, /My appointments/);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    try { await db.dropDatabase(); } finally { await db.close(); }
  }
});

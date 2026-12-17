import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore } from './auth.ts';
import { createCareDirectoryRouter } from './care-directory.ts';
import { connectDatabase } from './database.ts';
import { ensureInventoryCollections, inventoryModels } from './models.ts';

test('care directory returns only approved public listings and supports literal search and pagination', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) {
    throw new Error('SHEBA_TEST_URI must point to an isolated loopback replica set.');
  }
  const db = await connectDatabase(uri, `sheba_care_directory_it_${randomUUID().slice(0, 8)}`);
  try {
    const models = inventoryModels(db);
    const store = await createAccountStore(db);
    await ensureInventoryCollections(models);
    const makeProvider = (i: number, role: 'doctor' | 'pharmacy', status: 'pending' | 'approved' | 'suspended') => ({
      name: `Provider ${i}`, email: `directory-${i}@example.test`, passwordHash: 'unused-test-hash', role,
      ...(role === 'doctor' && { doctorPractice: {
        clinic: `Practice ${String(i).padStart(3, '0')}`, specialty: 'Dermatology', area: 'Dhaka (Central)',
        address: 'Practice address, Dhaka (Central)', feePoisha: 0, active: true, revision: 1,
        location: { type: 'Point', coordinates: [90.39, 23.75] }, confirmedAddress: 'Test address',
        matchKind: 'building', updatedAt: new Date(),
      } }),
      provider: { organization: `Practice ${String(i).padStart(3, '0')}`, location: 'Dhaka (Central)', registration: `TEST-${i}`, status, reviews: [] },
    });
    await store.accounts.insertMany(Array.from({ length: 25 }, (_, i) => makeProvider(i, 'doctor', 'approved')));
    await store.accounts.insertMany([makeProvider(25, 'doctor', 'pending'), makeProvider(26, 'doctor', 'suspended')]);
    const pharmacies = await store.accounts.insertMany([
      makeProvider(30, 'pharmacy', 'approved'), makeProvider(31, 'pharmacy', 'approved'), makeProvider(32, 'pharmacy', 'approved'),
    ]);
    await models.Pharmacy.insertMany(pharmacies.map((item, i) => ({
      _id: item._id.toString(), name: item.provider!.organization, active: i !== 1, verified: i !== 2,
    })));
    const app = express();
    app.use('/directory', createCareDirectoryRouter(store, models));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const get = async (params: Record<string, string>) => {
        const response = await fetch(`http://127.0.0.1:${address.port}/directory?${new URLSearchParams(params)}`);
        return { status: response.status, body: await response.json() };
      };
      const first = await get({ role: 'doctor' });
      assert.equal(first.status, 200);
      assert.equal(first.body.listings.length, 24);
      assert.equal(first.body.hasMore, true);
      assert.deepEqual(Object.keys(first.body.listings[0]).sort(), ['id', 'location', 'name', 'organization']);
      const next = await get({ role: 'doctor', page: '2' });
      assert.equal(next.body.listings.length, 1);
      assert.equal(next.body.hasMore, false);
      assert.equal(next.body.listings[0].name, 'Provider 24');
      assert.equal((await get({ role: 'doctor', search: '25' })).body.listings.length, 0);
      assert.equal((await get({ role: 'doctor', search: '(Central)' })).body.listings.length, 24);
      assert.equal((await get({ role: 'doctor', search: '.*' })).body.listings.length, 0);
      const stores = await get({ role: 'pharmacy' });
      assert.equal(stores.body.listings.length, 1);
      assert.equal(stores.body.listings[0].name, 'Practice 030');
      assert.equal((await get({ role: 'admin' })).status, 400);
      assert.equal((await get({ role: 'doctor', page: '0' })).status, 400);
      assert.equal((await get({ role: 'doctor', search: 's'.repeat(101) })).status, 400);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    try { await db.dropDatabase(); } finally { await db.close(); }
  }
});

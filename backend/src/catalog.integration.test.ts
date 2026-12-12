import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore, createAuthRouter } from './auth.ts';
import { createCatalogStore, createCatalogRouter, createCatalogAdminRouter } from './catalog.ts';
import { connectDatabase } from './database.ts';
import { seedDemo, demoActor, demoProduct } from './fixtures.ts';
import { changeInventory, listPublicOffers } from './inventory.ts';
import { ensureInventoryCollections, inventoryModels } from './models.ts';

test('integrated catalog search, personal favorites, admin edits and F01 public visibility', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) throw new Error('Use an isolated loopback replica set.');
  const db = await connectDatabase(uri, 'sheba_care_catalog_it_' + randomUUID().slice(0, 8));
  try {
    const models = inventoryModels(db);
    const store = await createAccountStore(db);
    await ensureInventoryCollections(models);
    await seedDemo(models);
    const catalog = await createCatalogStore(db, models);
    await changeInventory(db, models, { ...demoActor, productId: demoProduct, commandId: randomUUID(), expectedRevision: 0,
      action: { type: 'publish', openingUnits: 12, pricePoisha: 135 } });
    await store.addAccount({ name: 'Test administrator', email: 'admin@example.test', password: 'DemoOnly1234!' }, 'admin');
    const app = express();
    app.use('/auth', createAuthRouter(store));
    app.use('/catalog', createCatalogRouter(store, models, catalog));
    app.use('/catalog-admin', createCatalogAdminRouter(db, store, models, catalog));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const base = 'http://127.0.0.1:' + address.port;
      const call = async (path: string, cookie = '', body?: object, expected = 200) => {
        const response = await fetch(base + path, { method: body ? 'POST' : 'GET',
          headers: { 'X-Sheba-Request': '1', 'Content-Type': 'application/json', Cookie: cookie },
          ...(body && { body: JSON.stringify(body) }) });
        assert.equal(response.status, expected, path);
        return { cookie: response.headers.get('set-cookie')?.split(';')[0], data: response.status === 204 ? null : await response.json() };
      };
      const admin = (await call('/auth/login/admin', '', { email: 'admin@example.test', password: 'DemoOnly1234!' })).cookie!;
      const patient = (await call('/auth/signup', '', { name: 'Patient A', email: 'a@example.test', password: 'DemoOnly1234!' }, 201)).cookie!;
      const other = (await call('/auth/signup', '', { name: 'Patient B', email: 'b@example.test', password: 'DemoOnly1234!' }, 201)).cookie!;
      const details = { brand: 'Napa', generic: 'Paracetamol', strength: '650 mg', form: 'Tablet', packageLabel: '10 tablets per strip', sellingUnit: 'tablet' };
      const id = (await call('/catalog-admin/products', admin, { medicine: details }, 201)).data.id;
      await call('/catalog-admin/products', patient, { medicine: details }, 403);
      await call('/catalog-admin/products', admin, { medicine: details }, 409);
      const found = (await call('/catalog/products?q=Napa&strength=500%20mg')).data.products;
      assert.deepEqual(found.map((p: any) => p._id), [demoProduct]);
      const variants = (await call('/catalog/products?q=Napa')).data.products;
      assert.equal(variants.length, 2);
      assert.equal((await call('/catalog/products/' + id)).data.product.strength, '650 mg');
      await call('/catalog/favorites', patient, { productId: demoProduct }, 204);
      await call('/catalog/favorites', patient, { productId: demoProduct }, 204);
      assert.equal((await call('/catalog/favorites', patient)).data.favorites.length, 1);
      assert.equal((await call('/catalog/favorites', other)).data.favorites.length, 0);
      await call('/catalog/favorites', '', undefined, 401);
      await call('/catalog-admin/products/' + id, admin, { revision: 1, medicine: { ...details, strength: '625 mg' }, reason: 'Correct test label' }, 204);
      await call('/catalog-admin/products/' + id, admin, { revision: 1, medicine: details, reason: 'Stale revision' }, 409);
      assert.equal((await call('/catalog/products/' + id)).data.product.strength, '625 mg');
      await call('/catalog-admin/products/' + demoProduct, admin, { revision: 0, medicine: { ...details, strength: '500 mg', sellingUnit: 'strip' }, reason: 'Change unit' }, 409);
      await models.Offer.updateOne({ productId: demoProduct }, { $set: { reserved: 2 } });
      await call('/catalog-admin/products/' + demoProduct + '/status', admin, { revision: 0, active: false, reason: 'Archive reserved product' }, 409);
      await models.Offer.updateOne({ productId: demoProduct }, { $set: { reserved: 0 } });
      await call('/catalog-admin/products/' + demoProduct + '/status', admin, { revision: 0, active: false, reason: 'Archive test product' }, 204);
      await call('/catalog/products/' + demoProduct, '', undefined, 404);
      assert.equal((await listPublicOffers(models)).length, 0);
      assert.equal((await call('/catalog/favorites', patient)).data.favorites[0].active, false);
      await call('/catalog-admin/products/' + demoProduct + '/status', admin, { revision: 1, active: true, reason: 'Restore test product' }, 204);
      assert.equal((await listPublicOffers(models))[0].available, 12);
      assert.equal((await listPublicOffers(models))[0].pricePoisha, 135);
      assert.equal((await call('/catalog-admin/products/' + demoProduct + '/history', admin)).data.changes.length, 2);
      await call('/catalog/favorites/' + demoProduct + '/remove', patient, {}, 204);
      assert.equal((await call('/catalog/favorites', patient)).data.favorites.length, 0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    try { await db.dropDatabase(); } finally { await db.close(); }
  }
});

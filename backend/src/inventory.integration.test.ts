import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { connectDatabase } from './database.ts';
import { demoActor, demoProduct, seedDemo } from './fixtures.ts';
import { changeInventory, listPublicOffers } from './inventory.ts';
import { ensureInventoryCollections, inventoryModels } from './models.ts';

test('inventory and ledger commit together with replay, permission and concurrency checks', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) {
    throw new Error('SHEBA_TEST_URI must point to an isolated loopback replica set.');
  }
  const db = await connectDatabase(uri, `sheba_care_it_${randomUUID().slice(0, 8)}`);
  try {
    const models = inventoryModels(db);
    await ensureInventoryCollections(models);
    await seedDemo(models);
    const command = {
      ...demoActor, productId: demoProduct, commandId: randomUUID(), expectedRevision: 0,
      action: { type: 'publish', openingUnits: 10, pricePoisha: 120 },
    };
    await assert.rejects(changeInventory(db, models, { ...command, actorId: 'someone-else' }), { code: 'forbidden' });
    await changeInventory(db, models, command);
    const receipt = { ...command, commandId: randomUUID(), expectedRevision: 1, action: { type: 'receipt', units: 30 } };
    assert.equal((await changeInventory(db, models, receipt)).balance.onHand, 40);
    assert.equal((await changeInventory(db, models, receipt)).replayed, true);
    assert.equal(await models.Movement.countDocuments(), 2);

    const sale = { ...command, expectedRevision: 2, action: { type: 'walk-in-sale', units: 40 } };
    const outcomes = await Promise.allSettled([
      changeInventory(db, models, { ...sale, commandId: randomUUID() }),
      changeInventory(db, models, { ...sale, commandId: randomUUID() }),
    ]);
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
    const rejected = outcomes.find(result => result.status === 'rejected');
    assert.ok(rejected && rejected.reason.code === 'conflict');
    assert.equal(await models.Movement.countDocuments(), 3);
    assert.equal((await listPublicOffers(models))[0]?.available, 0);

    await changeInventory(db, models, {
      ...command, commandId: randomUUID(), expectedRevision: 3,
      action: { type: 'price', pricePoisha: 130 },
    });
    assert.equal((await listPublicOffers(models))[0]?.pricePoisha, 130);

    await changeInventory(db, models, {
      ...command, commandId: randomUUID(), expectedRevision: 4,
      action: { type: 'listing', listed: false },
    });
    assert.deepEqual(await listPublicOffers(models), []);

    // Force the audit write to fail and verify the stock update rolls back with it.
    await db.db!.command({
      collMod: models.Movement.collection.name,
      validator: { action: { $exists: false } },
    });
    await assert.rejects(changeInventory(db, models, {
      ...command, commandId: randomUUID(), expectedRevision: 5,
      action: { type: 'receipt', units: 30 },
    }));
    assert.equal((await models.Offer.findOne().lean())?.onHand, 0);
    assert.equal(await models.Movement.countDocuments(), 5);
  } finally {
    try { await db.dropDatabase(); } finally { await db.close(); }
  }
});

import { connectDatabase } from './database.ts';
import { demoActor, demoProduct, seedDemo } from './fixtures.ts';
import { changeInventory } from './inventory.ts';
import { ensureInventoryCollections, inventoryModels } from './models.ts';
import { InventoryError } from './stock.ts';

async function run() {
  const task = process.argv[2];
  if (task !== 'check' && task !== 'demo') throw new Error('Expected check or demo.');
  const db = await connectDatabase();
  try {
    await db.db!.command({ ping: 1 });
    console.log(`MongoDB responded. Configured database: ${db.name}`);
    if (task === 'check') return;

    if (db.name !== 'sheba_care_test_taysir') {
      throw new Error('Use the isolated sheba_care_test_taysir database for this demo.');
    }
    const models = inventoryModels(db);
    await ensureInventoryCollections(models);
    await seedDemo(models);
    const common = { ...demoActor, productId: demoProduct };
    await changeInventory(db, models, {
      ...common, commandId: '5bca5cf5-b3cc-4ead-8191-98638681783c', expectedRevision: 0,
      action: { type: 'publish', openingUnits: 10, pricePoisha: 120 },
    });
    const receipt = await changeInventory(db, models, {
      ...common, commandId: 'aa725dc6-0ea7-473f-a48e-2febe445c0d4', expectedRevision: 1,
      action: { type: 'receipt', units: 30 },
    });
    const ledger = await models.Movement.find({ pharmacyId: common.pharmacyId, productId: common.productId })
      .sort({ occurredAt: 1, _id: 1 }).select('action occurredAt actorId after.onHand -_id').lean();
    console.table(ledger.map(row => ({
      action: row.action.type, operator: row.actorId, onHand: row.after.onHand, time: row.occurredAt.toISOString(),
    })));
    console.log(receipt.replayed ? 'Existing receipt confirmed. No duplicate units added.' : 'Stock receipt and history saved.');
  } finally {
    await db.close();
  }
}

run().catch((error: unknown) => {
  // MongoDB errors can carry connection details. Give only the error class for driver failures.
  if (error instanceof InventoryError ||
      (error instanceof Error && /^(Set |Use the isolated )/.test(error.message))) {
    console.error(error.message);
  } else {
    console.error(`Database task failed (${error instanceof Error ? error.name : 'unknown error'}).`);
  }
  process.exitCode = 1;
});

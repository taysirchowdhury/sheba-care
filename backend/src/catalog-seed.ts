import { randomUUID } from 'node:crypto';
import { connectDatabase } from './database.ts';
import { inventoryModels, ensureInventoryCollections } from './models.ts';
import { createCatalogStore } from './catalog.ts';
import { identityKey } from './catalog-rules.ts';

// F02 demo data: run `npm run catalog:seed` to add sample catalog medicines to your development database.
// The set deliberately includes look-alike products (same brand, different strength, form or pack) to demonstrate
// that the catalog keeps them distinct. Running it twice adds nothing new.
const samples = [
  ['Napa', 'Paracetamol', '500 mg', 'Tablet', '10 tablets per strip', 'tablet'],
  ['Napa', 'Paracetamol', '500 mg', 'Tablet', '200 tablets per box', 'tablet'],
  ['Napa Extend', 'Paracetamol', '665 mg', 'Extended-release tablet', '10 tablets per strip', 'tablet'],
  ['Napa', 'Paracetamol', '120 mg/5 ml', 'Syrup', '60 ml bottle', 'bottle'],
  ['Ace', 'Paracetamol', '500 mg', 'Tablet', '10 tablets per strip', 'tablet'],
  ['Seclo', 'Omeprazole', '20 mg', 'Capsule', '14 capsules per strip', 'capsule'],
  ['Seclo', 'Omeprazole', '40 mg', 'Capsule', '10 capsules per strip', 'capsule'],
  ['Fexo', 'Fexofenadine Hydrochloride', '120 mg', 'Tablet', '10 tablets per strip', 'tablet'],
  ['Monas', 'Montelukast', '10 mg', 'Tablet', '14 tablets per strip', 'tablet'],
  ['Amdocal', 'Amlodipine', '5 mg', 'Tablet', '10 tablets per strip', 'tablet'],
  ['Moxacil', 'Amoxicillin', '500 mg', 'Capsule', '12 capsules per strip', 'capsule'],
  ['Moxacil', 'Amoxicillin', '125 mg/5 ml', 'Powder for suspension', '100 ml bottle', 'bottle'],
] as const;

const db = await connectDatabase();
try {
  const models = inventoryModels(db);
  await ensureInventoryCollections(models);
  await createCatalogStore(db, models);
  let added = 0;
  for (const [brand, generic, strength, form, packageLabel, sellingUnit] of samples) {
    const medicine = { brand, generic, strength, form, packageLabel, sellingUnit };
    const key = identityKey(medicine);
    const result = await models.Product.updateOne({ identityKey: key }, {
      $setOnInsert: { _id: `med-${randomUUID()}`, ...medicine, active: true, identityKey: key, revision: 1 },
    }, { upsert: true });
    added += result.upsertedCount;
  }
  console.log(`Catalog seed complete: ${added} added, ${samples.length - added} already present.`);
} finally {
  await db.close();
}

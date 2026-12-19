import type { InventoryModels } from './models.ts';

export const demoActor = { actorId: 'demo-operator', pharmacyId: 'demo-pharmacy' };
export const demoProduct = 'demo-napa-500-tablet';

export async function seedDemo(models: InventoryModels) {
  await models.Pharmacy.updateOne({ _id: demoActor.pharmacyId }, {
    $setOnInsert: { name: 'Example Pharmacy (demo)', verified: true, active: true },
  }, { upsert: true });
  await models.Membership.updateOne(demoActor, {
    $setOnInsert: { active: true },
  }, { upsert: true });
  await models.Product.updateOne({ _id: demoProduct }, {
    $setOnInsert: {
      brand: 'Napa', generic: 'Paracetamol', strength: '500 mg', form: 'Tablet',
      packageLabel: '10 tablets per strip', sellingUnit: 'tablet', active: true,
    },
  }, { upsert: true });
  await models.Product.updateOne({ _id: 'demo-catalog-tablet' }, {
    $setOnInsert: {
      brand: 'Demo Tablet', generic: 'Test catalog item', strength: '100 mg', form: 'Tablet',
      packageLabel: '10 tablets per strip', sellingUnit: 'tablet', active: true,
    },
  }, { upsert: true });
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inventoryCommand, applyStockCommand, InventoryError, newMedicineOffer } from './stock.ts';

const base = {
  commandId: 'f37d549f-761a-4311-b4f9-39b45fc26474',
  expectedRevision: 2,
  actorId: 'operator',
  pharmacyId: 'pharmacy',
  productId: 'product',
};
const current = { onHand: 15, reserved: 10, listed: true, pricePoisha: 120, revision: 2 };

test('a walk-in sale can use five sellable units without touching ten reserved units', () => {
  const command = inventoryCommand.parse({ ...base, action: { type: 'walk-in-sale', units: 5 } });
  const next = applyStockCommand(current, command);
  assert.equal(next.onHand, 10);
  assert.equal(next.reserved, 10);
  assert.equal(next.revision, 3);
});

test('a sale above the available quantity is rejected', () => {
  const command = inventoryCommand.parse({ ...base, action: { type: 'walk-in-sale', units: 6 } });
  assert.throws(() => applyStockCommand(current, command), { code: 'invalid' });
});

test('a stale command and an unexplained correction are rejected', () => {
  const stale = inventoryCommand.parse({ ...base, expectedRevision: 1, action: { type: 'receipt', units: 2 } });
  assert.throws(() => applyStockCommand(current, stale), InventoryError);
  assert.equal(inventoryCommand.safeParse({
    ...base, action: { type: 'adjust', onHand: 10, reason: ' ' },
  }).success, false);
});

test('clear keeps an offer listed while remove archives it, and both protect reserved stock', () => {
  const unreserved = { ...current, reserved: 0 };
  for (const type of ['clear', 'remove'] as const) {
    const command = inventoryCommand.parse({ ...base, action: { type, reason: 'Stock withdrawn' } });
    assert.throws(() => applyStockCommand(current, command), { code: 'invalid' });
    const balance = applyStockCommand(unreserved, command);
    assert.equal(balance.onHand, 0);
    assert.equal(balance.listed, type === 'clear');
    assert.equal(Boolean(balance.removed), type === 'remove');
  }
});

test('a removed medicine can be added again using its latest revision', () => {
  const removed = { ...current, onHand: 0, reserved: 0, listed: false, removed: true };
  const action = { type: 'publish', openingUnits: 5, pricePoisha: 150 };
  const command = inventoryCommand.parse({ ...base, action });
  assert.throws(() => applyStockCommand(current, command), { code: 'conflict' });
  assert.throws(() => applyStockCommand(removed, { ...command, expectedRevision: 1 }), { code: 'conflict' });
  assert.deepEqual(applyStockCommand(removed, command), {
    onHand: 5, reserved: 0, listed: true, removed: false, pricePoisha: 150, revision: 3,
  });
});

test('new medicine details are normalized and require all fields and a valid opening offer', () => {
  const medicine = {
    brand: '  Test  Tablet ', generic: 'Example', strength: '10 mg',
    form: 'Tablet', packageLabel: '10 per strip', sellingUnit: 'tablet',
  };
  const body = { commandId: base.commandId, medicine, action: { type: 'add', openingUnits: 1 } };
  assert.equal(newMedicineOffer.parse(body).medicine.brand, 'Test Tablet');
  assert.equal(newMedicineOffer.safeParse({ ...body, medicine: { ...medicine, strength: ' ' } }).success, false);
  assert.equal(newMedicineOffer.safeParse({ ...body, action: { ...body.action, openingUnits: -1 } }).success, false);
  assert.equal(newMedicineOffer.safeParse({ ...body, pharmacyId: 'other' }).success, false);
  assert.equal(newMedicineOffer.safeParse({ ...body, action: { ...body.action, type: 'publish', pricePoisha: 150 } }).success, false);
});

test('an inventory addition stays private until it is published with a price', () => {
  const addition = inventoryCommand.parse({
    ...base, expectedRevision: 0, action: { type: 'add', openingUnits: 12 },
  });
  const stock = applyStockCommand(null, addition);
  assert.equal(stock.onHand, 12);
  assert.equal(stock.listed, false);
  assert.equal(stock.pricePoisha, null);

  const action = { type: 'listing', listed: true };
  const listing = inventoryCommand.parse({ ...base, expectedRevision: 1, action });
  assert.throws(() => applyStockCommand(stock, listing), { code: 'invalid' });
  const published = applyStockCommand(stock, inventoryCommand.parse({
    ...listing, action: { ...action, pricePoisha: 250 },
  }));
  assert.equal(published.listed, true);
  assert.equal(published.pricePoisha, 250);
  assert.equal(published.onHand, 12);

  const unlisted = applyStockCommand(published, inventoryCommand.parse({
    ...base, expectedRevision: 2, action: { type: 'listing', listed: false },
  }));
  assert.equal(unlisted.listed, false);
  assert.equal(unlisted.onHand, 12);
  assert.equal(unlisted.pricePoisha, 250);
});

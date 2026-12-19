import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  arrangeFavorites, favoritesQuery, catalogFilter, catalogSearch, changeStatus, correctProduct, createProduct, escapeRegex, identityKey, revisionFilter,
} from './catalog-rules.ts';

const napa = {
  brand: 'Napa', generic: 'Paracetamol', strength: '500 mg', form: 'Tablet',
  packageLabel: '10 tablets per strip', sellingUnit: 'tablet',
};

test('the same product written with different case or spacing is detected as a duplicate', () => {
  assert.equal(identityKey(napa), identityKey({ ...napa, brand: 'NAPA', strength: '500mg', packageLabel: '10 Tablets  per strip' }));
});

test('look-alike products with a different strength, form or pack size stay distinct', () => {
  const key = identityKey(napa);
  assert.notEqual(key, identityKey({ ...napa, strength: '650 mg' }));
  assert.notEqual(key, identityKey({ ...napa, form: 'Syrup' }));
  assert.notEqual(key, identityKey({ ...napa, packageLabel: '200 tablets per box' }));
  assert.notEqual(key, identityKey({ ...napa, generic: 'Ibuprofen' }));
});

test('identity fields cannot run together to fake a match', () => {
  assert.notEqual(identityKey({ ...napa, brand: 'Na', generic: 'paParacetamol' }), identityKey(napa));
});

test('search text is treated literally, not as a pattern', () => {
  assert.equal(escapeRegex('a.b*(c)'), 'a\\.b\\*\\(c\\)');
  const filter = catalogFilter(catalogSearch.parse({ q: '.*' }));
  const pattern = filter.$and?.[0]?.$or[0]?.brand as RegExp;
  assert.equal(pattern.test('Napa'), false);
  assert.equal(pattern.test('x.*y'), true);
});

test('patient search only returns active shared products and needs every word to match', () => {
  const filter = catalogFilter(catalogSearch.parse({ q: '  napa   500 ', form: 'tablet', page: '2' }));
  assert.equal(filter.active, true);
  assert.equal(filter.ownerPharmacyId, null);
  assert.equal(filter.$and?.length, 2);
  assert.equal((filter.form as RegExp).test('Tablet'), true);
  assert.equal((filter.form as RegExp).test('Extended-release tablet'), false);
});

test('a search can combine brand and strength words, like "napa 500"', () => {
  const filter = catalogFilter(catalogSearch.parse({ q: 'napa 500' }));
  const matches = (word: number, value: Record<string, string>) =>
    filter.$and![word].$or.some(condition => Object.entries(condition).some(([field, pattern]) => (pattern as RegExp).test(value[field] ?? '')));
  assert.equal(matches(0, napa), true);
  assert.equal(matches(1, napa), true);
  assert.equal(matches(1, { ...napa, strength: '650 mg' }), false);
});

test('empty filters are ignored and bad pages are rejected', () => {
  const search = catalogSearch.parse({ q: '   ', form: '', page: '1' });
  assert.deepEqual(catalogFilter(search), { active: true, ownerPharmacyId: null });
  assert.equal(catalogSearch.safeParse({ page: '0' }).success, false);
});

test('catalog edits require complete details and a reason', () => {
  assert.equal(createProduct.safeParse({ medicine: napa }).success, true);
  assert.equal(createProduct.safeParse({ medicine: { ...napa, strength: ' ' } }).success, false);
  assert.equal(correctProduct.safeParse({ revision: 1, medicine: napa }).success, false);
  assert.equal(correctProduct.safeParse({ revision: 1, medicine: napa, reason: 'Fix pack size' }).success, true);
  assert.equal(changeStatus.safeParse({ revision: 1, active: false, reason: ' ' }).success, false);
});

test('the prescription-only flag is an optional true or false beside the medicine details', () => {
  assert.equal(createProduct.safeParse({ medicine: napa, prescriptionRequired: true }).success, true);
  assert.equal(correctProduct.safeParse({ revision: 1, medicine: napa, reason: 'Needs prescription', prescriptionRequired: false }).success, true);
  assert.equal(createProduct.safeParse({ medicine: napa, prescriptionRequired: 'yes' }).success, false);
  assert.equal(createProduct.safeParse({ medicine: { ...napa, prescriptionRequired: true } }).success, false);
});

test('saved medicines can be searched and sorted by name or by most recent', () => {
  const saved = [
    { ...napa, brand: 'Seclo', generic: 'Omeprazole', strength: '20 mg', savedAt: new Date('2026-01-02') },
    { ...napa, savedAt: new Date('2026-01-01') },
    { ...napa, strength: '1000 mg', savedAt: new Date('2026-01-03') },
  ];
  const byName = arrangeFavorites([...saved], favoritesQuery.parse({}));
  assert.deepEqual(byName.map(item => `${item.brand} ${item.strength}`), ['Napa 500 mg', 'Napa 1000 mg', 'Seclo 20 mg']);
  const recent = arrangeFavorites([...saved], favoritesQuery.parse({ sort: 'recent' }));
  assert.equal(recent[0].strength, '1000 mg');
  assert.equal(arrangeFavorites([...saved], favoritesQuery.parse({ q: 'paracetamol 500' })).length, 1);
  assert.equal(favoritesQuery.safeParse({ sort: 'price' }).success, false);
});

test('records created before the catalog feature count as revision 0', () => {
  assert.deepEqual(revisionFilter(0), { revision: { $in: [0, null] } });
  assert.deepEqual(revisionFilter(3), { revision: 3 });
});

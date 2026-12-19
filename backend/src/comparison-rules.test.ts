import assert from 'node:assert/strict';
import { test } from 'node:test';
import { comparisonCriteria, comparisonQuery, comparisonSort, criteriaKey, saveComparison } from './comparison-rules.ts';
const a='a'.repeat(24), b='b'.repeat(24);
test('comparison filters normalize area and deduplicate stable shortlist IDs',()=>{
  const result=comparisonQuery.parse({area:'  Dhaka   North ',selected:b+','+a+','+a});
  assert.deepEqual(result,{area:'Dhaka North',stock:'all',sort:'price-asc',page:1,selected:[a,b]});
  assert.equal(criteriaKey(result),criteriaKey(comparisonCriteria.parse({area:'dhaka north',selected:[b,a]})));
});
test('comparison rejects malformed queries, excessive shortlists and forged save fields',()=>{
  for(const value of [{page:0},{page:'bad'},{sort:'wrong'},{stock:'wrong'},{selected:'x'},{selected:Array(21).fill(a).join(',')},{area:'a'.repeat(61)},{accountId:'other'},{selected:[a]}]) assert.equal(comparisonQuery.safeParse(value).success,false);
  assert.equal(saveComparison.safeParse({productId:'product-1',criteria:{pricePoisha:1}}).success,false);
  assert.equal(saveComparison.safeParse({productId:'product-1',criteria:{},accountId:'other'}).success,false);
});
test('comparison ranks equivalent units first, with deterministic tie breakers',()=>{
  assert.deepEqual(Object.entries(comparisonSort('price-asc')).slice(0,2),[['comparable',-1],['rankedPrice',1]]);
  assert.equal(comparisonSort('price-desc').rankedPrice,-1);
  assert.equal(comparisonSort('stock-desc').rankedStock,-1);
  assert.equal(comparisonSort('area').area,1);
  assert.equal(comparisonSort('area')._id,1);
});

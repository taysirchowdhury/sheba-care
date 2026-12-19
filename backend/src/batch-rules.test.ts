import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { allocateBatches, batchCommand, batchDate, batchStatus, batchTotals, type BatchSnapshot } from './batch-rules.ts';

const lot = (id: string, expiryDate: string, quantity: number, reserved = 0, quarantined = false): BatchSnapshot =>
  ({ _id: id, batchNumber: id, expiryDate, quantity, reserved, quarantined, revision: 1 });
test('expiry uses Dhaka midnight and the printed day is inclusive', () => {
  assert.equal(batchDate(new Date('2026-12-19T17:59:59Z')), '2026-12-19');
  assert.equal(batchDate(new Date('2026-12-19T18:00:00Z')), '2026-12-20');
  const batch = lot('B', '2026-12-19', 10);
  assert.equal(batchStatus(batch, '2026-12-19'), 'near-expiry');
  assert.equal(batchStatus(batch, '2026-12-20'), 'expired');
});
test('tracked units are never counted twice and unresolved legacy holds remain excluded', () => {
  const balance = { onHand: 100, reserved: 15, batchManaged: true };
  const lots = [lot('A','2027-01-01',60,5),lot('B','2026-12-18',10),lot('C','2027-01-10',10,2,true)];
  const totals = batchTotals(balance,lots,'2026-12-19');
  assert.equal(totals.available,55); assert.equal(totals.unassigned,20); assert.equal(totals.unassignedReserved,8);
  assert.equal(totals.blockedReserved,2); assert.equal(totals.expired,10); assert.equal(totals.quarantined,10);
  assert.equal(batchTotals({...balance,onHand:81},lots,'2026-12-19').valid,false);
  assert.equal(batchTotals({...balance,onHand:81},lots,'2026-12-19').available,0);
  assert.equal(batchTotals({onHand:100,reserved:15},[],'2026-12-19').available,85);
});
test('FEFO allocates only eligible free stock, deterministic on expiry ties', () => {
  const lots = [lot('B','2026-12-30',5,2),lot('A','2026-12-30',5),lot('expired','2026-12-18',100),lot('quarantined','2026-12-22',100,0,true),lot('C','2027-02-01',8)];
  assert.deepEqual(allocateBatches(lots,10,'2026-12-19'),[{batchId:'A',units:5},{batchId:'B',units:3},{batchId:'C',units:2}]);
  assert.throws(() => allocateBatches(lots,17,'2026-12-19'),/eligible/);
});
test('batch command validates exact date and normalized identifier and cannot set actor or pharmacy', () => {
  const input={productId:'product',expectedRevision:1,commandId:randomUUID(),action:{type:'batch-register',source:'receipt',batchNumber:' ab-1 ',expiryDate:'2028-02-29',quantity:5,reason:'Test stock arrival'}};
  assert.equal(batchCommand.parse(input).action.type,'batch-register');
  const parsed=batchCommand.parse(input).action;
  assert.ok(parsed.type==='batch-register'); assert.equal(parsed.batchNumber,'AB-1');
  for(const expiryDate of ['2027-02-29','2027-02','2027-13-01']) assert.equal(batchCommand.safeParse({...input,action:{...input.action,expiryDate}}).success,false);
  assert.equal(batchCommand.safeParse({...input,pharmacyId:'someone-else'}).success,false);
  assert.equal(batchCommand.safeParse({...input,action:{...input.action,quantity:0}}).success,false);
});

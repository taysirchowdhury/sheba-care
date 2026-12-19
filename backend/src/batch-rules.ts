import { z } from 'zod';
import { inventoryKey, InventoryError, type Balance } from './stock.ts';

const units = z.number().int().min(0).max(1_000_000_000);
const reason = z.string().trim().min(3).max(240);
const batchId = z.uuid();
const expiryDate = z.iso.date().refine(date => date >= '1900-01-01' && date <= '9999-12-31');
const batchNumber = z.string().trim().max(80).transform(value => value.normalize('NFKC').toUpperCase().trim())
  .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9 ._/-]{0,79}$/));
export const batchActions = ['batch-enable', 'batch-register', 'batch-receive', 'batch-correct', 'batch-quarantine', 'batch-release', 'batch-remainder'] as const;
export const batchCommand = z.strictObject({
  productId: inventoryKey, expectedRevision: units, commandId: z.uuid(),
  action: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('batch-enable'), reason }),
    z.strictObject({ type: z.literal('batch-register'), batchNumber, expiryDate, quantity: units.min(1), source: z.enum(['reconcile', 'receipt']), reason }),
    z.strictObject({ type: z.literal('batch-receive'), batchId, expectedBatchRevision: units, quantity: units.min(1), reason }),
    z.strictObject({ type: z.literal('batch-correct'), batchId, expectedBatchRevision: units, quantity: units, expiryDate, reason }),
    z.strictObject({ type: z.literal('batch-quarantine'), batchId, expectedBatchRevision: units, reason }),
    z.strictObject({ type: z.literal('batch-release'), batchId, expectedBatchRevision: units, reason }),
    z.strictObject({ type: z.literal('batch-remainder'), quantity: units, reason }),
  ]),
});
export type BatchAction = z.infer<typeof batchCommand>['action'];
export interface BatchSnapshot {
  _id: string; batchNumber: string; expiryDate: string; quantity: number; reserved: number; quarantined: boolean; revision: number;
}
export interface BatchChange { before: BatchSnapshot | null; after: BatchSnapshot }
export interface BatchAllocation { batchId: string; units: number }

const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit' });
export const batchDate = (now = new Date()) => dateFormat.format(now);
export const expiryHorizon = (today: string) => {
  const date = new Date(today + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + 30);
  return date.toISOString().slice(0, 10);
};
export function batchStatus(batch: BatchSnapshot, today: string) {
  return batch.expiryDate < today ? 'expired' : batch.quarantined ? 'quarantined' : batch.expiryDate <= expiryHorizon(today) ? 'near-expiry' : 'eligible';
}
export const eligibleBatch = (batch: BatchSnapshot, day: string) => !batch.quarantined && batch.expiryDate >= day;

export function batchTotals(balance: Pick<Balance, 'onHand' | 'reserved' | 'batchManaged'>, batches: BatchSnapshot[], day: string) {
  const physical = batches.reduce((n, b) => n + b.quantity, 0);
  const held = batches.reduce((n, b) => n + b.reserved, 0);
  const unassigned = balance.onHand - physical;
  const unassignedReserved = balance.reserved - held;
  const valid = batches.every(b => Number.isInteger(b.quantity) && Number.isInteger(b.reserved) && b.reserved >= 0 && b.quantity >= b.reserved)
    && unassignedReserved >= 0 && unassigned >= unassignedReserved && (!batches.length || balance.batchManaged === true);
  const eligible = batches.filter(b => eligibleBatch(b, day));
  const available = !valid ? 0 : balance.batchManaged ? eligible.reduce((n, b) => n + b.quantity - b.reserved, 0) : Math.max(0, balance.onHand - balance.reserved);
  return { valid, physical, held, unassigned, unassignedReserved, available,
    blockedReserved: held - eligible.reduce((n, b) => n + b.reserved, 0),
    expired: batches.filter(b => b.expiryDate < day).reduce((n, b) => n + b.quantity, 0),
    quarantined: batches.filter(b => b.quarantined && b.expiryDate >= day).reduce((n, b) => n + b.quantity, 0) };
}

export function allocateBatches(batches: BatchSnapshot[], units: number, day: string): BatchAllocation[] {
  const result: BatchAllocation[] = [];
  let remaining = units;
  for (const batch of batches.filter(b => eligibleBatch(b, day)).sort((a,b) => a.expiryDate.localeCompare(b.expiryDate) || a._id.localeCompare(b._id))) {
    const amount = Math.min(remaining, batch.quantity - batch.reserved);
    if (amount > 0) result.push({ batchId: batch._id, units: amount });
    remaining -= amount;
    if (remaining === 0) break;
  }
  if (remaining !== 0) throw new InventoryError('invalid', 'Not enough eligible, unreserved batch stock.');
  return result;
}

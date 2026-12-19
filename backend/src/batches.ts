import { createHash, randomUUID } from 'node:crypto';
import type { ClientSession, Connection, PipelineStage } from 'mongoose';
import type { InventoryModels, MedicineBatch, Offer } from './models.ts';
import { InventoryError, type Balance } from './stock.ts';
import { allocateBatches, eligibleBatch, batchCommand, batchDate, batchTotals, expiryHorizon, type BatchAllocation, type BatchChange, type BatchSnapshot } from './batch-rules.ts';

export const offerBalance = (offer: Offer): Balance => ({
  onHand: offer.onHand, reserved: offer.reserved, listed: offer.listed, revision: offer.revision,
  pricePoisha: offer.pricePoisha ?? null,
  ...(offer.batchManaged === undefined ? {} : { batchManaged: offer.batchManaged }),
  ...(offer.removed === undefined ? {} : { removed: offer.removed }),
  ...(offer.reorderLevel === undefined ? {} : { reorderLevel: offer.reorderLevel }),
});
const snapshot = (b: BatchSnapshot): BatchSnapshot => ({
  _id: b._id, batchNumber: b.batchNumber, expiryDate: b.expiryDate, quantity: b.quantity,
  reserved: b.reserved, quarantined: b.quarantined, revision: b.revision,
});
export const loadBatches = (models: InventoryModels, key: { pharmacyId: string; productId: string }, session?: ClientSession) =>
  models.Batch.find(key).session(session ?? null).sort({ expiryDate: 1, _id: 1 }).lean();

function checkedTotals(offer: Balance, lots: BatchSnapshot[], day: string) {
  const totals = batchTotals(offer, lots, day);
  if (!totals.valid) throw new InventoryError('conflict', 'Inventory and batch totals disagree. Resolve the discrepancy before changing stock.');
  return totals;
}

/** Shared stock read for patient search, comparison, pickup/cart and operator inventory. */
export function batchAvailabilityStages(models: InventoryModels, day = batchDate()): PipelineStage[] {
  return [
    { $lookup: { from: models.Batch.collection.name, let: { pharmacy: '$pharmacyId', product: '$productId' }, pipeline: [
      { $match: { $expr: { $and: [{ $eq: ['$pharmacyId', '$$pharmacy'] }, { $eq: ['$productId', '$$product'] }] } } },
      { $group: { _id: null, count: { $sum: 1 }, physical: { $sum: '$quantity' }, held: { $sum: '$reserved' },
        invalid: { $sum: { $cond: [{ $or: [{ $lt: ['$reserved', 0] }, { $lt: ['$quantity', '$reserved'] }] }, 1, 0] } },
        expired: { $sum: { $cond: [{ $lt: ['$expiryDate', day] }, '$quantity', 0] } },
        near: { $sum: { $cond: [{ $and: [{ $eq: ['$quarantined', false] }, { $gte: ['$expiryDate', day] }, { $lte: ['$expiryDate', expiryHorizon(day)] }] }, '$quantity', 0] } },
        quarantined: { $sum: { $cond: [{ $and: [{ $eq: ['$quarantined', true] }, { $gte: ['$expiryDate', day] }] }, '$quantity', 0] } },
        blocked: { $sum: { $cond: [{ $or: [{ $eq: ['$quarantined', true] }, { $lt: ['$expiryDate', day] }] }, '$reserved', 0] } },
        free: { $sum: { $cond: [{ $and: [{ $eq: ['$quarantined', false] }, { $gte: ['$expiryDate', day] }] }, { $subtract: ['$quantity', '$reserved'] }, 0] } },
      } },
    ], as: '_batch' } },
    { $set: { _batch: { $ifNull: [{ $first: '$_batch' }, { count: 0, physical: 0, held: 0, free: 0, invalid: 0, expired: 0, near: 0, quarantined: 0, blocked: 0 }] } } },
    { $set: { available: { $cond: [
      { $and: [{ $eq: ['$_batch.invalid', 0] }, { $gte: ['$reserved', '$_batch.held'] },
        { $gte: [{ $subtract: ['$onHand', '$_batch.physical'] }, { $subtract: ['$reserved', '$_batch.held'] }] },
        { $or: [{ $eq: ['$batchManaged', true] }, { $eq: ['$_batch.count', 0] }] }] },
      { $cond: [{ $eq: ['$batchManaged', true] }, '$_batch.free', { $max: [0, { $subtract: ['$onHand', '$reserved'] }] }] }, 0,
    ] } } },
    { $set: { batchSummary: { unassigned: { $subtract: ['$onHand', '$_batch.physical'] }, unassignedReserved: { $subtract: ['$reserved', '$_batch.held'] }, expired: '$_batch.expired', near: '$_batch.near', quarantined: '$_batch.quarantined', blocked: '$_batch.blocked' } } },
    { $unset: '_batch' },
  ];
}

async function writeBatch(models: InventoryModels, before: MedicineBatch, after: BatchSnapshot, now: Date, session: ClientSession) {
  if (!(await models.Batch.updateOne({ _id: before._id, pharmacyId: before.pharmacyId, productId: before.productId, revision: before.revision },
    { $set: { quantity: after.quantity, reserved: after.reserved, expiryDate: after.expiryDate, quarantined: after.quarantined, revision: after.revision, updatedAt: now } }, { session })).matchedCount) {
    throw new InventoryError('conflict', 'Batch changed. Reload and try again.');
  }
  return { before: snapshot(before), after: snapshot(after) };
}

/** All batch stock writes run inside the existing offer transaction; the offer revision is the shared write lock. */
export async function allocateTrackedStock(models: InventoryModels, offer: Offer, units: number, kind: 'sale' | 'reserve', day: string, now: Date, session: ClientSession) {
  if (!offer.batchManaged) return { allocations: [] as BatchAllocation[], changes: [] as BatchChange[] };
  const lots = await loadBatches(models, { pharmacyId: offer.pharmacyId, productId: offer.productId }, session);
  const totals = checkedTotals(offer, lots, day);
  if (units > totals.available) throw new InventoryError('invalid', 'Not enough eligible, unreserved batch stock.');
  const allocations = allocateBatches(lots, units, day);
  const changes: BatchChange[] = [];
  for (const allocation of allocations) {
    const lot = lots.find(item => item._id === allocation.batchId)!;
    const after = { ...lot, revision: lot.revision + 1, ...(kind === 'sale' ? { quantity: lot.quantity - allocation.units } : { reserved: lot.reserved + allocation.units }) };
    changes.push(await writeBatch(models, lot, after, now, session));
  }
  return { allocations, changes };
}

export async function clearTrackedStock(models: InventoryModels, offer: Offer, now: Date, session: ClientSession) {
  const lots = await loadBatches(models, { pharmacyId: offer.pharmacyId, productId: offer.productId }, session);
  checkedTotals(offer, lots, batchDate(now));
  if (offer.reserved) throw new InventoryError('invalid', 'Resolve outstanding reservations first.');
  const changes: BatchChange[] = [];
  for (const lot of lots.filter(b => b.quantity > 0)) {
    changes.push(await writeBatch(models, lot, { ...lot, quantity: 0, revision: lot.revision + 1 }, now, session));
  }
  return changes;
}

export async function changeBatch(db: Connection, models: InventoryModels, actor: { pharmacyId: string; actorId: string }, input: unknown) {
  const command = batchCommand.parse(input);
  const { pharmacyId, actorId } = actor;
  const { commandId, productId, action, expectedRevision } = command;
  const key = { pharmacyId, productId };
  const fingerprint = createHash('sha256').update(JSON.stringify({ actor, command })).digest('hex');
  try {
    return await db.transaction(async session => {
      if (!await models.Pharmacy.exists({ _id: pharmacyId, verified: true, active: true }).session(session) ||
          !await models.Membership.exists({ pharmacyId, actorId, active: true }).session(session)) throw new InventoryError('forbidden', 'An active verified pharmacy operator is required.');
      const previous = await models.Movement.findOne({ pharmacyId, commandId }).session(session).lean();
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new InventoryError('conflict', 'Command ID belongs to a different change.');
        return { balance: previous.after, replayed: true };
      }
      const offer = await models.Offer.findOne(key).session(session).lean();
      if (!offer || offer.removed) throw new InventoryError('missing', 'Choose a medicine in your inventory.');
      if (offer.revision !== expectedRevision) throw new InventoryError('conflict', 'Inventory changed. Reload before saving.');
      const ledger = await models.Movement.findOne(key).sort({ 'after.revision': -1 }).session(session).lean();
      if (ledger && (ledger.after.revision !== offer.revision || ledger.after.onHand !== offer.onHand || ledger.after.reserved !== offer.reserved))
        throw new InventoryError('conflict', 'Inventory and the movement ledger disagree. Review the discrepancy first.');
      const now = new Date(), day = batchDate(now);
      const lots = await loadBatches(models, key, session);
      const totals = checkedTotals(offer, lots, day);
      const before = offerBalance(offer), after = { ...before, batchManaged: true, revision: before.revision + 1 };
      const changes: BatchChange[] = [];
      if (action.type === 'batch-enable') {
        if (offer.batchManaged) throw new InventoryError('conflict', 'Batch tracking is already enabled.');
      } else {
        if (!offer.batchManaged) throw new InventoryError('invalid', 'Review the reconciliation and enable batch tracking first.');
        if (action.type === 'batch-register') {
          if (lots.some(b => b.batchNumber === action.batchNumber)) throw new InventoryError('conflict', 'This batch number already exists for the medicine.');
          if (lots.length >= 500) throw new InventoryError('invalid', 'This medicine has reached the 500-batch record limit.');
          if (action.source === 'reconcile' && action.quantity > totals.unassigned - totals.unassignedReserved)
            throw new InventoryError('invalid', 'Cannot assign more than the unassigned, unreserved stock.');
          if (action.source === 'receipt') after.onHand += action.quantity;
          const lot = { _id: randomUUID(), ...key, batchNumber: action.batchNumber, expiryDate: action.expiryDate, quantity: action.quantity, reserved: 0,
            quarantined: false, revision: 1, updatedAt: now };
          await models.Batch.create([lot], { session });
          changes.push({ before: null, after: snapshot(lot) });
        } else if (action.type === 'batch-remainder') {
          if (action.quantity < totals.unassignedReserved) throw new InventoryError('invalid', 'Unassigned stock must cover legacy reservations.');
          after.onHand = totals.physical + action.quantity;
        } else {
          const lot = lots.find(b => b._id === action.batchId);
          if (!lot) throw new InventoryError('missing', 'Batch not found for this medicine.');
          if (lot.revision !== action.expectedBatchRevision) throw new InventoryError('conflict', 'Batch changed. Reload before saving.');
          const changed = { ...lot, revision: lot.revision + 1 };
          if (action.type === 'batch-receive') {
            after.onHand += action.quantity;
            changed.quantity += action.quantity;
          } else if (action.type === 'batch-correct') {
            if (action.quantity < lot.reserved) throw new InventoryError('invalid', 'Batch quantity must cover its reservations.');
            after.onHand += action.quantity - lot.quantity;
            changed.quantity = action.quantity;
            changed.expiryDate = action.expiryDate;
          } else if (action.type === 'batch-quarantine') {
            if (lot.quarantined) throw new InventoryError('invalid', 'Batch is already quarantined.');
            changed.quarantined = true;
          } else {
            if (!lot.quarantined || lot.expiryDate < day) throw new InventoryError('invalid', 'Only non-expired quarantined batches can be released.');
            changed.quarantined = false;
          }
          changes.push(await writeBatch(models, lot, changed, now, session));
        }
      }
      if (!Number.isSafeInteger(after.onHand) || after.onHand > 1_000_000_000 || after.onHand < after.reserved) throw new InventoryError('invalid', 'Resulting inventory is outside the allowed stock range.');
      const nextLots: BatchSnapshot[] = lots.map(lot => changes.find(ch => ch.after._id === lot._id)?.after ?? lot);
      nextLots.push(...changes.filter(ch => !ch.before).map(ch => ch.after));
      checkedTotals(after, nextLots, day);
      if (!(await models.Offer.updateOne({ ...key, revision: expectedRevision }, { $set: { ...after, updatedAt: now } }, { session })).matchedCount)
        throw new InventoryError('conflict', 'Inventory changed. Reload before saving.');
      await models.Movement.create([{ ...key, actorId, commandId, fingerprint, action, before, after, batchChanges: changes, occurredAt: now }], { session });
      return { balance: after, replayed: false };
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new InventoryError('conflict', 'A concurrent batch change was saved. Reload or retry the same command.');
    throw error;
  }
}

/** Verify this particular order's hold, not just the aggregate reserved balance.
 * Release works even for expired/quarantined stock; collection never does.
 */
export async function settlePickupHold(models: InventoryModels, offer: Offer, order: { reference: string; accountId: string },
  line: { quantity: number; batchAllocations?: BatchAllocation[]; legacyUnbatchedUnits?: number },
  kind: 'check' | 'release' | 'handover', day: string, now: Date, session: ClientSession) {
  const key = { pharmacyId: offer.pharmacyId, productId: offer.productId };
  const invalid = () => new InventoryError('conflict', 'This order’s reserved stock cannot be reconciled. Contact support before changing it.');
  const movements = await models.Movement.find({ ...key, 'action.reference': order.reference,
    'action.type': { $in: ['pickup-reservation', 'pickup-release', 'pickup-handover'] } }).session(session).lean();
  const reservation = movements[0];
  if (movements.length !== 1 || reservation.action.type !== 'pickup-reservation' ||
      reservation.actorId !== order.accountId || reservation.action.units !== line.quantity ||
      !reservation.before || reservation.after.reserved - reservation.before.reserved !== line.quantity ||
      reservation.before.onHand !== reservation.after.onHand) throw invalid();
  const lots = await loadBatches(models, key, session);
  const totals = checkedTotals(offer, lots, day);
  const allocations = line.batchAllocations ?? [];
  const legacy = line.legacyUnbatchedUnits ?? (allocations.length ? 0 : line.quantity);
  const recorded = reservation.batchChanges ?? [];
  if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || !Number.isSafeInteger(legacy) || legacy < 0 ||
      legacy > totals.unassignedReserved || allocations.reduce((n,a) => n + a.units, legacy) !== line.quantity ||
      new Set(allocations.map(a => a.batchId)).size !== allocations.length || recorded.length !== allocations.length) throw invalid();
  if (kind !== 'release' && legacy && offer.batchManaged) throw new InventoryError('conflict', 'This order contains unassigned legacy stock. Reject or cancel it and reserve eligible batches in a new order.');
  const changes: BatchChange[] = [];
  for (const allocation of allocations) {
    const lot = lots.find(b => b._id === allocation.batchId);
    const evidence = recorded.find(c => c.after._id === allocation.batchId);
    if (!Number.isSafeInteger(allocation.units) || allocation.units < 1 || !lot || !evidence?.before ||
        evidence.after.reserved - evidence.before.reserved !== allocation.units ||
        evidence.after.quantity !== evidence.before.quantity || lot.reserved < allocation.units) throw invalid();
    if (kind !== 'release' && !eligibleBatch(lot, day)) throw new InventoryError('conflict', 'A reserved batch is expired or quarantined. Reject the order to release its reservation.');
    if (kind !== 'check') changes.push(await writeBatch(models, lot, { ...lot, revision: lot.revision + 1,
      reserved: lot.reserved - allocation.units, quantity: lot.quantity - (kind === 'handover' ? allocation.units : 0) }, now, session));
  }
  return changes;
}

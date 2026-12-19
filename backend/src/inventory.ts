import { createHash } from 'node:crypto';
import type { Connection, PipelineStage } from 'mongoose';
import type { InventoryModels } from './models.ts';
import { allocateTrackedStock, batchAvailabilityStages, clearTrackedStock, offerBalance } from './batches.ts';
import { batchDate, type BatchChange } from './batch-rules.ts';
import { applyStockCommand, inventoryCommand, InventoryError, type NewMedicine } from './stock.ts';

export function pharmacyProductId(pharmacyId: string, medicine: NewMedicine) {
  const key = [pharmacyId, ...Object.values(medicine).map(value => value.toLowerCase())];
  return `pharmacy-${createHash('sha256').update(JSON.stringify(key)).digest('hex')}`;
}

export async function changeInventory(db: Connection, models: InventoryModels, input: unknown, medicine?: NewMedicine) {
  const command = inventoryCommand.parse(input);
  const { commandId, pharmacyId, actorId, action } = command;
  const movementKey = { pharmacyId, commandId };
  const fingerprint = createHash('sha256').update(JSON.stringify(medicine ? { command, medicine } : command)).digest('hex');

  try {
    return await db.transaction(async (session) => {
      const pharmacy = await models.Pharmacy.exists({ _id: pharmacyId, verified: true, active: true }).session(session);
      const operator = await models.Membership.exists({ pharmacyId, actorId, active: true }).session(session);
      if (!pharmacy || !operator) {
        throw new InventoryError('forbidden', 'An active operator of this verified pharmacy is required.');
      }
      const previous = await models.Movement.findOne(movementKey).session(session).lean();
      if (previous) {
        if (previous.fingerprint !== fingerprint) {
          throw new InventoryError('conflict', 'Command ID was already used for another change.');
        }
        return { balance: previous.after, replayed: true };
      }
      let productId = command.productId;
      if (medicine) {
        const ownProduct = await models.Product.exists({ _id: productId, ownerPharmacyId: pharmacyId }).session(session);
        const existing = !ownProduct && await models.Product.findOne({ ...medicine, active: true, ownerPharmacyId: null })
          .collation({ locale: 'en', strength: 2 }).sort({ _id: 1 }).select('_id').session(session).lean();
        if (existing) {
          productId = existing._id;
        } else if (!ownProduct) {
          await models.Product.updateOne({ _id: productId, ownerPharmacyId: pharmacyId }, {
            $setOnInsert: { ...medicine, active: true, ownerPharmacyId: pharmacyId },
          }, { session, upsert: true });
        }
      }
      if (action.type === 'add' || action.type === 'publish' || (action.type === 'listing' && action.listed)) {
        const product = await models.Product.updateOne({
          _id: productId, active: true, ownerPharmacyId: { $in: [null, pharmacyId] },
        }, { $inc: { inventoryUseRevision: 1 } }, { session });
        if (!product.matchedCount) throw new InventoryError('missing', 'Choose an active medicine available to this pharmacy.');
      }
      const offerKey = { pharmacyId, productId };
      const offer = await models.Offer.findOne(offerKey).session(session).lean();
      if (medicine && offer) {
        throw new InventoryError('conflict', offer.removed
          ? 'This medicine was removed. Choose it from Existing medicine to add it again.'
          : 'This medicine is already in your inventory. Use Manage to update it.');
      }
      const before = offer ? offerBalance(offer) : null;
      if (offer?.batchManaged && (action.type === 'receipt' || action.type === 'adjust')) {
        throw new InventoryError('invalid', 'Use Batches & expiry for receipts and corrections on tracked medicines.');
      }
      const balance = applyStockCommand(before, command);
      const occurredAt = new Date();
      let batchChanges: BatchChange[] = [];
      if (offer?.batchManaged) {
        if (action.type === 'walk-in-sale') batchChanges = (await allocateTrackedStock(models, offer, action.units, 'sale', batchDate(occurredAt), occurredAt, session)).changes;
        if (action.type === 'clear' || action.type === 'remove') batchChanges = await clearTrackedStock(models, offer, occurredAt, session);
      }
      if (before) {
        const written = await models.Offer.updateOne(
          { ...offerKey, revision: before.revision },
          {
            $set: { ...balance, updatedAt: occurredAt },
            ...(before.reorderLevel !== undefined && balance.reorderLevel === undefined && { $unset: { reorderLevel: 1 } }),
          },
          { session },
        );
        if (written.matchedCount !== 1) throw new InventoryError('conflict', 'Reload the changed offer.');
      } else {
        await models.Offer.create([{ ...offerKey, ...balance, updatedAt: occurredAt }], { session });
      }
      await models.Movement.create([{
        ...movementKey, productId, actorId, fingerprint, action, before, after: balance, occurredAt, ...(batchChanges.length && { batchChanges }),
      }], { session });
      return { balance, replayed: false };
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
      throw new InventoryError('conflict', 'A concurrent inventory change was saved. Retry with the original command ID or reload.');
    }
    throw error;
  }
}

type PublicOffer = {
    _id: string;
    pharmacyName: string;
    brand: string;
    generic: string;
    strength: string;
    form: string;
    packageLabel: string;
    sellingUnit: string;
    pricePoisha: number;
    available: number;
  };

export function publicOfferPipeline(models: InventoryModels, patterns: string[], day = batchDate(), productIds?: string[]): PipelineStage[] {
  return [
    { $match: { listed: true, removed: { $ne: true }, pricePoisha: { $gt: 0 }, ...(productIds && { productId: { $in: productIds } }) } },
    { $sort: { productId: 1, pharmacyId: 1 } },
    { $lookup: { from: models.Product.collection.name, localField: 'productId', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
    { $match: {
      'product.active': true,
      $or: [{ 'product.ownerPharmacyId': null }, { $expr: { $eq: ['$product.ownerPharmacyId', '$pharmacyId'] } }],
    } },
    { $lookup: { from: models.Pharmacy.collection.name, localField: 'pharmacyId', foreignField: '_id', as: 'pharmacy' } },
    { $unwind: '$pharmacy' },
    { $match: { 'pharmacy.active': true, 'pharmacy.verified': true } },
    ...(patterns.length ? [{ $match: { $expr: { $and: patterns.map(regex => ({
      $regexMatch: {
        input: { $concat: ['$product.brand', ' ', '$product.generic', ' ', '$product.strength', ' ', '$product.form', ' ', '$product.packageLabel'] },
        regex, options: 'i',
      },
    })) } } }] : []),
    ...batchAvailabilityStages(models, day),
  ];
}

const publicOfferProjection = {
  _id: { $toString: '$_id' }, pharmacyName: '$pharmacy.name',
  brand: '$product.brand', generic: '$product.generic', strength: '$product.strength',
  form: '$product.form', packageLabel: '$product.packageLabel', sellingUnit: '$product.sellingUnit', prescriptionRequired: { $eq: ['$product.prescriptionRequired', true] },
  pricePoisha: 1, available: 1,
};

export async function listPublicOffers(models: InventoryModels, search?: { patterns: string[]; limit: number; inStockOnly?: boolean }, now = new Date()) {
  return models.Offer.aggregate<PublicOffer>([
    ...publicOfferPipeline(models, search?.patterns ?? [], batchDate(now)),
    ...(search?.inStockOnly ? [{ $match: { available: { $gt: 0 } } }] : []),
    { $limit: search?.limit ?? 100 },
    { $project: publicOfferProjection },
  ]);
}

// Match exact product identities across different pharmacies, including separate
// pharmacy-owned catalog entries. Group before limiting so unrelated products
// cannot hide valid comparisons. Never compare prices for different selling units.
export async function listComparablePublicOffers(models: InventoryModels, patterns: string[], groupLimit: number) {
  const identity = Object.fromEntries(['brand', 'generic', 'strength', 'form', 'packageLabel', 'sellingUnit']
    .map(field => [field, { $toLower: '$' + field }]));
  const groups = await models.Offer.aggregate<{ offers: PublicOffer[]; count: number }>([
    ...publicOfferPipeline(models, patterns),
    { $project: { ...publicOfferProjection, pharmacyId: 1 } },
    { $sort: { pricePoisha: 1, _id: 1 } },
    { $group: { _id: { ...identity, pharmacyId: '$pharmacyId' }, offer: { $first: '$$ROOT' } } },
    { $replaceRoot: { newRoot: '$offer' } },
    { $group: { _id: identity, count: { $sum: 1 },
      offers: { $topN: { n: 2, sortBy: { pricePoisha: 1, pharmacyName: 1, _id: 1 }, output: '$$ROOT' } } } },
    { $match: { count: { $gte: 2 } } },
    { $sort: { '_id.brand': 1, '_id.generic': 1, '_id.strength': 1, '_id.form': 1, '_id.packageLabel': 1, '_id.sellingUnit': 1 } },
    { $limit: groupLimit + 1 },
    { $unset: 'offers.pharmacyId' },
    { $project: { _id: 0, count: 1, offers: 1 } },
  ]).option({ maxTimeMS: 5000 });
  return {
    offers: groups.slice(0, groupLimit).flatMap(group => group.offers),
    hasMore: groups.length > groupLimit || groups.some(group => group.count > 2),
  };
}

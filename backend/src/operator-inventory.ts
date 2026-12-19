import type { ErrorRequestHandler } from 'express';
import { Types, type Connection } from 'mongoose';
import { z } from 'zod';
import { handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import { changeInventory, pharmacyProductId } from './inventory.ts';
import type { InventoryModels, Offer } from './models.ts';
import { batchAvailabilityStages, changeBatch, loadBatches, offerBalance } from './batches.ts';
import { batchActions, batchCommand, batchDate, batchStatus, batchTotals } from './batch-rules.ts';
import { inventoryActions, inventoryCommand, inventoryKey, InventoryError, newMedicineOffer } from './stock.ts';

const operatorCommand = inventoryCommand.omit({ actorId: true, pharmacyId: true }).strict()
  .refine(command => command.action.type !== 'publish');
const day = z.iso.date().optional();
const historyQuery = z.object({
  product: inventoryKey.optional(),
  action: z.enum([...inventoryActions, 'pickup-reservation', 'pickup-release', 'pickup-handover', ...batchActions]).optional(),
  from: day,
  to: day,
  batch: z.uuid().optional(),
  batchOnly: z.enum(['1']).optional(),
  order: z.enum(['newest', 'oldest']).default('newest'),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
}).refine(query => !query.from || !query.to || query.from <= query.to);

function dhakaMidnight(day: string) {
  return new Date(`${day}T00:00:00+06:00`);
}

const inventoryErrorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (!(error instanceof InventoryError)) return handleServiceError(error, req, res, next);
  const status = { forbidden: 403, missing: 404, conflict: 409, invalid: 422 }[error.code];
  res.status(status).json({ message: error.message });
};

export function createOperatorInventoryRouter(db: Connection, store: AccountStore, models: InventoryModels) {
  const router = writeProtectedRouter();
  router.use(async (req, res, next) => {
    const account = await store.findSignedInAccount(req);
    if (!account) {
      res.status(401).json({ message: 'Please sign in to continue.' });
      return;
    }
    if (account.role !== 'pharmacy' || account.provider?.status !== 'approved') {
      res.status(403).json({ message: 'Inventory access requires an approved pharmacy account.' });
      return;
    }
    const actorId = account._id.toString();
    const membership = await models.Membership.findOne({ actorId, active: true }).lean();
    const pharmacy = membership && await models.Pharmacy.exists({ _id: membership.pharmacyId, active: true, verified: true });
    if (!membership || !pharmacy) {
      res.status(403).json({ message: 'Your pharmacy’s inventory is unavailable.' });
      return;
    }
    res.locals.actor = { actorId, pharmacyId: membership.pharmacyId };
    next();
  });

  router.get('/', async (_req, res) => {
    const { pharmacyId } = res.locals.actor;
    const offers = await models.Offer.aggregate<Offer & { available: number }>([{ $match: { pharmacyId } }, ...batchAvailabilityStages(models),
      { $project: { productId: 1, onHand: 1, reserved: 1, pricePoisha: 1, listed: 1, removed: 1, updatedAt: 1, reorderLevel: 1, revision: 1, batchManaged: 1, available: 1, batchSummary: 1 } }]);
    const products = await models.Product.find({
      ownerPharmacyId: { $in: [null, pharmacyId] },
      $or: [{ active: true }, { _id: { $in: offers.map(offer => offer.productId) } }],
    }).select('brand generic strength form packageLabel sellingUnit active prescriptionRequired').sort({ brand: 1, strength: 1, _id: 1 }).lean();
    res.json({ offers, products });
  });

  // Read-only reconciliation preview; no migration of existing stock or historical orders.
  router.get('/batches', async (req, res) => {
    const product = inventoryKey.safeParse(req.query.product);
    if (!product.success) { res.status(400).json({ message: 'Choose a medicine.' }); return; }
    const key = { pharmacyId: res.locals.actor.pharmacyId, productId: product.data };
    const result = await db.transaction(async session => {
      const offer = await models.Offer.findOne(key).session(session).lean();
      if (!offer || offer.removed) throw new InventoryError('missing', 'Medicine not found in your inventory.');
      const lots = await loadBatches(models, key, session);
      const today = batchDate();
      const totals = batchTotals(offer, lots, today);
      const latest = await models.Movement.findOne(key).sort({ 'after.revision': -1 }).session(session).lean();
      const pending = await db.collection('pickup_orders').aggregate<{ legacy: number; tracked: number }>([
        { $match: { pharmacyId: key.pharmacyId, status: { $in: ['pending', 'confirmed', 'preparing', 'ready'] } } }, { $unwind: '$items' }, { $match: { 'items.productId': key.productId } },
        { $group: { _id: null, legacy: { $sum: { $ifNull: ['$items.legacyUnbatchedUnits', '$items.quantity'] } },
          tracked: { $sum: { $sum: '$items.batchAllocations.units' } } } },
      ], { session }).toArray();
      return { offer: offerBalance(offer), today, totals, pending: pending[0] ?? { legacy: 0, tracked: 0 }, batches: lots.map(({ pharmacyId: _pharmacy, productId: _product, ...lot }) => ({ ...lot, status: batchStatus(lot, today) })),
        ledger: latest ? { onHand: latest.after.onHand, reserved: latest.after.reserved, revision: latest.after.revision } : null };
    });
    res.set('Cache-Control', 'no-store').json(result);
  });
  router.post('/batches', async (req, res) => {
    const parsed = batchCommand.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ message: 'Check the batch number, exact expiry date, quantity and reason.' }); return; }
    // Pass the raw validated input: normalization runs once at the authoritative boundary.
    res.json(await changeBatch(db, models, res.locals.actor, req.body));
  });

  router.post('/changes', async (req, res) => {
    const result = operatorCommand.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ message: 'Check the product, price, and quantities before saving.' });
      return;
    }
    const change = await changeInventory(db, models, { ...result.data, ...res.locals.actor });
    res.json(change);
  });

  router.post('/medicines', async (req, res) => {
    const result = newMedicineOffer.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ message: 'Check the medicine details, unit price, and quantities before saving.' });
      return;
    }
    const { medicine, commandId, action } = result.data;
    const operator = res.locals.actor;
    const change = await changeInventory(db, models, {
      ...operator, commandId, action, expectedRevision: 0,
      productId: pharmacyProductId(operator.pharmacyId, medicine),
    }, medicine);
    res.json(change);
  });

  router.get('/history', async (req, res) => {
    const result = historyQuery.safeParse(req.query);
    if (!result.success) {
      res.status(400).json({ message: 'Check the history filters and date range.' });
      return;
    }
    const { product, action, from, to, order, page, batch, batchOnly } = result.data;
    const pageSize = 25;
    const until = to ? dhakaMidnight(to) : undefined;
    if (until) until.setUTCDate(until.getUTCDate() + 1);
    const filter = {
      pharmacyId: res.locals.actor.pharmacyId,
      ...(product && { productId: product }),
      ...(action && { 'action.type': action }),
      ...(batch && { 'batchChanges.after._id': batch }),
      ...(batchOnly && !batch && { $or: [{ 'action.type': { $in: batchActions } }, { 'batchChanges.0': { $exists: true } }] }),
      ...((from || until) && { occurredAt: { ...(from && { $gte: dhakaMidnight(from) }), ...(until && { $lt: until }) } }),
    };
    const direction = order === 'newest' ? -1 : 1;
    const rows = await models.Movement.find(filter).select('productId actorId action before after occurredAt batchChanges')
      .sort({ occurredAt: direction, _id: direction }).skip((page - 1) * pageSize).limit(pageSize + 1).lean();
    const items = rows.slice(0, pageSize);
    const [products, accounts] = await Promise.all([
      models.Product.find({ _id: { $in: items.map(row => row.productId) } }).select('brand strength form sellingUnit').lean(),
      store.accounts.find({ _id: { $in: items.map(row => row.actorId).filter(id => Types.ObjectId.isValid(id)) } }).select('name role').lean(),
    ]);
    const catalog = new Map(products.map(product => [product._id, product]));
    // Patients appear as "Pickup order": pharmacy history names only its own staff.
    const names = new Map(accounts.filter(account => account.role !== 'patient').map(account => [account._id.toString(), account.name]));
    res.json({
      movements: items.map(({ actorId, productId, ...row }) => ({
        ...row, productId, product: catalog.get(productId), operator: names.get(actorId) ?? (row.action.type.startsWith('pickup-') ? 'Pickup order' : 'Pharmacy operator'),
      })),
      hasMore: rows.length > pageSize,
    });
  });

  router.use(inventoryErrorHandler);
  return router;
}

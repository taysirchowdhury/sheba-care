import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import { Schema, Types, type Connection, type PipelineStage } from 'mongoose';
import { handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import { batchDate } from './batch-rules.ts';
import { catalogProductId, identityFields } from './catalog-rules.ts';
import { comparisonPageSize, comparisonQuery, comparisonSort, criteriaKey, offerId, saveComparison, savedComparisonQuery, type ComparisonCriteria } from './comparison-rules.ts';
import { publicOfferPipeline } from './inventory.ts';
import type { InventoryModels } from './models.ts';
import type { PickupStore } from './pickup.ts';

const publicProduct = 'brand generic strength form packageLabel sellingUnit active prescriptionRequired';
const collation = { locale: 'en', strength: 2 } as const;
const exactText = (value: string) => new RegExp('^' + value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i');
interface SavedComparison { accountId: string; productId: string; key: string; criteria: ComparisonCriteria; savedAt: Date }
const savedSchema = new Schema<SavedComparison>({
  accountId: { type: String, required: true },
  productId: { type: String, required: true },
  key: { type: String, required: true },
  criteria: { type: Schema.Types.Mixed, required: true },
  savedAt: { type: Date, required: true },
}, { versionKey: false });
savedSchema.index({ accountId: 1, productId: 1, key: 1 }, { unique: true });
savedSchema.index({ accountId: 1, savedAt: -1, _id: 1 });
export async function createComparisonStore(db: Connection) {
  const Saved = db.model('SavedComparison', savedSchema, 'saved_comparisons');
  await Saved.createCollection();
  await Saved.createIndexes();
  return Saved;
}

interface ComparisonOffer {
  _id: string; productId: string; pharmacyId: string; pharmacyName: string; area: string; address: string;
  sellingUnit: string; pricePoisha: number; available: number; updatedAt: Date | null; comparable: boolean; prescriptionRequired: boolean;
}
type Count = { count: number };
interface Facets {
  rows: ComparisonOffer[]; total: Count[]; areas: { _id: string }[]; comparableInStock: Count[];
  lowest: { pricePoisha: number }[]; participatingSelection: Count[];
}

/** A shared catalog ID anchors the comparison. Exact presentation matches from other records may be
 * shown only when the offer itself is public. Incompatible units stay visible but unranked.
 * The common inventory pipeline is the sole stock/price source; the F05 schedule is joined, not copied.
 */
export async function compareMedicine(models: InventoryModels, pickup: Pick<PickupStore, 'Settings'>,
  productId: string, criteria: ComparisonCriteria, page: number, now = new Date()) {
  const product = await models.Product.findOne({ _id: productId, active: true, ownerPharmacyId: null })
    .select(publicProduct).lean();
  if (!product) return null;
  // No fuzzy strength, generic-only, substitute or inferred pack matching. Use all five exact fields.
  const samePresentation = Object.fromEntries(identityFields.map(field => [field, product[field]]));
  const candidates = await models.Product.find({ active: true, ...samePresentation }).collation(collation).select('_id').lean();
  const ids = [...new Set([product._id, ...candidates.map(row => row._id)])];
  const { selected, area, stock, sort } = criteria;
  const selectedFilter: PipelineStage.Match[] = selected.length
    ? [{ $match: { _id: { $in: selected.map(id => new Types.ObjectId(id)) } } }] : [];
  const filters: PipelineStage.Match[] = [
    ...selectedFilter,
    ...(area ? [{ $match: { 'settings.area': exactText(area) } }] : []),
    ...(stock === 'in-stock' ? [{ $match: { available: { $gt: 0 } } }] : stock === 'out-of-stock' ? [{ $match: { available: 0 } }] : []),
  ];
  // Recheck current presentation inside the aggregation as catalog edits can occur between queries.
  const matchPresentation = Object.fromEntries(identityFields.map(field => ['product.' + field, exactText(product[field])]));
  const projection = {
    _id: { $toString: '$_id' }, productId: 1, pharmacyId: 1, pharmacyName: 1, area: '$settings.area',
    address: '$settings.address', sellingUnit: '$product.sellingUnit', pricePoisha: 1, available: 1,
    updatedAt: { $ifNull: ['$updatedAt', null] }, comparable: 1,
    prescriptionRequired: { $or: [{ $eq: ['$product.prescriptionRequired', true] }, product.prescriptionRequired === true] },
  };
  const [result] = await models.Offer.aggregate<Facets>([
    ...publicOfferPipeline(models, [], batchDate(now), ids),
    { $match: { ...matchPresentation, pricePoisha: { $type: 'number', $gte: 1, $lte: 1_000_000_000 },
      $expr: { $eq: ['$pricePoisha', { $trunc: '$pricePoisha' }] } } },
    { $lookup: { from: pickup.Settings.collection.name, localField: 'pharmacyId', foreignField: '_id', as: 'settings' } },
    { $unwind: '$settings' },
    // Same participation rule as F05: a verified active pharmacy publishing at least one pickup window.
    { $match: { 'settings.week': { $elemMatch: { 'pickup.0': { $exists: true } } } } },
    { $set: { pharmacyName: '$pharmacy.name', area: '$settings.area',
      comparable: { $regexMatch: { input: '$product.sellingUnit', regex: exactText(product.sellingUnit) } } } },
    { $set: { rankedPrice: { $cond: ['$comparable', '$pricePoisha', null] }, rankedStock: { $cond: ['$comparable', '$available', null] } } },
    { $facet: {
      rows: [...filters, { $sort: comparisonSort(sort) }, { $skip: (page - 1) * comparisonPageSize }, { $limit: comparisonPageSize }, { $project: projection }],
      total: [...filters, { $count: 'count' }],
      areas: [...selectedFilter, { $group: { _id: '$settings.area' } }, { $sort: { _id: 1 } }],
      comparableInStock: [...filters, { $match: { comparable: true, available: { $gt: 0 } } }, { $count: 'count' }],
      lowest: [...filters, { $match: { comparable: true, available: { $gt: 0 } } }, { $sort: { pricePoisha: 1 } }, { $limit: 1 }, { $project: { _id: 0, pricePoisha: 1 } }],
      participatingSelection: [...selectedFilter, { $count: 'count' }],
    } },
  ]).option({ maxTimeMS: 8000 });
  return { product, offers: result?.rows ?? [], total: result?.total[0]?.count ?? 0,
    areas: result?.areas.map(row => row._id) ?? [],
    comparableInStock: result?.comparableInStock[0]?.count ?? 0,
    lowestAvailablePricePoisha: result?.lowest[0]?.pricePoisha ?? null,
    missingSelected: selected.length ? Math.max(0, selected.length - (result?.participatingSelection[0]?.count ?? 0)) : 0,
    page, pageSize: comparisonPageSize, checkedAt: now.toISOString() };
}

export function createComparisonRouter(store: AccountStore, models: InventoryModels,
  pickup: Pick<PickupStore, 'Settings'>, Saved: Awaited<ReturnType<typeof createComparisonStore>>) {
  const router = writeProtectedRouter();
  router.get('/catalog/products/:id/comparison', async (req, res) => {
    const id = catalogProductId.safeParse(req.params.id), query = comparisonQuery.safeParse(req.query);
    if (!id.success || !query.success) { res.status(400).json({ message: 'Check the medicine and comparison filters.' }); return; }
    const { page, ...criteria } = query.data;
    const result = await compareMedicine(models, pickup, id.data, criteria, page);
    if (!result) { res.status(404).json({ message: 'This medicine is no longer in the public catalog.' }); return; }
    res.json(result);
  });
  const patientOnly: RequestHandler = async (req, res, next) => {
    const account = await store.findSignedInAccount(req);
    if (account?.role !== 'patient') { res.status(account ? 403 : 401).json({ message: 'Sign in with a patient account to manage comparisons.' }); return; }
    res.locals.accountId = account._id.toString();
    next();
  };
  router.get('/saved-comparisons', patientOnly, async (req, res) => {
    const query = savedComparisonQuery.safeParse(req.query);
    if (!query.success) { res.status(400).json({ message: 'Check the page number.' }); return; }
    const page = query.data.page;
    const rows = await Saved.find({ accountId: res.locals.accountId }).sort({ savedAt: -1, _id: 1 })
      .skip((page - 1) * comparisonPageSize).limit(comparisonPageSize + 1).lean();
    const products = await models.Product.find({ _id: { $in: rows.map(row => row.productId) }, ownerPharmacyId: null }).select(publicProduct).lean();
    const byId = new Map(products.map(product => [product._id, product]));
    res.json({ comparisons: rows.slice(0, comparisonPageSize).map(row => ({
      _id: row._id.toString(), productId: row.productId, product: byId.get(row.productId) ?? null,
      criteria: row.criteria, savedAt: row.savedAt,
    })), hasMore: rows.length > comparisonPageSize });
  });
  router.post('/saved-comparisons', patientOnly, async (req, res) => {
    const parsed = saveComparison.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ message: 'Check the medicine and saved comparison criteria.' }); return; }
    const { productId, criteria } = parsed.data;
    // Validate shortlist against the current public product, ignoring area/stock filters so selection across pages is allowed.
    const result = await compareMedicine(models, pickup, productId, { ...criteria, area: '', stock: 'all' }, 1);
    if (!result) { res.status(404).json({ message: 'This medicine is no longer in the public catalog.' }); return; }
    if (result.missingSelected) { res.status(409).json({ message: 'Some selected offers are no longer public. Refresh the comparison and select again.' }); return; }
    const key = createHash('sha256').update(criteriaKey(criteria)).digest('hex');
    const filter = { accountId: res.locals.accountId, productId, key };
    try {
      await Saved.updateOne(filter, { $setOnInsert: { criteria, savedAt: new Date() } }, { upsert: true });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000 || !await Saved.exists(filter)) throw error;
    }
    res.status(204).end();
  });
  router.delete('/saved-comparisons/:id', patientOnly, async (req, res) => {
    const id = offerId.safeParse(req.params.id);
    if (!id.success) { res.status(400).json({ message: 'Invalid saved comparison.' }); return; }
    await Saved.deleteOne({ _id: new Types.ObjectId(id.data), accountId: res.locals.accountId });
    res.status(204).end();
  });
  router.use(handleServiceError);
  return router;
}

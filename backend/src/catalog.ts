import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { Schema, Types, type Connection } from 'mongoose';
import { handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import type { InventoryModels } from './models.ts';
import {
  adminCatalogQuery, catalogFilter, catalogProductId, catalogSearch, changeStatus, correctProduct, createProduct,
  arrangeFavorites, escapeRegex, favoriteRequest, favoritesQuery, identityKey, promoteProduct, revisionFilter, type CatalogAction,
} from './catalog-rules.ts';

// F02: Medicine Catalog and Formulation-Aware Search.

interface Favorite { accountId: string; productId: string; createdAt: Date }
interface CatalogChange {
  productId: string;
  actorId: string;
  action: CatalogAction;
  reason?: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  at: Date;
}

interface CatalogRecord {
  _id: string;
  brand: string;
  generic: string;
  strength: string;
  form: string;
  packageLabel: string;
  sellingUnit: string;
  active: boolean;
  ownerPharmacyId?: string;
  prescriptionRequired?: boolean;
  revision?: number;
}

const favorite = new Schema<Favorite>({
  accountId: { type: String, required: true },
  productId: { type: String, required: true },
  createdAt: { type: Date, required: true },
}, { versionKey: false });
favorite.index({ accountId: 1, productId: 1 }, { unique: true });
favorite.index({ accountId: 1, createdAt: -1 });

const catalogChange = new Schema<CatalogChange>({
  productId: { type: String, required: true },
  actorId: { type: String, required: true },
  action: { type: String, required: true },
  reason: String,
  before: { type: Schema.Types.Mixed, default: null },
  after: { type: Schema.Types.Mixed, required: true },
  at: { type: Date, required: true },
}, { versionKey: false });
catalogChange.index({ productId: 1, at: -1 });

const publicFields = 'brand generic strength form packageLabel sellingUnit active prescriptionRequired';
const pageSize = 24;
const conflict = 'This medicine changed while you were editing. Reload it and try again.';
const duplicate = 'The catalog already has a medicine with this brand, generic name, strength, form and package size.';

class CatalogError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const catalogErrorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (error instanceof CatalogError) {
    res.status(error.status).json({ message: error.message });
    return;
  }
  if ((error as { code?: number }).code === 11000) {
    res.status(409).json({ message: duplicate });
    return;
  }
  handleServiceError(error, req, res, next);
};

export async function createCatalogStore(db: Connection, models: InventoryModels) {
  const Favorites = db.model('FavoriteProduct', favorite, 'favorite_products');
  const Changes = db.model('CatalogChange', catalogChange, 'catalog_changes');
  await Promise.all([Favorites.createCollection(), Changes.createCollection()]);
  await Promise.all([Favorites.createIndexes(), Changes.createIndexes(), models.Product.createIndexes()]);

  // Shared records created before F02 (for example demo data) get an identity key so duplicates are caught.
  const unkeyed = await models.Product.find({ ownerPharmacyId: null, identityKey: { $exists: false } })
    .select('brand generic strength form packageLabel').lean();
  for (const product of unkeyed) {
    try {
      await models.Product.updateOne({ _id: product._id }, { $set: { identityKey: identityKey(product) } });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      console.warn(`Catalog product ${product._id} duplicates another record; review it in Catalog management.`);
    }
  }
  return { Favorites, Changes };
}
type CatalogStore = Awaited<ReturnType<typeof createCatalogStore>>;

/** Public search and product details, plus patient favorites. */
export function createCatalogRouter(store: AccountStore, models: InventoryModels, { Favorites }: CatalogStore) {
  const router = writeProtectedRouter();

  router.get('/products', async (req, res) => {
    const result = catalogSearch.safeParse(req.query);
    if (!result.success) {
      res.status(400).json({ message: 'Check the search text and filters.' });
      return;
    }
    const rows = await models.Product.find(catalogFilter(result.data)).select(publicFields)
      .sort({ brand: 1, strength: 1, form: 1, _id: 1 })
      .skip((result.data.page - 1) * pageSize).limit(pageSize + 1).lean();
    res.json({ products: rows.slice(0, pageSize), hasMore: rows.length > pageSize });
  });

  router.get('/filters', async (_req, res) => {
    const shared = { active: true, ownerPharmacyId: null };
    const [forms, strengths, packages] = await Promise.all([
      models.Product.distinct('form', shared), models.Product.distinct('strength', shared),
      models.Product.distinct('packageLabel', shared),
    ]);
    const sorted = (values: string[]) => values.sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));
    res.json({ forms: sorted(forms), strengths: sorted(strengths), packages: sorted(packages) });
  });

  router.get('/products/:id', async (req, res) => {
    const id = catalogProductId.safeParse(req.params.id);
    const product = id.success
      && await models.Product.findOne({ _id: id.data, active: true, ownerPharmacyId: null }).select(publicFields).lean();
    if (!product) {
      res.status(404).json({ message: 'This medicine is not in the catalog.' });
      return;
    }
    // Other presentations are shown only so patients can tell products apart; they are never presented as substitutes.
    const related = await models.Product.find({
      _id: { $ne: product._id }, active: true, ownerPharmacyId: null,
      $or: [
        { brand: new RegExp(`^${escapeRegex(product.brand)}$`, 'i') },
        { generic: new RegExp(`^${escapeRegex(product.generic)}$`, 'i') },
      ],
    }).select(publicFields).sort({ brand: 1, strength: 1, _id: 1 }).limit(12).lean();
    res.json({ product, related });
  });

  const patientOnly: RequestHandler = async (req, res, next) => {
    const account = await store.findSignedInAccount(req);
    if (account?.role !== 'patient') {
      res.status(account ? 403 : 401).json({ message: 'Sign in with a patient account to save favorites.' });
      return;
    }
    res.locals.accountId = account._id.toString();
    next();
  };

  router.get('/favorites', patientOnly, async (req, res) => {
    const query = favoritesQuery.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ message: 'Check the search text and sort order.' });
      return;
    }
    const saved = await Favorites.find({ accountId: res.locals.accountId }).sort({ createdAt: -1 }).limit(200).lean();
    const products = await models.Product.find({ _id: { $in: saved.map(row => row.productId) }, ownerPharmacyId: null })
      .select(publicFields).lean();
    const byId = new Map(products.map(product => [product._id, product]));
    const all = saved.flatMap(row => {
      const product = byId.get(row.productId);
      return product ? [{ ...product, savedAt: row.createdAt }] : [];
    });
    const favorites = arrangeFavorites(all, query.data);
    res.json({ favorites, total: all.length });
  });

  router.post('/favorites', patientOnly, async (req, res) => {
    const result = favoriteRequest.safeParse(req.body);
    const product = result.success
      && await models.Product.exists({ _id: result.data.productId, active: true, ownerPharmacyId: null });
    if (!result.success || !product) {
      res.status(404).json({ message: 'This medicine is not in the catalog.' });
      return;
    }
    await Favorites.updateOne({ accountId: res.locals.accountId, productId: result.data.productId }, {
      $setOnInsert: { createdAt: new Date() },
    }, { upsert: true });
    res.status(204).end();
  });

  router.post('/favorites/:id/remove', patientOnly, async (req, res) => {
    const id = catalogProductId.safeParse(req.params.id);
    if (id.success) await Favorites.deleteOne({ accountId: res.locals.accountId, productId: id.data });
    res.status(204).end();
  });

  router.use(catalogErrorHandler);
  return router;
}

/** Administrator catalog management: create, correct, archive or restore, and promote pharmacy entries. */
export function createCatalogAdminRouter(
  db: Connection, store: AccountStore, models: InventoryModels, { Changes }: CatalogStore,
) {
  const router = writeProtectedRouter();
  router.use(async (req, res, next) => {
    const account = await store.findSignedInAccount(req);
    if (account?.role !== 'admin') {
      res.status(account ? 403 : 401).json({ message: 'Sign in with an administrator account.' });
      return;
    }
    res.locals.actorId = account._id.toString();
    next();
  });

  const fields = (product: Omit<CatalogRecord, '_id'>) => {
    const { brand, generic, strength, form, packageLabel, sellingUnit, active, ownerPharmacyId, prescriptionRequired } = product;
    return { brand, generic, strength, form, packageLabel, sellingUnit, active, prescriptionRequired: prescriptionRequired === true, ...(ownerPharmacyId ? { ownerPharmacyId } : {}) };
  };

  router.get('/products', async (req, res) => {
    const result = adminCatalogQuery.safeParse(req.query);
    if (!result.success) {
      res.status(400).json({ message: 'Check the search text and status.' });
      return;
    }
    const { q, status, page } = result.data;
    const pattern = q && new RegExp(escapeRegex(q), 'i');
    const filter = {
      ...(status === 'submitted'
        ? { ownerPharmacyId: { $ne: null }, active: true }
        : { ownerPharmacyId: null, active: status === 'active' }),
      ...(pattern && { $or: [{ brand: pattern }, { generic: pattern }] }),
    };
    const rows = await models.Product.find(filter).select(`${publicFields} ownerPharmacyId revision`)
      .sort({ brand: 1, strength: 1, _id: 1 }).skip((page - 1) * 50).limit(51).lean();
    const items = rows.slice(0, 50);
    const pharmacies = await models.Pharmacy.find({ _id: { $in: items.flatMap(row => row.ownerPharmacyId ?? []) } })
      .select('name').lean();
    const names = new Map(pharmacies.map(pharmacy => [pharmacy._id, pharmacy.name]));
    res.json({
      products: items.map(row => ({
        ...row, revision: row.revision ?? 0,
        ...(row.ownerPharmacyId && { pharmacyName: names.get(row.ownerPharmacyId) ?? 'Pharmacy' }),
      })),
      hasMore: rows.length > 50,
    });
  });

  router.get('/products/:id/history', async (req, res) => {
    const id = catalogProductId.safeParse(req.params.id);
    if (!id.success) {
      res.status(404).json({ message: 'This medicine is not in the catalog.' });
      return;
    }
    const changes = await Changes.find({ productId: id.data }).sort({ at: -1, _id: -1 }).limit(50).lean();
    const actors = await store.accounts.find({
      _id: { $in: changes.map(change => change.actorId).filter(actor => Types.ObjectId.isValid(actor)) },
    }).select('name').lean();
    const names = new Map(actors.map(actor => [actor._id.toString(), actor.name]));
    res.json({
      changes: changes.map(({ actorId, ...change }) => ({ ...change, actor: names.get(actorId) ?? 'Administrator' })),
    });
  });

  router.post('/products', async (req, res) => {
    const result = createProduct.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ message: 'Fill in every medicine detail.' });
      return;
    }
    const { medicine, prescriptionRequired } = result.data;
    const _id = `med-${randomUUID()}`;
    await db.transaction(async session => {
      const product = { ...medicine, active: true, identityKey: identityKey(medicine), revision: 1, prescriptionRequired: prescriptionRequired === true };
      await models.Product.create([{ _id, ...product }], { session });
      await Changes.create([{
        productId: _id, actorId: res.locals.actorId, action: 'create', before: null, after: fields(product), at: new Date(),
      }], { session });
    });
    res.status(201).json({ id: _id });
  });

  /**
   * Applies one catalog edit in a transaction: checks the expected revision, writes the product,
   * and records who changed what. `makeShared` removes the pharmacy owner (promotion).
   */
  async function change(
    id: string, expected: number, actorId: string, action: CatalogAction, reason: string,
    update: (current: CatalogRecord) => Record<string, unknown>,
    { scope = { ownerPharmacyId: null }, makeShared = false }: { scope?: object; makeShared?: boolean } = {},
  ) {
    await db.transaction(async session => {
      const current = await models.Product.findOne({ _id: id, ...scope }).session(session).lean() as CatalogRecord | null;
      if (!current) throw new CatalogError(404, 'This medicine is not in the catalog.');
      if ((current.revision ?? 0) !== expected) throw new CatalogError(409, conflict);
      const set = update(current);
      // Existing stock and historical prices must not silently change units or identity.
      // Corrections that only normalize wording remain possible.
      const next = { ...current, ...set } as CatalogRecord;
      const identityChanged = identityKey(next) !== identityKey(current) ||
        next.sellingUnit.trim().toLowerCase() !== current.sellingUnit.trim().toLowerCase();
      if (identityChanged && await models.Offer.exists({ productId: id }).session(session)) {
        throw new CatalogError(409, 'This medicine has inventory history. Create a new catalog product for a different identity or selling unit.');
      }
      if (action === 'archive' && await models.Offer.exists({ productId: id, reserved: { $gt: 0 } }).session(session)) {
        throw new CatalogError(409, 'Outstanding pickup reservations must be resolved before archiving this medicine.');
      }
      const written = await models.Product.updateOne(
        { _id: id, ...revisionFilter(expected) },
        { $set: { ...set, revision: expected + 1 }, ...(makeShared && { $unset: { ownerPharmacyId: 1 } }) },
        { session },
      );
      if (written.matchedCount !== 1) throw new CatalogError(409, conflict);
      const after: CatalogRecord = { ...current, ...set };
      if (makeShared) delete after.ownerPharmacyId;
      await Changes.create([{
        productId: id, actorId, action, reason, before: fields(current), after: fields(after), at: new Date(),
      }], { session });
    });
  }

  router.post('/products/:id', async (req, res) => {
    const id = catalogProductId.safeParse(req.params.id);
    const result = correctProduct.safeParse(req.body);
    if (!id.success || !result.success) {
      res.status(400).json({ message: 'Fill in every medicine detail and explain the correction.' });
      return;
    }
    const { revision, medicine, reason, prescriptionRequired } = result.data;
    await change(id.data, revision, res.locals.actorId, 'correct', reason, () => ({
      ...medicine, identityKey: identityKey(medicine), ...(prescriptionRequired !== undefined && { prescriptionRequired }),
    }));
    res.status(204).end();
  });

  router.post('/products/:id/status', async (req, res) => {
    const id = catalogProductId.safeParse(req.params.id);
    const result = changeStatus.safeParse(req.body);
    if (!id.success || !result.success) {
      res.status(400).json({ message: 'Choose archive or restore and enter a reason.' });
      return;
    }
    const { revision, active, reason } = result.data;
    await change(id.data, revision, res.locals.actorId, active ? 'restore' : 'archive', reason, current => {
      if (current.active === active) throw new CatalogError(409, conflict);
      return { active };
    });
    res.status(204).end();
  });

  // A pharmacy-private entry becomes a shared catalog product with the same ID, so its stock and offers carry over.
  router.post('/products/:id/promote', async (req, res) => {
    const id = catalogProductId.safeParse(req.params.id);
    const result = promoteProduct.safeParse(req.body);
    if (!id.success || !result.success) {
      res.status(400).json({ message: 'Enter a reason for adding this medicine to the shared catalog.' });
      return;
    }
    const { revision, reason } = result.data;
    await change(id.data, revision, res.locals.actorId, 'promote', reason, current => ({
      identityKey: identityKey(current),
    }), { scope: { ownerPharmacyId: { $ne: null }, active: true }, makeShared: true });
    res.status(204).end();
  });

  router.use(catalogErrorHandler);
  return router;
}

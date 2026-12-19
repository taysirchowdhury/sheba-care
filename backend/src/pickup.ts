import { createHash, randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { Schema, type Connection, type ClientSession } from 'mongoose';
import { handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import type { InventoryModels, Offer } from './models.ts';
import { allocateTrackedStock, batchAvailabilityStages, offerBalance } from './batches.ts';
import { batchDate, type BatchAllocation } from './batch-rules.ts';
import { InventoryError } from './stock.ts';
import { escapeRegex } from './catalog-rules.ts';
import {
  addToCart, checkoutInput, choosePickup, closureInput, isParticipating, isValidSlot, maxCartItems, openStatus,
  pickupReference, pickupSettingsInput, pickupSlots, pharmacyId as pharmacyIdSchema, reviewCart, setQuantity,
  cartProductId, unconfirmedPrices, type CartItem, type Closure, type DaySchedule, type LiveOffer,
} from './pickup-rules.ts';

// F05: Pharmacy discovery, the medicine cart and pickup ordering.

interface PickupSettings {
  _id: string; // the pharmacy id
  area: string;
  address: string;
  leadTimeMinutes: number;
  week: DaySchedule[];
  closures: Closure[];
  revision: number;
  updatedAt: Date;
  updatedBy: string;
  checkoutEpoch?: number;
}
interface Cart { version?: string | null; accountId: string; pharmacyId: string | null; items: (CartItem & { addedAt: Date })[]; pickupAt: Date | null; updatedAt: Date }
interface OrderLine {
  productId: string; brand: string; generic: string; strength: string; form: string; packageLabel: string; sellingUnit: string;
  quantity: number; unitPricePoisha: number; lineTotalPoisha: number;
  batchAllocations?: BatchAllocation[]; legacyUnbatchedUnits?: number;
}
interface PickupOrder {
  reference: string;
  checkoutId: string;
  checkoutFingerprint?: string;
  accountId: string;
  patientName: string;
  pharmacyId: string;
  pharmacyName: string;
  pharmacyAddress: string;
  items: OrderLine[];
  totalPoisha: number;
  pickupAt: Date;
  status: 'pending';
  paymentMethod: 'pay-at-pharmacy';
  statusHistory: { status: string; at: Date; by: string }[];
  createdAt: Date;
}

const closureSchema = new Schema<Closure>({
  _id: String, from: { type: Date, required: true }, to: { type: Date, required: true }, reason: { type: String, required: true },
}, { versionKey: false });
const settingsSchema = new Schema<PickupSettings>({
  _id: String,
  area: { type: String, required: true },
  address: { type: String, required: true },
  leadTimeMinutes: { type: Number, required: true },
  week: { type: Schema.Types.Mixed, required: true },
  closures: { type: [closureSchema], default: [] },
  revision: { type: Number, required: true },
  updatedAt: { type: Date, required: true },
  updatedBy: { type: String, required: true },
  checkoutEpoch: Number,
}, { versionKey: false });
settingsSchema.index({ area: 1 }, { collation: { locale: 'en', strength: 2 } });

const cartSchema = new Schema<Cart>({
  accountId: { type: String, required: true, unique: true },
  version: String,
  pharmacyId: { type: String, default: null },
  items: [{ _id: false, productId: String, quantity: Number, seenPricePoisha: Number, addedAt: Date }],
  pickupAt: { type: Date, default: null },
  updatedAt: { type: Date, required: true },
}, { versionKey: false });

const orderSchema = new Schema<PickupOrder>({
  reference: { type: String, required: true, unique: true },
  checkoutId: { type: String, required: true },
  checkoutFingerprint: String,
  accountId: { type: String, required: true },
  patientName: { type: String, required: true },
  pharmacyId: { type: String, required: true },
  pharmacyName: { type: String, required: true },
  pharmacyAddress: { type: String, required: true },
  items: [{
    _id: false, productId: String, brand: String, generic: String, strength: String, form: String, packageLabel: String,
    sellingUnit: String, quantity: Number, unitPricePoisha: Number, lineTotalPoisha: Number,
    batchAllocations: { type: [{ _id: false, batchId: String, units: Number }], default: undefined }, legacyUnbatchedUnits: Number,
  }],
  totalPoisha: { type: Number, required: true },
  pickupAt: { type: Date, required: true },
  status: { type: String, required: true },
  paymentMethod: { type: String, required: true },
  statusHistory: [{ _id: false, status: String, at: Date, by: String }],
  createdAt: { type: Date, required: true },
}, { versionKey: false });
orderSchema.index({ accountId: 1, checkoutId: 1 }, { unique: true });
orderSchema.index({ accountId: 1, createdAt: -1 });
orderSchema.index({ pharmacyId: 1, status: 1, pickupAt: 1 });

export class PickupError extends Error {
  readonly status: number;
  readonly details?: object;
  constructor(status: number, message: string, details?: object) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const pickupErrorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (error instanceof PickupError) {
    res.status(error.status).json({ message: error.message, ...error.details });
    return;
  }
  if (error instanceof InventoryError) { res.status(error.code === 'invalid' ? 422 : 409).json({ message: error.message }); return; }
  handleServiceError(error, req, res, next);
};

const defaultWeek = (): DaySchedule[] => Array.from({ length: 7 }, (_, day) => ({
  day, open: day === 5 ? null : { start: '09:00', end: '21:00' }, pickup: day === 5 ? [] : [{ start: '10:00', end: '20:00' }],
}));
const productFields = 'brand generic strength form packageLabel sellingUnit active ownerPharmacyId';

export async function createPickupStore(db: Connection, models: InventoryModels, store: AccountStore) {
  const Settings = db.model('PharmacyPickupSettings', settingsSchema, 'pharmacy_pickup_settings');
  const Carts = db.model('PatientCart', cartSchema, 'patient_carts');
  const Orders = db.model('PickupOrder', orderSchema, 'pickup_orders');
  await Promise.all([Settings.createCollection(), Carts.createCollection(), Orders.createCollection()]);
  await Promise.all([Settings.createIndexes(), Carts.createIndexes(), Orders.createIndexes()]);
  // Legacy carts receive an account-scoped version before they can be checked out.
  await Carts.updateMany({ version: null }, { $set: { version: randomUUID() } });

  /** A pharmacy patients can order from: verified, active, and publishing pickup windows. */
  async function participatingPharmacy(pharmacyId: string) {
    const [pharmacy, settings] = await Promise.all([
      models.Pharmacy.findOne({ _id: pharmacyId, verified: true, active: true }).select('name').lean(),
      Settings.findById(pharmacyId).lean(),
    ]);
    return pharmacy && settings && isParticipating(settings.week) ? { pharmacy, settings } : null;
  }

  /**
   * Current sellable offers for products at one pharmacy. Uses F01's inventory records directly, so there is no
   * separate stock balance: listed, priced, not removed, active product, and units not already reserved.
   */
  async function liveOffers(pharmacyId: string, productIds?: string[], session?: ClientSession, day = batchDate()) {
    const offers = await models.Offer.aggregate<Offer & { _id: import('mongoose').Types.ObjectId; available: number }>([{ $match: {
      pharmacyId, listed: true, removed: { $ne: true }, pricePoisha: { $gt: 0 },
      ...(productIds && { productId: { $in: productIds } }),
    } }, ...batchAvailabilityStages(models, day)]).session(session ?? null);
    const products = await models.Product.find({
      _id: { $in: offers.map(offer => offer.productId) }, active: true, ownerPharmacyId: { $in: [null, pharmacyId] },
    }).select(productFields).session(session ?? null).lean();
    const byId = new Map(products.map(product => [product._id, product]));
    const result = new Map<string, LiveOffer & { product: (typeof products)[number]; updatedAt: Date; balance: (typeof offers)[number] }>();
    for (const offer of offers) {
      const product = byId.get(offer.productId);
      if (product) {
        result.set(offer.productId, {
          pricePoisha: offer.pricePoisha!, available: offer.available, product, updatedAt: offer.updatedAt, balance: offer,
        });
      }
    }
    return result;
  }

  return { Settings, Carts, Orders, participatingPharmacy, liveOffers, store, models, db };
}
type PickupStore = Awaited<ReturnType<typeof createPickupStore>>;

function publicSchedule(settings: PickupSettings, now: Date) {
  const status = openStatus(settings, now);
  const slots = pickupSlots(settings, now);
  return {
    area: settings.area,
    address: settings.address,
    openNow: status.open,
    todayHours: status.todayHours,
    closedFor: status.closure ? { reason: status.closure.reason, until: status.closure.to } : null,
    nextPickupAt: slots[0] ?? null,
  };
}

/** Public: find participating pharmacies and see their hours, pickup times and offers. */
export function createPharmacyDiscoveryRouter({ Settings, models, participatingPharmacy, liveOffers }: PickupStore) {
  const router = writeProtectedRouter();

  router.get('/', async (req, res) => {
    const area = typeof req.query.area === 'string' ? req.query.area.trim().slice(0, 60) : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : '';
    const now = new Date();
    const [settings, pharmacies] = await Promise.all([
      Settings.find({}).lean(),
      models.Pharmacy.find({ verified: true, active: true }).select('name').lean(),
    ]);
    const names = new Map(pharmacies.map(pharmacy => [pharmacy._id, pharmacy.name]));
    const participating = settings.filter(item => names.has(item._id) && isParticipating(item.week));
    const areaPattern = area && new RegExp(escapeRegex(area), 'i');
    const textPattern = q && new RegExp(escapeRegex(q), 'i');
    const shown = participating.filter(item => (!areaPattern || areaPattern.test(item.area)) &&
      (!textPattern || textPattern.test(names.get(item._id)!) || textPattern.test(item.address)));
    res.json({
      areas: [...new Set(participating.map(item => item.area))].sort((a, b) => a.localeCompare(b)),
      pharmacies: shown.map(item => ({ id: item._id, name: names.get(item._id)!, ...publicSchedule(item, now) }))
        .sort((a, b) => a.area.localeCompare(b.area) || a.name.localeCompare(b.name)),
    });
  });

  router.get('/:id', async (req, res) => {
    const id = pharmacyIdSchema.safeParse(req.params.id);
    const found = id.success && await participatingPharmacy(id.data);
    if (!found) throw new PickupError(404, 'This pharmacy is not taking pickup orders.');
    const { pharmacy, settings } = found;
    const now = new Date();
    res.json({
      id: pharmacy._id, name: pharmacy.name, ...publicSchedule(settings, now),
      leadTimeMinutes: settings.leadTimeMinutes,
      week: settings.week,
      closures: settings.closures.filter(closure => closure.to > now).map(({ from, to, reason }) => ({ from, to, reason })),
      pickupSlots: pickupSlots(settings, now),
    });
  });

  router.get('/:id/offers', async (req, res) => {
    const id = pharmacyIdSchema.safeParse(req.params.id);
    if (!id.success || !await participatingPharmacy(id.data)) throw new PickupError(404, 'This pharmacy is not taking pickup orders.');
    const offers = await liveOffers(id.data);
    res.json({
      offers: [...offers.entries()].map(([productId, offer]) => {
        const { brand, generic, strength, form, packageLabel, sellingUnit } = offer.product;
        return { productId, brand, generic, strength, form, packageLabel, sellingUnit, pricePoisha: offer.pricePoisha, available: offer.available, updatedAt: offer.updatedAt };
      }).sort((a, b) => `${a.brand} ${a.strength}`.localeCompare(`${b.brand} ${b.strength}`, 'en', { numeric: true })),
    });
  });

  router.use(pickupErrorHandler);
  return router;
}

/** Reuses the F01 rule: an approved pharmacy account with an active membership of a verified pharmacy. */
function pharmacyOperator({ store, models }: PickupStore): RequestHandler {
  return async (req, res, next) => {
    const account = await store.findSignedInAccount(req);
    if (!account) {
      res.status(401).json({ message: 'Please sign in to continue.' });
      return;
    }
    if (account.role !== 'pharmacy' || account.provider?.status !== 'approved') {
      res.status(403).json({ message: 'Pickup settings require an approved pharmacy account.' });
      return;
    }
    const actorId = account._id.toString();
    const membership = await models.Membership.findOne({ actorId, active: true }).lean();
    const pharmacy = membership && await models.Pharmacy.exists({ _id: membership.pharmacyId, active: true, verified: true });
    if (!membership || !pharmacy) {
      res.status(403).json({ message: 'Your pharmacy’s pickup settings are unavailable.' });
      return;
    }
    res.locals.actor = { actorId, pharmacyId: membership.pharmacyId, location: account.provider.location };
    next();
  };
}

/** Pharmacy operators: opening hours, pickup windows, preparation lead time, closures, and incoming orders. */
export function createPharmacyPickupRouter(pickup: PickupStore) {
  const { Settings, Orders } = pickup;
  const router = writeProtectedRouter();
  router.use(pharmacyOperator(pickup));

  router.get('/settings', async (_req, res) => {
    const { pharmacyId, location } = res.locals.actor;
    const settings = await Settings.findById(pharmacyId).lean();
    const now = new Date();
    res.json({
      settings: settings ?? {
        area: '', address: location ?? '', leadTimeMinutes: 60, week: defaultWeek(), closures: [], revision: 0,
      },
      published: Boolean(settings && isParticipating(settings.week)),
      upcomingSlots: settings ? pickupSlots(settings, now).slice(0, 6) : [],
    });
  });

  router.post('/settings', async (req, res) => {
    const result = pickupSettingsInput.safeParse(req.body);
    if (!result.success) {
      const message = result.error.issues.find(issue => issue.path[0] === 'week')?.message;
      throw new PickupError(400, message && message !== 'Invalid input' ? message : 'Check the area, address, lead time and weekly hours.');
    }
    const { revision, ...values } = result.data;
    const { pharmacyId, actorId } = res.locals.actor;
    const set = { ...values, revision: revision + 1, updatedAt: new Date(), updatedBy: actorId };
    if (revision === 0) {
      try {
        await Settings.create({ _id: pharmacyId, ...set, closures: [] });
      } catch (error) {
        if ((error as { code?: number }).code === 11000) throw new PickupError(409, 'These settings changed. Reload and try again.');
        throw error;
      }
    } else {
      await pickup.db.transaction(async session => {
        const current = await Settings.findOne({ _id: pharmacyId, revision }).session(session).lean();
        if (!current) throw new PickupError(409, 'These settings changed. Reload and try again.');
        const now = new Date();
        const pending = await Orders.find({ pharmacyId, status: 'pending', pickupAt: { $gte: now } }).select('pickupAt').session(session).lean();
        if (pending.some(order => !isValidSlot({ ...values, leadTimeMinutes: 0, closures: current.closures }, order.pickupAt, now))) {
          throw new PickupError(409, 'These hours would invalidate a pending pickup order. Keep its pickup time available.');
        }
        const written = await Settings.updateOne({ _id: pharmacyId, revision }, { $set: set }, { session });
        if (written.matchedCount !== 1) throw new PickupError(409, 'These settings changed. Reload and try again.');
      });
    }
    res.json({ revision: revision + 1 });
  });

  router.post('/closures', async (req, res) => {
    const result = closureInput.safeParse(req.body);
    if (!result.success) throw new PickupError(400, result.error.issues[0]?.message ?? 'Check the closure dates and reason.');
    const from = new Date(result.data.from);
    const to = new Date(result.data.to);
    if (to <= new Date()) throw new PickupError(400, 'The closure must end in the future.');
    const { pharmacyId, actorId } = res.locals.actor;
    const closure = { _id: randomUUID(), from, to, reason: result.data.reason };
    await pickup.db.transaction(async session => {
      const pending = await Orders.exists({ pharmacyId, status: 'pending', pickupAt: { $lt: to, $gt: new Date(from.getTime() - 30 * 60_000) } }).session(session);
      if (pending) throw new PickupError(409, 'This closure overlaps a pending pickup order.');
      const written = await Settings.updateOne({ _id: pharmacyId }, {
        $push: { closures: closure }, $inc: { revision: 1 }, $set: { updatedAt: new Date(), updatedBy: actorId },
      }, { session });
      if (written.matchedCount !== 1) throw new PickupError(409, 'Save your pickup settings before adding a closure.');
    });
    res.status(201).json({ id: closure._id });
  });

  router.post('/closures/:id/remove', async (req, res) => {
    const { pharmacyId, actorId } = res.locals.actor;
    await Settings.updateOne({ _id: pharmacyId, 'closures._id': String(req.params.id) }, {
      $pull: { closures: { _id: String(req.params.id) } }, $inc: { revision: 1 }, $set: { updatedAt: new Date(), updatedBy: actorId },
    });
    res.status(204).end();
  });

  // Read-only list of incoming pickup orders; confirming and handing them over is F10 (Module 3).
  router.get('/orders', async (_req, res) => {
    const orders = await Orders.find({ pharmacyId: res.locals.actor.pharmacyId })
      .select('-checkoutId -checkoutFingerprint -accountId').sort({ pickupAt: 1 }).limit(100).lean();
    res.json({ orders });
  });

  router.use(pickupErrorHandler);
  return router;
}

const patientOnly = (store: AccountStore): RequestHandler => async (req, res, next) => {
  const account = await store.findSignedInAccount(req);
  if (account?.role !== 'patient') {
    res.status(account ? 403 : 401).json({ message: 'Sign in with a patient account to use the cart.' });
    return;
  }
  res.locals.patient = { accountId: account._id.toString(), name: account.name };
  next();
};

/** Patients: one saved cart for one pharmacy, a pickup time, and checkout into a pending pickup order. */
export function createCartRouter(pickup: PickupStore) {
  const { Carts, Orders, Settings, models, db, participatingPharmacy, liveOffers, store } = pickup;
  const router = writeProtectedRouter();
  router.use(patientOnly(store));

  const loadCart = async (accountId: string, session?: ClientSession): Promise<Cart> =>
    (await Carts.findOne({ accountId }).session(session ?? null).lean()) ?? { version: null, accountId, pharmacyId: null, items: [], pickupAt: null, updatedAt: new Date() };
  const versionConflict = () => new PickupError(409, 'Your cart changed in another tab. Review the current cart and try again.', { code: 'cart-changed' });
  async function saveCart(cart: Cart, values: Partial<Cart>) {
    try {
      const write = await Carts.updateOne({ accountId: cart.accountId, version: cart.version ?? null }, {
        $set: { ...values, version: randomUUID(), updatedAt: new Date() },
      }, { upsert: !cart.version });
      if (!write.matchedCount && !write.upsertedCount) throw versionConflict();
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw versionConflict();
      throw error;
    }
  }

  /** The cart as the patient should see it now: live prices, stock and whether it is ready to check out. */
  async function cartView(accountId: string) {
    const cart = await loadCart(accountId);
    const now = new Date();
    const found = cart.pharmacyId ? await participatingPharmacy(cart.pharmacyId) : null;
    const day = cart.pickupAt && cart.pickupAt > now ? batchDate(cart.pickupAt) : batchDate(now);
    const live = found ? await liveOffers(cart.pharmacyId!, cart.items.map(item => item.productId), undefined, day) : new Map();
    const { lines, totalPoisha } = reviewCart(cart.items, live);
    const pickupValid = Boolean(found && cart.pickupAt && isValidSlot(found.settings, cart.pickupAt, now));
    return {
      version: cart.version ?? null,
      pharmacy: found ? { id: found.pharmacy._id, name: found.pharmacy.name, ...publicSchedule(found.settings, now) } : null,
      pharmacyAvailable: !cart.pharmacyId || Boolean(found),
      lines: lines.map(line => {
        const product = live.get(line.productId)?.product;
        return { ...line, product: product && { brand: product.brand, generic: product.generic, strength: product.strength, form: product.form, packageLabel: product.packageLabel, sellingUnit: product.sellingUnit } };
      }),
      totalPoisha,
      pickupAt: cart.pickupAt,
      pickupValid,
      pickupSlots: found ? pickupSlots(found.settings, now) : [],
      ready: Boolean(found && lines.length && lines.every(line => line.status === 'ok') && pickupValid),
    };
  }

  router.get('/', async (_req, res) => {
    res.json(await cartView(res.locals.patient.accountId));
  });

  router.post('/items', async (req, res) => {
    const result = addToCart.safeParse(req.body);
    if (!result.success) throw new PickupError(400, 'Choose a pharmacy, a medicine and a quantity from 1 to 100.');
    const { pharmacyId, productId, quantity, replaceCart } = result.data;
    const { accountId } = res.locals.patient;
    if (!await participatingPharmacy(pharmacyId)) throw new PickupError(404, 'This pharmacy is not taking pickup orders.');
    const offer = (await liveOffers(pharmacyId, [productId])).get(productId);
    if (!offer) throw new PickupError(404, 'This medicine is not offered by this pharmacy.');
    const cart = await loadCart(accountId);
    const otherPharmacy = cart.pharmacyId && cart.pharmacyId !== pharmacyId && cart.items.length > 0;
    if (otherPharmacy && !replaceCart) {
      throw new PickupError(409, 'Your cart has medicines from another pharmacy. An order is collected from one pharmacy.', { code: 'other-pharmacy' });
    }
    const items = otherPharmacy ? [] : cart.items.filter(item => item.productId !== productId);
    const existing = otherPharmacy ? undefined : cart.items.find(item => item.productId === productId);
    const total = (existing?.quantity ?? 0) + quantity;
    if (total > 100) throw new PickupError(422, 'You can order at most 100 units of one medicine.');
    if (total > offer.available) throw new PickupError(422, `Only ${offer.available} ${offer.product.sellingUnit} units are available.`, { available: offer.available });
    if (!existing && items.length >= maxCartItems) throw new PickupError(422, `A cart can hold at most ${maxCartItems} medicines.`);
    items.push({ productId, quantity: total, seenPricePoisha: offer.pricePoisha, addedAt: existing?.addedAt ?? new Date() });
    const samePharmacy = cart.pharmacyId === pharmacyId;
    await saveCart(cart, { pharmacyId, items, ...(!samePharmacy && { pickupAt: null }) });
    res.json(await cartView(accountId));
  });

  router.post('/items/:productId', async (req, res) => {
    const id = cartProductId.safeParse(req.params.productId);
    const result = setQuantity.safeParse(req.body);
    if (!id.success || !result.success) throw new PickupError(400, 'Enter a quantity from 1 to 100.');
    const { accountId } = res.locals.patient;
    const cart = await loadCart(accountId);
    const item = cart.items.find(line => line.productId === id.data);
    if (!item || !cart.pharmacyId) throw new PickupError(404, 'This medicine is not in your cart.');
    const offer = (await liveOffers(cart.pharmacyId, [id.data])).get(id.data);
    if (!offer) throw new PickupError(422, 'This medicine is no longer offered. Remove it from your cart.');
    if (result.data.quantity > offer.available) {
      throw new PickupError(422, `Only ${offer.available} ${offer.product.sellingUnit} units are available.`, { available: offer.available });
    }
    await saveCart(cart, { items: cart.items.map(line => line.productId === id.data
      ? { ...line, quantity: result.data.quantity, seenPricePoisha: offer.pricePoisha } : line) });
    res.json(await cartView(accountId));
  });

  router.post('/items/:productId/remove', async (req, res) => {
    const { accountId } = res.locals.patient;
    const cart = await loadCart(accountId);
    if (cart.version) {
      const items = cart.items.filter(item => item.productId !== String(req.params.productId));
      await saveCart(cart, { items, ...(!items.length && { pharmacyId: null, pickupAt: null }) });
    }
    res.json(await cartView(accountId));
  });

  router.post('/pickup-time', async (req, res) => {
    const result = choosePickup.safeParse(req.body);
    if (!result.success) throw new PickupError(400, 'Choose a pickup time.');
    const { accountId } = res.locals.patient;
    const cart = await loadCart(accountId);
    const found = cart.pharmacyId && await participatingPharmacy(cart.pharmacyId);
    if (!found || !cart.items.length) throw new PickupError(422, 'Add medicines from a pharmacy before choosing a pickup time.');
    const pickupAt = new Date(result.data.pickupAt);
    if (!isValidSlot(found.settings, pickupAt, new Date())) {
      throw new PickupError(422, 'This pickup time is not available. Choose one of the listed times.');
    }
    await saveCart(cart, { pickupAt });
    res.json(await cartView(accountId));
  });

  router.post('/clear', async (_req, res) => {
    const { accountId } = res.locals.patient;
    const cart = await loadCart(accountId);
    if (cart.version && !(await Carts.deleteOne({ accountId, version: cart.version })).deletedCount) throw versionConflict();
    res.json(await cartView(accountId));
  });

  router.post('/checkout', async (req, res) => {
    const result = checkoutInput.safeParse(req.body);
    if (!result.success) throw new PickupError(400, 'Reload your cart and try again.');
    const { checkoutId, cartVersion, confirmedPrices } = result.data;
    const { accountId, name } = res.locals.patient;
    const fingerprint = createHash('sha256').update(JSON.stringify([cartVersion, Object.entries(confirmedPrices).sort(([a],[b]) => a.localeCompare(b))])).digest('hex');
    const replay = (previous: PickupOrder) => {
      if (previous.checkoutFingerprint && previous.checkoutFingerprint !== fingerprint) throw new PickupError(409, 'This checkout identifier belongs to a different order attempt.');
      return { order: previous, replayed: true };
    };
    // Checkout is one transaction: current cart/price/slot validation, stock
    // reservation, inventory audit, order creation and cart removal.
    // A retry re-reads current data, and a duplicate checkout returns the same order.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const outcome = await db.transaction(async session => {
          const previous = await Orders.findOne({ accountId, checkoutId }).session(session).lean();
          if (previous) return replay(previous);
          const cart = await loadCart(accountId, session);
          if (!cart.pharmacyId || !cart.items.length) throw new PickupError(422, 'Your cart is empty.');
          if (cart.version !== cartVersion) throw versionConflict();
          const pharmacyId = cart.pharmacyId;
          const pharmacy = await models.Pharmacy.findOne({ _id: pharmacyId, active: true, verified: true }).session(session).lean();
          const settings = await Settings.findById(pharmacyId).session(session).lean();
          if (!pharmacy || !settings || !isParticipating(settings.week)) throw new PickupError(422, 'This pharmacy is not taking pickup orders now.', { code: 'pharmacy-unavailable' });
          const now = new Date();
          if (!cart.pickupAt || !isValidSlot(settings, cart.pickupAt, now)) throw new PickupError(422, 'Choose an available pickup time.', { code: 'pickup-time' });
          const pickupDay = batchDate(cart.pickupAt);
          const live = await liveOffers(pharmacyId, cart.items.map(item => item.productId), session, pickupDay);
          const { lines, totalPoisha } = reviewCart(cart.items, live);
          const problems = lines.filter(line => line.status !== 'ok');
          if (problems.length) throw new PickupError(422, 'Some medicines are unavailable or short of stock. Update your cart.', { code: 'stock', problems });
          const changes = unconfirmedPrices(lines, confirmedPrices);
          if (changes.length || Object.keys(confirmedPrices).length !== lines.length) throw new PickupError(409, 'Review the current prices and confirm your order.', { code: 'price-changed', changes, totalPoisha });
          // Write locks also serialize checkout with pharmacy suspension, schedule
          // edits, and catalog changes. A concurrent edit retries the transaction.
          if (!(await models.Pharmacy.updateOne({ _id: pharmacyId, active: true, verified: true }, { $inc: { checkoutEpoch: 1 } }, { session })).matchedCount) throw versionConflict();
          if (!(await Settings.updateOne({ _id: pharmacyId, revision: settings.revision }, { $inc: { checkoutEpoch: 1 } }, { session })).matchedCount) throw versionConflict();
          const reference = pickupReference();
          const items: OrderLine[] = [];
          for (const line of lines.sort((a,b) => a.productId.localeCompare(b.productId))) {
            const offer = live.get(line.productId)!;
            const { brand, generic, strength, form, packageLabel, sellingUnit } = offer.product;
            if (!(await models.Product.updateOne({ _id: line.productId, active: true, ownerPharmacyId: { $in: [null, pharmacyId] } },
              { $inc: { inventoryUseRevision: 1 } }, { session })).matchedCount) throw versionConflict();
            const stored = offer.balance;
            const before = offerBalance(stored);
            const { allocations, changes: batchChanges } = await allocateTrackedStock(models, stored, line.quantity, 'reserve', pickupDay, now, session);
            const after = { ...before, reserved: before.reserved + line.quantity, revision: before.revision + 1 };
            const write = await models.Offer.updateOne({ _id: stored._id, revision: before.revision, listed: true, removed: { $ne: true }, pricePoisha: line.unitPricePoisha,
              $expr: { $gte: [{ $subtract: ['$onHand', '$reserved'] }, line.quantity] } },
              { $set: { reserved: after.reserved, revision: after.revision, updatedAt: now } }, { session });
            if (!write.matchedCount) throw new PickupError(409, 'Stock or price changed. Reload your cart.', { code: 'stock-changed' });
            const action = { type: 'pickup-reservation' as const, units: line.quantity, reference };
            await models.Movement.create([{ commandId: randomUUID(), pharmacyId, productId: line.productId, actorId: accountId,
              fingerprint: createHash('sha256').update(JSON.stringify(action)).digest('hex'), action, before, after, occurredAt: now, ...(batchChanges.length && { batchChanges }) }], { session });
            items.push({ productId: line.productId, brand, generic, strength, form, packageLabel, sellingUnit,
              quantity: line.quantity, unitPricePoisha: line.unitPricePoisha!, lineTotalPoisha: line.lineTotalPoisha,
              batchAllocations: allocations, legacyUnbatchedUnits: stored.batchManaged ? 0 : line.quantity });
          }
          const order: PickupOrder = { reference, checkoutId, checkoutFingerprint: fingerprint, accountId, patientName: name,
            pharmacyId, pharmacyName: pharmacy.name, pharmacyAddress: settings.address, items, totalPoisha, pickupAt: cart.pickupAt,
            status: 'pending', paymentMethod: 'pay-at-pharmacy', statusHistory: [{ status: 'pending', at: now, by: accountId }], createdAt: now };
          await Orders.create([order], { session });
          if (!(await Carts.deleteOne({ accountId, version: cartVersion }, { session })).deletedCount) throw versionConflict();
          return { order, replayed: false };
        });
        res.status(outcome.replayed ? 200 : 201).json({ ...outcome, order: patientOrder(outcome.order) });
        return;
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
        const previous = await Orders.findOne({ accountId, checkoutId }).lean();
        if (previous) { const result = replay(previous); res.json({ ...result, order: patientOrder(result.order) }); return; }
      }
    }
    throw new PickupError(503, 'We could not create your order. Try again.');
  });

  router.use(pickupErrorHandler);
  return router;
}

/** Patients: their own pickup orders. */
function patientOrder(order: PickupOrder) {
  const { items, ...rest } = order;
  return { ...rest, items: items.map(({ batchAllocations: _batches, legacyUnbatchedUnits: _legacy, ...line }) => line) };
}

export function createPickupOrderRouter({ Orders, store }: PickupStore) {
  const router = writeProtectedRouter();
  router.use(patientOnly(store));

  router.get('/', async (_req, res) => {
    const orders = await Orders.find({ accountId: res.locals.patient.accountId })
      .select('-checkoutId -checkoutFingerprint -accountId -items.batchAllocations -items.legacyUnbatchedUnits').sort({ createdAt: -1 }).limit(50).lean();
    res.json({ orders });
  });

  router.get('/:reference', async (req, res) => {
    const reference = String(req.params.reference).toUpperCase();
    const order = /^SC-[A-Z0-9]{8}$/.test(reference) &&
      await Orders.findOne({ reference, accountId: res.locals.patient.accountId }).select('-checkoutId -checkoutFingerprint -accountId -items.batchAllocations -items.legacyUnbatchedUnits').lean();
    if (!order) throw new PickupError(404, 'Order not found.');
    res.json({ order });
  });

  router.use(pickupErrorHandler);
  return router;
}

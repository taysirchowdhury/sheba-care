import { createHash, randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { Schema, type Connection, type ClientSession, type Types } from 'mongoose';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { appOrigin, handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import type { InventoryModels, Offer, PickupMovement } from './models.ts';
import { allocateTrackedStock, batchAvailabilityStages, offerBalance, settlePickupHold } from './batches.ts';
import { batchDate, type BatchAllocation, type BatchChange } from './batch-rules.ts';
import { InventoryError } from './stock.ts';
import { escapeRegex } from './catalog-rules.ts';
import { createPaymentStore, createSandboxAttemptStore, type SandboxAttemptStatus } from './payments.ts';
import {
  bangladeshMobile, isSandboxCheckoutUrl, judgeVerification, SandboxGatewayError, spOrderId as spOrderIdSchema, type SandboxGateway,
} from './shurjopay-sandbox.ts';
import {
  activeStatuses, checkTransition, handoverInput, handoverProblem, notCollectedInput, orderListQuery, orderReference, rejectInput,
  releasesStock, stepInput, type HandoverInput, type OrderActor, type OrderStatus, type Transition,
} from './fulfillment-rules.ts';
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
  prescriptionRequired?: boolean;
}
interface StatusChange { status: OrderStatus; at: Date; by: string; actor?: OrderActor; reason?: string; prescriptionChecked?: boolean }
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
  status: OrderStatus;
  paymentMethod: 'pay-at-pharmacy';
  statusHistory: StatusChange[];
  createdAt: Date;
  // F10 fulfillment. Orders created before F10 have no revision (treated as 0) and are unpaid.
  revision?: number;
  paymentStatus?: 'unpaid' | 'paid-at-counter' | 'sandbox-test-paid';
  paymentEpoch?: number;
  sandboxPaidAt?: Date; // F09: a verified shurjoPay Sandbox test payment; no real money
  rejectionReason?: string;
  collectedAt?: Date;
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
    sellingUnit: String, quantity: Number, unitPricePoisha: Number, lineTotalPoisha: Number, prescriptionRequired: Boolean,
    batchAllocations: { type: [{ _id: false, batchId: String, units: Number }], default: undefined }, legacyUnbatchedUnits: Number,
  }],
  totalPoisha: { type: Number, required: true },
  pickupAt: { type: Date, required: true },
  status: { type: String, required: true },
  paymentMethod: { type: String, required: true },
  statusHistory: [{ _id: false, status: String, at: Date, by: String, actor: String, reason: String, prescriptionChecked: Boolean }],
  createdAt: { type: Date, required: true },
  revision: Number,
  paymentStatus: String,
  rejectionReason: String,
  collectedAt: Date,
  paymentEpoch: Number,
  sandboxPaidAt: Date,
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
  if (error instanceof SandboxGatewayError) {
    res.status(error.status).json({ message: error.message, code: 'sandbox-unavailable' });
    return;
  }
  handleServiceError(error, req, res, next);
};

const defaultWeek = (): DaySchedule[] => Array.from({ length: 7 }, (_, day) => ({
  day, open: day === 5 ? null : { start: '09:00', end: '21:00' }, pickup: day === 5 ? [] : [{ start: '10:00', end: '20:00' }],
}));
const productFields = 'brand generic strength form packageLabel sellingUnit active ownerPharmacyId prescriptionRequired';
/** Internal identifiers stay on the server; everything else in an order is shown to its patient and pharmacy. */
const orderProjection = '-checkoutId -checkoutFingerprint -accountId -statusHistory.by -items.batchAllocations -items.legacyUnbatchedUnits -paymentEpoch';
const publicOrder = <T extends Partial<PickupOrder>>(order: T) => ({ ...order, revision: order.revision ?? 0, paymentStatus: order.paymentStatus ?? 'unpaid' });

type StoredBalance = Offer & { _id: Types.ObjectId };

/**
 * One guarded change to an offer's on-hand and reserved units plus its audit movement, inside the caller's
 * transaction. Used by checkout (reserve), and by F10 release and handover. Returns false if the offer changed.
 */
async function moveReservedStock(models: InventoryModels, session: ClientSession, change: {
  pharmacyId: string; productId: string; actorId: string; stored: StoredBalance; now: Date;
  reservedDelta: number; onHandDelta: number; action: PickupMovement; batchChanges: BatchChange[];
}) {
  const { stored } = change;
  const before = offerBalance(stored);
  const after = { ...before, onHand: before.onHand + change.onHandDelta, reserved: before.reserved + change.reservedDelta, revision: before.revision + 1 };
  if (after.reserved < 0 || after.onHand < after.reserved) {
    throw new PickupError(409, 'The pharmacy stock records do not match this order. Reload and try again.');
  }
  const write = await models.Offer.updateOne({ _id: stored._id, revision: before.revision },
    { $set: { onHand: after.onHand, reserved: after.reserved, revision: after.revision, updatedAt: change.now } }, { session });
  if (!write.matchedCount) return false;
  await models.Movement.create([{
    commandId: randomUUID(), pharmacyId: change.pharmacyId, productId: change.productId, actorId: change.actorId,
    fingerprint: createHash('sha256').update(JSON.stringify(change.action)).digest('hex'),
    action: change.action, before, after, occurredAt: change.now, ...(change.batchChanges.length && { batchChanges: change.batchChanges }),
  }], { session });
  return true;
}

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

  const Payments = await createPaymentStore(db);
  const SandboxAttempts = await createSandboxAttemptStore(db);

  /**
   * F10: one lifecycle step for one order, in one transaction. Checks who may make the step and whether the order
   * is still in a state that allows it, gives reserved units back (reject, cancel, not collected) or takes them out
   * of stock (handover), records the counter payment, and appends to the order's status history.
   */
  async function transitionOrder(request: {
    reference: string; transition: Transition; actor: OrderActor; actorId: string;
    scope: { pharmacyId: string } | { accountId: string };
    revision: number; reason?: string; handover?: HandoverInput;
  }) {
    const { reference, transition, actor, actorId } = request;
    await db.transaction(async session => {
      await applyTransition(session);
    }).catch((error: unknown) => {
      // A second handover racing the first trips the one-counter-payment index.
      if ((error as { code?: number }).code === 11000) throw new PickupError(409, 'This order changed. Reload it and try again.', { code: 'order-changed' });
      throw error;
    });
    const order = await Orders.findOne({ reference }).select(orderProjection).lean();
    return publicOrder(order!);

    async function applyTransition(session: ClientSession) {
      const order = await Orders.findOne({ reference, ...request.scope }).session(session).lean();
      if (!order) throw new PickupError(404, 'Order not found.');
      const revision = order.revision ?? 0;
      if (request.revision !== revision) {
        throw new PickupError(409, 'This order changed. Reload it and try again.', { code: 'order-changed' });
      }
      if (actor === 'pharmacy' && (
        !await models.Membership.exists({ actorId, pharmacyId: order.pharmacyId, active: true }).session(session) ||
        !(await models.Pharmacy.updateOne({ _id: order.pharmacyId, active: true, verified: true }, { $inc: { checkoutEpoch: 1 } }, { session })).matchedCount
      )) throw new PickupError(403, 'An active verified pharmacy operator is required.');
      const now = new Date();
      const step = checkTransition(transition, order.status, actor, now, order.pickupAt);
      if ('problem' in step) throw new PickupError(step.status, step.problem, { code: 'order-state' });
      const to = step.to;
      const payment = request.handover?.payment;
      if (transition === 'handover') {
        // Current catalog policy and the checkout snapshot both apply. Lock current products against concurrent edits.
        for (const line of order.items) {
          const product = await models.Product.findOne({ _id: line.productId, active: true,
            ownerPharmacyId: { $in: [null, order.pharmacyId] } }).session(session).lean();
          if (!product || !(await models.Product.updateOne({ _id: line.productId, active: true },
            { $inc: { inventoryUseRevision: 1 } }, { session })).matchedCount)
            throw new PickupError(409, 'A medicine is no longer active. Reject this order instead.');
          line.prescriptionRequired = !!(line.prescriptionRequired || product.prescriptionRequired);
        }
        // F09: an order with a verified sandbox test payment is handed over without taking money at the counter.
        const sandboxPaid = order.paymentStatus === 'sandbox-test-paid';
        if (sandboxPaid && payment) throw new PickupError(422, 'This order has a shurjoPay Sandbox test payment. Do not record a counter payment for it.');
        const problem = handoverProblem(order, request.handover!, !sandboxPaid);
        if (problem) throw new PickupError(422, problem);
      }

      {
        if (new Set(order.items.map(line => line.productId)).size !== order.items.length || !order.items.length) throw new PickupError(409, 'Invalid order lines. Contact support.');
        const offers = await models.Offer.find({ pharmacyId: order.pharmacyId, productId: { $in: order.items.map(item => item.productId) } })
          .session(session).lean();
        const byProduct = new Map(offers.map(offer => [offer.productId, offer]));
        const why = { rejected: 'rejected by the pharmacy', cancelled: 'cancelled by the patient', 'not-collected': 'not collected' } as Record<string, string>;
        for (const line of order.items) {
          const stored = byProduct.get(line.productId);
          if (!stored) throw new PickupError(409, 'The pharmacy stock records do not match this order. Contact support.');
          const releasing = releasesStock(to);
          const kind = releasing ? 'release' : to === 'collected' ? 'handover' : 'check';
          const day = batchDate(new Date(Math.max(now.getTime(), order.pickupAt.getTime())));
          const batchChanges = await settlePickupHold(models, stored, order, line, kind, day, now, session);
          if (kind === 'check') {
            if (!(await models.Offer.updateOne({ _id: stored._id, revision: stored.revision },
              { $set: { updatedAt: now } }, { session })).matchedCount) throw new PickupError(409, 'Stock changed. Reload the order.');
            continue;
          }
          const action: PickupMovement = to === 'collected'
            ? { type: 'pickup-handover', units: line.quantity, reference }
            : { type: 'pickup-release', units: line.quantity, reference, reason: `Order ${reference} ${why[to]}` };
          const moved = await moveReservedStock(models, session, {
            pharmacyId: order.pharmacyId, productId: line.productId, actorId, stored, now, action, batchChanges,
            reservedDelta: -line.quantity, onHandDelta: to === 'collected' ? -line.quantity : 0,
          });
          if (!moved) throw new PickupError(409, 'The pharmacy stock changed at the same time. Try again.', { code: 'order-changed' });
        }
      }

      if (payment) {
        await Payments.create([{
          orderReference: reference, pharmacyId: order.pharmacyId, accountId: order.accountId, kind: 'counter',
          amountPoisha: payment.amountPoisha, currency: 'BDT', method: payment.method,
          ...(payment.receiptNumber && { receiptNumber: payment.receiptNumber }), recordedBy: actorId, recordedAt: now,
        }], { session });
      }
      const reason = request.reason?.trim();
      const entry: StatusChange = { status: to, at: now, by: actorId, actor, ...(reason && { reason }), ...(transition === 'handover' && { prescriptionChecked: request.handover?.prescriptionChecked === true }) };
      const written = await Orders.updateOne(
        { _id: order._id, status: order.status, ...(order.revision === undefined ? { revision: { $exists: false } } : { revision }) },
        {
          $set: {
            status: to, revision: revision + 1,
            ...(to === 'rejected' && { rejectionReason: reason }),
            ...(to === 'collected' && { collectedAt: now }),
            ...(payment && { paymentStatus: 'paid-at-counter' }),
          },
          $push: { statusHistory: entry },
        }, { session });
      if (!written.matchedCount) throw new PickupError(409, 'This order changed. Reload it and try again.', { code: 'order-changed' });
    }
  }

  /**
   * Private live-update rooms for a signed-in browser: a patient hears about their own orders, an approved
   * pharmacy operator (same rule as the pharmacy routes) about their pharmacy's orders. Everyone else gets none.
   */
  async function orderRoomsForAccount(account: Awaited<ReturnType<AccountStore['findAccountByCookie']>>): Promise<string[]> {
    if (account?.role === 'patient') return [`patient:${account._id.toString()}`];
    if (account?.role !== 'pharmacy' || account.provider?.status !== 'approved') return [];
    const membership = await models.Membership.findOne({ actorId: account._id.toString(), active: true }).lean();
    const verified = membership && await models.Pharmacy.exists({ _id: membership.pharmacyId, active: true, verified: true });
    return membership && verified ? [`pharmacy:${membership.pharmacyId}`] : [];
  }

  const orderRooms = async (cookie: string | undefined) => orderRoomsForAccount(await store.findAccountByCookie(cookie));
  return { Settings, Carts, Orders, Payments, SandboxAttempts, participatingPharmacy, liveOffers, transitionOrder, orderRooms, orderRoomsForAccount, store, models, db };
}
export type PickupStore = Awaited<ReturnType<typeof createPickupStore>>;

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
        const { brand, generic, strength, form, packageLabel, sellingUnit, prescriptionRequired } = offer.product;
        return { productId, brand, generic, strength, form, packageLabel, sellingUnit, prescriptionRequired: prescriptionRequired === true,
          pricePoisha: offer.pricePoisha, available: offer.available, updatedAt: offer.updatedAt };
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
        const pending = await Orders.find({ pharmacyId, status: { $in: activeStatuses }, pickupAt: { $gte: now } }).select('pickupAt').session(session).lean();
        if (pending.some(order => !isValidSlot({ ...values, leadTimeMinutes: 0, closures: current.closures }, order.pickupAt, now))) {
          throw new PickupError(409, 'These hours would invalidate an open pickup order. Keep its pickup time available.');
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
      const pending = await Orders.exists({ pharmacyId, status: { $in: activeStatuses }, pickupAt: { $lt: to, $gt: new Date(from.getTime() - 30 * 60_000) } }).session(session);
      if (pending) throw new PickupError(409, 'This closure overlaps an open pickup order.');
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

  // F10: incoming pickup orders, 25 per page. Open orders come in pickup-time order, finished ones newest first.
  router.get('/orders', async (req, res) => {
    const query = orderListQuery.safeParse(req.query);
    if (!query.success) throw new PickupError(400, 'Check the order filters.');
    const { status, reference, page } = query.data;
    const { pharmacyId } = res.locals.actor;
    const filter = {
      pharmacyId,
      ...(status === 'active' ? { status: { $in: activeStatuses } } : status === 'all' ? {} : { status }),
      ...(reference && { reference: new RegExp(escapeRegex(reference)) }),
    };
    const pageSize = 25;
    const [rows, counts] = await Promise.all([
      Orders.find(filter).select(orderProjection).sort(status === 'active' ? { pickupAt: 1, reference: 1 } : { createdAt: -1, reference: 1 })
        .skip((page - 1) * pageSize).limit(pageSize + 1).lean(),
      Orders.aggregate<{ _id: OrderStatus; count: number }>([
        { $match: { pharmacyId, status: { $in: activeStatuses } } }, { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);
    res.json({
      orders: rows.slice(0, pageSize).map(publicOrder), page, hasMore: rows.length > pageSize,
      activeCounts: Object.fromEntries(counts.map(row => [row._id, row.count])),
    });
  });

  const lifecycleStep = (transition: 'confirm' | 'prepare' | 'ready' | 'reject' | 'not-collected', schema: z.ZodType<{ revision: number; reason?: string }>, invalid: string) =>
    router.post(`/orders/:reference/${transition}`, async (req, res) => {
      const reference = orderReference.safeParse(req.params.reference);
      const body = schema.safeParse(req.body);
      if (!reference.success) throw new PickupError(404, 'Order not found.');
      if (!body.success) throw new PickupError(400, invalid);
      const { pharmacyId, actorId } = res.locals.actor;
      const order = await pickup.transitionOrder({
        reference: reference.data, transition, actor: 'pharmacy', actorId, scope: { pharmacyId }, revision: body.data.revision, reason: body.data.reason,
      });
      res.json({ order });
    });
  lifecycleStep('confirm', stepInput, 'Reload the order and try again.');
  lifecycleStep('prepare', stepInput, 'Reload the order and try again.');
  lifecycleStep('ready', stepInput, 'Reload the order and try again.');
  lifecycleStep('reject', rejectInput, 'Give the patient a reason of 3 to 240 characters.');
  lifecycleStep('not-collected', notCollectedInput, 'A note must be 3 to 240 characters, or left empty.');

  // The patient shows their pickup reference at the counter; it must belong to this pharmacy and be ready.
  router.post('/orders/handover', async (req, res) => {
    const body = handoverInput.safeParse(req.body);
    if (!body.success) throw new PickupError(400, 'Enter the pickup reference and the payment received.');
    const { pharmacyId, actorId } = res.locals.actor;
    const order = await pickup.transitionOrder({
      reference: body.data.reference, transition: 'handover', actor: 'pharmacy', actorId, scope: { pharmacyId }, revision: body.data.revision, handover: body.data,
    });
    res.json({ order });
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
        return { ...line, product: product && { brand: product.brand, generic: product.generic, strength: product.strength, form: product.form,
          packageLabel: product.packageLabel, sellingUnit: product.sellingUnit, prescriptionRequired: product.prescriptionRequired === true } };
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
            const { brand, generic, strength, form, packageLabel, sellingUnit, prescriptionRequired } = offer.product;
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
              ...(prescriptionRequired && { prescriptionRequired: true }), batchAllocations: allocations, legacyUnbatchedUnits: stored.batchManaged ? 0 : line.quantity });
          }
          const order: PickupOrder = { reference, checkoutId, checkoutFingerprint: fingerprint, accountId, patientName: name,
            pharmacyId, pharmacyName: pharmacy.name, pharmacyAddress: settings.address, items, totalPoisha, pickupAt: cart.pickupAt,
            status: 'pending', paymentMethod: 'pay-at-pharmacy', statusHistory: [{ status: 'pending', at: now, by: accountId, actor: 'patient' }],
            createdAt: now, revision: 0, paymentStatus: 'unpaid' };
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
  const { items, accountId: _account, checkoutId: _checkout, checkoutFingerprint: _fingerprint, statusHistory, ...rest } = order;
  return { ...rest, statusHistory: statusHistory.map(({ by: _actor, ...entry }) => entry), items: items.map(({ batchAllocations: _batches, legacyUnbatchedUnits: _legacy, ...line }) => line) };
}

export function createPickupOrderRouter(pickup: PickupStore, sandbox: SandboxGateway | null = null) {
  const { Orders, store, transitionOrder } = pickup;
  const router = writeProtectedRouter();
  router.use(patientOnly(store));

  router.get('/', async (_req, res) => {
    const orders = await Orders.find({ accountId: res.locals.patient.accountId })
      .select(orderProjection).sort({ createdAt: -1 }).limit(50).lean();
    res.json({ orders: orders.map(publicOrder) });
  });

  router.get('/:reference', async (req, res) => {
    const reference = orderReference.safeParse(req.params.reference);
    const order = reference.success &&
      await Orders.findOne({ reference: reference.data, accountId: res.locals.patient.accountId }).select(orderProjection).lean();
    if (!order) throw new PickupError(404, 'Order not found.');
    res.json({ order: publicOrder(order) });
  });

  // F10: patients can cancel until the pharmacy marks the order ready; the reserved units go back on sale.
  router.post('/:reference/cancel', async (req, res) => {
    const reference = orderReference.safeParse(req.params.reference);
    const body = stepInput.safeParse(req.body);
    if (!reference.success) throw new PickupError(404, 'Order not found.');
    if (!body.success) throw new PickupError(400, 'Reload the order and try again.');
    const { accountId } = res.locals.patient;
    const order = await transitionOrder({
      reference: reference.data, transition: 'cancel', actor: 'patient', actorId: accountId, scope: { accountId }, revision: body.data.revision,
    });
    res.json({ order });
  });

  // F09: shurjoPay Sandbox test payment. No real money moves; the result is shown everywhere as a test payment.
  const limited = (limit: number) => rateLimit({
    windowMs: 15 * 60_000, limit, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { message: 'Too many test payment attempts. Wait a few minutes and try again.' },
  });
  const gateway = () => {
    if (!sandbox) throw new PickupError(503, 'Sandbox test payments are not set up on this server.', { code: 'sandbox-off' });
    return sandbox;
  };
  const payable = (order: Pick<PickupOrder, 'status' | 'paymentStatus'>) =>
    activeStatuses.includes(order.status) && (order.paymentStatus ?? 'unpaid') === 'unpaid';
  const testPaymentInput = z.strictObject({ phone: bangladeshMobile });

  router.post('/:reference/sandbox-payments', limited(10), async (req, res) => {
    const reference = orderReference.safeParse(req.params.reference);
    const body = testPaymentInput.safeParse(req.body);
    if (!reference.success) throw new PickupError(404, 'Order not found.');
    if (!body.success) throw new PickupError(400, 'Enter a Bangladeshi mobile number, for example 01712345678.');
    const { accountId } = res.locals.patient;
    const client = gateway();
    const now = new Date();
    // Serialize creation against other attempts, cancellation and collection; only one active attempt per order.
    const outcome = await pickup.db.transaction(async session => {
      const order = await Orders.findOne({ reference: reference.data, accountId }).session(session).lean();
      if (!order) throw new PickupError(404, 'Order not found.');
      if (!payable(order)) throw new PickupError(409, 'This order is closed or already paid, so it cannot take a test payment.', { code: 'order-state' });
      const existing = await pickup.SandboxAttempts.findOne({ orderReference: order.reference, accountId, active: true }).session(session).lean();
      if (existing && existing.status !== 'started' && existing.checkoutUrl && isSandboxCheckoutUrl(existing.checkoutUrl)) return { existing };
      if (existing && now.getTime() - existing.updatedAt.getTime() < 120_000)
        throw new PickupError(409, 'A test payment is already starting. Wait and check My orders.');
      if (existing) await pickup.SandboxAttempts.updateOne({ _id: existing._id, status: 'started' }, { $set: { active: false, status: 'error', updatedAt: now } }, { session });
      // Write the order even though its public revision is unchanged.
      await Orders.updateOne({ _id: order._id }, { $inc: { paymentEpoch: 1 } }, { session });
      const customerOrderId = order.reference.replace('-', '') + randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
      const [attempt] = await pickup.SandboxAttempts.create([{
        customerOrderId, orderReference: order.reference, pharmacyId: order.pharmacyId, accountId, environment: 'sandbox',
        amountPoisha: order.totalPoisha, currency: 'BDT', status: 'started', active: true, createdAt: now, updatedAt: now,
      }], { session });
      return { attempt, order };
    });
    if ('existing' in outcome && outcome.existing) {
      res.json({ checkoutUrl: outcome.existing.checkoutUrl, environment: 'sandbox', reused: true });
      return;
    }
    const { attempt, order } = outcome;
    if (!attempt || !order) throw new PickupError(409, 'Test payment changed. Reload My orders.');
    try {
      const returnUrl = `${appOrigin()}/orders/payment-return`;
      const started = await client.initiate({
        customerOrderId: attempt.customerOrderId, amountPoisha: order.totalPoisha, returnUrl, cancelUrl: returnUrl,
        ...(req.ip && { clientIp: req.ip }),
        // Only synthetic customer details are used in the test gateway. Do not send the patient's account or clinic address.
        customer: { name: 'Sheba Care Sandbox', email: `sandbox+${attempt.customerOrderId.toLowerCase()}@example.test`,
          phone: body.data.phone, address: 'Sandbox test address', city: 'Dhaka' },
      });
      if (!isSandboxCheckoutUrl(started.checkoutUrl)) throw new SandboxGatewayError(502, 'Unexpected sandbox checkout address.');
      const saved = await pickup.SandboxAttempts.updateOne({ _id: attempt._id, status: 'started', active: true },
        { $set: { status: 'initiated', spOrderId: started.spOrderId, checkoutUrl: started.checkoutUrl, updatedAt: new Date() } });
      if (!saved.matchedCount) throw new PickupError(409, 'The test attempt changed. Check My orders.');
      const fresh = await Orders.findOne({ _id: order._id }).lean();
      if (!fresh || !payable(fresh)) throw new PickupError(409, 'The order closed while test checkout was starting. No real money was taken.');
      res.status(201).json({ checkoutUrl: started.checkoutUrl, environment: 'sandbox' });
    } catch (error) {
      await pickup.SandboxAttempts.updateOne({ _id: attempt._id, status: 'started' },
        { $set: { status: 'error', active: false, updatedAt: new Date() } });
      throw error;
    }
  });

  router.get('/:reference/sandbox-payments', async (req, res) => {
    const reference = orderReference.safeParse(req.params.reference);
    const { accountId } = res.locals.patient;
    if (!reference.success || !await Orders.exists({ reference: reference.data, accountId })) throw new PickupError(404, 'Order not found.');
    const attempts = await pickup.SandboxAttempts.find({ orderReference: reference.data, accountId }).sort({ createdAt: -1 }).limit(20).lean();
    const attempt = attempts.find(row => row.active);
    res.json({ enabled: Boolean(sandbox), attempt: attempt ? { status: attempt.status, orderId: attempt.spOrderId } : null,
      history: attempts.map(row => ({ status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt, appliedToOrder: row.appliedToOrder === true })) });
  });

  const verifyInput = z.strictObject({ orderId: spOrderIdSchema });
  const sandboxMessages = {
    paid: 'Test payment verified. No real money was taken.',
    failed: 'The test payment was declined. You can try again or pay at the pharmacy.',
    cancelled: 'The test payment was cancelled. You can try again or pay at the pharmacy.',
    unverified: 'shurjoPay has not confirmed this test payment yet. Check again in a moment.',
  } as const;

  // The patient's browser returns here from shurjoPay with its order id. The server asks shurjoPay directly; the
  // browser's word is never taken as proof. Asking again for a settled attempt returns the same answer.
  router.post('/sandbox-payments/verify', limited(30), async (req, res) => {
    const body = verifyInput.safeParse(req.body);
    if (!body.success) throw new PickupError(400, 'This payment link is incomplete. Open My orders to check the order.');
    const { accountId } = res.locals.patient;
    const attempt = await pickup.SandboxAttempts.findOne({ spOrderId: body.data.orderId, accountId }).lean();
    if (!attempt) throw new PickupError(404, 'We could not find this test payment for your account.');
    const settled = (record: typeof attempt) => {
      const result = record.status === 'verified' ? 'paid' : record.status === 'failed' ? 'failed' : record.status === 'cancelled' ? 'cancelled' : 'unverified';
      return res.json({ result, reference: record.orderReference, environment: 'sandbox', appliedToOrder: record.appliedToOrder === true,
        message: result === 'paid' && !record.appliedToOrder
          ? 'The sandbox verified this attempt, but it was not applied because the order was closed or already paid. No real money was taken.'
          : sandboxMessages[result] });
    };
    if (['verified', 'failed', 'cancelled'].includes(attempt.status)) return settled(attempt);
    if (attempt.status !== 'initiated' && attempt.status !== 'unverified') throw new PickupError(409, 'This test payment did not start. Start a new one from My orders.');
    const outcome = judgeVerification(await gateway().verify(body.data.orderId), {
      amountPoisha: attempt.amountPoisha, customerOrderId: attempt.customerOrderId, spOrderId: body.data.orderId,
    });
    const now = new Date();
    // The attempt and order are settled together; concurrent verifications cannot overwrite the winning result.
    const recorded = await pickup.db.transaction(async session => {
      const current = await pickup.SandboxAttempts.findById(attempt._id).session(session).lean();
      if (!current) throw new PickupError(404, 'Test payment not found.');
      if (!['initiated', 'unverified'].includes(current.status)) return current;
      let appliedToOrder = false;
      if (outcome.result === 'paid') {
        const order = await Orders.findOne({ reference: current.orderReference, accountId, pharmacyId: current.pharmacyId }).session(session).lean();
        if (order && payable(order) && order.totalPoisha === current.amountPoisha && current.currency === 'BDT' && current.environment === 'sandbox') {
          const paid = await Orders.updateOne({ _id: order._id }, { $set: { paymentStatus: 'sandbox-test-paid', sandboxPaidAt: now,
            revision: (order.revision ?? 0) + 1 } }, { session });
          if (!paid.matchedCount) throw new PickupError(409, 'This order changed. Check the test payment again.');
          appliedToOrder = true;
        }
      }
      const status: SandboxAttemptStatus = outcome.result === 'paid' ? 'verified' : outcome.result;
      const details = { ...(outcome.spCode && { spCode: outcome.spCode }), ...(outcome.bankTrxId && { bankTrxId: outcome.bankTrxId }),
        status, active: status === 'unverified', appliedToOrder, updatedAt: now, ...(status === 'verified' && { verifiedAt: now }) };
      await pickup.SandboxAttempts.updateOne({ _id: current._id }, { $set: details, ...(status !== 'unverified' && { $unset: { checkoutUrl: 1 } }) }, { session });
      return { ...current, ...details };
    });
    return settled(recorded);
  });

  router.use(pickupErrorHandler);
  return router;
}

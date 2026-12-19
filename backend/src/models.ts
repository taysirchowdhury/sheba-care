import { Schema, type Connection } from 'mongoose';
import type { Balance, InventoryCommand } from './stock.ts';
import type { BatchAction, BatchChange } from './batch-rules.ts';

interface Product {
  _id: string;
  brand: string;
  generic: string;
  strength: string;
  form: string;
  packageLabel: string;
  sellingUnit: string;
  active: boolean;
  ownerPharmacyId?: string;
  // F02 shared catalog: normalized identity for duplicate checks, and an edit revision.
  identityKey?: string;
  revision?: number;
  inventoryUseRevision?: number;
  // F10: staff must check a prescription for these medicines at pickup handover.
  prescriptionRequired?: boolean;
}
interface Pharmacy { _id: string; name: string; verified: boolean; active: boolean; checkoutEpoch?: number }
interface Membership { actorId: string; pharmacyId: string; active: boolean }
export interface Offer extends Balance { pharmacyId: string; productId: string; updatedAt: Date }
/** Stock effects of pickup orders: reserved at checkout (F05), then released or handed over (F10). */
export interface PickupMovement {
  type: 'pickup-reservation' | 'pickup-release' | 'pickup-handover';
  units: number;
  reference: string;
  reason?: string;
}
interface Movement {
  commandId: string;
  pharmacyId: string;
  productId: string;
  actorId: string;
  action: InventoryCommand['action'] | BatchAction | PickupMovement;
  batchChanges?: BatchChange[];
  before: Balance | null;
  after: Balance;
  occurredAt: Date;
  fingerprint: string;
}

const balanceFields = {
  batchManaged: Boolean,
  onHand: { type: Number, required: true },
  reserved: { type: Number, required: true },
  pricePoisha: { type: Number, default: null },
  reorderLevel: Number,
  listed: { type: Boolean, required: true },
  removed: Boolean,
  revision: { type: Number, required: true },
};
const balance = new Schema<Balance>(balanceFields, { _id: false, versionKey: false });

const product = new Schema<Product>({
  _id: String,
  brand: { type: String, required: true },
  generic: { type: String, required: true },
  strength: { type: String, required: true },
  form: { type: String, required: true },
  packageLabel: { type: String, required: true },
  sellingUnit: { type: String, required: true },
  active: { type: Boolean, required: true },
  ownerPharmacyId: String,
  identityKey: String,
  revision: Number,
  inventoryUseRevision: Number,
  prescriptionRequired: Boolean,
});
// Only shared catalog records carry an identityKey, so pharmacy-private entries are unaffected.
product.index({ identityKey: 1 }, { unique: true, partialFilterExpression: { identityKey: { $type: 'string' } } });
product.index({ ownerPharmacyId: 1, active: 1, brand: 1, strength: 1 });

const pharmacy = new Schema<Pharmacy>({
  _id: String,
  name: { type: String, required: true },
  verified: { type: Boolean, required: true },
  checkoutEpoch: Number,
  active: { type: Boolean, required: true },
});

const membership = new Schema<Membership>({
  actorId: { type: String, required: true },
  pharmacyId: { type: String, required: true },
  active: { type: Boolean, required: true },
});
membership.index({ actorId: 1, pharmacyId: 1 }, { unique: true });

const offer = new Schema<Offer>({
  ...balanceFields,
  pharmacyId: { type: String, required: true },
  productId: { type: String, required: true },
  updatedAt: { type: Date, required: true },
});
offer.index({ pharmacyId: 1, productId: 1 }, { unique: true });
offer.index({ listed: 1, productId: 1, pharmacyId: 1 });

export interface MedicineBatch {
  _id: string; pharmacyId: string; productId: string; batchNumber: string; expiryDate: string;
  quantity: number; reserved: number; quarantined: boolean; revision: number; updatedAt: Date;
}
const batch = new Schema<MedicineBatch>({
  _id: String, pharmacyId: { type: String, required: true }, productId: { type: String, required: true },
  batchNumber: { type: String, required: true }, expiryDate: { type: String, required: true },
  quantity: { type: Number, required: true }, reserved: { type: Number, required: true },
  quarantined: { type: Boolean, required: true }, revision: { type: Number, required: true },
  updatedAt: { type: Date, required: true },
}, { versionKey: false });
batch.index({ pharmacyId: 1, productId: 1, batchNumber: 1 }, { unique: true });
batch.index({ pharmacyId: 1, productId: 1, expiryDate: 1 });

const movement = new Schema<Movement>({
  commandId: { type: String, required: true },
  pharmacyId: { type: String, required: true },
  productId: { type: String, required: true },
  actorId: { type: String, required: true },
  action: { type: Schema.Types.Mixed, required: true },
  batchChanges: { type: [Schema.Types.Mixed], default: undefined },
  before: { type: balance, default: null },
  after: { type: balance, required: true },
  occurredAt: { type: Date, required: true },
  fingerprint: { type: String, required: true },
});
movement.index({ pharmacyId: 1, commandId: 1 }, { unique: true });
movement.index({ pharmacyId: 1, productId: 1, occurredAt: -1, _id: -1 });
movement.index({ pharmacyId: 1, productId: 1, 'after.revision': -1 });
movement.index({ pharmacyId: 1, occurredAt: -1, _id: -1 });

export function inventoryModels(db: Connection) {
  return {
    Product: db.model('CatalogProduct', product, 'catalog_products'),
    Pharmacy: db.model('Pharmacy', pharmacy, 'pharmacies'),
    Membership: db.model('PharmacyMembership', membership, 'pharmacy_memberships'),
    Offer: db.model('Offer', offer, 'pharmacy_offers'),
    Batch: db.model('MedicineBatch', batch, 'medicine_batches'),
    Movement: db.model('InventoryMovement', movement, 'inventory_movements'),
  };
}

export type InventoryModels = ReturnType<typeof inventoryModels>;

export async function ensureInventoryCollections(models: InventoryModels) {
  await Promise.all([
    models.Product.createCollection(), models.Pharmacy.createCollection(),
    models.Membership.createCollection(), models.Offer.createCollection(), models.Movement.createCollection(), models.Batch.createCollection(),
  ]);
  await Promise.all([
    models.Membership.createIndexes(), models.Offer.createIndexes(), models.Movement.createIndexes(), models.Batch.createIndexes(),
  ]);
}

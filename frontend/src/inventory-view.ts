export interface Product {
  _id: string;
  brand: string;
  generic: string;
  strength: string;
  form: string;
  packageLabel: string;
  sellingUnit: string;
  active: boolean;
}

export interface Balance {
  batchManaged?: boolean;
  available?: number;
  onHand: number;
  reserved: number;
  pricePoisha: number | null;
  listed: boolean;
  removed?: boolean;
  revision: number;
  reorderLevel?: number;
}

export interface Offer extends Balance {
  productId: string;
  updatedAt: string;
  batchSummary?: { unassigned: number; unassignedReserved: number; expired: number; near: number; quarantined: number; blocked: number };
}

export interface PharmacyInventory {
  offers: Offer[];
  products: Product[];
}

export const actionLabel = {
  add: 'Medicine added to stock',
  publish: 'Offer published',
  receipt: 'Stock received',
  'walk-in-sale': 'Walk-in sale',
  adjust: 'Stock adjusted',
  price: 'Price changed',
  listing: 'Listing changed',
  clear: 'Stock cleared',
  remove: 'Medicine removed',
  'pickup-reservation': 'Pickup stock reserved',
  'batch-enable': 'Batch tracking enabled',
  'batch-register': 'Batch registered',
  'batch-receive': 'Existing batch received',
  'batch-correct': 'Batch corrected',
  'batch-quarantine': 'Batch quarantined',
  'batch-release': 'Batch released',
  'batch-remainder': 'Unassigned stock corrected',
  'pickup-release': 'Pickup reservation released',
  'pickup-handover': 'Pickup handed over',
};

export type Action = keyof typeof actionLabel;
export type StockState = 'in' | 'low' | 'out' | 'unlisted';
export const stateLabel: Record<StockState, string> = {
  in: 'In stock', low: 'Low stock', out: 'Out of stock', unlisted: 'Not listed',
};

export const available = (balance: Balance) => balance.available ?? (balance.batchManaged ? 0 : balance.onHand - balance.reserved);
export const stockState = (offer: Balance): StockState => !offer.listed ? 'unlisted' : available(offer) === 0
  ? 'out' : offer.reorderLevel !== undefined && available(offer) <= offer.reorderLevel ? 'low' : 'in';
export const productName = (product: Pick<Product, 'brand' | 'strength'>) => `${product.brand} ${product.strength}`;
export const taka = (poisha: number) => `৳ ${(poisha / 100).toFixed(2)}`;
export const inventoryPrice = (poisha: Balance['pricePoisha']) => poisha === null ? 'Not set' : taka(poisha);
export const formattedDate = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dhaka',
});

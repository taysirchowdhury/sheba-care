import { z } from 'zod';

const units = z.number().int().min(0).max(1_000_000_000);
const positiveUnits = units.min(1);
const price = z.number().int().min(1).max(1_000_000_000);
const reason = z.string().trim().min(3).max(240);
export const inventoryKey = z.string().regex(/^[a-zA-Z0-9-]{1,100}$/);
const medicineText = z.string().max(100)
  .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value))
  .transform(value => value.normalize('NFKC').replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(1).max(100));
export const newMedicine = z.strictObject({
  brand: medicineText, generic: medicineText, strength: medicineText,
  form: medicineText, packageLabel: medicineText, sellingUnit: medicineText,
});
export type NewMedicine = z.infer<typeof newMedicine>;
const publish = z.strictObject({
  type: z.literal('publish'), openingUnits: units, pricePoisha: price, reorderLevel: units.optional(),
});
const add = publish.extend({ type: z.literal('add'), pricePoisha: price.optional() });
export const inventoryActions = ['add', 'publish', 'receipt', 'walk-in-sale', 'adjust', 'price', 'listing', 'clear', 'remove'] as const;
export const newMedicineOffer = z.strictObject({ commandId: z.uuid(), medicine: newMedicine, action: add });

export const inventoryCommand = z.object({
  commandId: z.uuid(),
  actorId: inventoryKey,
  pharmacyId: inventoryKey,
  productId: inventoryKey,
  expectedRevision: units,
  action: z.discriminatedUnion('type', [
    publish,
    add,
    z.strictObject({ type: z.literal('receipt'), units: positiveUnits, reason: reason.optional() }),
    z.strictObject({ type: z.literal('walk-in-sale'), units: positiveUnits, reason: reason.optional() }),
    z.strictObject({ type: z.literal('adjust'), onHand: units, reason }),
    z.strictObject({ type: z.literal('price'), pricePoisha: price, reason: reason.optional() }),
    z.strictObject({ type: z.literal('listing'), listed: z.boolean(), pricePoisha: price.optional() }),
    z.strictObject({ type: z.literal('clear'), reason }),
    z.strictObject({ type: z.literal('remove'), reason }),
  ]),
}).strict();

export type InventoryCommand = z.infer<typeof inventoryCommand>;
export interface Balance {
  batchManaged?: boolean;
  onHand: number;
  reserved: number;
  pricePoisha: number | null;
  reorderLevel?: number;
  listed: boolean;
  removed?: boolean;
  revision: number;
}

type InventoryErrorCode = 'forbidden' | 'missing' | 'conflict' | 'invalid';

export class InventoryError extends Error {
  readonly code: InventoryErrorCode;

  constructor(code: InventoryErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function applyStockCommand(current: Balance | null, command: InventoryCommand): Balance {
  const { expectedRevision, action } = command;
  if (expectedRevision !== (current?.revision ?? 0)) {
    throw new InventoryError('conflict', 'Inventory has changed. Reload the offer.');
  }
  if (action.type === 'add' || action.type === 'publish') {
    if (current && !current.removed) throw new InventoryError('conflict', 'This medicine is already in your inventory.');
    return {
      ...(current?.batchManaged && { batchManaged: true }),
      onHand: action.openingUnits,
      reserved: 0,
      pricePoisha: action.pricePoisha ?? null,
      ...(action.reorderLevel === undefined ? {} : { reorderLevel: action.reorderLevel }),
      listed: action.type === 'publish',
      ...(current?.removed && { removed: false }),
      revision: (current?.revision ?? 0) + 1,
    };
  }

  if (!current || current.removed) throw new InventoryError('missing', 'This medicine is not in your inventory.');
  const next = { ...current, revision: current.revision + 1 };
  switch (action.type) {
    case 'receipt': next.onHand += action.units; break;
    case 'walk-in-sale':
      if (action.units > current.onHand - current.reserved) {
        throw new InventoryError('invalid', 'There are not enough available units for this sale.');
      }
      next.onHand -= action.units;
      break;
    case 'adjust': next.onHand = action.onHand; break;
    case 'price': next.pricePoisha = action.pricePoisha; break;
    case 'listing':
      next.listed = action.listed;
      if (action.listed) {
        next.pricePoisha = action.pricePoisha ?? current.pricePoisha;
        if (!price.safeParse(next.pricePoisha).success) {
          throw new InventoryError('invalid', 'Set a unit price before publishing this offer.');
        }
      }
      break;
    case 'clear':
    case 'remove':
      if (current.reserved > 0) {
        throw new InventoryError('invalid', 'Complete or cancel the outstanding reservations before clearing or removing this medicine.');
      }
      next.onHand = 0;
      if (action.type === 'remove') {
        next.listed = false;
        next.removed = true;
      }
      break;
  }
  if (!units.safeParse(next.onHand).success || next.onHand < next.reserved) {
    throw new InventoryError('invalid', 'The resulting stock must cover reserved units and stay within range.');
  }
  return next;
}

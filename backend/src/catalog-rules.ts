import { z } from 'zod';
import { newMedicine, type NewMedicine } from './stock.ts';

// F02: rules for the shared medicine reference catalog. Kept free of database code so they can be unit tested.

export const catalogProductId = z.string().regex(/^[a-zA-Z0-9-]{1,100}$/);
const reason = z.string().trim().min(3).max(240);
const revision = z.number().int().min(0).max(1_000_000_000);
const filterText = z.string().max(100)
  .transform(value => value.normalize('NFKC').replace(/\s+/g, ' ').trim())
  .optional()
  .transform(value => value || undefined);

/** Fields that together identify one exact medicine product. Selling unit is descriptive, not identity. */
export const identityFields = ['brand', 'generic', 'strength', 'form', 'packageLabel'] as const;
type Identity = Pick<NewMedicine, typeof identityFields[number]>;

/**
 * Two records describe the same product when every identity field matches, ignoring case and spacing,
 * so "Napa 500mg" and "napa 500 MG" collide while 500 mg and 650 mg, or tablet and syrup, stay distinct.
 */
export function identityKey(medicine: Identity) {
  return JSON.stringify(identityFields.map(field => medicine[field].normalize('NFKC').toLowerCase().replace(/\s+/g, '')));
}

export function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const catalogSearch = z.object({
  q: filterText,
  form: filterText,
  strength: filterText,
  package: filterText,
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type CatalogSearch = z.infer<typeof catalogSearch>;

const searchFields = ['brand', 'generic', 'strength', 'form', 'packageLabel'] as const;
const exact = (value: string) => new RegExp(`^${escapeRegex(value)}$`, 'i');

/** Patients only ever see active products from the shared catalog, never pharmacy-private entries. */
export function catalogFilter({ q, form, strength, package: packageLabel }: CatalogSearch) {
  const words = q?.split(' ').slice(0, 6) ?? [];
  return {
    active: true,
    ownerPharmacyId: null,
    ...(form && { form: exact(form) }),
    ...(strength && { strength: exact(strength) }),
    ...(packageLabel && { packageLabel: exact(packageLabel) }),
    // Every word must appear somewhere in the product's description, so "napa 500" or "paracetamol syrup" work.
    ...(words.length && {
      $and: words.map(word => {
        const pattern = new RegExp(escapeRegex(word), 'i');
        return { $or: searchFields.map(field => ({ [field]: pattern })) };
      }),
    }),
  };
}

/** Saved medicines screen: search within your own favorites and sort them. */
export const favoritesQuery = z.object({
  q: filterText,
  sort: z.enum(['name', 'recent']).default('name'),
});

interface SavedProduct { brand: string; generic: string; strength: string; form: string; packageLabel: string; savedAt: Date }
export function arrangeFavorites<T extends SavedProduct>(items: T[], { q, sort }: z.infer<typeof favoritesQuery>) {
  const words = q?.toLowerCase().split(' ') ?? [];
  const matching = items.filter(item => {
    const text = `${item.brand} ${item.generic} ${item.strength} ${item.form} ${item.packageLabel}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
  return matching.sort((a, b) => sort === 'recent'
    ? b.savedAt.getTime() - a.savedAt.getTime()
    : `${a.brand} ${a.strength}`.localeCompare(`${b.brand} ${b.strength}`, 'en', { numeric: true, sensitivity: 'base' }));
}

export const adminCatalogQuery = z.object({
  q: filterText,
  status: z.enum(['active', 'archived', 'submitted']).default('active'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

// F10: the optional prescription-only flag sits beside the medicine details, so it never changes a product's identity.
const prescriptionRequired = z.boolean().optional();
export const createProduct = z.strictObject({ medicine: newMedicine, prescriptionRequired });
export const correctProduct = z.strictObject({ revision, medicine: newMedicine, reason, prescriptionRequired });
export const changeStatus = z.strictObject({ revision, active: z.boolean(), reason });
export const promoteProduct = z.strictObject({ revision, reason });
export const favoriteRequest = z.strictObject({ productId: catalogProductId });

/** Matches a stored revision; records created before F02 have no revision and count as 0. */
export const revisionFilter = (value: number) => value === 0 ? { revision: { $in: [0, null] } } : { revision: value };

export const catalogActions = ['create', 'correct', 'archive', 'restore', 'promote'] as const;
export type CatalogAction = typeof catalogActions[number];

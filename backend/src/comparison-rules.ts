import { z } from 'zod';
import { catalogProductId } from './catalog-rules.ts';

const area = z.string().max(100).transform(value => value.normalize('NFKC').trim().replace(/\s+/g, ' '))
  .pipe(z.string().max(60).refine(value => !/[\p{Cc}\p{Cf}]/u.test(value))).default('');
const stock = z.enum(['all', 'in-stock', 'out-of-stock']).default('all');
const sort = z.enum(['price-asc', 'price-desc', 'stock-desc', 'area']).default('price-asc');
export const offerId = z.string().regex(/^[a-f0-9]{24}$/);
const selectedIds = z.array(offerId).max(20).transform(values => [...new Set(values)].sort());
export const comparisonCriteria = z.strictObject({ area, stock, sort, selected: selectedIds.default([]) });
export type ComparisonCriteria = z.infer<typeof comparisonCriteria>;
export const comparisonQuery = z.strictObject({
  area, stock, sort, page: z.coerce.number().int().min(1).max(10000).default(1),
  selected: z.string().max(500).default('').transform(value => value ? value.split(',') : []).pipe(selectedIds),
});
export const saveComparison = z.strictObject({ productId: catalogProductId, criteria: comparisonCriteria });
export const savedComparisonQuery = z.strictObject({ page: z.coerce.number().int().min(1).max(10000).default(1) });
export function criteriaKey(criteria: ComparisonCriteria) {
  return JSON.stringify([criteria.area.toLowerCase(), criteria.stock, criteria.sort, [...criteria.selected].sort()]);
}
export const comparisonPageSize = 20;

// No inferred pack conversion: existing product data has free-text selling-unit labels only.
// Price and quantity rankings are valid only when all presentation fields and the declared unit match.
export const comparisonSort = (sort: ComparisonCriteria['sort']): Record<string, 1 | -1> => ({
  comparable: -1,
  ...(sort === 'price-asc' ? { rankedPrice: 1 as const } : sort === 'price-desc' ? { rankedPrice: -1 as const }
    : sort === 'stock-desc' ? { rankedStock: -1 as const } : { area: 1 as const }),
  pharmacyName: 1, pharmacyId: 1, productId: 1, _id: 1,
});

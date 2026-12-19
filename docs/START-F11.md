# F11 — Cross-pharmacy medicine price and stock comparison

## Patient workflow
1. Medicines → Medicine catalog → choose the exact brand, ingredient, strength, form, pack and unit → Compare pharmacy prices and stock.
2. Review participating pharmacies and prices in BDT per declared selling unit. Zero stock is visible but is not an available price. A different selling unit is labeled and excluded from price and quantity rankings; no conversion is inferred.
3. Sort by price, stock or area; filter by area or availability. Select up to 20 offers, optionally show just those selected, and save the comparison after signing in. With none selected, saving stores the filters for all offers.
4. My account → Saved comparisons → reopen or remove. Reopening runs a fresh comparison query, never a saved price/stock snapshot.
5. View pharmacy opens the exact offered product in the existing F05 pickup listing; stock, availability at pickup time, price and reservation are revalidated by F05/F08/F10.

## Implementation
- `comparison-rules.ts`: strict query and body validation; canonical selection key; deterministic, paginated ranking.
- `comparison.ts`: public GET `/api/v1/catalog/products/:id/comparison`; signed-in patient GET/POST `/api/v1/saved-comparisons` and DELETE `/api/v1/saved-comparisons/:id`. MongoDB `saved_comparisons` stores ownership, product ID, filter criteria, selected offer IDs, and saved time. Unique compound index prevents duplicate saved criteria; deletes are scoped to the current patient. Do not expose private accounts, batch rows, or reserved counts to patients.
- Canonical active shared product anchors exact matching of brand, generic, strength, form and pack. Existing public offer pipeline applies verified/active pharmacy, listed/not removed, active product and correct ownership; F05 pickup settings must have at least one published pickup window. Only compatible unit offers contribute to ranked price and stock; no medicine substitution or guessed conversion. Price is integer poisha. F08 calculates sellable counts, including unbatched legacy offers and eligible tracked lots minus reservations.
- `ComparisonPage.tsx` / `comparison.css`: responsive list, filters, price/stock summary, shortlist and patient saved comparison management. `useStockRefresh` uses existing Socket.IO offer invalidation, visibility and 30-second fallback; F08 day rollover invalidation is reused. Offer updated time is the inventory record timestamp (not a promise that a stock reading will remain valid).
- No new API key, dependency, lockfile change, or stock balance. Ask Sheba navigation points to comparison; its F04 existing search/grounding remains separate.

## Acceptance checks
- Production build and all unit tests. Use `npm run test:db` ONLY with an isolated loopback MongoDB replica set using SHEBA_TEST_URI (never your Atlas URI).
- With two or more approved pharmacies publishing pickup hours, list the same catalog item at different prices; change inventory price, sell units or change visibility while the comparison is open. Check updated prices/counts and filter retention. A zero-stock offer remains distinguishable, and unavailable prices are excluded from the lowest available price.
- Verify a different strength/form/pack does not appear; incompatible declared units stay unranked and clearly labeled.
- Select, save, reopen and remove; a different patient cannot read or delete another patient's saved criteria.
- Follow View pharmacy and check that the exact product is displayed. Check phone-sized and dark-mode layouts.
- Manual browser testing on the user's Atlas database remains necessary; automated database tests and browser smoke tests use disposable synthetic fixtures.

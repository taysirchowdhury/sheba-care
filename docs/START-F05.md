# Try F05: Pharmacy Discovery, Medicine Cart and Pickup Ordering

F05 builds on F01 (inventory) and F02 (catalog). Start both servers as in [START-F01](START-F01.md).

## Demo accounts in the development database

| Role | Email | Password |
|---|---|---|
| Pharmacy (approved, "Demo Care Pharmacy", Mohakhali) | `pharmacy-demo@example.test` | `pharmacy-password-123` |
| Patient | `patient-sadman@example.test` | `patient-password-123` |

These are synthetic test accounts in your own development database only.

## Pharmacy: publish pickup settings

1. Sign in at **http://127.0.0.1:5173/home/pharmacy** and open **Pickup settings**.
2. Set the **area**, **address** and **preparation time** (the minimum minutes between ordering and collection).
3. For each day, set opening hours and one or more **pickup windows** inside them. Save.
4. Add a **temporary closure** with a reason. Pickup times during it are hidden from patients.
5. Incoming orders are handled on the **Pickup orders** page: see [START-F10](START-F10.md).

A pharmacy appears to patients only when it is verified, active, and has at least one pickup window.

## Patient: find a pharmacy and order

1. Open **Pharmacies** in the header (`/pharmacies`) and filter by area.
2. Open a pharmacy to see its hours, closures, preparation time and medicines with live prices and stock.
3. Sign in as a patient and **Add to cart**. A cart holds medicines from one pharmacy. Adding from another pharmacy asks before emptying the cart.
4. In **Cart**, change quantities, remove items and **choose a pickup time** (30-minute slots inside the pickup windows).
5. **Place pickup order.** The backend rechecks the pharmacy, the pickup time, stock and live prices:
   - unavailable or short items are rejected with the problem shown
   - a price that changed since the cart was shown is listed for you to confirm
6. On success you get a **pickup reference** (for example `SC-9FFPN39X`) and a pending order with the prices frozen at checkout. **My orders** lists them.

There is no online payment and no delivery address: the order is paid at the pharmacy. Checkout reserves the ordered units; F10 hands them over or releases them.

## API

| Method and path | Who | Purpose |
|---|---|---|
| `GET /api/v1/pharmacies?area&q` | Anyone | Participating pharmacies and the list of areas |
| `GET /api/v1/pharmacies/:id` | Anyone | Hours, pickup windows, lead time, closures, pickup slots |
| `GET /api/v1/pharmacies/:id/offers` | Anyone | Medicines with live price and sellable quantity |
| `GET /api/v1/cart` | Patient | Cart with live prices, stock status and pickup slots |
| `POST /api/v1/cart/items` `{ pharmacyId, productId, quantity, replaceCart? }` | Patient | Add to cart |
| `POST /api/v1/cart/items/:productId` `{ quantity }` | Patient | Change quantity |
| `POST /api/v1/cart/items/:productId/remove` | Patient | Remove an item |
| `POST /api/v1/cart/pickup-time` `{ pickupAt }` | Patient | Choose a listed pickup slot |
| `POST /api/v1/cart/clear` | Patient | Empty the cart |
| `POST /api/v1/cart/checkout` `{ checkoutId, cartVersion, confirmedPrices }` | Patient | Atomically reserve stock and create the pending pickup order |
| `GET /api/v1/pickup-orders`, `GET /api/v1/pickup-orders/:reference` | Patient | Own orders |
| `GET /api/v1/pharmacy-pickup/settings`, `POST …/settings` | Pharmacy | Pickup settings |
| `POST /api/v1/pharmacy-pickup/closures`, `POST …/closures/:id/remove` | Pharmacy | Temporary closures |
| `GET /api/v1/pharmacy-pickup/orders` | Pharmacy | Incoming orders (filters and actions: see [START-F10](START-F10.md)) |

## For teammates

- New collections: `pharmacy_pickup_settings` (keyed by pharmacy id), `patient_carts`, `pickup_orders`.
- Prices and stock are read from F01's `pharmacy_offers`. Sellable = on hand − reserved. There is no separate stock balance.
- F09 (payment) and F10 (fulfillment) extend `pickup_orders`: `status` starts at `pending` and `paymentMethod` at `pay-at-pharmacy`.
- Code: `backend/src/pickup.ts`, `pickup-rules.ts`, tests in `pickup.test.ts`; `frontend/src/PickupPages.tsx` and `PickupSettings.tsx`.

Checkout requires the current cart version from GET /api/v1/cart. Orders reserve units until they are collected, rejected, cancelled or marked not collected (F10). Use an isolated development database for demonstrations. Orders created by an older F05 build without reservations must be reviewed separately; they are not silently backfilled.

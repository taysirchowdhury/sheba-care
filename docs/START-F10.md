# Try F10: Pharmacy Order Fulfillment

F10 completes the pickup orders created by F05. Pharmacy staff confirm, prepare and hand over orders, or reject them. Patients follow each order live and can cancel it until it is ready. Every way an order can end either takes the reserved stock out of the pharmacy's inventory (handover) or releases its hold (reject, cancel, not collected).

Start both servers as in [START-F01](START-F01.md). Use the demo accounts from [START-F05](START-F05.md).

## Order lifecycle

```
pending ──confirm──▶ confirmed ──prepare──▶ preparing ──ready──▶ ready ──handover──▶ collected
   │                    │  └──────────ready──────────────▲          │
   ├── reject (pharmacy, reason required) ── from any open status ──▶ rejected
   ├── cancel (patient) ──────────────────── from pending, confirmed or preparing ──▶ cancelled
   └── not collected (pharmacy) ──────────── from any open status, after the 30-minute pickup window ──▶ not-collected
```

| Ends as | Stock effect |
|---|---|
| collected | on hand − quantity, reserved − quantity (the units leave the shelf) |
| rejected, cancelled, not collected | reserved − quantity (eligible units become available again) |

Each change runs in one database transaction with a revision check, so two people acting on the same order at once cannot both succeed. Stock changes appear in **Movement history** as "Pickup reservation released" or "Pickup handed over", with the order reference.

## Admin: mark prescription-only medicines

1. Sign in as an administrator and open **Medicine catalog**.
2. **Correct** a medicine and tick **Prescription-only medicine**. Enter a reason and save.
3. Patients now see an **Rx · Prescription needed at pickup** badge on the catalog, pharmacy pages, cart and orders.

Orders retain the checkout flag; the current catalog policy is also checked at handover.

## Pharmacy: work through orders

1. Sign in at **http://127.0.0.1:5173/home/pharmacy** and open **Pickup orders**.
2. **Open** shows every order still in progress, earliest pickup first. **New** and **Ready** show counts. Search by pickup reference.
3. On a new order: **Confirm order**, or **Reject** with a reason the patient will see.
4. Then **Start preparing** (optional) and **Mark ready**.
5. At the counter the patient shows their reference. Choose **Hand over** and:
   - type the reference the patient shows (it must match the order)
   - tick the prescription check if any line is marked Rx
   - record the payment method and amount (prefilled with the total; it must equal the total) and an optional receipt number
6. Once the pickup time has passed, an open order can be marked **Not collected**, with an optional note.

The page updates live when the patient cancels or another staff member changes an order.

## Patient: follow and cancel

1. Place an order as in F05. **My orders** shows its status, which updates live.
2. Open **Order history** to see each step with its time and any reason.
3. **Cancel order** (with a confirmation step) is available while the order is pending, confirmed or preparing. Once it is ready, contact the pharmacy instead.
4. A rejected order shows the pharmacy's reason.

## API

| Method and path | Who | Body | Purpose |
|---|---|---|---|
| `GET /api/v1/pharmacy-pickup/orders?status&reference&page` | Pharmacy | | `status`: `active` (default), `all` or one status. 25 per page with `hasMore` and `activeCounts` |
| `POST /api/v1/pharmacy-pickup/orders/:reference/confirm` | Pharmacy | `{ revision }` | pending → confirmed |
| `POST …/orders/:reference/prepare` | Pharmacy | `{ revision }` | confirmed → preparing |
| `POST …/orders/:reference/ready` | Pharmacy | `{ revision }` | confirmed or preparing → ready |
| `POST …/orders/:reference/reject` | Pharmacy | `{ revision, reason }` | Reason of 3 to 240 characters; releases stock |
| `POST …/orders/:reference/not-collected` | Pharmacy | `{ revision, reason? }` | Only after the 30-minute pickup window; releases stock |
| `POST /api/v1/pharmacy-pickup/orders/handover` | Pharmacy | `{ reference, revision, prescriptionChecked?, payment: { method, amountPoisha, receiptNumber? } }` | ready → collected; records the counter payment |
| `POST /api/v1/pickup-orders/:reference/cancel` | Patient | `{ revision }` | Until ready; releases stock |
| `GET /api/v1/pickup-orders`, `GET …/:reference` | Patient | | Now include `statusHistory`, `revision`, `paymentStatus`, `rejectionReason` |

`method` is `cash`, `card` or `mobile-banking`. A stale `revision` returns 409 with `code: "order-changed"`; a step the order's status does not allow returns 409 with `code: "order-state"`.

Live updates: a signed-in browser's Socket.IO connection joins `patient:<accountId>` or `pharmacy:<pharmacyId>`. A change to an order sends `pickup-orders:changed (no payload)` to those two rooms only, and the page then re-reads the order through the API.

## For teammates

- New collection: `pickup_payments` (one `counter` record per order, unique). F09 uses a separate sandbox attempt collection.
- `pickup_orders` gains `revision`, `paymentStatus`, `rejectionReason`, `collectedAt`, and `statusHistory[].reason` / `actor`. Orders from before F10 have no `revision` and are treated as revision 0 and unpaid.
- `catalog_products` gains an optional `prescriptionRequired` boolean. It is not part of a product's identity.
- Movement types added to `inventory_movements`: `pickup-release` and `pickup-handover`.
- Pickup-hours and closure checks now protect every open order (pending, confirmed, preparing, ready), not only pending ones.
- Code: `backend/src/fulfillment-rules.ts` (pure rules, tested in `fulfillment.test.ts`), `pickup.ts` (`transitionOrder`, routes), `payments.ts`; `frontend/src/PharmacyOrders.tsx`, `pickup-orders.tsx` and `PickupPages.tsx`.
- Database test: `fulfillment.integration.test.ts` (run with `npm run test:db` against a loopback replica set).

## F08 compatibility

Reservation movements and batch allocations are checked for every transition. Collection decrements only the reserved lots and rejects expired/quarantined batches. Rejection, cancellation and non-collection release the actual holds (ineligible batches remain unavailable). Pre-F08 legacy reservations may be released; once batch tracking is enabled, unassigned legacy stock cannot be handed over. A missing or inconsistent movement blocks mutation. No existing database data is migrated or deleted.

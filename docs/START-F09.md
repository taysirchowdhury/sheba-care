# Try F09: shurjoPay Sandbox Test Payment

F09 lets a patient try paying for a pickup order through **shurjoPay's Sandbox**, shurjoPay's test system. **No real money moves.** Every screen and record calls it a test payment. Real payment still happens at the pharmacy counter (F10).

F09 builds on F10. Start both servers as in [START-F01](START-F01.md) and use the demo accounts from [START-F05](START-F05.md).

## Switch it on (local only)

Add these three lines to `backend/.env`. They are blank in `.env.example`:

```
SHURJOPAY_SANDBOX_USERNAME=
SHURJOPAY_SANDBOX_PASSWORD=
SHURJOPAY_SANDBOX_PREFIX=
```

- Fill them with the **public sandbox test credentials** from shurjoPay's developer documentation. Never use live merchant credentials.
- Never commit `.env`.
- Restart the backend.
- If any of the three is blank, test payments stay off, and the button answers "Sandbox test payments are not set up on this server."

The server always calls `https://sandbox.shurjopayment.com/api`. That address is fixed in the code, so this feature cannot take a real payment.

## Patient: make a test payment

1. Place a pickup order (F05). Open **My orders**.
2. On an open, unpaid order choose **Test payment (shurjoPay Sandbox)**. Enter a synthetic Bangladeshi test number, for example `01712345678`.
3. You are sent to shurjoPay's sandbox checkout. Complete or cancel the payment with the sandbox's test card or wallet.
4. shurjoPay sends you back to **/orders/payment-return**. Sheba-Care asks shurjoPay for the result and shows one of these:

| Result | Meaning |
|---|---|
| Test payment verified | shurjoPay code `1000` for exactly the order total in BDT, for this attempt. The order now shows "Sandbox test payment: no real money received" |
| Declined | Code `1001`. Try again, or pay at the pharmacy |
| Cancelled | Code `1002`. Try again, or pay at the pharmacy |
| Waiting for confirmation | Any other answer, or the amount, currency or ids don't match. **Check again** asks shurjoPay again. My orders shows existing attempt and test-payment history |

The browser's return link is never taken as proof of payment: the server always asks shurjoPay directly.

## Pharmacy: hand over a test-paid order

On **Pickup orders** the card shows **Sandbox test payment: no real money received**. **Hand over** still asks for the patient's reference and any prescription check. It does not ask for a payment, and it will not record a counter payment for this order.

## What leaves Sheba-Care

For each test payment the server sends shurjoPay's sandbox:
- the order amount and a new order id for that attempt
- generated synthetic customer name/email and a test address
- the synthetic test mobile number entered by the user and request IP (never a real customer's phone)

Sheba-Care does **not** store the phone number.

## API

| Method and path | Who | Body | Purpose |
|---|---|---|---|
| `POST /api/v1/pickup-orders/:reference/sandbox-payments` | Patient | `{ phone }` | Start a test payment for an open, unpaid order. Returns `{ checkoutUrl, environment: "sandbox" }`. Limited to 10 per 15 minutes |
| `POST /api/v1/pickup-orders/sandbox-payments/verify` | Patient | `{ orderId }` (shurjoPay's `order_id` from the return link) | Ask shurjoPay for the result. Returns `{ result, reference, message }`. A settled attempt returns the same answer, including whether it was applied to the order |
| `POST /api/v1/pharmacy-pickup/orders/handover` | Pharmacy | `{ reference, revision, prescriptionChecked? }` | For a sandbox-paid order, `payment` must be left out |

## For teammates

- New collection: `pickup_sandbox_payments`. One record per attempt, only one active attempt per order; retries reuse the existing checkout, with `environment: "sandbox"` and `status` (started, initiated, verified, failed, cancelled, unverified or error). It also stores `spOrderId`, `spCode` and `bankTrxId`, but never the phone number.
- `pickup_orders.paymentStatus` can now be `sandbox-test-paid`, with `sandboxPaidAt`.
- A cancelled or rejected sandbox-paid order needs no refund: no real money moved.
- Code: `backend/src/shurjopay-sandbox.ts` (sandbox client and result rules, tested in `shurjopay-sandbox.test.ts`), the routes in `pickup.ts`, and records in `payments.ts`. Database test: `sandbox-payment.integration.test.ts`, which uses a fake gateway.
- Not yet tried against the real sandbox. shurjoPay's docs (last updated April 2023) are inconsistent in places, so the client accepts `sp_code` and `amount` as text or numbers, requires both order identifiers, a matching BDT amount with no fractions of a poisha, a nonzero bank reference and no contradictory status; and allows checkout links on sandbox subdomains such as `sandbox.securepay.shurjopayment.com`.

## Review integration notes

F10 was adapted to F08 first. F09 never changes batch quantities directly. In a transaction, verify results are linked to the active order; a late success after counter payment/cancellation is stored as a test result but never applied. The sandbox UI is offered only when configuration is present. An active checkout link is reused; a started attempt interrupted before an URL was saved may be retried after two minutes. Test gateway records are separate from actual counter receipts. Do not deploy this academic sandbox flow as a real payment system.

Use the official developer documentation: https://shurjopay.com.bd/frontend-developers/direct-integration-with-api and https://shurjopay.com.bd/ (Sandbox credentials). The simulated gateway integration tests do not certify actual gateway responses or acceptance of localhost callback URLs. Complete a real sandbox test on the student's machine before marking this feature fully signed off.

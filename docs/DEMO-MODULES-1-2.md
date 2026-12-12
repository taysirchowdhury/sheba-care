# Sheba-Care | Module 1 and 2 demonstration database

Applies to the reviewed F01/F02/F04/F05 integration. It adds a development-only database seeder, not a new application feature or design. No API key, MongoDB URI, or real patient information is distributed. All demo provider identities, credentials, addresses, stock values, prices, fees and schedules are synthetic. Do not publish the seeded database to real patients.

## Run once

1. Stop both development servers. Keep the existing backend/.env private. Its MONGODB_DB must be a designated test/demo/dev database. The previously confirmed database was sheba_care_test_taysir.
2. After extracting the ZIP, run the installer from its extracted folder:

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'D:\Downloads\Sheba-Care_Module12_Demo_Data\Install-DemoSeed.ps1' -ProjectRoot 'D:\CSE471\Projects\sheba-care'
   ```

   The installer checks the reviewed F05 index tree and tracked worktree, then copies only two new TypeScript files and this guide. It does not alter or stage existing files. It will refuse an unexpected tree or an existing different file.
3. Verify the app:

   ```powershell
   Set-Location 'D:\CSE471\Projects\sheba-care'
   npm.cmd run build
   npm.cmd test
   npm.cmd run db:check
   ```

   Stop if any fails. Confirm the displayed database name, not the URI or password.
4. Dry run and apply to the named database:

   ```powershell
   $db = 'sheba_care_test_taysir'
   $out = 'D:\CSE471\Projects\Sheba-Care-Module12-Demo-Data'
   node --env-file=backend/.env backend/src/demo-seed.ts "--database=$db" "--output-directory=$out"
   if ($LASTEXITCODE -ne 0) { throw 'Dry run failed.' }
   node --env-file=backend/.env backend/src/demo-seed.ts "--database=$db" "--output-directory=$out" --apply
   if ($LASTEXITCODE -ne 0) { throw 'Seed stopped. Keep the output folder and send the safe error message.' }
   ```

   A remote Atlas database can take several minutes for the normal inventory and checkout transactions. Do not interrupt. The output folder must be empty on a new run and outside the repository. Keep it private. On successful completion a repeat run does not change any records or passwords. If the script reports an incomplete run, do not alter its test accounts before recovery. With the same credential folder and the same database, repeat with `--apply --resume`. If interrupted by closing the process, contact me before recovery; a running receipt will refuse another run. Do not drop the database or delete the receipt.
5. Start the backend and frontend in separate terminals.

   ```powershell
   npm.cmd run dev:server
   ```

   ```powershell
   npm.cmd run dev:client
   ```

   Open http://127.0.0.1:5173/. The generated `demo-credentials.json` has unique passwords for each demo login. Open locally (do not paste its contents into chat or commit it). The separate `demo-summary.json` has the counts and pickup references; `future-doctor-fixtures.json` contains the F03/F06 planning data.

## Seed contents

- 60 distinct shared catalog presentations (12 familiar sample entries carried forward from the project's original catalog seed, 48 fictional labelled examples). Reuses matching active catalog products; skips archived or selling-unit-incompatible entries without reactivating them. Includes multiple pack sizes, strengths, brands and dosage forms.
- 12 pharmacy applications: 8 approved with pickup, 1 approved without pickup windows, 1 pending, 1 rejected, 1 suspended. Approved operators have membership records. Pharmacies are spread across Dhaka areas. Their names and premises are fictional.
- Typical initial result: 103 new demo inventory records, 99 published, 9 zero available, 3 unlisted private submissions, 1 removed record, 132 stock movements (including receipts, sales, corrections, changes and reservations). Exact totals depend on catalog compatibility and existing data. Four identical medicine presentations appear across shops with different unit prices; the remaining rotating stock covers the rest of the catalog.
- Weekly opening and pickup windows, closed Fridays at some pharmacies, split pickup windows, varying preparation times, and a temporary simulated closure tomorrow at Demo Harbor Pharmacy.
- 5 patients, 1 demo administrator, 16 doctor applications (12 approved, 2 pending, 1 rejected and 1 suspended). 22 favorites, 4 actual pending pay-at-pharmacy pickup orders, 2 preloaded carts, 17 reserved inventory units. The orders are NOT marked paid or fulfilled. Pickup times are calculated relative to execution, generally at least 36 hours ahead. The ready cart can need a fresh slot if used days later. No automatic payment or order fulfillment is created.
- Existing manually created accounts, offers, orders and settings are not replaced. The app's normal catalog identity/revision and cart-version metadata may be initialized or incremented where relevant. Shared catalog identities are deliberately reused by demo offers. Repeated completed run returns the stored creation receipt (not a current live count).

## Account cheat sheet

All generated emails follow `demo-m12-<key>@example.test`. Each password is in the private local credentials file.

| Key | Portal / purpose |
| --- | --- |
| admin | Administrator: provider queues and catalog management |
| patient-01 | Patient: favorites, empty cart, fresh checkout and Gemini demo |
| patient-02 | Patient: prepared multi-line cart, Demo Riverside |
| patient-03 | Patient: three pending orders from three pharmacies |
| patient-04 | Patient: cart in Demo Parkside with insufficient stock and a changed line price |
| patient-05 | Patient: separate pending order, separate favorites |
| pharmacy-01 | Lakeview, Dhanmondi: price revision, movement history, private catalog submission, removed offer, pending order |
| pharmacy-02 | Northpoint, Uttara: Friday closed, pending order |
| pharmacy-03 | Maple, Banani: split windows, pending order and private catalog submission |
| pharmacy-04 | Cedar, Mohakhali: pending order |
| pharmacy-05 | Riverside, Mirpur: 60-minute lead time and prepared cart |
| pharmacy-06 | Parkside, Gulshan: stock and price conflict cart |
| pharmacy-07 | Harbor, Bashundhara: temporary closure |
| pharmacy-08 | Eastgate, Badda: regular pickup windows |
| pharmacy-09 | Elm, Farmgate: approved, no published pickup windows |
| pharmacy-10 / 11 / 12 | Provider pending / rejected / suspended |
| doctor-01 to doctor-12 | Approved synthetic doctors |
| doctor-13 to doctor-16 | Two pending, one rejected, one suspended |

If an earlier existing catalog product was archived, some core examples are substituted using other active presentations. Look up the actual visible records in the app; do not treat the listed test medicines or prices as clinical advice or actual retail prices.

## Module 1 acceptance examples

### F01 — Inventory and price management

- Patient: search Napa 500 mg and filter the exact presentation. Check the differing prices and stock in the demo pharmacies.
- Pharmacy-01: open Inventory/Movement history. Find receipt, walk-in sale and price-update movements. Inspect on-hand, reserved and available stock. Try a walk-in sale larger than available, which must fail. Compare public listing before and after permitted changes in a second browser session. Change the price of a listed item and reload/check the patient page. Do not modify reserved stock below its reservation.
- Inspect out-of-stock entries, low-stock warnings, the private submission and removed record. For a fresh publication example use the shared catalog or a novel explicitly demo product.
- Avoid using pending-order items for destructive changes. Complete/cancel/fulfill awaits later modules.

### F02 — Medicine catalog and formulation-aware search

- Search `Napa 500`, `Paracetamol`, `Demo Paracare`, `Demo Gastracare`, and filter by form, strength and pack. Identical ingredients are not automatically interchangeable.
- Patient-01: My account > Favorite medicines; search, sort, add/remove a favorite, then reload.
- Admin: Medicine catalog. Review active, archived and submitted records. Inspect history of the seeded archived record; review private submissions. Try a duplicate creation (same identity). For a correction, use a Demo-labelled item not reserved by an order; supply a reason and inspect history.
- Switch accounts to confirm role authorization and that favorites are patient-owned.

### F03 — Location-aware doctor discovery (later)

12 approved doctors will appear in the existing basic directory. Search by name or area such as Dhanmondi or Uttara. Pending, rejected and suspended doctors should not appear. Each of the 16 accounts has a future fixture with specialty, sample fee, area, a fictional clinic address, area geocode query and null coordinates. It is stored in the seed receipt and exported to future-doctor-fixtures.json. This is not yet a practice record: no verified coordinates, radius lookup, Geoapify response or new F03 behavior has been fabricated. During actual F03 integration, map these accounts to real practice schemas and confirm Geoapify candidates explicitly; synthetic addresses must not be claimed as real clinic coordinates. Use location/area testing according to the real feature rules.

## Module 2 acceptance examples

### F04 — Gemini patient assistant

Sign in as Patient-01 and open Ask Sheba. Ask free-form questions using the actual database:

- "Which medicines are currently available?"
- "Compare Napa 500 mg 10 tablets per strip across pharmacies."
- "Which pharmacies in Dhanmondi are listed?"
- "Are there any doctors listed in Uttara?"
- "How can I order medicine for pickup?"

Ask follow-ups, rename a conversation, close/reopen, and reload. Check that a different patient cannot see private conversations. The dataset does not create fabricated chatbot messages or call Gemini. Real responses require your existing configured Gemini API and provider availability. Public information only, no personal or medical information.

### F05 — Pharmacy discovery, cart and pickup ordering

- Open Pharmacies: see multiple results. Filter area Dhanmondi, Gulshan, Mirpur; inspect split hours and different lead times. Demo Elm does not participate in pickup; the pending/rejected/suspended pharmacies are excluded.
- Pharmacy-07: see the closure and verify that the corresponding pickup windows are unavailable to patients. Closures are time-relative and eventually expire.
- Patient-02: open Cart; inspect the prepared order and choose a new valid time if the seeded one has elapsed. Try adding another pharmacy's offer (must ask to replace/deny cross-pharmacy cart). Use Patient-01 for a fresh order.
- Patient-04: open Cart; one line has insufficient available stock, another changed price. Checkout must not silently accept inadequate stock or unconfirmed prices. Adjust/remove lines and confirm current prices to create a fresh order if desired.
- Patient-03 and Patient-05: My orders shows different pending orders; receipt totals are stored snapshots. Pharmacy-01 through Pharmacy-04 see their incoming orders. Compare units reserved and available.
- New order reference and stock reservations persist after reload. No payment is collected: pay at pharmacy only until Module 3. Orders remain pending at this stage.

### F06 — Consultation scheduling and availability (later)

The same doctor fixtures contain a weekly schedule template, 20/30-minute slots, capacity 1/2, Asia/Dhaka time zone, and sample closure templates. The next integration will convert these to actual practice schedules, dated slots and validated exceptions. No appointment, schedule collection, booking, or fictitious published availability is created now. No F07 appointments or Module 3 payment records are fabricated.

## Git workflow

Keep F05's reviewed merge commit separate. Seed source files and this documentation may be committed separately on the integration branch. Do not commit the generated credential/report directory or backend/.env. Do not commit against a teammate branch. Keep this seeded database separate from any production database; every generated test account is fictional.

## Verification

The seeder was rehearsed on an isolated MongoDB replica set with existing sample records. It uses the actual inventory command, provider review and checkout logic and checks each seed reservation against pending order quantities and snapshot totals. The same seed run is repeatable without duplicate effects. Build and existing unit tests were run against the combined source.

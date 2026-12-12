# Try F02: Medicine Catalog and Formulation-Aware Search

F02 builds on the F01 workspace. Follow [START-F01](START-F01.md) first to set up `backend/.env`, create an administrator, and start both servers.

## Add sample catalog medicines (optional)

```powershell
npm.cmd run catalog:seed
```

This adds 12 sample products, including look-alikes such as Napa 500 mg tablet, Napa Extend 665 mg, Napa syrup and a 200-tablet Napa box. Running it again adds nothing.

## Patient: search, details and favorites

1. Open **http://127.0.0.1:5173/medicines**, or choose **Medicine catalog** in the header. No sign-in is needed to search.
2. Type `napa` or `paracetamol`, then narrow the results by **Dosage form**, **Strength** and **Pack size**.
3. Open a medicine. Look-alike products appear under a warning that they are different products and not safe substitutes.
4. Sign in as a patient and choose **Save to favorites**. The medicine appears under **Favorite medicines** on **My account**, where it can be removed.

## Administrator: manage the catalog

Sign in at **http://127.0.0.1:5173/home/admin** and open the **Medicine catalog** tab.

- **Add medicine** creates a shared catalog product. Adding the same brand, generic, strength, form and pack again is rejected, even with different capitals or spacing (for example `500mg` and `500 MG`).
- **Correct** fixes details and requires a reason. **Archive** hides a medicine from search and public offers, and **Restore** brings it back. Each requires a reason.
- **History** shows every catalog change with the administrator, the reason and the edited fields.
- **Show → Pharmacy entries to review** lists medicines that pharmacies added through F01's *New medicine*. **Add to catalog** moves an entry into the shared catalog with the same ID, so the pharmacy's stock and offers carry over.

Open catalog pages refresh automatically when a catalog record changes.

## API

| Method and path | Who | Purpose |
|---|---|---|
| `GET /api/v1/catalog/products?q&form&strength&package&page` | Anyone | Search active shared products, 24 per page |
| `GET /api/v1/catalog/filters` | Anyone | Available forms, strengths and pack sizes |
| `GET /api/v1/catalog/products/:id` | Anyone | Product details and look-alike products |
| `GET /api/v1/catalog/favorites` | Patient | Saved products |
| `POST /api/v1/catalog/favorites` `{ productId }` | Patient | Save a product |
| `POST /api/v1/catalog/favorites/:id/remove` | Patient | Remove a saved product |
| `GET /api/v1/catalog-admin/products?status&q&page` | Admin | `active`, `archived` or `submitted` (pharmacy entries) |
| `POST /api/v1/catalog-admin/products` `{ medicine }` | Admin | Create |
| `POST /api/v1/catalog-admin/products/:id` `{ revision, medicine, reason }` | Admin | Correct |
| `POST /api/v1/catalog-admin/products/:id/status` `{ revision, active, reason }` | Admin | Archive or restore |
| `POST /api/v1/catalog-admin/products/:id/promote` `{ revision, reason }` | Admin | Move a pharmacy entry into the shared catalog |
| `GET /api/v1/catalog-admin/products/:id/history` | Admin | Change history |

## For teammates

- Product IDs in `catalog_products` never change. Use them to link inventory (F01), price comparison (F11) and the cart (F05).
- Shared products have no `ownerPharmacyId`. Search only ever shows active shared products.
- New collections: `favorite_products` and `catalog_changes`. Shared products also gain `identityKey` (unique, used for duplicate checks) and `revision` (used to stop two admins from overwriting each other's edits).
- Code: `backend/src/catalog.ts` and `catalog-rules.ts`, tests in `catalog.test.ts`, and `frontend/src/MedicineCatalog.tsx` and `CatalogAdmin.tsx`.

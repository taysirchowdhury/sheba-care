# Sheba-Care

Sheba-Care is a BRAC University software engineering team project for doctor discovery and pharmacy pickup. This work sample focuses on **pharmacy inventory and pricing**, the feature I built.

## Pharmacy inventory

Pharmacies can manage their inventory before deciding what to list publicly. The patient-facing offers page only shows published offers. On the server, a walk-in sale cannot use units that are already reserved, and a sale larger than the available stock is rejected.

The feature uses TypeScript, React with Vite, and an Express API that stores inventory and stock movements in MongoDB with Mongoose. Socket.IO lets the offers page refresh when inventory changes.

## What I tested

- The [stock unit tests](https://github.com/taysirchowdhury/sheba-care/blob/2b11c8e9a5641a3629e0c19c829134d89bad8b1f/backend/src/stock.test.ts#L12-L30) start with 15 units on hand and 10 reserved. A sale of 5 succeeds without touching the reserved stock; a sale of 6 is rejected.
- In a separate local API check with Postman, requesting 99 units when 17 were available returned HTTP 422 and left the stock unchanged.

## Browse the work

- [Inventory implementation and tests](https://github.com/taysirchowdhury/sheba-care/commit/2b11c8e9a5641a3629e0c19c829134d89bad8b1f)
- [Local setup and demo walkthrough](https://github.com/taysirchowdhury/sheba-care/blob/2b11c8e9a5641a3629e0c19c829134d89bad8b1f/docs/START-F01.md)

The links point to a fixed source revision so reviewers can see the same implementation. This is a coursework sample, not a live healthcare service.

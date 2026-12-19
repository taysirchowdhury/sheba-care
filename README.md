# Sheba-Care

**Connecting You to Care**

Sheba-Care is a full-stack healthcare coordination platform built for BRAC University's CSE471 Software Engineering Lab. It connects patients, doctors, pharmacy operators and administrators through a single web application for doctor discovery, appointment and clinic queue management, medicine availability and price comparison, and pharmacy pickup.

## Live demonstration

- **Web application:** [sheba-care-drab.vercel.app](https://sheba-care-drab.vercel.app)
- **Backend health:** [Render API](https://sheba-care-api.onrender.com/api/v1/health)
- **API through frontend:** [Proxy health check](https://sheba-care-drab.vercel.app/api/v1/health)

> **Academic demonstration only.** Listings and demo accounts are synthetic. Do not enter personal medical information, use the assistant for clinical decisions, or submit real payment information. shurjoPay operates in sandbox mode only. Render's free instance may take time to wake after inactivity.

## Features

### Module 1 — Foundational services

| Feature | Description |
| --- | --- |
| F01 · Pharmacy inventory and price management | Manage stock receipts, sales, corrections and offer prices; publish live available quantities and maintain movement history. |
| F02 · Medicine catalog and search | Search exact medicine presentations by brand, ingredient, strength, dosage form and pack; save favorites; administer catalog corrections and history. |
| F03 · Location-aware doctor discovery | Publish approved doctor practices, confirm map pins, filter by specialty and area, and find nearby doctors using Geoapify. |

### Module 2 — Service coordination

| Feature | Description |
| --- | --- |
| F04 · AI patient support assistant | Gemini-powered guidance grounded in public platform information, with privacy and medical-safety boundaries. |
| F05 · Pharmacy discovery and pickup orders | Browse participating pharmacies, select a pickup window, manage a single-pharmacy cart and reserve stock transactionally at checkout. |
| F06 · Doctor scheduling and availability | Configure weekly consultation windows, slot duration and capacity, temporary closures and published availability. |

### Module 3 — Advanced workflows

| Feature | Description |
| --- | --- |
| F07 · Appointment management | Book, reschedule and cancel eligible consultations with capacity checks, stable references and audit history. |
| F08 · Batch and expiry management | Track medicine lots, near-expiry and quarantined stock; allocate eligible stock using first-expiry-first-out (FEFO) and retain movement history. |
| F09 · Sandbox payment | Initiate shurjoPay test checkout and verify results on the server; no real payment is processed. |
| F10 · Pharmacy fulfillment | Confirm, prepare and hand over pickup orders; release or consume reservations exactly once and record counter payment details. |
| F11 · Medicine offer comparison | Compare price and sellable stock for matching presentations and compatible selling units across participating pharmacies; save comparison criteria. |
| F12 · Clinic token and queue management | Check in eligible appointments and registered walk-ins, issue tokens, manage calls and show each patient their private live queue position. |

## User portals

| Role | Entry point | Capabilities |
| --- | --- | --- |
| Patient | [Home](https://sheba-care-drab.vercel.app/) | Search doctors and medicines, compare offers, book consultations, place pickup orders, access the assistant and view private queue status. |
| Doctor | [Doctor portal](https://sheba-care-drab.vercel.app/home/doctor) | Apply for approval, publish a practice, configure availability and manage appointments and clinic sessions. |
| Pharmacy operator | [Pharmacy portal](https://sheba-care-drab.vercel.app/home/pharmacy) | Apply for approval, maintain offers and batches, publish pickup settings and fulfill orders. |
| Administrator | [Admin portal](https://sheba-care-drab.vercel.app/home/admin) | Review provider applications and manage the shared medicine catalog. |

## Architecture

```mermaid
flowchart LR
    U["Patient / Doctor / Pharmacy / Admin browser"]
    V["Vercel — React SPA"]
    R["Render — Express REST API + Socket.IO"]
    M[("MongoDB Atlas")]
    A["Gemini"]
    G["Geoapify"]
    P["shurjoPay Sandbox"]
    U -->|"HTTPS"| V
    V -->|"Same-origin /api/* rewrite"| R
    U <-->|"Authenticated WSS"| R
    R <-->|"Mongoose / transactions / change streams"| M
    R --> A
    R --> G
    R --> P
```

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, Leaflet |
| Backend | Node.js 24, Express 5, TypeScript, Zod |
| Data | MongoDB Atlas, Mongoose, unique indexes and transactions |
| Real-time | Socket.IO, MongoDB change streams and polling fallback |
| Integrations | Gemini, Geoapify, shurjoPay Sandbox |
| Hosting | Vercel (frontend), Render (backend), MongoDB Atlas (database) |

### Engineering decisions

- **Data integrity:** server-side stock and capacity revalidation, database transactions, revision checks and idempotent commands protect reservations, bookings, payments and queue transitions.
- **Security:** role and ownership checks on protected API routes, HttpOnly session cookies, provider approval and server-side environment secrets.
- **Real-time consistency:** committed changes emit invalidation events; clients fetch authoritative state through the API. Private records are not broadcast publicly.
- **Safety:** exact medicine matching, batch eligibility checks, prescription verification at pickup, bounded AI responses and sandbox-only online payments.
- **Deployment:** the static frontend proxies API requests to Render; browser WebSockets connect directly with short-lived single-use grants. API rewrites are not cached.

## Run locally

### Prerequisites

- Node.js 24 (see [`.nvmrc`](.nvmrc); the package requires Node 24.11 or later, below 25)
- npm and Git
- An isolated MongoDB development database on Atlas or a local replica set
- Optional credentials for Gemini, Geoapify and shurjoPay Sandbox

Clone the repository and install the locked dependencies from its root:

```sh
git clone https://github.com/taysirchowdhury/sheba-care.git
cd sheba-care
npm ci --include=dev
```

Copy [`backend/.env.example`](backend/.env.example) to `backend/.env` and configure your own scoped development database. On Windows PowerShell:

```powershell
Copy-Item backend/.env.example backend/.env
```

| Environment variable | Use |
| --- | --- |
| `MONGODB_URI`, `MONGODB_DB` | Private database connection and database name |
| `PORT` | Backend listening port (local default: 5000) |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | AI assistant |
| `GEOAPIFY_API_KEY` | Server-side geocoding and map support |
| `SHURJOPAY_SANDBOX_USERNAME`, `SHURJOPAY_SANDBOX_PASSWORD`, `SHURJOPAY_SANDBOX_PREFIX` | Sandbox-only payment configuration |
| `APP_ORIGIN` | Exact production frontend origin when deployed |

Never commit `backend/.env`, credentials, database exports or generated demo-account passwords.

Start the backend:

```sh
npm run db:check
npm run dev:server
```

Start the frontend in another terminal:

```sh
npm run dev:client
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). The local API health endpoint is [http://127.0.0.1:5000/api/v1/health](http://127.0.0.1:5000/api/v1/health). See the [F01 setup guide](docs/START-F01.md) for initial administrator and demo setup.

## Build and test

```sh
npm run build
npm test
```

Database integration tests exercise persistence, concurrency, authorization and state transitions. Run them only with `SHEBA_TEST_URI` pointing to a disposable **loopback MongoDB replica set**, never Atlas or the deployed database:

```sh
npm run test:db
```

The release-preparation regression run passed 85 unit tests and 14 isolated database integration tests. The production frontend and backend built successfully. Both public health routes returned a connected database after deployment. These checks establish build and connectivity; hosted authenticated workflows and third-party service acceptance should be verified independently before a demonstration.

## Repository structure

```text
sheba-care/
├── backend/              Express API, schemas, business rules and tests
│   └── src/
├── frontend/             React pages, components, styles and live refresh
│   └── src/
├── docs/                 Feature walkthroughs and deployment documentation
│   └── postman/          API testing resources
├── package.json          npm workspace scripts
├── package-lock.json     Locked dependencies
├── vercel.json           Frontend build, API rewrite and SPA routing
└── render.yaml           Backend service configuration
```

## Documentation

- [Deployment guide](docs/DEPLOYMENT.md)
- [Module 1–2 synthetic demo setup](docs/DEMO-MODULES-1-2.md)
- Feature walkthroughs: [F01](docs/START-F01.md), [F02](docs/START-F02.md), [F03](docs/START-F03.md), [F05](docs/START-F05.md), [F06](docs/START-F06.md), [F07](docs/START-F07.md), [F08](docs/START-F08.md), [F09](docs/START-F09.md), [F10](docs/START-F10.md), [F11](docs/START-F11.md), [F12](docs/START-F12.md).
- [API testing resources](docs/postman/)

## Project context

Developed as a three-member CSE471 Software Engineering Lab project, Department of Computer Science and Engineering, BRAC University. Individual feature branches retain implementation history; reviewed changes are integrated and released through `main`.

An early [F01 inventory implementation](https://github.com/taysirchowdhury/sheba-care/commit/2b11c8e9a5641a3629e0c19c829134d89bad8b1f) remains available for coursework review.

This repository is a demonstration, not a licensed medical or payment service. Real provider onboarding, live transactions, security review and operational monitoring require a separate production-readiness assessment.

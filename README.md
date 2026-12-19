# Sheba-Care

**Connecting You to Care.** A MERN healthcare coordination coursework project developed for BRAC University's CSE471 Software Engineering Lab. Sheba-Care demonstrates how patients, doctors, pharmacies and administrators can coordinate doctor appointments and pharmacy pickup through one platform.

> This is a university project demonstration, not a licensed healthcare or financial service. Hosted listings and accounts are synthetic. Do not enter personal medical information, rely on the system for medical decisions, or make real payments. shurjoPay is sandbox-only.

## Features

| ID | Functionality |
| --- | --- |
| F01 | Pharmacy inventory and price management with live stock updates |
| F02 | Formulation-aware medicine catalog and search |
| F03 | Verified, location-aware doctor discovery and interactive map pin selection |
| F04 | Gemini-powered patient assistant with public-context and safety boundaries |
| F05 | Pharmacy discovery, cart, pickup ordering and stock reservations |
| F06 | Doctor consultation scheduling, closures and published availability |
| F07 | Appointment booking, rescheduling, cancellation and booking history |
| F08 | Batch-level stock tracking, expiry, quarantine and audit history |
| F09 | shurjoPay sandbox payment initiation and server-side verification |
| F10 | Pharmacy fulfillment, reservation handling and handover |
| F11 | Cross-pharmacy medicine price and stock comparison |
| F12 | Live clinic check-in, token and queue management |

## Architecture

- Frontend: React, TypeScript, Vite and Tailwind CSS.
- Backend: Node.js, Express and TypeScript REST API, with role-scoped authentication using HttpOnly session cookies.
- Database: MongoDB Atlas and Mongoose. Transactions protect reservations, appointment capacity and audit history.
- Live data: Socket.IO and MongoDB change streams; private rooms carry invalidation events, not records.
- External services: Gemini, Geoapify and shurjoPay Sandbox. Secret credentials stay on the server.

The deployment design uses a Vercel static frontend, same-origin API rewrites to a Render web service, direct authenticated WebSockets to Render, and a separate Atlas demonstration database. See [deployment setup](docs/DEPLOYMENT.md).

## Run locally

Use Node 24 (see `.nvmrc`) and npm. Clone the repository, copy `backend/.env.example` to a private `backend/.env`, and supply your own database and optional service configuration. Never commit that file.

```sh
npm ci --include=dev
npm run db:check
npm run dev:server
```

In a second terminal:

```sh
npm run dev:client
```

Open <http://127.0.0.1:5173>. Doctor, pharmacy and administrator portals are at `/home/doctor`, `/home/pharmacy` and `/home/admin`.

```sh
npm run build
npm test
```

Database integration tests require an isolated local MongoDB replica set; do not point them at Atlas or a deployed database. Feature guides are in [docs](docs/).

## Development workflow

Individual feature branches preserve implementation and testing history. Reviewed changes are integrated in `integration/modules-1-2`, then merged into `main` for release.

An early inventory work sample and its fixed revision remain available for reviewers: [F01 inventory implementation](https://github.com/taysirchowdhury/sheba-care/commit/2b11c8e9a5641a3629e0c19c829134d89bad8b1f) and [F01 local walkthrough](docs/START-F01.md).

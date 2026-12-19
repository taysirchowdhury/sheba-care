# Sheba Care: Clinic Queue and Patient Check-In (F06)

TypeScript, Express, Mongoose, Socket.IO, React + Tailwind. Type-checked with `tsc --strict`
(server and client). Not yet run against a live MongoDB Atlas cluster.

## Files

```
server/src
  models/QueueSession.ts, QueueEntry.ts     schemas + the unique/partial indexes that enforce the rules
  services/queueService.ts                  all business rules (sessions, check-in, token transitions, views)
  routes/queue.routes.ts                    REST API, zod validation, role guards
  sockets/queueSocket.ts, auth/socketAuth.ts  server-authorised Socket.IO
  events/queueEvents.ts                     service -> socket bridge (fires only after DB writes)
  integrations/doctorGateway.ts             ADAPT: doctor approval check
  integrations/appointmentGateway.ts        ADAPT: the ONLY place that touches F07
  auth/access.ts                            ADAPT: AuthUser shape and who may manage which doctor
  index.example.ts                          wiring example
client/src
  api/queueApi.ts, hooks/useQueueRealtime.ts
  pages/StaffQueueConsole.tsx, PatientQueueStatus.tsx
```

Dependencies: `mongoose express zod socket.io jsonwebtoken cors` (server), `socket.io-client` (client).

## Setup

1. Copy `server/src` files into your backend and `client/src` files into your frontend.
2. Mount `app.use('/api/queue', authenticate, queueRouter)` and `app.use(queueErrorHandler)`.
3. Call `registerQueueSockets(io)` and run `QueueSession.syncIndexes()` + `QueueEntry.syncIndexes()` once at startup.
4. Edit the four ADAPT files so field names and role claims match your User/Doctor/Appointment models.
5. Env: `MONGODB_URI`, `JWT_SECRET`, `CLIENT_ORIGIN` (Vercel URL), client `VITE_API_URL` (Render URL).

## How each requirement is met

| Requirement | Mechanism |
|---|---|
| Open consultation sessions | `POST /sessions`. One open session per doctor+practice (partial unique index). Doctor must be approved. |
| Unique sequential tokens | Atomic `findOneAndUpdate($inc lastTokenNumber)` on the open session, plus unique `(sessionId, tokenNumber)`. |
| Reject duplicate active check-ins | Partial unique indexes on `(sessionId, patientId)`, `(sessionId, appointmentId)` and `(sessionId, dedupeKey)` where `isActive`. Friendly pre-check returns the existing token. |
| Validate call / recall / skip / complete | Each action is one conditional update `{status: {$in: legalFromStates}}`. Zero matches gives `409 INVALID_TRANSITION`. Only one token can be `called` per session (partial unique index). |
| Patient sees own status and position | `GET /me` and the `queue:my-status` event: token, now serving, patients ahead, approximate wait. Never anyone else's data. |
| Staff live queue and history | `GET /sessions/:id`, `GET /sessions` (with per-status counts), per-entry `history[]` audit trail. |
| Live sync | Staff rooms joined only through `queue:subscribe` (re-authorised). Patients receive only their private `user:<id>` room. |
| Walk-in works without F07 | Walk-in path never imports the appointment module. Without an `Appointment` model, appointment check-in answers `501` and everything else works. |

### Token state machine

```
waiting --call--> called --complete--> completed
   ^               |  \--skip--> skipped
   |               |                |
   +----recall-----+----------------+   (called: re-announce; skipped: back to waiting, keeps its token)
cancel: waiting | called | skipped -> cancelled
```

## REST API (`/api/queue`)

| Method + path | Who | Purpose |
|---|---|---|
| POST `/sessions` | doctor, clinic staff | open a session |
| GET `/sessions?status&doctorId&from&to&page` | staff, admin (read) | session history with counts |
| GET `/sessions/:id` | staff, admin | live queue snapshot |
| POST `/sessions/:id/close` | doctor, clinic staff | close (blocked while a token is in consultation) |
| POST `/sessions/:id/walk-ins` | doctor, clinic staff | `{name, phone?, patientId?}` |
| POST `/sessions/:id/check-in/appointment` | doctor, clinic staff | `{bookingReference}` or `{appointmentId}` |
| POST `/sessions/:id/call-next` | doctor, clinic staff | call lowest waiting token |
| POST `/entries/:id/call\|recall\|skip\|complete\|cancel` | doctor, clinic staff | token actions |
| GET `/me`, GET `/me/history`, POST `/me/entries/:id/leave` | patient | own status, history, leave |

Errors are `{ error: { code, message } }`, with codes such as `DUPLICATE_CHECKIN`, `INVALID_TRANSITION`,
`ANOTHER_TOKEN_CALLED`, `SESSION_CLOSED`.

## Socket events

- client to server: `queue:subscribe {sessionId}` (staff), `queue:unsubscribe`
- server to staff room: `queue:snapshot` (full queue)
- server to one patient: `queue:my-status` (their own entry only)

Clients reconnect, resubscribe and refetch automatically (see `useQueueRealtime.ts`).

## Demo script (no F07 needed)

1. Doctor signs in, opens the staff console, clicks "Open today's session".
2. Register three walk-ins (tokens 1 to 3). Try the same name+phone twice: rejected.
3. Patient screen (second browser, patient account linked via `patientId`) shows position and updates live.
4. "Call next", then "Skip", then "Return to queue", then "Complete". Calling a second token while one is in consultation is rejected.
5. Close the session; it appears in session history with counts.

## Design decisions worth knowing

- A simultaneous duplicate check-in race can burn one token number (the loser's), so numbers are unique and ordered but not guaranteed gap-free.
- Closing a session cancels remaining waiting/skipped entries (`cancelReason: session_closed`).
- Wait estimate = (patients ahead + the one in consultation) x `avgConsultMinutes`; labelled approximate in the UI.
- Phone numbers are normalised (`+8801712-345678` becomes `01712345678`). Dedupe for account-less walk-ins uses phone+name so family members sharing a phone aren't blocked.
- Socket auth reads role claims from the JWT. Re-load the user from MongoDB in `socketAuth.ts` if roles can change mid-session.

## Suggested tests

Concurrent `registerWalkIn` x20 yields unique tokens 1..20; two parallel `call` on different tokens yields one 409;
`complete` on a `waiting` token yields 409; a patient cannot read another patient's entry; a doctor cannot manage another doctor's session.

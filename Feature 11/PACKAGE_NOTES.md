# Clinic Queue Project Package

This archive organizes the uploaded source files into `client` and `server`.

## Structure

- `client/src/pages/`
  - `StaffQueueConsole.tsx`
  - `PatientQueueStatus.tsx`
- `server/src/routes/`
  - `queue.routes.ts`
- `server/src/services/`
  - `queueService.ts`
- `server/src/models/`
  - `QueueEntry.ts`
  - `QueueSession.ts`
- `server/src/sockets/`
  - `queueSocket.ts`
- `README.md` — original project notes supplied with the files.

## Important integration note

This is an organized package of the files you uploaded, not a complete independently
runnable application. The uploaded components and backend modules import additional
project files that were not included in this upload (for example, the frontend API
client and realtime hook, backend auth/access helpers, event bridge, integrations,
and utility/error modules). Existing root-level application files such as
`package.json`, app entry points, and environment configuration were also not
provided here. Add those existing project files before installing dependencies
or running/deploying the application.

The supplied README describes the intended setup and the files that need adapting
to your existing User, Doctor, and Appointment models.

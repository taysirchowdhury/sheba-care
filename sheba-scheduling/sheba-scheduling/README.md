# ShebaCare: Doctor Consultation Scheduling and Availability

## Setup
1. Server: `npm i express mongoose socket.io zod`. Copy `server/` into e.g. `src/scheduling/`.
2. Point the three imports at the top of `schedule.routes.ts` to your auth middleware, Doctor and Practice models.
3. Mount after `express.json()` and CORS (with `credentials: true`):
   ```ts
   app.use('/api', scheduleRouter(io));
   scheduleSockets(io);
   ```
4. Client: `npm i socket.io-client`, set `VITE_API_URL`, render `<DoctorScheduleEditor practiceId=... />` and `<PatientAvailability doctorId=... />`.

MongoDB Atlas supports the transaction used on save. A local MongoDB must run as a replica set.
If Vercel and Render use different domains, set your auth cookie to `SameSite=None; Secure`.

## Later, with booking
Call `setAppointmentProvider(...)` to return confirmed future appointments. Booking must also check slot capacity itself.

## Test cases to try
- End before start: 400
- Overlapping hours at two practices: 422
- Saving an old version from a second tab: 409
- Closure: those dates disappear from the patient view without a refresh
- Unverified doctor: 403

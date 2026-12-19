# F06 Doctor Consultation Scheduling and Availability

An approved doctor opens **Consultation schedule** at `/home/doctor/schedule`. Weekly windows use Dhaka local time. Each window must fit whole slots of 5–120 minutes in five-minute increments and allow 1–20 patients per slot. Windows on the same day can touch at their boundaries. Add separate windows for a break. Use **End of day** for midnight at the end of the selected day.

Save an F03 practice listing, create at least one weekly window, select **Publish consultation hours**, and supply a change reason. The practice must also be visible in the public directory. Under **Closures**, set the start and end dates and times for a temporary closure of up to 31 days. A closure removes every slot it overlaps. To reopen the affected hours, remove the closure and save with a reason. **History** shows the before and after schedules for each saved change.

Patients browse `/doctors`, select **View availability**, and choose a date within the next 90 days. The page shows the current F03 practice details and free capacity. This feature supports browsing availability. Patient booking and appointment management are addressed in F07.

## API and storage

| Endpoint | Access and purpose |
| --- | --- |
| `GET /api/v1/doctor-schedule` | Approved doctor reads their own schedule and revision. |
| `PATCH /api/v1/doctor-schedule` | Approved doctor saves their own schedule using the current revision and a reason. |
| `GET /api/v1/doctor-schedule/history?page=1` | Approved doctor reads their own change history. |
| `GET /api/v1/doctor-availability/:doctorId?date=YYYY-MM-DD` | Public availability for an approved, visible practice. |

Schedule saves accept up to 40 KiB of JSON to accommodate up to 28 weekly windows and 40 closures with UTF-8 reasons. Other protected routers retain the default 8 KiB limit.

MongoDB stores one schedule per doctor in `doctor_consultation_schedules`. Each change stores a before and after snapshot in `doctor_consultation_schedule_history` in the same transaction. Time windows, closures, and reserved seats determine the public slots at request time. A Socket.IO event triggers a fresh authorization-checked read. The visible page also refreshes every 30 seconds if the live stream is interrupted.

## F07 booking integration

The schedule ID is the F03 doctor ID. A slot is identified by its exact start and end instants. Use the shared functions in `consultation-rules.ts` to derive slots from the latest schedule. For confirmation and release, update the appointment, its active commitment in `doctor_consultation_slot_commitments`, and the schedule document’s `bookingEpoch` in a single transaction. Use the appointment ID as the commitment ID and store the exact slot interval and seat count. Validate the current published schedule, practice eligibility and remaining capacity in that transaction. This gives a concurrent F06 schedule edit and F07 booking update a shared document to write and detects conflicts. F06 rejects changes that remove an ongoing or future confirmed interval or reduce its capacity below existing confirmed reservations.

Run `npm.cmd run build` and `npm.cmd test`. The database suite uses a disposable loopback replica set and requires `SHEBA_TEST_URI`.

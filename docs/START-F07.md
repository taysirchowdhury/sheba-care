# F07 Doctor Appointment Booking and Management

F07 is built on F03 verified practices and F06 consultation availability. It adds no new external API or package dependency. Run the same backend/frontend as F06. Use synthetic patients and an approved test doctor, not real patient records.

## Patient and doctor workflows

- Sign in as a patient. Open **Doctors → View availability**, choose a date within the next 90 days, choose a free slot and review the practice, time and current fee. Confirm to receive a persisted reference. A signed-out visitor can sign in and return to the selected date.
- Open **My account → My appointments** (or /appointments). Filter upcoming, past/started, cancelled or all appointments. View details and the audit history. Cancel before the start; reschedule to another available slot with the same doctor before the original start. A successful move keeps the reference and original quoted fee, snapshots the current practice details, and atomically moves the reservation. A failed move leaves the original intact.
- Approved doctors open **Appointments** (/home/doctor/appointments), filter by date/status, and view only their practice's appointments. They may cancel a future appointment with an operational reason. They cannot change a patient's booking to a new time. No patient or doctor can backdate a booking, cancel a started consultation, or bypass eligibility or slot capacity.
- Fees are paid at the clinic; no payment API or real online consultation payment is added. A past appointment is not automatically recorded as completed. Check-in and clinic queue are F12.

## API and storage

| Method and path | Access and purpose |
| --- | --- |
| POST /api/v1/appointments | Patient: exact doctor ID, UTC start/end instants, expectedFeePoisha, UUID requestKey |
| GET /api/v1/appointments?status=upcoming&page=1 | Patient: own appointments |
| GET /api/v1/appointments/:reference?page=1 | Patient: own appointment and paginated audit history |
| POST /api/v1/appointments/:reference/cancel | Patient: expectedRevision, requestKey, optional reason |
| POST /api/v1/appointments/:reference/reschedule | Patient: expectedRevision, requestKey, exact new start/end |
| GET /api/v1/doctor-appointments?date=YYYY-MM-DD&status=all&page=1 | Approved doctor: own practice daily list |
| GET /api/v1/doctor-appointments/:reference?page=1 | Approved doctor: own appointment and audit history |
| POST /api/v1/doctor-appointments/:reference/cancel | Approved doctor: expectedRevision, requestKey, required reason |

All URLs are relative to the same Express server. The booking reference is an opaque random value, not a permission grant. The backend enforces role and ownership on every list/detail/mutation, including replay. No patient email, private identifiers or appointment records are sent to the public availability endpoint or the Gemini adapter.

Collections:
- doctor_appointments: one appointment document per reference, integer poisha fee snapshot, patient and doctor ownership, exact interval, status and revision.
- doctor_appointment_events: immutable changes linked by appointment ID and revision.
- doctor_appointment_commands: unique (actorId, request key) with a fingerprint and appointment ID; replay returns the current appointment projection, without making another side effect.
- doctor_consultation_slot_commitments: existing F06 collection; one active commitment per confirmed appointment, one seat, exact start/end.
- doctor_consultation_schedules: existing F06 document. Increment bookingEpoch on every reservation change. The doctor account's internal consultationBookingEpoch write also serializes booking and rescheduling with provider approval and practice visibility/fee edits.

The authoritative transaction rechecks eligibility, fee on creation, date horizon, exact derived slot, available seats, duplicate active appointments and revision. It writes the appointment, commitment, change history and request receipt together. F06 schedule changes and F07 writes conflict on bookingEpoch, so closures cannot silently remove reserved capacity. Cancellation removes exactly one commitment; an already cancelled appointment does not release again. Failed writes roll back. Rescheduling does not cancel the original first.

The existing Socket.IO doctor-availability:changed invalidation is emitted from committed schedule/commitment/account changes. Connected views fetch public availability or authorized private rows via HTTP; private appointment data is never broadcast. Fallback refresh occurs every 30 seconds, and appointment pages also refresh on focus.

## Testing and evaluation

Run npm.cmd run build, npm.cmd test, and the isolated database suite npm.cmd run test:db with SHEBA_TEST_URI restricted to a disposable loopback replica set; never run integration tests on Atlas. Test a doctor with capacity one, two patients racing for one interval, replay, duplicate with a capacity-two interval, stale price, invalid start/end, reschedule to a full slot then a free slot, cancellation replay, unrelated patient and doctor, provider visibility changes, booking versus closure, and elapsed appointment restrictions. Inspect the exact same reference across reschedules and history, and compare public free seats in a separate browser.

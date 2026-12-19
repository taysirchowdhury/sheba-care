import { useEffect, useRef, useState, type FormEvent } from 'react';
import { io } from 'socket.io-client';
import { messageFor, request, useResource } from './client';

export interface AppointmentSlot { startAt: string; endAt: string; remaining: number }
export interface AppointmentPractice { name: string; clinic: string; specialty: string; area: string; address: string; feePoisha: number }
interface Appointment {
  reference: string; doctorId: string; practice: AppointmentPractice; patientName?: string;
  startAt: string; endAt: string; status: 'confirmed' | 'cancelled'; stage: 'upcoming' | 'started' | 'past' | 'cancelled';
  revision: number; queueCheckedInAt?: string; canCancel: boolean; canReschedule: boolean;
}
interface Event { revision: number; action: 'booked' | 'rescheduled' | 'cancelled' | 'checked-in'; actorRole: string; at: string; startAt: string; endAt: string; previousStartAt?: string; previousEndAt?: string; reason?: string }
interface AppointmentList { appointments: Appointment[]; hasMore: boolean; date?: string; today?: string }
interface Detail { appointment: Appointment; events: Event[]; hasMore: boolean }
interface Availability { date: string; today: string; lastDate: string; doctor: AppointmentPractice; published: boolean; slots: AppointmentSlot[] }

const timeZone = 'Asia/Dhaka';
const dateFormat = new Intl.DateTimeFormat('en-BD', { timeZone, weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en-BD', { timeZone, hour: 'numeric', minute: '2-digit' });
const dateTime = new Intl.DateTimeFormat('en-BD', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
const money = new Intl.NumberFormat('en-BD', { maximumFractionDigits: 2 });
const stageLabels: Record<Appointment['stage'], string> = { upcoming: 'Confirmed', started: 'Consultation time', past: 'Past appointment', cancelled: 'Cancelled' };
const eventLabels = { booked: 'Appointment confirmed', rescheduled: 'Appointment rescheduled', cancelled: 'Appointment cancelled', 'checked-in': 'Checked in at clinic' };
const feeLabel = (fee: number) => fee === 0 ? 'Free' : '৳' + money.format(fee / 100);
const dayLabel = (instant: string) => dateFormat.format(new Date(instant));
const timeLabel = (slot: Pick<AppointmentSlot, 'startAt' | 'endAt'>) =>
  timeFormat.format(new Date(slot.startAt)) + ' – ' + timeFormat.format(new Date(slot.endAt));
function dateKey(instant: string | Date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(instant));
  return ['year', 'month', 'day'].map(part => parts.find(item => item.type === part)?.value ?? '').join('-');
}

// Public availability messages contain no private appointment fields. The subsequent HTTP read enforces ownership.
export function useAppointmentRefresh(refresh: () => void) {
  useEffect(() => {
    const socket = io();
    let timer: number | undefined;
    function invalidate() {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 150);
    }
    socket.on('connect', invalidate);
    socket.on('doctor-availability:changed', invalidate);
    socket.on('clinic-queue:changed', invalidate);
    const fallback = window.setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 30_000);
    window.addEventListener('focus', invalidate);
    return () => { window.clearTimeout(timer); window.clearInterval(fallback); window.removeEventListener('focus', invalidate); socket.disconnect(); };
  }, [refresh]);
}

function Status({ appointment }: { appointment: Appointment }) {
  return <span className={'appointment-status appointment-' + appointment.stage}>{appointment.queueCheckedInAt ? 'Checked in' : stageLabels[appointment.stage]}</span>;
}

export function BookingReview({ doctorId, doctor, slot, close, onBooked }: {
  doctorId: string; doctor: AppointmentPractice; slot: AppointmentSlot; close: () => void; onBooked: () => void;
}) {
  const [key] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState<Appointment | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { reviewHeading.current?.focus(); }, [confirmed]);
  async function book(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      const result = await request<{ appointment: Appointment }>('/appointments', { body: { doctorId, startAt: slot.startAt, endAt: slot.endAt,
        expectedFeePoisha: doctor.feePoisha, requestKey: key } });
      setConfirmed(result.appointment); onBooked();
    } catch (err) { setError(messageFor(err)); onBooked(); }
    finally { setBusy(false); }
  }
  if (confirmed) return <section className="consult-panel appointment-confirmation" aria-live="polite">
    <div className="appointment-confirm-header"><span aria-hidden="true" className="appointment-check">✓</span><div><h2 tabIndex={-1} ref={reviewHeading}>{confirmed.stage === 'upcoming' ? 'Appointment confirmed' : 'Appointment found'}</h2><p>Keep your reference for your visit.</p></div><Status appointment={confirmed} /></div>
    <dl className="appointment-facts"><div><dt>Booking reference</dt><dd className="appointment-reference">{confirmed.reference}</dd></div>
      <div><dt>Consultation</dt><dd>{dayLabel(confirmed.startAt)}<br />{timeLabel(confirmed)}</dd></div>
      <div><dt>Doctor</dt><dd>{confirmed.practice.name}<br />{confirmed.practice.clinic}</dd></div>
      <div><dt>Consultation fee</dt><dd>{feeLabel(confirmed.practice.feePoisha)} · Pay at clinic</dd></div></dl>
    <div className="appointment-actions"><a className="button" href="/appointments">My appointments</a><button className="button secondary" onClick={close}>Close confirmation</button></div>
  </section>;
  return <section className="consult-panel appointment-review" aria-labelledby="appointment-review-heading">
    <div className="consult-panel-heading"><div><h2 id="appointment-review-heading" tabIndex={-1} ref={reviewHeading}>Review appointment</h2><p>Check the details before confirming. No online payment is required.</p></div></div>
    <dl className="appointment-facts">
      <div><dt>Doctor</dt><dd>{doctor.name}<br />{doctor.specialty}</dd></div>
      <div><dt>Clinic</dt><dd>{doctor.clinic}<br />{doctor.address}</dd></div>
      <div><dt>Date and time (Dhaka)</dt><dd>{dayLabel(slot.startAt)}<br />{timeLabel(slot)}</dd></div>
      <div><dt>Consultation fee</dt><dd>{feeLabel(doctor.feePoisha)} · Pay at clinic</dd></div>
    </dl>
    <form onSubmit={book}>
      {error && <p role="alert" className="form-message">{error} If you already submitted, retry the same request or check My appointments.</p>}
      <div className="appointment-actions"><button className="button" type="submit" disabled={busy}>{busy ? 'Confirming…' : 'Confirm appointment'}</button>
        <button className="button secondary" type="button" disabled={busy} onClick={close}>Choose another time</button>
        <a className="text-link" href="/appointments">My appointments</a></div>
    </form>
  </section>;
}

function Pagination({ page, hasMore, change, label }: { page: number; hasMore: boolean; change: (page: number) => void; label: string }) {
  return <nav className="appointment-pages" aria-label={label}><button className="button secondary" disabled={page === 1} onClick={() => change(page - 1)}>Previous</button>
    <span>Page {page}</span><button className="button secondary" disabled={!hasMore} onClick={() => change(page + 1)}>Next</button></nav>;
}

function Reschedule({ appointment, done, close }: { appointment: Appointment; done: () => void; close: () => void }) {
  const [date, setDate] = useState(() => dateKey(appointment.startAt));
  const [selected, setSelected] = useState<AppointmentSlot | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const { data, loading, error: availabilityError, refresh } = useResource<Availability>('/doctor-availability/' + appointment.doctorId + '?date=' + date);
  useAppointmentRefresh(refresh);
  const matching = data?.date === date ? data : null;
  const slots = matching?.slots.filter(slot => slot.startAt !== appointment.startAt || slot.endAt !== appointment.endAt) ?? [];
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || busy) return;
    setBusy(true); setError('');
    try {
      await request('/appointments/' + appointment.reference + '/reschedule', { body: {
        expectedRevision: appointment.revision, startAt: selected.startAt, endAt: selected.endAt, requestKey: key,
      } });
      done();
    } catch (err) { setError(messageFor(err)); refresh(); }
    finally { setBusy(false); }
  }
  return <form className="appointment-edit" onSubmit={submit}>
    <h3>Choose a new consultation time</h3>
    <p>Your existing seat stays reserved unless the new time is confirmed. The original quoted fee stays {feeLabel(appointment.practice.feePoisha)}.</p>
    {matching && <p>Current practice: <strong>{matching.doctor.clinic}</strong> · {matching.doctor.address}</p>}
    <label>New date<input type="date" required value={date} min={data?.today ?? dateKey()} max={data?.lastDate}
      disabled={busy} onChange={event => { setDate(event.target.value); setSelected(null); setError(''); }} /></label>
    {availabilityError ? <p role="alert" className="form-message">{availabilityError}</p> : loading && !matching ? <p role="status">Loading times…</p>
      : slots.length ? <div className="appointment-slot-options" aria-label="New consultation times">{slots.map(slot =>
        <button type="button" key={slot.startAt} disabled={busy} className="button secondary" aria-pressed={selected?.startAt === slot.startAt}
          onClick={() => { setSelected(slot); setKey(crypto.randomUUID()); setError(''); }}>{timeLabel(slot)}<small>{slot.remaining} available</small></button>)}</div>
      : <p>No alternate times for this date.</p>}
    {selected && <p>New consultation: <strong>{dayLabel(selected.startAt)} · {timeLabel(selected)}</strong></p>}
    {error && <p role="alert" className="form-message">{error}</p>}
    <div className="appointment-actions"><button type="submit" className="button" disabled={busy || !selected}>{busy ? 'Saving…' : 'Confirm reschedule'}</button>
      <button type="button" className="button secondary" disabled={busy} onClick={close}>Keep current appointment</button></div>
  </form>;
}

function CancelAppointment({ appointment, doctor, close, done }: { appointment: Appointment; doctor: boolean; close: () => void; done: () => void }) {
  const [key] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function cancel(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      await request((doctor ? '/doctor-appointments/' : '/appointments/') + appointment.reference + '/cancel', { body: {
        expectedRevision: appointment.revision, requestKey: key, ...(reason.trim() && { reason: reason.trim() }),
      } });
      done();
    } catch (err) { setError(messageFor(err)); } finally { setBusy(false); }
  }
  return <form className="appointment-edit" onSubmit={cancel}>
    <h3>Cancel this appointment?</h3><p>This releases the reserved seat. The cancelled appointment stays in history.</p>
    <label>{doctor ? 'Cancellation reason (required)' : 'Cancellation reason (optional)'}
      <textarea minLength={3} maxLength={240} required={doctor} rows={3} disabled={busy} value={reason}
        onChange={event => setReason(event.target.value)} /></label>
    {doctor && <p>Use a short operational reason. Do not include medical or other private information.</p>}
    {error && <p className="form-message" role="alert">{error}</p>}
    <div className="appointment-actions"><button className="button appointment-danger" type="submit" disabled={busy}>{busy ? 'Cancelling…' : 'Confirm cancellation'}</button>
      <button type="button" className="button secondary" disabled={busy} onClick={close}>Keep appointment</button></div>
  </form>;
}

function AppointmentDetail({ reference, doctor, refreshList, close }: { reference: string; doctor: boolean; refreshList: () => void; close: () => void }) {
  const [page, setPage] = useState(1);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const [mode, setMode] = useState<'cancel' | 'reschedule' | null>(null);
  const [editRevision, setEditRevision] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const endpoint = (doctor ? '/doctor-appointments/' : '/appointments/') + reference;
  const { data, loading, error, refresh } = useResource<Detail>(endpoint + '?page=' + page);
  useAppointmentRefresh(refresh);
  const appointment = data?.appointment;
  function finish(text: string) { setMode(null); setMessage(text); setPage(1); refresh(); refreshList(); }
  const changed = mode && appointment && appointment.revision !== editRevision;
  return <section className="consult-panel appointment-detail" aria-labelledby="appointment-detail-heading">
    <div className="consult-panel-heading"><h2 id="appointment-detail-heading" tabIndex={-1} ref={heading}>Appointment details</h2><button className="button secondary" onClick={close}>Close details</button></div>
    {error ? <p role="alert" className="form-message">{error}</p> : !appointment ? <p role="status">Loading appointment…</p> : <>
      <div className="appointment-detail-top"><span className="appointment-reference">{appointment.reference}</span><Status appointment={appointment} /></div>
      <dl className="appointment-facts">
        <div><dt>{doctor ? 'Patient' : 'Doctor'}</dt><dd>{doctor ? appointment.patientName : appointment.practice.name}</dd></div>
        <div><dt>Consultation (Dhaka)</dt><dd>{dayLabel(appointment.startAt)}<br />{timeLabel(appointment)}</dd></div>
        <div><dt>Practice</dt><dd>{appointment.practice.clinic}<br />{appointment.practice.address}</dd></div>
        <div><dt>Quoted fee</dt><dd>{feeLabel(appointment.practice.feePoisha)} · Pay at clinic</dd></div>
      </dl>
      {message && <p role="status" className="appointment-notice">{message}</p>}
      {!mode && <div className="appointment-actions">
        {doctor && appointment.status === 'confirmed' && !appointment.queueCheckedInAt && dateKey(appointment.startAt) === dateKey() && <a className="button" href={'/home/doctor/queue?appointment='+encodeURIComponent(appointment.reference)}>Check in at clinic</a>}
        {!doctor && appointment.queueCheckedInAt && <a className="button secondary" href="/clinic-queue">View my queue</a>}
        {appointment.canReschedule && <button className="button secondary" disabled={loading} onClick={() => { setMode('reschedule'); setEditRevision(appointment.revision); setMessage(''); }}>Reschedule</button>}
        {appointment.canCancel && <button className="button secondary" disabled={loading} onClick={() => { setMode('cancel'); setEditRevision(appointment.revision); setMessage(''); }}>Cancel appointment</button>}
      </div>}
      {changed ? <div className="appointment-edit"><p role="status">This appointment changed in another session. Review the latest details before making another change.</p>
        <button className="button secondary" onClick={() => setMode(null)}>Review updated appointment</button></div>
        : mode === 'cancel' ? <CancelAppointment appointment={appointment} doctor={doctor} close={() => setMode(null)} done={() => finish('Appointment cancelled. The seat has been released.')} />
          : mode === 'reschedule' ? <Reschedule appointment={appointment} close={() => setMode(null)} done={() => finish('Appointment rescheduled. Your booking reference is unchanged.')} /> : null}
      <div className="appointment-history"><h3>Change history</h3><ol>
        {data.events.map(event => <li key={event.revision}><strong>{eventLabels[event.action]}</strong><small>{dateTime.format(new Date(event.at))} · {event.actorRole === 'doctor' ? 'Doctor' : 'Patient'}</small>
          <p>{event.previousStartAt && event.previousEndAt && <>{dayLabel(event.previousStartAt)} · {timeLabel({ startAt: event.previousStartAt, endAt: event.previousEndAt })} → </>}{dayLabel(event.startAt)} · {timeLabel(event)}</p>
          {event.reason && <p>{event.reason}</p>}</li>)}
      </ol>{(page > 1 || data.hasMore) && <Pagination page={page} hasMore={data.hasMore} change={setPage} label="Appointment history pages" />}</div>
    </>}
  </section>;
}

export function AppointmentsPage({ doctor = false }: { doctor?: boolean }) {
  const [status, setStatus] = useState(doctor ? 'all' : 'upcoming');
  const [date, setDate] = useState(() => dateKey());
  const [page, setPage] = useState(1);
  const [reference, setReference] = useState('');
  const query = '?status=' + status + '&page=' + page + (doctor ? '&date=' + date : '');
  const { data, error, loading, refresh } = useResource<AppointmentList>((doctor ? '/doctor-appointments' : '/appointments') + query);
  useAppointmentRefresh(refresh);
  const rows = data?.appointments ?? [];
  return <main id="main-content" className={doctor ? 'inventory-main appointment-workspace' : 'offers-page appointment-workspace'}>
    {!doctor && <a className="button secondary consult-back" href="/account">Back to my account</a>}
    <div className="page-heading appointment-heading"><div><h1>{doctor ? 'Appointments' : 'My appointments'}</h1>
      <p>{doctor ? 'Review and manage consultations for your practice.' : 'Review your bookings, consultation details and changes.'} All times are in Dhaka local time.</p></div>
      <a className="button secondary" href={doctor ? '/home/doctor/schedule' : '/doctors'}>{doctor ? 'Consultation schedule' : 'Find a doctor'}</a></div>
    <section className="consult-panel appointment-filter" aria-label="Appointment filters">
      {doctor && <label>Consultation date<input type="date" required value={date} onChange={event => { if (event.target.value) { setDate(event.target.value); setPage(1); setReference(''); } }} /></label>}
      <label>Status<select aria-label="Status" value={status} onChange={event => { setStatus(event.target.value); setPage(1); setReference(''); }}>
        {doctor ? <><option value="all">All statuses</option><option value="confirmed">Confirmed</option></> : <><option value="upcoming">Upcoming</option><option value="past">Past / started</option><option value="all">All appointments</option></>}
        <option value="cancelled">Cancelled</option></select></label>
      <button className="button secondary" onClick={refresh}>Refresh</button>
    </section>
    <div className={'appointment-layout' + (reference ? ' appointment-with-detail' : '')}>
      <section className="appointment-list" aria-label="Appointment results">
        {error ? <div className="consult-panel"><p className="form-message" role="alert">{error}</p><button className="button secondary" onClick={refresh}>Retry</button></div>
          : loading ? <p role="status" className="consult-panel">Loading appointments…</p> : !rows.length ? <section className="consult-panel appointment-empty"><h2>No appointments</h2><p>{doctor ? 'No matching appointments for this date.' : 'No appointments match this filter.'}</p>{!doctor && <a className="button" href="/doctors">Browse doctors</a>}</section>
          : rows.map(row => <article key={row.reference} className={'consult-panel appointment-card' + (row.reference === reference ? ' appointment-card-selected' : '')}>
            <div className="appointment-card-heading"><div><small>{doctor ? 'Patient' : row.practice.specialty}</small><h2>{doctor ? row.patientName : row.practice.name}</h2><p>{row.practice.clinic}</p></div><Status appointment={row} /></div>
            <div className="appointment-card-time"><strong>{dayLabel(row.startAt)}</strong><span>{timeLabel(row)}</span></div>
            <div className="appointment-card-footer"><span className="appointment-reference">{row.reference}</span><button className="button secondary" onClick={() => setReference(row.reference)} aria-expanded={reference === row.reference}>View details</button></div>
          </article>)}
        {!loading && !error && (page > 1 || data?.hasMore) && <Pagination page={page} hasMore={Boolean(data?.hasMore)} change={setPage} label="Appointment list pages" />}
      </section>
      {reference && <AppointmentDetail key={reference} reference={reference} doctor={doctor} refreshList={refresh} close={() => setReference('')} />}
    </div>
  </main>;
}

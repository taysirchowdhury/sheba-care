import { BookingReview, type AppointmentPractice, type AppointmentSlot } from './AppointmentPages';
import { useEffect, useState, type FormEvent } from 'react';
import { io } from 'socket.io-client';
import { messageFor, request, useResource, type Account } from './client';

const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const timeZone = 'Asia/Dhaka';
const dateFormat = new Intl.DateTimeFormat('en-BD', { timeZone, weekday: 'short', month: 'short', day: 'numeric' });
const clockFormat = new Intl.DateTimeFormat('en-BD', { timeZone, hour: 'numeric', minute: '2-digit' });
const auditFormat = new Intl.DateTimeFormat('en-BD', { timeZone, dateStyle: 'medium', timeStyle: 'short' });
const currency = new Intl.NumberFormat('en-BD', { maximumFractionDigits: 2 });

interface Window { day: number; start: string; end: string; slotMinutes: number; capacity: number }
interface Closure { fromDate: string; fromTime: string; toDate: string; toTime: string; reason: string }
interface Plan { published: boolean; windows: Window[]; closures: Closure[] }
interface Schedule extends Plan { revision: number; updatedAt: string | null }
interface ManageResponse { schedule: Schedule; hasPractice: boolean; practiceVisible: boolean }
interface HistoryEntry { revision: number; reason: string; createdAt: string; before: Plan; after: Plan }
interface HistoryResult { entries: HistoryEntry[]; hasMore: boolean }
interface PublicAvailability {
  doctor: { name: string; clinic: string; specialty: string; area: string; address: string; feePoisha: number };
  date: string; today: string; lastDate: string; published: boolean;
  slots: { startAt: string; endAt: string; remaining: number }[];
}

function dhakaDateKey() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  return ['year', 'month', 'day'].map(part => parts.find(item => item.type === part)?.value ?? '').join('-');
}
function labelDate(date: string) { return dateFormat.format(new Date(`${date}T00:00:00Z`)); }
function nextDate(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function useAvailabilityRefresh(refresh: () => void) {
  useEffect(() => {
    const socket = io();
    let timer: number | undefined;
    function invalidate() {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 120);
    }
    socket.on('connect', invalidate);
    socket.on('doctor-availability:changed', invalidate);
    const fallback = window.setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 30_000);
    return () => {
      window.clearTimeout(timer); window.clearInterval(fallback); socket.disconnect();
    };
  }, [refresh]);
}

function ScheduleHistory() {
  const [page, setPage] = useState(1);
  const { data, loading, error, refresh } = useResource<HistoryResult>(`/doctor-schedule/history?page=${page}`);
  useAvailabilityRefresh(refresh);
  return <section className="consult-panel" aria-labelledby="consult-history-heading">
    <h2 id="consult-history-heading">Schedule change history</h2>
    {error ? <p role="alert">{error} <button type="button" className="button secondary" onClick={refresh}>Retry</button></p>
      : loading && !data ? <p role="status">Loading history…</p>
        : !data?.entries.length ? <p>No saved changes yet.</p>
          : <ol className="consult-history">{data.entries.map(entry => <li key={entry.revision}>
            <div><strong>{entry.reason}</strong><small>{auditFormat.format(new Date(entry.createdAt))} · Revision {entry.revision}</small></div>
            <details><summary>View changes</summary>
              <div className="consult-history-diff">
                {([['Before', entry.before], ['After', entry.after]] as const).map(([label, plan]) => <div key={label}>
                  <h3>{label} · {plan.published ? 'Published' : 'Hidden'}</h3>
                  {plan.windows.map(window => <p key={`${window.day}-${window.start}`}>
                    {weekdayNames[window.day]} {window.start}–{window.end} · {window.slotMinutes} min · {window.capacity} capacity
                  </p>)}
                  {plan.closures.map(closure => <p key={`${closure.fromDate}-${closure.fromTime}`}>
                    Closed {closure.fromDate} {closure.fromTime} to {closure.toDate} {closure.toTime} · {closure.reason}
                  </p>)}
                  {!plan.windows.length && !plan.closures.length && <p>No hours or closures.</p>}
                </div>)}
              </div>
            </details>
          </li>)}</ol>}
    {(page > 1 || data?.hasMore) && <div className="doctor-pagination">
      <button type="button" className="button secondary" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>Previous</button>
      <span>Page {page}</span>
      <button type="button" className="button secondary" disabled={!data?.hasMore || loading} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
  </section>;
}

export function DoctorSchedulePage() {
  const { data, loading, error, refresh } = useResource<ManageResponse>('/doctor-schedule');
  useAvailabilityRefresh(refresh);
  const [draft, setDraft] = useState<Schedule | null>(null);
  const [reason, setReason] = useState('');
  const [tab, setTab] = useState<'weekly' | 'closures' | 'history'>('weekly');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const schedule = draft ?? data?.schedule;
  const stale = draft !== null && data !== null && draft.revision !== data.schedule.revision;

  function update(next: Partial<Plan>) {
    if (schedule) setDraft({ ...schedule, ...next });
    setNotice(''); setFailure('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || busy || stale || error) return;
    setBusy(true); setNotice(''); setFailure('');
    try {
      await request<{ schedule: Schedule }>('/doctor-schedule', { method: 'PATCH', body: {
        expectedRevision: draft.revision, published: draft.published, windows: draft.windows,
        closures: draft.closures, reason: reason.trim(),
      } });
      setDraft(null); setReason('');
      setNotice('Consultation schedule saved.');
      refresh();
    } catch (problem) {
      setFailure(messageFor(problem));
    } finally {
      setBusy(false);
    }
  }

  return <main id="main-content" className="inventory-main consultation-workspace">
    <header className="doctor-practice-heading"><div><h1>Consultation schedule</h1>
      <p>Set recurring hours, consultation capacity, and temporary closures. Times are in Dhaka time.</p></div>
      <a className="button secondary" href="/home/doctor/practice">Practice listing</a>
    </header>
    <div className="consult-tabs" aria-label="Schedule sections">
      {([['weekly', 'Weekly hours'], ['closures', 'Closures'], ['history', 'History']] as const).map(([id, label]) => <button
        type="button" key={id} className="button secondary" aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
    </div>
    {error && <div className="doctor-empty" role="alert"><p>{error}</p><button className="button secondary" onClick={refresh}>Retry</button></div>}
    {tab === 'history' ? <ScheduleHistory /> : !schedule && loading ? <p role="status">Loading schedule…</p> : !schedule ? null :
    <form className="consult-form" onSubmit={save}>
      {!data?.practiceVisible && <p className="doctor-feedback">Your hours are visible to patients only while your practice listing is published.</p>}
      {stale && <div className="doctor-feedback" role="alert">A newer schedule is available. <button type="button" className="doctor-text-button"
        onClick={() => { setDraft(null); setReason(''); setFailure(''); }}>Discard draft and load latest</button></div>}
      <fieldset disabled={busy || stale || Boolean(error)} className="consult-fields">
        {tab === 'weekly' ? <section className="consult-panel">
          <div className="consult-panel-heading"><div><h2>Recurring consultation hours</h2>
            <p>Add separate windows for breaks. Each window must fit complete slots.</p></div>
            <button type="button" className="button secondary" disabled={schedule.windows.length >= 28} onClick={() => {
              const day = weekdayNames.findIndex((_, day) => !schedule.windows.some(window => window.day === day));
              update({ windows: [...schedule.windows, { day: Math.max(0, day), start: '09:00', end: '12:00', slotMinutes: 30, capacity: 1 }] });
            }}>Add weekly window</button></div>
          {!schedule.windows.length && <p className="consult-empty">Add a window to start.</p>}
          {schedule.windows.map((window, row) => <fieldset key={row} className="consult-row">
            <legend>Window {row + 1}</legend>
            <div className="consult-window-grid">
              <label>Day<select value={window.day} onChange={event => changeWindow(row, { day: Number(event.target.value) })}>
                {weekdayNames.map((name, index) => <option key={name} value={index}>{name}</option>)}
              </select></label>
              <label>Starts<input type="time" required value={window.start} onChange={event => changeWindow(row, { start: event.target.value })} /></label>
              <div className="consult-window-end">
                {window.end === '24:00' ? <span className="consult-end-of-day">Ends at midnight</span> :
                  <label>Ends<input type="time" required value={window.end} onChange={event => changeWindow(row, { end: event.target.value })} /></label>}
                <label className="consult-check"><input type="checkbox" checked={window.end === '24:00'}
                  onChange={event => changeWindow(row, { end: event.target.checked ? '24:00' : '12:00' })} /> End of day</label>
              </div>
              <label>Minutes per slot<input type="number" required min="5" max="120" step="5" value={window.slotMinutes || ''}
                onChange={event => changeWindow(row, { slotMinutes: Number(event.target.value) })} /></label>
              <label>Patients per slot<input type="number" required min="1" max="20" value={window.capacity || ''}
                onChange={event => changeWindow(row, { capacity: Number(event.target.value) })} /></label>
              <button type="button" className="button secondary" aria-label={`Remove window ${row + 1}`}
                onClick={() => update({ windows: schedule.windows.filter((_, i) => i !== row) })}>Remove</button>
            </div>
          </fieldset>)}
        </section> : <section className="consult-panel">
          <div className="consult-panel-heading"><div><h2>Temporary closures</h2>
            <p>Block part of a day, a full day, or several days without changing your weekly hours.</p></div>
            <button type="button" className="button secondary" disabled={schedule.closures.length >= 40} onClick={() => {
              const date = dhakaDateKey();
              update({ closures: [...schedule.closures, { fromDate: date, fromTime: '00:00', toDate: date, toTime: '24:00', reason: '' }] });
            }}>Add closure</button></div>
          {!schedule.closures.length && <p className="consult-empty">No temporary closures.</p>}
          {schedule.closures.map((closure, row) => <fieldset key={row} className="consult-row">
            <legend>Closure {row + 1}</legend>
            <div className="consult-closure-grid">
              <label>From date<input type="date" required value={closure.fromDate}
                onChange={event => changeClosure(row, { fromDate: event.target.value, toDate: event.target.value > closure.toDate ? event.target.value : closure.toDate })} /></label>
              <label>Starts<input type="time" required value={closure.fromTime}
                onChange={event => changeClosure(row, { fromTime: event.target.value })} /></label>
              <label>Through date<input type="date" required min={closure.fromDate} value={closure.toDate}
                onChange={event => changeClosure(row, { toDate: event.target.value })} /></label>
              {closure.toTime === '24:00' ? <span className="consult-end-of-day">Ends at midnight</span> :
                <label>Ends<input type="time" required value={closure.toTime}
                  onChange={event => changeClosure(row, { toTime: event.target.value })} /></label>}
              <label className="consult-check"><input type="checkbox" checked={closure.toTime === '24:00'}
                onChange={event => changeClosure(row, { toTime: event.target.checked ? '24:00' : '17:00' })} /> End of day</label>
              <label className="consult-reason">Closure reason<input required minLength={3} maxLength={240} value={closure.reason}
                onChange={event => changeClosure(row, { reason: event.target.value })} /></label>
              <button type="button" className="button secondary" aria-label={`Remove closure ${row + 1}`}
                onClick={() => update({ closures: schedule.closures.filter((_, i) => i !== row) })}>Remove</button>
            </div>
          </fieldset>)}
        </section>}
        <section className="consult-panel consult-save">
          <label className="consult-check"><input type="checkbox" checked={schedule.published}
            onChange={event => update({ published: event.target.checked })} /> Publish consultation hours</label>
          <label>Reason for this change<input required minLength={3} maxLength={240} value={reason}
            onChange={event => setReason(event.target.value)} placeholder="e.g. Add regular Monday hours" /></label>
          <button className="button" disabled={!draft || (schedule.published && !data?.hasPractice)} type="submit">{busy ? 'Saving…' : 'Save schedule'}</button>
        </section>
      </fieldset>
    </form>}
    {failure && <p role="alert" className="doctor-feedback">{failure}</p>}
    {notice && <p role="status" className="doctor-confirmed">{notice}</p>}
  </main>;

  function changeWindow(row: number, change: Partial<Window>) {
    if (schedule) update({ windows: schedule.windows.map((item, index) => index === row ? { ...item, ...change } : item) });
  }
  function changeClosure(row: number, change: Partial<Closure>) {
    if (schedule) update({ closures: schedule.closures.map((item, index) => index === row ? { ...item, ...change } : item) });
  }
}

export function DoctorAvailability({ doctorId, account, sessionReady }: { doctorId: string; account: Account | null; sessionReady: boolean }) {
  const initialDate = new URLSearchParams(window.location.search).get('date') ?? '';
  const [date, setDate] = useState(/^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? initialDate : '');
  const [draftDate, setDraftDate] = useState(date);
  const [selection, setSelection] = useState<{ doctor: AppointmentPractice; slot: AppointmentSlot; key: string } | null>(null);
  const query = date ? `?date=${encodeURIComponent(date)}` : '';
  const { data, loading, error, refresh } = useResource<PublicAvailability>(`/doctor-availability/${doctorId}${query}`);
  useAvailabilityRefresh(refresh);
  const doctor = !error ? data?.doctor : undefined;

  return <main id="main-content" className="offers-page doctor-discovery consultation-public">
    <a className="button secondary consult-back" href="/doctors">Back to doctors</a>
    <header className="doctor-hero">
      <div><p className="eyebrow">Consultation availability</p>
        <h1>{doctor?.name ?? 'Consultation hours'}</h1>
        {doctor && <p>{doctor.specialty} · {doctor.clinic}</p>}
      </div>
    </header>
    {doctor && <section className="consult-panel consult-practice-summary" aria-label="Practice details">
      <div><strong>{doctor.area}</strong><p>{doctor.address}</p></div>
      <div><strong>Consultation fee</strong><p>{doctor.feePoisha === 0 ? 'Free' : `৳${currency.format(doctor.feePoisha / 100)}`}</p></div>
    </section>}
    <section className="consult-panel" aria-labelledby="consult-public-heading">
      <div className="consult-panel-heading"><div><h2 id="consult-public-heading">Available consultations</h2>
        <p>Times in Dhaka local time</p></div>
        {data && <form className="consult-date-form" onSubmit={event => {
          event.preventDefault(); setDate(draftDate || data.date); setSelection(null);
        }}>
          <label>Consultation date<input type="date" required min={data.today} max={data.lastDate}
            disabled={Boolean(selection)} value={draftDate || date || data.date} onChange={event => setDraftDate(event.target.value)} /></label>
          <button className="button secondary" type="submit" disabled={Boolean(selection)}>Show date</button>
        </form>}
      </div>
      {data && <div className="consult-day-picker" aria-label="Upcoming dates">
        {Array.from({ length: 7 }, (_, index) => nextDate(data.today, index)).map(day => <button key={day}
          type="button" className="button secondary" disabled={Boolean(selection)} aria-pressed={day === (date || data.date)}
          onClick={() => { setDate(day); setDraftDate(day); setSelection(null); }}>{labelDate(day)}</button>)}
      </div>}
      {error ? <div className="doctor-empty" role="alert"><p>{error}</p>
        <button className="button secondary" onClick={() => { setDraftDate(''); setDate(''); refresh(); }}>Retry today</button></div>
        : loading && (!data || (date && data.date !== date)) ? <div className="consult-empty" role="status">Checking availability…</div>
          : data && <div aria-live="polite">
            <h3 className="consult-slot-heading">{labelDate(data.date)}</h3>
            {!data.slots.length ? <p className="consult-empty">{data.published ? 'No available times for this date.' : 'This practice has not published consultation hours yet.'}</p> :
              <ul className="consult-slot-grid">{data.slots.map(slot => <li key={slot.startAt}>
                <strong>{clockFormat.format(new Date(slot.startAt))} – {clockFormat.format(new Date(slot.endAt))}</strong>
                <span>{slot.remaining} {slot.remaining === 1 ? 'place' : 'places'} available</span>
                {sessionReady && account?.role === 'patient' && <button type="button" className="button secondary appointment-select-slot"
                  aria-pressed={selection?.slot.startAt === slot.startAt} disabled={loading || Boolean(selection)} onClick={() => setSelection({ doctor: data.doctor, slot, key: crypto.randomUUID() })}>{selection?.slot.startAt === slot.startAt ? 'Selected time' : 'Select time'}</button>}
              </li>)}</ul>}
          </div>}
    </section>
    {sessionReady && !account && doctor && data?.slots.length ? <section className="consult-panel appointment-signin">
      <div><h2>Book a consultation</h2><p>Sign in as a patient to reserve an available time.</p></div>
      <a className="button" href={'/login?returnTo=' + encodeURIComponent('/doctors/' + doctorId + '/availability?date=' + data.date)}>Sign in to book</a>
    </section> : null}
    {account?.role === 'patient' && selection && <BookingReview key={selection.key} doctorId={doctorId} doctor={selection.doctor} slot={selection.slot}
      close={() => setSelection(null)} onBooked={refresh} />}
  </main>;
}

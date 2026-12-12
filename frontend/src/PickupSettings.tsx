import { useEffect, useState, type FormEvent } from 'react';
import { messageFor, request, useResource } from './client';
import { taka } from './inventory-view';
import { pickupTime, type PickupOrder } from './PickupPages';

// F05: pharmacy operator pickup settings — area, address, opening hours, pickup windows, lead time, closures.

type Window = { start: string; end: string };
type Day = { day: number; open: Window | null; pickup: Window[] };
interface Settings {
  area: string; address: string; leadTimeMinutes: number; week: Day[]; revision: number;
  closures: { _id: string; from: string; to: string; reason: string }[];
}
const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function WeekEditor({ week, change }: { week: Day[]; change: (week: Day[]) => void }) {
  const set = (day: number, next: Partial<Day>) => change(week.map(entry => entry.day === day ? { ...entry, ...next } : entry));
  return <div className="inventory-scroll">
    <table className="stock-table week-table">
      <thead><tr><th scope="col">Day</th><th scope="col">Open</th><th scope="col">Opening hours</th><th scope="col">Pickup windows</th></tr></thead>
      <tbody>{[...week].sort((a, b) => a.day - b.day).map(entry => <tr key={entry.day}>
        <th scope="row">{dayNames[entry.day]}</th>
        <td><input type="checkbox" aria-label={`Open on ${dayNames[entry.day]}`} checked={Boolean(entry.open)}
          onChange={event => set(entry.day, event.target.checked
            ? { open: { start: '09:00', end: '21:00' }, pickup: [{ start: '10:00', end: '20:00' }] } : { open: null, pickup: [] })} /></td>
        <td>{entry.open ? <span className="time-range">
          <input type="time" aria-label={`${dayNames[entry.day]} opens`} value={entry.open.start} onChange={event => set(entry.day, { open: { ...entry.open!, start: event.target.value } })} />
          –
          <input type="time" aria-label={`${dayNames[entry.day]} closes`} value={entry.open.end === '24:00' ? '00:00' : entry.open.end} onChange={event => set(entry.day, { open: { ...entry.open!, end: event.target.value === '00:00' ? '24:00' : event.target.value } })} />
        </span> : 'Closed'}</td>
        <td>{entry.open && <div className="window-list">
          {entry.pickup.map((window, index) => <span className="time-range" key={index}>
            <input type="time" aria-label={`${dayNames[entry.day]} pickup ${index + 1} starts`} value={window.start}
              onChange={event => set(entry.day, { pickup: entry.pickup.map((item, i) => i === index ? { ...item, start: event.target.value } : item) })} />
            –
            <input type="time" aria-label={`${dayNames[entry.day]} pickup ${index + 1} ends`} value={window.end === '24:00' ? '00:00' : window.end}
              onChange={event => set(entry.day, { pickup: entry.pickup.map((item, i) => i === index ? { ...item, end: event.target.value === '00:00' ? '24:00' : event.target.value } : item) })} />
            <button type="button" className="text-link" aria-label={`Remove ${dayNames[entry.day]} pickup window ${index + 1}`}
              onClick={() => set(entry.day, { pickup: entry.pickup.filter((_, i) => i !== index) })}>Remove</button>
          </span>)}
          {entry.pickup.length < 4 && <button type="button" className="text-link" onClick={() =>
            set(entry.day, { pickup: [...entry.pickup, { start: entry.open!.start, end: entry.open!.end }] })}>＋ Add window</button>}
        </div>}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function ClosureForm({ saved }: { saved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const toIso = (value: FormDataEntryValue | null) => new Date(String(value) + "+06:00").toISOString();
    const element = event.currentTarget;
    setBusy(true);
    setMessage('');
    try {
      await request('/pharmacy-pickup/closures', { body: { from: toIso(form.get('from')), to: toIso(form.get('to')), reason: form.get('reason') } });
      element.reset();
      saved();
    } catch (error) {
      setMessage(messageFor(error));
    } finally {
      setBusy(false);
    }
  }
  return <form className="drawer-form closure-form" onSubmit={submit} aria-busy={busy}>
    <div className="medicine-fields">
      <label>From (Dhaka time)<input name="from" type="datetime-local" required /></label>
      <label>Until (Dhaka time)<input name="to" type="datetime-local" required /></label>
    </div>
    <label>Reason shown to patients<input name="reason" required minLength={3} maxLength={240} placeholder="e.g. Eid holiday" /></label>
    {message && <p role="alert" className="form-message">{message}</p>}
    <div><button className="button secondary" disabled={busy}>{busy ? 'Saving…' : 'Add closure'}</button></div>
  </form>;
}

export function PickupSettingsPanel() {
  const { data, loading, error, refresh } = useResource<{ settings: Settings; published: boolean; upcomingSlots: string[] }>('/pharmacy-pickup/settings');
  const orders = useResource<{ orders: PickupOrder[] }>('/pharmacy-pickup/orders');
  const [draft, setDraft] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => { if (data) setDraft(data.settings); }, [data]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setBusy(true);
    setMessage('');
    setNotice('');
    try {
      const { area, address, leadTimeMinutes, week, revision } = draft;
      await request('/pharmacy-pickup/settings', { body: {
        revision, area, address, leadTimeMinutes,
        week,
      } });
      setNotice('Pickup settings saved. Patients can see your updated hours and pickup times.');
      refresh();
    } catch (failure) {
      setMessage(messageFor(failure));
    } finally {
      setBusy(false);
    }
  }

  async function removeClosure(id: string) {
    try {
      await request(`/pharmacy-pickup/closures/${id}/remove`, { body: {} });
      refresh();
    } catch (failure) {
      setMessage(messageFor(failure));
    }
  }

  if (error) return <p className="message" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></p>;
  if (loading && !draft) return <p role="status">Loading pickup settings…</p>;
  if (!draft || !data) return null;
  const upcoming = data.settings.closures.filter(closure => new Date(closure.to) > new Date());

  return <div className="pickup-settings">
    {notice && <p className="inventory-notice" role="status">{notice}</p>}
    <p className={`message ${data.published ? '' : 'form-message'}`}>
      {data.published
        ? `Patients can order for pickup. Next pickup times: ${data.upcomingSlots.slice(0, 3).map(slot => pickupTime.format(new Date(slot))).join(', ') || 'none this week'}.`
        : 'Not taking pickup orders yet. Save your hours with at least one pickup window to appear in pharmacy search.'}
    </p>
    <form className="inventory-panel mt-4" onSubmit={save} aria-busy={busy}>
      <div className="inventory-panel-title"><h2>Location and preparation</h2></div>
      <div className="drawer-form settings-fields">
        <div className="medicine-fields">
          <label>Area<input required minLength={2} maxLength={60} value={draft.area} placeholder="e.g. Mohakhali"
            onChange={event => setDraft({ ...draft, area: event.target.value })} /></label>
          <label>Preparation time (minutes)<input type="number" min={0} max={1440} step={5} required value={draft.leadTimeMinutes}
            onChange={event => setDraft({ ...draft, leadTimeMinutes: Number(event.target.value) })} /></label>
        </div>
        <label>Address<input required minLength={5} maxLength={160} value={draft.address}
          onChange={event => setDraft({ ...draft, address: event.target.value })} /></label>
      </div>
      <div className="inventory-panel-title"><h2>Opening hours and pickup windows</h2></div>
      <p className="panel-message">Patients choose a 30-minute pickup time inside a pickup window, at least the preparation time from now.</p>
      <WeekEditor week={draft.week} change={week => setDraft({ ...draft, week })} />
      {message && <p role="alert" className="form-message panel-message">{message}</p>}
      <div className="inventory-panel-foot"><span>Times are Dhaka time</span><button className="button" disabled={busy}>{busy ? 'Saving…' : 'Save pickup settings'}</button></div>
    </form>

    <section className="inventory-panel mt-6" aria-labelledby="closures-title">
      <div className="inventory-panel-title"><h2 id="closures-title">Temporary closures</h2></div>
      <div className="panel-message">
        {data.settings.revision === 0 ? <p>Save your pickup settings first.</p> : <>
          {upcoming.length ? <ul className="closure-list">{upcoming.map(closure => <li key={closure._id}>
            <strong>{pickupTime.format(new Date(closure.from))} – {pickupTime.format(new Date(closure.to))}</strong>
            <span>{closure.reason}</span>
            <button className="text-link" onClick={() => void removeClosure(closure._id)}>Remove</button>
          </li>)}</ul> : <p>No upcoming closures. Pickup times during a closure are hidden from patients.</p>}
          <ClosureForm saved={refresh} />
        </>}
      </div>
    </section>

    <section className="inventory-panel mt-6" aria-labelledby="orders-title">
      <div className="inventory-panel-title"><h2 id="orders-title">Incoming pickup orders</h2></div>
      <button className="button secondary small" onClick={orders.refresh}>Refresh orders</button>
      {orders.error ? <p className="panel-message" role="alert">{orders.error}</p> : orders.loading && !orders.data ? <p className="panel-message">Loading orders…</p> : !orders.data?.orders.length ? <p className="panel-message">No pickup orders yet.</p>
        : <ul className="movement-list">{orders.data.orders.map(order => <li key={order.reference}>
          <div><h3>{order.reference} · {order.patientName}</h3>
            <p>{order.items.map(item => `${item.brand} ${item.strength} × ${item.quantity}`).join(', ')} · {taka(order.totalPoisha)}</p></div>
          <time dateTime={order.pickupAt}>Pickup {pickupTime.format(new Date(order.pickupAt))}</time>
        </li>)}</ul>}
      <p className="panel-message field-hint">Confirming, preparing and handing over orders arrives with order fulfillment (Module 3).</p>
    </section>
  </div>;
}

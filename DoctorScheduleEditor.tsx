import { useCallback, useEffect, useState } from 'react';

const API = import.meta.env.VITE_API_URL;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
type Win = { start: number; end: number; slotMinutes: number; capacity: number };
type Data = {
  version: number;
  weekly: (Win & { day: number })[];
  exceptions: { date: string; windows: Win[] }[];
  closures: { from: string; to: string; reason: string }[];
};
const blank: Win = { start: 540, end: 720, slotMinutes: 15, capacity: 1 };
const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const input = 'rounded border border-slate-400 px-2 py-1 bg-white';
const button = 'rounded border border-teal-700 px-3 py-1 text-teal-800';

function WindowFields({ w, onChange }: { w: Win; onChange: (w: Win) => void }) {
  return <>
    <label>From <input type="time" className={input} value={toTime(w.start)} onChange={e => onChange({ ...w, start: toMin(e.target.value) })} /></label>
    <label>To <input type="time" className={input} value={toTime(w.end)} onChange={e => onChange({ ...w, end: toMin(e.target.value) })} /></label>
    <label>Slot minutes <input type="number" min={5} className={`${input} w-20`} value={w.slotMinutes} onChange={e => onChange({ ...w, slotMinutes: +e.target.value })} /></label>
    <label>Patients per slot <input type="number" min={1} className={`${input} w-20`} value={w.capacity} onChange={e => onChange({ ...w, capacity: +e.target.value })} /></label>
  </>;
}

export default function DoctorScheduleEditor({ practiceId }: { practiceId: string }) {
  const url = `${API}/api/doctor/schedules/${practiceId}`;
  const [data, setData] = useState<Data | null>(null);
  const [history, setHistory] = useState<{ _id: string; version: number; createdAt: string }[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(url, { credentials: 'include' });
    const body = await res.json();
    if (!res.ok) return setMessage(body.message);
    setData(body.schedule); setHistory(body.history);
  }, [url]);
  useEffect(() => { setData(null); load(); }, [load]);

  if (!data) return <p>{message || 'Loading schedule…'}</p>;

  const put = <K extends 'weekly' | 'exceptions' | 'closures'>(key: K, i: number, item: Data[K][number] | null) =>
    setData({ ...data, [key]: item ? data[key].map((x, j) => j === i ? item : x) : data[key].filter((_, j) => j !== i) });

  async function save(acknowledgeConflicts = false) {
    setBusy(true); setMessage('');
    try {
      const res = await fetch(url, {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, acknowledgeConflicts }),
      });
      const body = await res.json();
      if (res.ok) { await load(); setMessage('Schedule published'); }
      else if (body.affected) {
        const list = body.affected.map((a: { date: string; start: number }) => `${a.date} ${toTime(a.start)}`).join(', ');
        if (window.confirm(`${body.message}: ${list}. They stay booked and unchanged. Publish anyway?`)) await save(true);
      } else setMessage(body.message);
    } catch { setMessage('Could not save. Check your connection and try again.'); }
    finally { setBusy(false); }
  }

  const row = 'flex flex-wrap items-center gap-3 border-b border-slate-200 py-2';
  return (
    <div className="space-y-6">
      <section>
        <h2 className="text-lg font-semibold">Weekly hours</h2>
        {data.weekly.map((w, i) => (
          <div key={i} className={row}>
            <select aria-label="Day" className={input} value={w.day} onChange={e => put('weekly', i, { ...w, day: +e.target.value })}>
              {DAYS.map((d, n) => <option key={d} value={n}>{d}</option>)}
            </select>
            <WindowFields w={w} onChange={n => put('weekly', i, { ...w, ...n })} />
            <button className={button} onClick={() => put('weekly', i, null)}>Remove</button>
          </div>
        ))}
        <button className={`${button} mt-2`} onClick={() => setData({ ...data, weekly: [...data.weekly, { day: 0, ...blank }] })}>Add weekly hours</button>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Date exceptions</h2>
        {data.exceptions.map((x, i) => (
          <div key={i} className={row}>
            <input type="date" aria-label="Date" className={input} value={x.date} onChange={e => put('exceptions', i, { ...x, date: e.target.value })} />
            {x.windows.map((w, k) => <WindowFields key={k} w={w} onChange={n => put('exceptions', i, { ...x, windows: x.windows.map((o, j) => j === k ? n : o) })} />)}
            <label><input type="checkbox" checked={!x.windows.length} onChange={e => put('exceptions', i, { ...x, windows: e.target.checked ? [] : [blank] })} /> Closed this day</label>
            <button className={button} onClick={() => put('exceptions', i, null)}>Remove</button>
          </div>
        ))}
        <button className={`${button} mt-2`} onClick={() => setData({ ...data, exceptions: [...data.exceptions, { date: '', windows: [blank] }] })}>Add exception</button>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Temporary closures</h2>
        {data.closures.map((c, i) => (
          <div key={i} className={row}>
            <label>First day <input type="date" className={input} value={c.from} onChange={e => put('closures', i, { ...c, from: e.target.value })} /></label>
            <label>Last day <input type="date" className={input} value={c.to} onChange={e => put('closures', i, { ...c, to: e.target.value })} /></label>
            <input aria-label="Reason" placeholder="Reason" className={input} value={c.reason} onChange={e => put('closures', i, { ...c, reason: e.target.value })} />
            <button className={button} onClick={() => put('closures', i, null)}>Remove</button>
          </div>
        ))}
        <button className={`${button} mt-2`} onClick={() => setData({ ...data, closures: [...data.closures, { from: '', to: '', reason: '' }] })}>Add closure</button>
      </section>

      <button disabled={busy} onClick={() => save()} className="rounded bg-teal-800 px-5 py-2 text-white disabled:opacity-50">Publish schedule</button>
      <p role="status">{message}</p>

      <section>
        <h2 className="text-lg font-semibold">Change history</h2>
        {!history.length && <p>No changes yet.</p>}
        <ul>{history.map(h => <li key={h._id}>Version {h.version}, {new Date(h.createdAt).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' })}</li>)}</ul>
      </section>
    </div>
  );
}

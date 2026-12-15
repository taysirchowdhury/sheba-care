import { useCallback, useEffect, useState } from 'react';
import { io } from 'socket.io-client';

const API = import.meta.env.VITE_API_URL;
export const time = (m: number) => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'AM' : 'PM'}`;

interface Item {
  practice: { _id: string; name: string; address: string; phone?: string };
  days: { date: string; slots: { start: number; capacity: number }[] }[];
}

export default function PatientAvailability({ doctorId }: { doctorId: string }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/doctors/${doctorId}/availability`);
      if (!res.ok) throw new Error();
      setItems(await res.json()); setError('');
    } catch { setError('Could not load availability. Check your connection and refresh.'); }
  }, [doctorId]);

  useEffect(() => {
    load();
    const socket = io(API);
    socket.on('connect', () => { socket.emit('availability:watch', doctorId); load(); });
    socket.on('schedule:updated', load);
    return () => { socket.disconnect(); };
  }, [doctorId, load]);

  if (error) return <p role="alert" className="text-red-700">{error}</p>;
  if (!items) return <p>Loading availability…</p>;
  return (
    <div className="space-y-8">
      {items.map(({ practice, days }) => (
        <section key={practice._id} className="border-t-4 border-teal-700 pt-3">
          <h2 className="text-xl font-semibold">{practice.name}</h2>
          <p className="text-slate-600">{practice.address} {practice.phone}</p>
          {!days.length && <p className="mt-2">No consultation times published for the next 14 days.</p>}
          {days.map(d => (
            <div key={d.date} className="mt-3 grid gap-2 sm:grid-cols-[9rem_1fr]">
              <h3 className="font-medium">{new Date(d.date).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</h3>
              <ul className="flex flex-wrap gap-2">
                {d.slots.map(s => <li key={s.start} className="rounded border border-teal-700 px-2 py-1 text-sm">{time(s.start)}</li>)}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

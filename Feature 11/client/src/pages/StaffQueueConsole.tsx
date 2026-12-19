import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, queueApi, type QueueEntry } from '../api/queueApi';
import { useStaffQueue } from '../hooks/useQueueRealtime';

interface PastSessionSummary {
  _id: string;
  clinicDate?: string;
  title?: string;
  lastTokenNumber?: number;
  counts?: {
    waiting?: number;
    called?: number;
    skipped?: number;
    completed?: number;
    cancelled?: number;
  };
}

/**
 * Doctor / clinic-staff console. Pass the doctor whose queue is being run
 * (a doctor passes their own id; clinic staff pick from their assigned doctors).
 */
export default function StaffQueueConsole({ doctorId }: { doctorId: string }) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [booting, setBooting] = useState(true);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pastSessions, setPastSessions] = useState<PastSessionSummary[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const { snapshot, connected } = useStaffQueue(sessionId);

  useEffect(() => {
    let active = true;
    queueApi
      .listSessions(`?status=closed&doctorId=${encodeURIComponent(doctorId)}&pageSize=10`)
      .then((r) => {
        if (active) setPastSessions((r.sessions ?? []) as PastSessionSummary[]);
      })
      .catch(() => {
        // Keep the console usable if optional history refresh fails.
      });
    return () => {
      active = false;
    };
  }, [doctorId, historyVersion]);

  useEffect(() => {
    let active = true;
    setBooting(true);
    setSessionId(null);
    setError(null);
    setPastSessions([]);

    queueApi
      .listSessions(`?status=open&doctorId=${encodeURIComponent(doctorId)}`)
      .then((r) => {
        if (!active) return;
        setSessionId(r.sessions[0]?._id ?? null);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setBooting(false);
      });

    return () => {
      active = false;
    };
  }, [doctorId]);

  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
      return false;
    }
  };

  const handleOpenSession = async () => {
    if (opening) return;
    setOpening(true);
    try {
      await run(async () => {
        const res = await queueApi.openSession({ doctorId });
        setSessionId(res.session._id);
      });
    } finally {
      setOpening(false);
    }
  };

  const handleCloseSession = async (id: string) => {
    if (!confirm('Close this session? Everyone still waiting will be removed.')) return;
    const ok = await run(() => queueApi.closeSession(id));
    if (ok) {
      setHistoryVersion((v) => v + 1);
    }
  };

  if (booting) return <p className="p-6 text-slate-600">Loading queue…</p>;

  // Session exists (e.g., just opened or selected) and initial snapshot is still loading.
  if (sessionId && (!snapshot || snapshot.session._id !== sessionId)) {
    return (
      <div className="mx-auto max-w-xl p-6">
        <p className="text-slate-600">Loading session…</p>
        {error && <p role="alert" className="mt-3 rounded bg-red-50 p-3 text-red-800">{error}</p>}
      </div>
    );
  }

  if (!sessionId || !snapshot || snapshot.session.status === 'closed') {
    const justClosed = snapshot && snapshot.session._id === sessionId && snapshot.session.status === 'closed';
    return (
      <div className="mx-auto max-w-xl space-y-6 p-6">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Clinic queue</h1>
          <p className="mt-2 text-slate-600">
            {justClosed
              ? `Session for ${snapshot.session.clinicDate} is closed (${snapshot.counts.completed} seen, ${snapshot.counts.cancelled} cancelled).`
              : 'No consultation session is open. Open one to start issuing tokens.'}
          </p>
          {error && <p role="alert" className="mt-3 rounded bg-red-50 p-3 text-red-800">{error}</p>}
          <button
            type="button"
            disabled={opening}
            className="mt-4 rounded-md bg-teal-800 px-4 py-2 font-medium text-white hover:bg-teal-900 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800"
            onClick={() => void handleOpenSession()}
          >
            {opening ? 'Opening…' : "Open today's session"}
          </button>
        </div>

        <PastSessionsList sessions={pastSessions} />
      </div>
    );
  }

  const { session, entries, counts, nowServingToken } = snapshot;
  const called = entries.find((e) => e.status === 'called');
  const waiting = entries.filter((e) => e.status === 'waiting');
  const skipped = entries.filter((e) => e.status === 'skipped');
  const finished = entries.filter((e) => e.status === 'completed' || e.status === 'cancelled');

  return (
    <div className="mx-auto grid max-w-6xl gap-6 p-4 md:grid-cols-[1fr_20rem] md:p-6">
      <section className="space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900">{session.title ?? 'Consultation queue'}</h1>
            <p className="text-sm text-slate-600">
              {session.clinicDate} · {counts.waiting} waiting
              {counts.skipped ? ` · ${counts.skipped} skipped` : ''}
              {' '}· {counts.completed} seen
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className={`text-sm ${connected ? 'text-teal-800' : 'text-amber-700'}`} aria-live="polite">
              {connected ? 'Live' : 'Reconnecting…'}
            </span>
            <button
              type="button"
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50"
              onClick={() => void handleCloseSession(session._id)}
            >
              Close session
            </button>
          </div>
        </header>

        {error && <p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}

        {/* Now serving */}
        <div className="rounded-xl border-2 border-teal-800 bg-teal-50 p-5">
          <p className="text-sm font-medium text-teal-900">In consultation</p>
          {called ? (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-baseline gap-4">
                <span className="text-6xl font-bold tabular-nums text-teal-900">{called.tokenNumber}</span>
                <span className="text-lg text-slate-800">{called.displayName}</span>
              </div>
              <div className="flex gap-2">
                <Btn onClick={() => void run(() => queueApi.action(called._id, 'complete'))} tone="primary">Complete</Btn>
                <Btn onClick={() => void run(() => queueApi.action(called._id, 'recall'))}>Call again</Btn>
                <Btn onClick={() => void run(() => queueApi.action(called._id, 'skip'))}>Skip</Btn>
              </div>
            </div>
          ) : (
            <div className="mt-2 flex items-center justify-between gap-4">
              <p className="text-slate-700">{waiting.length ? 'Nobody is in consultation.' : 'The queue is empty.'}</p>
              <Btn tone="primary" disabled={!waiting.length} onClick={() => void run(() => queueApi.callNext(session._id))}>
                Call next{waiting[0] ? ` (token ${waiting[0].tokenNumber})` : ''}
              </Btn>
            </div>
          )}
        </div>

        <List title={`Waiting (${waiting.length})`} empty="No one is waiting.">
          {waiting.map((e) => (
            <Row key={e._id} e={e}>
              <Btn disabled={!!called} onClick={() => void run(() => queueApi.action(e._id, 'call'))}>Call</Btn>
              <Btn onClick={() => void run(() => queueApi.action(e._id, 'cancel'))}>Remove</Btn>
            </Row>
          ))}
        </List>

        {skipped.length > 0 && (
          <List title={`Skipped (${skipped.length})`} empty="">
            {skipped.map((e) => (
              <Row key={e._id} e={e}>
                <Btn onClick={() => void run(() => queueApi.action(e._id, 'recall'))}>Return to queue</Btn>
                <Btn onClick={() => void run(() => queueApi.action(e._id, 'cancel'))}>Remove</Btn>
              </Row>
            ))}
          </List>
        )}

        <details className="rounded-lg border border-slate-200 p-4">
          <summary className="cursor-pointer font-medium text-slate-800">Session history ({finished.length})</summary>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {finished.map((e) => (
              <li key={e._id} className="flex justify-between py-1.5">
                <span>#{e.tokenNumber} {e.displayName}</span>
                <span className="text-slate-500">{e.status}</span>
              </li>
            ))}
            {!finished.length && <li className="py-1.5 text-slate-500">Nothing finished yet.</li>}
          </ul>
        </details>

        <PastSessionsList sessions={pastSessions} />
      </section>

      <aside className="space-y-6">
        <CheckInForm
          title="Register walk-in"
          fields={[
            { name: 'name', label: 'Patient name', required: true },
            { name: 'phone', label: 'Phone (optional)', type: 'tel' },
          ]}
          submitLabel="Issue token"
          onSubmit={(v) => {
            const name = (v.name ?? '').trim();
            const phone = (v.phone ?? '').trim();
            if (name.length < 2) {
              setError('Patient name must be at least 2 characters.');
              return Promise.resolve(false);
            }
            return run(() => queueApi.walkIn(session._id, { name, phone: phone || undefined }));
          }}
        />
        <CheckInForm
          title="Check in an appointment"
          hint="Needs the booking reference from the patient's confirmation."
          fields={[{ name: 'ref', label: 'Booking reference', required: true }]}
          submitLabel="Check in"
          onSubmit={(v) => {
            const ref = (v.ref ?? '').trim();
            if (ref.length < 4) {
              setError('Booking reference must be at least 4 characters.');
              return Promise.resolve(false);
            }
            return run(() => queueApi.checkInAppointment(session._id, ref));
          }}
        />
        <p className="text-sm text-slate-500">
          Last token issued: {session.lastTokenNumber}
          {nowServingToken ? ` · now serving ${nowServingToken}` : ''}
        </p>
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------ small pieces */

function PastSessionsList({ sessions }: { sessions: PastSessionSummary[] }) {
  if (!sessions.length) return null;
  return (
    <details className="rounded-lg border border-slate-200 p-4">
      <summary className="cursor-pointer font-medium text-slate-800">Past sessions ({sessions.length})</summary>
      <ul className="mt-3 divide-y divide-slate-100 text-sm">
        {sessions.map((s) => (
          <li key={s._id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="text-slate-900">
              {s.clinicDate ?? 'Unknown date'}
              {s.title ? ` · ${s.title}` : ''}
            </span>
            <span className="text-slate-500">
              {s.counts?.completed ?? 0} seen · {s.counts?.cancelled ?? 0} cancelled
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Btn({ tone, className = '', type = 'button', ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'primary' }) {
  return (
    <button
      type={type}
      {...p}
      className={`rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-800 ${
        tone === 'primary' ? 'bg-teal-800 text-white hover:bg-teal-900' : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
      } ${className}`}
    />
  );
}

function List({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return (
    <div>
      <h2 className="mb-2 font-semibold text-slate-900">{title}</h2>
      {children.length ? <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">{children}</ul> : <p className="text-slate-500">{empty}</p>}
    </div>
  );
}

function Row({ e, children }: { e: QueueEntry; children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 p-3">
      <div className="flex items-baseline gap-3">
        <span className="w-10 text-2xl font-bold tabular-nums text-slate-900">{e.tokenNumber}</span>
        <div>
          <p className="text-slate-900">{e.displayName}</p>
          <p className="text-xs text-slate-500">
            {e.source === 'appointment' ? `Appointment ${e.bookingReference ?? ''}` : 'Walk-in'}
            {e.recallCount ? ` · called again ${e.recallCount}×` : ''}
          </p>
        </div>
      </div>
      <div className="flex gap-2">{children}</div>
    </li>
  );
}

function CheckInForm(props: {
  title: string;
  hint?: string;
  submitLabel: string;
  fields: { name: string; label: string; required?: boolean; type?: string }[];
  onSubmit: (v: Record<string, string>) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const submit = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (busy) return;
    const form = ev.currentTarget;
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
    setBusy(true);
    try {
      const ok = await props.onSubmit(values);
      if (ok) form.reset();
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(ev) => void submit(ev)} className="space-y-3 rounded-lg border border-slate-200 p-4">
      <h2 className="font-semibold text-slate-900">{props.title}</h2>
      {props.hint && <p className="text-sm text-slate-600">{props.hint}</p>}
      {props.fields.map((f) => (
        <label key={f.name} className="block text-sm text-slate-800">
          {f.label}
          <input name={f.name} type={f.type ?? 'text'} required={f.required} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2" />
        </label>
      ))}
      <Btn type="submit" tone="primary" disabled={busy} className="w-full">{props.submitLabel}</Btn>
    </form>
  );
}

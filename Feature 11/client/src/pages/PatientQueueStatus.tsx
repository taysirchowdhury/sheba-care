import { useState } from 'react';
import { ApiError, queueApi, type PatientQueueView } from '../api/queueApi';
import { useMyQueue } from '../hooks/useQueueRealtime';

const copy: Record<string, string> = {
  waiting: 'Waiting',
  called: "It's your turn. Please go in.",
  skipped: 'You were skipped. Please see the reception desk.',
  completed: 'Your consultation is complete.',
  cancelled: 'This queue entry was cancelled.',
};

export default function PatientQueueStatus() {
  const { entries, loading, connected, reload } = useMyQueue();
  const [error, setError] = useState<string | null>(null);
  const [leavingId, setLeavingId] = useState<string | null>(null);

  const handleLeave = async (entryId: string) => {
    setError(null);
    setLeavingId(entryId);
    try {
      await queueApi.leave(entryId);
      reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not leave the queue. Please try again.');
    } finally {
      setLeavingId(null);
    }
  };

  if (loading) return <p className="p-6 text-slate-600">Loading your queue…</p>;

  return (
    <div className="mx-auto max-w-md space-y-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-slate-900">My queue</h1>
        <span className={`text-sm ${connected ? 'text-teal-800' : 'text-amber-700'}`} aria-live="polite">
          {connected ? 'Live' : 'Reconnecting…'}
        </span>
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}

      {!entries.length && (
        <p className="rounded-lg border border-slate-200 p-4 text-slate-600">
          You aren't in any clinic queue right now. Ask the clinic desk to check you in when you arrive.
        </p>
      )}

      {entries.map((e) => (
        <TokenCard
          key={e.entryId}
          e={e}
          leaving={leavingId === e.entryId}
          onLeave={() => void handleLeave(e.entryId)}
        />
      ))}
    </div>
  );
}

function TokenCard({ e, leaving, onLeave }: { e: PatientQueueView; leaving: boolean; onLeave: () => void }) {
  const calledNow = e.status === 'called';
  return (
    <article className={`rounded-xl border-2 p-5 ${calledNow ? 'border-teal-800 bg-teal-50' : 'border-slate-200 bg-white'}`}>
      <p className="text-sm text-slate-600">Your token · {e.clinicDate}</p>
      <p className="text-7xl font-bold tabular-nums text-slate-900">{e.tokenNumber}</p>
      <p className="mt-1 text-lg font-medium text-slate-900" aria-live="polite">{copy[e.status] ?? e.status}</p>

      {e.status === 'waiting' && (
        <>
          <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
            <Stat label="Now serving" value={e.nowServingToken ?? '—'} />
            <Stat label="People ahead" value={e.patientsAhead ?? '—'} />
            <Stat label="About" value={e.estimatedWaitMinutes != null ? `${e.estimatedWaitMinutes} min` : '—'} />
          </dl>
          <p className="mt-3 text-xs text-slate-500">Wait times are approximate and change as the doctor works.</p>
        </>
      )}

      {e.status === 'skipped' && e.nowServingToken != null && (
        <p className="mt-2 text-sm text-slate-600">Now serving token {e.nowServingToken}.</p>
      )}

      {(e.status === 'waiting' || e.status === 'skipped') && (
        <button
          type="button"
          disabled={leaving}
          onClick={onLeave}
          className="mt-3 text-sm text-slate-700 underline disabled:cursor-not-allowed disabled:opacity-50"
        >
          {leaving ? 'Leaving…' : 'Leave the queue'}
        </button>
      )}
    </article>
  );
}

const Stat = ({ label, value }: { label: string; value: string | number }) => (
  <div>
    <dt className="text-slate-500">{label}</dt>
    <dd className="text-lg font-semibold tabular-nums text-slate-900">{value}</dd>
  </div>
);

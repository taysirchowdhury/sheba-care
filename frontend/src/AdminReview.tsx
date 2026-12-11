import { useState, type FormEvent } from 'react';
import { messageFor, request, useResource, type ProviderStatus } from './client';
import { SignOut } from './PatientAccount';
import { AdminTabs } from './CatalogAdmin';

type Decision = Exclude<ProviderStatus, 'pending'>;
const decisions: Record<ProviderStatus, Decision[]> = {
  pending: ['approved', 'rejected'],
  approved: ['suspended'],
  rejected: ['approved'],
  suspended: ['approved'],
};
const labels: Record<Decision, string> = { approved: 'Approve', rejected: 'Reject', suspended: 'Suspend' };
interface Application {
  _id: string;
  email: string;
  name: string;
  role: 'doctor' | 'pharmacy';
  provider: { organization: string; location: string; registration: string; status: ProviderStatus; reviews: { reason: string }[] };
}

function ReviewForm({ application, saved }: { application: Application; saved: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setMessage('');
    try {
      await request(`/provider-applications/${application._id}/review`, { body });
      saved();
      setOpen(false);
    } catch (error) {
      setMessage(messageFor(error));
    } finally {
      setBusy(false);
    }
  }

  if (!open) return <button className="button secondary" onClick={() => setOpen(true)}>Review</button>;
  return <form className="review-form" onSubmit={submit} aria-busy={busy}>
    <label>Decision<select name="status">{decisions[application.provider.status].map(value =>
      <option key={value} value={value}>{labels[value]}</option>
    )}</select></label>
    <label>Reason<input name="reason" required minLength={3} maxLength={240} /></label>
    {message && <p role="alert" className="form-message">{message}</p>}
    <div className="flex flex-wrap gap-2">
      <button className="button" disabled={busy}>{busy ? 'Saving…' : 'Save decision'}</button>
      <button className="button secondary" type="button" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
    </div>
  </form>;
}

export function AdminReview() {
  const { data, loading, error, refresh } = useResource<{ applications: Application[] }>('/provider-applications');
  const [status, setStatus] = useState<ProviderStatus | 'all'>('pending');
  const list = data?.applications.filter(application => status === 'all' || application.provider.status === status);
  return <main id="main-content">
    <div className="page-heading">
      <div><p className="eyebrow">Administration</p><h1>Provider applications</h1></div>
      <SignOut />
    </div>
    <AdminTabs current="applications" />
    <label className="inline-label">Status<select value={status} onChange={event => setStatus(event.target.value as typeof status)}>
      <option value="all">All applications</option><option value="pending">Pending</option>
      <option value="approved">Approved</option><option value="rejected">Rejected</option><option value="suspended">Suspended</option>
    </select></label>
    {error && <div className="message" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></div>}
    {loading && <p role="status">Loading applications…</p>}
    {!loading && !error && list?.length === 0 && <p className="message">No applications match this status.</p>}
    <ul className="offers">
      {list?.map(application => <li className="listing-card" key={application._id}>
        <div className="page-heading">
          <div><h2>{application.provider.organization}</h2><p>{application.name} · {application.email}</p></div>
          <span className="stock-badge">{application.provider.status}</span>
        </div>
        <p>{application.role === 'doctor' ? 'Doctor' : 'Pharmacy'} · {application.provider.registration} · {application.provider.location}</p>
        {application.provider.reviews.at(-1) && <p>Last decision: {application.provider.reviews.at(-1)?.reason}</p>}
        <div className="mt-4"><ReviewForm application={application} saved={refresh} /></div>
      </li>)}
    </ul>
  </main>;
}

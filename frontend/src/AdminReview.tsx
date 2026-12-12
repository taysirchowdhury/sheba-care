import { ThemeSwitch } from './ThemeSwitch';
import { useState, type FormEvent } from 'react';
import { messageFor, request, useResource, type Account, type ProviderStatus } from './client';
import { SignOut } from './PatientAccount';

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

const statusLabels: Record<ProviderStatus, string> = {
  pending: 'Pending review', approved: 'Approved', rejected: 'Rejected', suspended: 'Suspended',
};

export function AdminReview({ account }: { account: Account }) {
  const { data, loading, error, refresh } = useResource<{ applications: Application[] }>('/provider-applications');
  const [status, setStatus] = useState<ProviderStatus | 'all'>('pending');
  const [role, setRole] = useState('');
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState('');
  const rows = data?.applications ?? [];
  const term = search.trim().toLowerCase();
  const list = rows.filter(application =>
    (status === 'all' || application.provider.status === status) &&
    (!role || application.role === role) &&
    `${application.provider.organization} ${application.name} ${application.email} ${application.provider.registration} ${application.provider.location}`.toLowerCase().includes(term)
  );
  const metrics = [
    { label: 'Total applications', value: rows.length, style: 'all', filter: 'all' },
    { label: 'Awaiting review', value: rows.filter(item => item.provider.status === 'pending').length, style: 'pending', filter: 'pending' },
    { label: 'Approved', value: rows.filter(item => item.provider.status === 'approved').length, style: 'approved', filter: 'approved' },
    { label: 'Suspended', value: rows.filter(item => item.provider.status === 'suspended').length, style: 'suspended', filter: 'suspended' },
  ] as const;
  return <div className="workspace admin-workspace">
    <aside className="workspace-sidebar admin-sidebar">
      <a className="brand" href="/home/admin"><img src="/sheba-mark.svg" alt="" width="40" height="40" />Sheba-Care</a>
      <p className="workspace-caption">Administration</p>
      <div className="workspace-identity"><span aria-hidden="true">A</span><div><strong>{account.name}</strong><small>Administrator</small></div></div>
      <nav aria-label="Administration navigation"><a href="/home/admin" aria-current="page">Provider applications</a><a href="/home/admin/catalog">Medicine catalog</a></nav>
      <div className="workspace-user"><p>{account.email}</p><SignOut /></div>
    </aside>
    <div className="workspace-content">
      <div className="workspace-bar"><span>Administration</span><span aria-hidden="true">/</span><strong>Provider review</strong><ThemeSwitch /></div>
      <main id="main-content" className="inventory-main admin-main">
        <div className="page-heading">
          <div><h1>Provider review</h1><p>Review credentials and manage access for doctors and pharmacies.</p></div>
          <button className="button secondary" onClick={refresh} disabled={loading}>Refresh applications</button>
        </div>
        {notice && <p className="inventory-notice" role="status">{notice}</p>}
        {error && <div className="message" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></div>}
        {loading && !data && <p role="status">Loading applications…</p>}
        {data && !error && <>
          <div className="admin-metrics" aria-label="Application summaries">
            {metrics.map(metric => <button key={metric.label} className={`admin-metric admin-metric-${metric.style}`}
              aria-pressed={status === metric.filter} onClick={() => setStatus(metric.filter)}>
              <span>{metric.label}</span><strong>{metric.value}</strong>
            </button>)}
          </div>
          <section className="admin-queue" aria-labelledby="queue-title">
            <div className="admin-queue-head"><div><h2 id="queue-title">Applications</h2><p role="status">{list.length} of {rows.length} applications</p></div></div>
            <div className="admin-filters">
              <input type="search" value={search} onChange={event => setSearch(event.target.value)} aria-label="Search applications" placeholder="Search names, email or registration" />
              <select aria-label="Provider type" value={role} onChange={event => setRole(event.target.value)}>
                <option value="">All providers</option><option value="doctor">Doctors</option><option value="pharmacy">Pharmacies</option>
              </select>
              <select aria-label="Application status" value={status} onChange={event => setStatus(event.target.value as typeof status)}>
                <option value="all">All statuses</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="suspended">Suspended</option>
              </select>
            </div>
            {!list.length && <p className="offer-empty">No applications match your filters.</p>}
            <ul className="admin-application-list">
              {list.map(application => <li className="admin-application" key={application._id}>
                <div className="admin-application-head">
                  <div className="admin-provider-mark" aria-hidden="true">{application.role === 'doctor' ? 'DR' : 'PH'}</div>
                  <div><h3>{application.provider.organization}</h3><p>{application.name} · {application.role === 'doctor' ? 'Doctor' : 'Pharmacy'}</p></div>
                  <span className={`admin-badge admin-${application.provider.status}`}>{statusLabels[application.provider.status]}</span>
                </div>
                <dl className="admin-application-details">
                  <div><dt>Registration</dt><dd>{application.provider.registration}</dd></div>
                  <div><dt>Location</dt><dd>{application.provider.location}</dd></div>
                  <div><dt>Email</dt><dd>{application.email}</dd></div>
                </dl>
                {application.provider.reviews.at(-1) && <p className="admin-last-decision">Last decision: {application.provider.reviews.at(-1)?.reason}</p>}
                <div className="admin-application-actions"><ReviewForm application={application} saved={() => { refresh(); setNotice('Provider decision saved.'); }} /></div>
              </li>)}
            </ul>
          </section>
        </>}
      </main>
    </div>
  </div>;
}

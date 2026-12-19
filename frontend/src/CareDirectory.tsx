import { useState, type FormEvent } from 'react';
import { useResource } from './client';
import { CareIcon } from './CareHome';

interface Listing { id: string; name: string; organization: string; location: string }
interface DirectoryResponse { listings: Listing[]; page: number; hasMore: boolean }

export function CareDirectory({ role }: { role: 'doctor' | 'pharmacy' }) {
  const doctor = role === 'doctor';
  const label = doctor ? 'doctors' : 'pharmacies';
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const { data, error, loading, refresh } = useResource<DirectoryResponse>(
    '/care-directory?' + new URLSearchParams({ role, search, page: String(page) }).toString(),
  );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearch(draft.trim()); setPage(1);
  }
  const listings = data?.listings ?? [];
  return <main id="main-content" className="offers-page care-directory" data-care-role={role}>
    <div className="offer-page-intro directory-intro">
      <div><p className="eyebrow">Care directory</p><h1>{doctor ? 'Find a doctor.' : 'Find a pharmacy.'}</h1>
        <p>{doctor ? 'Explore approved doctors by name, practice or area.' : 'Explore participating pharmacies by name or area.'}</p></div>
      {doctor ? <span className="directory-hero-icon"><CareIcon kind={role} /></span> : <a className="button secondary" href="/pharmacy-pickup">Order for pickup <span className="care-arrow" aria-hidden="true" /></a>}
    </div>
    <section aria-labelledby="directory-heading" className="directory-listings">
      <form className="directory-search" onSubmit={submit}>
        <label><span>{doctor ? 'Doctor, practice or area' : 'Pharmacy or area'}</span><input type="search" value={draft} maxLength={100} onChange={event => setDraft(event.target.value)} placeholder={doctor ? 'Search doctor, practice or location' : 'Search pharmacy or location'} /></label>
        <button className="button" type="submit">Search</button>
        {search && <button className="button secondary" type="button" onClick={() => { setDraft(''); setSearch(''); setPage(1); }}>Clear</button>}
      </form>
      <div className="directory-results-heading"><h2 id="directory-heading">{doctor ? 'Approved doctors' : 'Participating pharmacies'}</h2>
        <span role="status">{loading ? 'Loading…' : !error ? `${listings.length} on this page` : ''}</span></div>
      {error ? <div className="directory-empty" role="alert"><p>{error}</p><button className="button secondary" onClick={refresh}>Try again</button></div>
        : loading ? <p className="directory-empty" role="status">Loading {label}…</p>
        : !listings.length ? <div className="directory-empty"><CareIcon kind="search" /><h3>{search ? `No ${label} match your search` : `No ${label} are listed yet`}</h3><p>{search ? 'Try a different name or area.' : 'Approved listings will appear here when available.'}</p></div>
        : <ul className="directory-grid">{listings.map(item => <li key={item.id} className="directory-card">
          <div className="directory-card-top"><span className="care-service-icon"><CareIcon kind={role} /></span><span className="directory-status"><CareIcon kind="shield" />Approved</span></div>
          <h3>{item.name}</h3>{doctor && <p>{item.organization}</p>}
          <p className="directory-location"><CareIcon kind="pin" />{item.location}</p>
        </li>)}</ul>}
      <div className="directory-pagination">
        {page > 1 && <button className="button secondary" type="button" disabled={loading} onClick={() => setPage(value => value - 1)}>Previous</button>}
        {page > 1 && <small>Page {page}</small>}
        {data?.hasMore && <button className="button secondary" type="button" disabled={loading} onClick={() => setPage(value => value + 1)}>Next</button>}
      </div>
      <p className="directory-note">Locations are the provider's recorded practice or store address. Confirm details directly before visiting.</p>
    </section>
  </main>;
}

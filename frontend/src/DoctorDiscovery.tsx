import { useState, type FormEvent } from 'react';
import { CareIcon } from './CareHome';
import { messageFor, request, useResource } from './client';

export interface PlaceMatch { label: string; latitude: number; longitude: number; kind: string }

interface DoctorListing {
  id: string; name: string; clinic: string; specialty: string;
  address: string; area: string; feePoisha: number; distanceMeters?: number;
}
interface SearchResult { doctors: DoctorListing[]; page: number; hasMore: boolean }
interface Filters { search: string; specialty: string; area: string }
type Center = Pick<PlaceMatch, 'label' | 'latitude' | 'longitude'>;
interface Applied { filters: Filters; center: Center | null; radius: string; page: number }

const emptyFilters: Filters = { search: '', specialty: '', area: '' };
const initial: Applied = { filters: emptyFilters, center: null, radius: '10', page: 1 };
const taka = new Intl.NumberFormat('en-BD', { maximumFractionDigits: 2 });
const decimals = new Intl.NumberFormat('en-BD', { maximumFractionDigits: 1 });

export function PracticeMap({ src, address }: { src: string; address: string }) {
  const [failed, setFailed] = useState(false);
  return <figure className="doctor-map">
    {failed ? <div className="doctor-map-placeholder"><CareIcon kind="pin" />
      <p>Map preview unavailable.</p><button type="button" className="button secondary" onClick={() => setFailed(false)}>Retry map</button>
    </div> : <img src={src} alt={`Map pin for ${address}`} width="720" height="450" onError={() => setFailed(true)} />}
    <figcaption><span>{address}</span>
      <small><a href="https://www.geoapify.com/" target="_blank" rel="noreferrer">Geoapify</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a></small>
    </figcaption>
  </figure>;
}

function DoctorCard({ doctor, selected, showMap }: { doctor: DoctorListing; selected: boolean; showMap: () => void }) {
  return <li className="doctor-result" data-selected={selected || undefined}>
    <div className="doctor-result-main">
      <span className="doctor-result-icon"><CareIcon kind="doctor" /></span>
      <div className="doctor-result-heading"><p className="doctor-specialty">{doctor.specialty}</p><h3>{doctor.name}</h3><p>{doctor.clinic}</p></div>
      <span className="doctor-verification"><CareIcon kind="shield" /> Verified</span>
    </div>
    <p className="doctor-address"><CareIcon kind="pin" /><span><strong>{doctor.area}</strong>{doctor.address}</span></p>
    <div className="doctor-result-footer">
      <dl><div><dt>Consultation fee</dt><dd>{doctor.feePoisha === 0 ? 'Free' : `৳${taka.format(doctor.feePoisha / 100)}`}</dd></div>
        {doctor.distanceMeters !== undefined && <div><dt>Straight-line distance</dt><dd>{doctor.distanceMeters < 1000
          ? `${Math.round(doctor.distanceMeters)} m` : `${decimals.format(doctor.distanceMeters / 1000)} km`}</dd></div>}</dl>
      <div className="doctor-result-links">
        <a className="button secondary" href={`/doctors/${doctor.id}/availability`}>View availability</a>
        <button className="button secondary" type="button" onClick={showMap}
          aria-expanded={selected} aria-controls={selected ? `practice-map-${doctor.id}` : undefined}>{selected ? 'Hide map' : 'View map'}</button>
      </div>
    </div>
    {selected && <div id={`practice-map-${doctor.id}`}>
      <PracticeMap key={doctor.id} src={`/api/v1/doctor-directory/${doctor.id}/map`} address={doctor.address} />
    </div>}
  </li>;
}

export function DoctorDiscovery() {
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [applied, setApplied] = useState<Applied>(initial);
  const [center, setCenter] = useState<Center | null>(null);
  const [radius, setRadius] = useState('10');
  const [locationQuery, setLocationQuery] = useState('');
  const [matches, setMatches] = useState<PlaceMatch[]>([]);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [selected, setSelected] = useState('');
  const query = new URLSearchParams({ ...applied.filters, page: String(applied.page) });
  if (applied.center) {
    query.set('latitude', String(applied.center.latitude));
    query.set('longitude', String(applied.center.longitude));
    query.set('radiusKm', applied.radius);
  }
  const { data, error, loading, refresh } = useResource<SearchResult>(`/doctor-directory?${query}`);
  const specialties = useResource<{ specialties: string[] }>('/doctor-directory/specialties');

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSelected('');
    setApplied({ filters, center, radius, page: 1 });
  }

  async function findArea(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocationError('');
    setMatches([]);
    setLocating(true);
    try {
      const result = await request<{ matches: PlaceMatch[] }>(
        '/doctor-directory/areas?' + new URLSearchParams({ query: locationQuery.trim() }));
      setMatches(result.matches);
      if (!result.matches.length) setLocationError('No matching area. Try adding the city or district.');
    } catch (failure) {
      setLocationError(messageFor(failure));
    } finally {
      setLocating(false);
    }
  }

  function getDeviceLocation() {
    setLocationError('');
    setMatches([]);
    if (!navigator.geolocation) {
      setLocationError('Location is unavailable in this browser. Search for an area instead.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(position => {
      setCenter({ label: 'My location', latitude: Number(position.coords.latitude.toFixed(6)),
        longitude: Number(position.coords.longitude.toFixed(6)) });
      setLocating(false);
    }, () => {
      setLocationError('Your location could not be accessed. Choose an area to search nearby.');
      setLocating(false);
    }, { timeout: 8000, maximumAge: 60_000 });
  }

  function clear() {
    setSelected(''); setFilters(emptyFilters); setCenter(null); setRadius('10');
    setMatches([]); setLocationQuery(''); setLocationError(''); setApplied(initial);
  }

  function goToPage(page: number) {
    setSelected('');
    setApplied(value => ({ ...value, page }));
  }

  const records = data?.doctors ?? [];
  const filtered = Boolean(applied.center || Object.values(applied.filters).some(Boolean));
  return <main id="main-content" className="offers-page doctor-discovery">
    <header className="doctor-hero">
      <div><p className="eyebrow">Doctor directory</p><h1>Find a doctor</h1>
        <p>Browse verified practices by specialty or area. Check consultation fees and see where each practice is located.</p></div>
      <span className="doctor-hero-symbol"><CareIcon kind="doctor" /></span>
    </header>
    <div className="doctor-layout">
      <aside className="doctor-filters" aria-label="Doctor search filters">
        <form className="doctor-fields" onSubmit={search} id="doctor-search">
          <h2>Search filters</h2>
          <label>Doctor or practice<input type="search" maxLength={100} value={filters.search}
            onChange={event => setFilters({ ...filters, search: event.target.value })} placeholder="Name or clinic" /></label>
          <label>Specialty<select value={filters.specialty} onChange={event => setFilters({ ...filters, specialty: event.target.value })}>
            <option value="">All specialties</option>
            {(specialties.data?.specialties ?? []).map(item => <option key={item}>{item}</option>)}
          </select></label>
          {specialties.error && <button className="doctor-text-button" type="button" onClick={specialties.refresh}>Reload specialties</button>}
          <label>Practice area<input type="search" maxLength={90} value={filters.area}
            onChange={event => setFilters({ ...filters, area: event.target.value })} placeholder="e.g. Dhanmondi" /></label>
          {center && <label>Search radius<select value={radius} onChange={event => setRadius(event.target.value)}>
            {[2, 5, 10, 20, 50, 100].map(km => <option key={km} value={km}>{km} km</option>)}
          </select></label>}
        </form>
        <div className="doctor-nearby">
          <h3><CareIcon kind="pin" /> Search nearby</h3>
          {center ? <p className="doctor-center"><span>{center.label}</span>
            <button className="doctor-text-button" type="button" onClick={() => { setCenter(null); setMatches([]); }}>Remove</button></p>
            : <form onSubmit={findArea}>
              <label>Search centre<input type="search" value={locationQuery} minLength={2} maxLength={100}
                onChange={event => { setLocationQuery(event.target.value); setMatches([]); setLocationError(''); }}
                disabled={locating} required placeholder="Area or city" /></label>
              <button type="submit" className="button secondary" disabled={locating}>{locating ? 'Locating…' : 'Find area'}</button>
              <button type="button" className="doctor-text-button" onClick={getDeviceLocation} disabled={locating}>Use my location</button>
            </form>}
          {locationError && <p role="alert" className="doctor-feedback">{locationError}</p>}
          {!!matches.length && !center && <ul className="doctor-area-choices" aria-label="Choose a search centre">
            {matches.map(match => <li key={`${match.latitude},${match.longitude}`}>
              <button type="button" onClick={() => { setCenter(match); setMatches([]); }}>{match.label}</button>
            </li>)}
          </ul>}
        </div>
        <div className="doctor-filter-actions">
          <button className="button" type="submit" form="doctor-search" disabled={locating}>Search doctors</button>
          <button className="doctor-text-button" type="button" onClick={clear} disabled={locating}>Reset</button>
        </div>
      </aside>
      <section aria-labelledby="doctor-results-heading" className="doctor-results">
        <div className="doctor-results-heading">
          <div><h2 id="doctor-results-heading">Verified practices</h2>
            {applied.center && <p>Within {applied.radius} km of {applied.center.label} · straight-line distance</p>}</div>
          <span role="status">{loading ? 'Searching…' : !error ? `${records.length} on this page` : ''}</span>
        </div>
        {error ? <div className="doctor-empty" role="alert"><p>{error}</p>
          <button className="button secondary" onClick={refresh}>Try again</button></div>
          : loading ? <div className="doctor-empty"><p>Loading verified practices…</p></div>
            : records.length ? <ul className="doctor-result-list">{records.map(doctor => <DoctorCard key={doctor.id} doctor={doctor}
              selected={selected === doctor.id} showMap={() => setSelected(selected === doctor.id ? '' : doctor.id)} />)}</ul>
              : <div className="doctor-empty"><CareIcon kind={filtered ? 'search' : 'doctor'} />
                <h3>{filtered ? 'No practices match these filters' : 'No practices are listed yet'}</h3>
                <p>{filtered ? 'Try a larger radius or a different specialty or area.' : 'Verified doctors appear here after publishing a confirmed practice location.'}</p>
                {filtered && <button className="button secondary" onClick={clear}>Clear filters</button>}
              </div>}
        {(applied.page > 1 || data?.hasMore) && <nav aria-label="Doctor results pages" className="doctor-pagination">
          <button className="button secondary" disabled={loading || applied.page <= 1}
            onClick={() => goToPage(applied.page - 1)}>Previous</button>
          <span>Page {applied.page}</span>
          <button className="button secondary" disabled={loading || !data?.hasMore}
            onClick={() => goToPage(applied.page + 1)}>Next</button>
        </nav>}
      </section>
    </div>
  </main>;
}

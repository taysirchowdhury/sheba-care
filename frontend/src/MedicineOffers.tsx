import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { useResource } from './client';
import { taka } from './inventory-view';

export interface PublicOffer {
  _id: string;
  pharmacyName: string;
  brand: string;
  generic: string;
  strength: string;
  form: string;
  packageLabel: string;
  sellingUnit: string;
  pricePoisha: number;
  available: number;
}

export function OfferResults({ offers, loading = false, publicView = false }: { offers: PublicOffer[]; loading?: boolean; publicView?: boolean }) {
  const [exact, setExact] = useState(() => {
    const query = new URLSearchParams(window.location.search);
    const keys = ['brand', 'generic', 'strength', 'form', 'packageLabel', 'sellingUnit'] as const;
    return publicView && keys.every(key => query.has(key)) ? keys.map(key => [key, query.get(key)!] as const) : [];
  });
  const [search, setSearch] = useState('');
  const [availability, setAvailability] = useState('all');
  const [form, setForm] = useState('');
  const [pharmacy, setPharmacy] = useState('');
  const [sort, setSort] = useState('name');
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const forms = [...new Set(offers.map(offer => offer.form))].sort();
  const pharmacies = [...new Set(offers.map(offer => offer.pharmacyName))].sort();
  const term = search.trim().toLowerCase();
  const matching = offers.filter(offer =>
    exact.every(([key, value]) => offer[key].trim().toLowerCase() === value.trim().toLowerCase()) &&
    (!form || offer.form === form) && (!pharmacy || offer.pharmacyName === pharmacy) &&
    (availability === 'all' || (availability === 'in' ? offer.available > 0 : offer.available === 0)) &&
    `${offer.brand} ${offer.strength} ${offer.generic} ${offer.form} ${offer.packageLabel} ${offer.pharmacyName}`.toLowerCase().includes(term)
  ).sort((a, b) => sort === 'price'
    ? a.pricePoisha - b.pricePoisha || a.brand.localeCompare(b.brand)
    : sort === 'stock' ? b.available - a.available || a.brand.localeCompare(b.brand)
      : `${a.brand} ${a.strength}`.localeCompare(`${b.brand} ${b.strength}`) || a.pharmacyName.localeCompare(b.pharmacyName));
  const filtered = Boolean(exact.length || term || form || pharmacy || availability !== 'all');
  const clear = () => { setExact([]); setSearch(''); setForm(''); setPharmacy(''); setAvailability('all'); setSort('name'); };
  return <section className={`offer-browser ${publicView ? 'offer-browser-public' : 'offer-browser-workspace'}`} aria-labelledby="listed-heading">
    <div className="offer-searchbar">
      {exact.length > 0 && <p className="catalog-selected-filter">Exact medicine selected · <button className="text-link" onClick={clear}>Show all offers</button></p>}
      <label className="offer-search-label"><span>Search medicines</span>
        <input aria-label="Search medicine offers" type="search" placeholder="Medicine, generic name or strength"
          value={search} onChange={event => setSearch(event.target.value)} />
      </label>
      <label className="offer-sort">Sort by<select value={sort} onChange={event => setSort(event.target.value)}>
        <option value="name">Medicine name</option><option value="price">Unit price: low to high</option><option value="stock">Available stock</option>
      </select></label>
    </div>
    <aside className={`offer-filters ${filtersExpanded ? 'filters-expanded' : ''}`}>
      <div className="offer-filter-title">
        <h2 className="filter-desktop-title">Filters</h2>
        <button type="button" className="filter-toggle" aria-expanded={filtersExpanded} aria-controls="offer-filter-fields"
          onClick={() => setFiltersExpanded(value => !value)}>Filters <span aria-hidden="true">{filtersExpanded ? '−' : '+'}</span></button>
        <button className="filter-reset" type="button" onClick={clear}>Reset</button>
      </div>
      <div className="offer-filter-fields" id="offer-filter-fields">
        <fieldset>
          <legend>Availability</legend>
          {([['all','All offers'],['in','In stock'],['out','Out of stock']] as const).map(([value, label]) =>
            <label className="offer-radio" key={value}><input type="radio" name="offer-availability" value={value}
              checked={availability === value} onChange={() => setAvailability(value)} />{label}
              <span>{value === 'all' ? offers.length : offers.filter(offer => value === 'in' ? offer.available > 0 : offer.available === 0).length}</span>
            </label>)}
        </fieldset>
        <label className="offer-select">Dosage form<select value={form} onChange={event => setForm(event.target.value)}>
          <option value="">All formulations</option>{forms.map(value => <option key={value}>{value}</option>)}
        </select></label>
        {publicView && <label className="offer-select">Pharmacy<select value={pharmacy} onChange={event => setPharmacy(event.target.value)}>
          <option value="">All pharmacies</option>{pharmacies.map(value => <option key={value}>{value}</option>)}
        </select></label>}
      </div>
    </aside>
    <div className="offer-results">
      <div className="offer-results-heading">
        <div><h2 id="listed-heading">Listed offers</h2><p role="status">{matching.length} {matching.length === 1 ? 'offer' : 'offers'}{filtered ? ` of ${offers.length}` : ''}</p></div>
      </div>
      {loading && !offers.length ? <p className="offer-empty" role="status">Loading offers…</p>
        : !matching.length ? <p className="offer-empty">{filtered ? 'No medicine offers match these filters.' : 'No pharmacy offers are available yet.'}</p>
        : <ul className="offer-list">
          {matching.map(offer => <li key={offer._id} className="offer-row">
            <div className="offer-product">
              <p className="offer-form">{offer.form}</p>
              <h3>{offer.brand} {offer.strength}</h3>
              <p>{offer.generic} · {offer.packageLabel}</p>
            </div>
            <div className="offer-pharmacy"><span>Pharmacy</span><strong>{offer.pharmacyName}</strong>
              <span className={`stock-badge stock-${offer.available ? 'in' : 'out'}`}>
                {offer.available ? `${offer.available} available` : 'Out of stock'}
              </span>
            </div>
            <div className="offer-cost"><span>Unit price</span><strong>{taka(offer.pricePoisha)}</strong><span>per {offer.sellingUnit}</span></div>
          </li>)}
        </ul>}
    </div>
  </section>;
}

export function MedicineOffers() {
  const { data, loading, error, refresh } = useResource<{ offers: PublicOffer[] }>('/medicine-offers');
  const [live, setLive] = useState<boolean | null>(null);
  useEffect(() => {
    const socket = io();
    socket.on('connect', refresh);
    socket.on('medicine-offers:changed', refresh);
    socket.on('medicine-offers:live', setLive);
    socket.on('disconnect', () => setLive(false));
    socket.on('connect_error', () => setLive(false));
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    const fallback = window.setInterval(visible, 30_000);
    document.addEventListener('visibilitychange', visible);
    return () => { socket.disconnect(); window.clearInterval(fallback); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);

  return <main id="main-content" className="offers-page">
    <div className="offer-page-intro">
      <div><p className="eyebrow">Pharmacy listings</p><h1>Find your medicine.</h1><p>Compare prices, selling units and availability before you visit.</p></div>
      <div className="offer-page-status">
        <a className="button secondary" href="/pharmacy-pickup">Order for pickup</a>
        <a className="button secondary" href="/medicines">Medicine catalog <span className="care-arrow" aria-hidden="true" /></a>
        <span className={`connection-status ${live === true ? 'connected' : ''}`} role="status">
          {live === true ? 'Live updates' : live === false ? 'Live updates unavailable' : 'Connecting to live updates'}
        </span>
        {(live === false || error) && <button className="button secondary" onClick={refresh}>Refresh offers</button>}
      </div>
    </div>
    {error ? <p className="message" role="alert">{error}</p>
      : <OfferResults offers={data?.offers ?? []} loading={loading} publicView />}
  </main>;
}

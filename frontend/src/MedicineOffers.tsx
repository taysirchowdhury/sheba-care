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

export function OfferResults({ offers, loading = false }: { offers: PublicOffer[]; loading?: boolean }) {
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  const matching = offers.filter(offer =>
    `${offer.brand} ${offer.strength} ${offer.generic} ${offer.form} ${offer.packageLabel} ${offer.pharmacyName}`.toLowerCase().includes(term)
  );
  return <section className="inventory-panel" aria-labelledby="listed-heading">
    <div className="inventory-panel-title"><h2 id="listed-heading">Listed medicines</h2></div>
    <div className="inventory-toolbar">
      <input aria-label="Search medicine offers" type="search" placeholder="Search medicine, generic name or strength…"
        value={search} onChange={event => setSearch(event.target.value)} />
    </div>
    {loading && !offers.length ? <p className="panel-message" role="status">Loading offers…</p>
      : !matching.length ? <p className="panel-message">{search ? 'No medicine offers match your search.' : 'No pharmacy offers are available yet.'}</p>
      : <ul className="public-offer-grid">
        {matching.map(offer => <li key={offer._id} className="public-offer">
          <h3>{offer.brand} {offer.strength}</h3>
          <p>{offer.generic} · {offer.form} · {offer.packageLabel}</p>
          <p className="offer-price">{taka(offer.pricePoisha)}</p>
          <p className="offer-unit">per {offer.sellingUnit}</p>
          <div className="offer-availability">
            <span className={`stock-badge stock-${offer.available ? 'in' : 'out'}`}>
              {offer.available ? `${offer.available} available` : 'Out of stock'}
            </span>
            <span>{offer.pharmacyName}</span>
          </div>
        </li>)}
      </ul>}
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
    return () => { socket.disconnect(); };
  }, [refresh]);

  return <main id="main-content" className="offers-page">
    <div className="page-heading">
      <div><h1>Medicine offers</h1><p>Check prices and availability for pharmacy pickup.</p></div>
      {(live === false || error) && <button className="button secondary" onClick={refresh}>Refresh offers</button>}
    </div>
    {error ? <p className="message" role="alert">{error}</p>
      : <OfferResults offers={data?.offers ?? []} loading={loading} />}
  </main>;
}

import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { CareIcon } from './CareHome';
import { messageFor, request, useResource, type Account } from './client';

// F02: patient-facing medicine catalog search, product details and favorites.

export interface CatalogProduct {
  _id: string;
  brand: string;
  generic: string;
  strength: string;
  form: string;
  packageLabel: string;
  sellingUnit: string;
  active: boolean;
  prescriptionRequired?: boolean;
}
interface Filters { forms: string[]; strengths: string[]; packages: string[] }
interface Favorite extends CatalogProduct { savedAt: string }

/** Refreshes when the server reports a committed catalog or offer change (shared with F01's live stream). */
function useLiveRefresh(refresh: () => void) {
  useEffect(() => {
    const socket = io();
    socket.on('connect', refresh);
    socket.on('medicine-offers:changed', refresh);
    return () => { socket.disconnect(); };
  }, [refresh]);
}

function useDebounced<T>(value: T, delay = 300) {
  const [current, setCurrent] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setCurrent(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return current;
}

export const medicineTitle = (product: Pick<CatalogProduct, 'brand' | 'strength'>) => `${product.brand} ${product.strength}`;

/** F10: prescription-only medicines are handed over only after the pharmacy checks a valid prescription. */
export function RxBadge() {
  return <span className="stock-badge rx-badge"><abbr title="Prescription">Rx</abbr> · Prescription needed at pickup</span>;
}

function ProductCard({ product }: { product: CatalogProduct }) {
  return <li className="public-offer catalog-product-card">
    <span className="catalog-product-icon"><CareIcon kind="medicine" /></span><div className="catalog-product-body"><h3><a className="text-link" href={`/medicines/${product._id}`}>{medicineTitle(product)}</a></h3>
    <p>{product.generic}</p>
    {product.prescriptionRequired && <RxBadge />}
    <dl className="catalog-facts">
      <div><dt>Form</dt><dd>{product.form}</dd></div>
      <div><dt>Pack</dt><dd>{product.packageLabel}</dd></div>
      <div><dt>Sold per</dt><dd>{product.sellingUnit}</dd></div>
    </dl></div><a className="catalog-card-link" href={`/medicines/${product._id}`}>View details <span className="care-arrow" aria-hidden="true" /></a>
  </li>;
}

export function MedicineCatalog() {
  const [search, setSearch] = useState({ q: '', form: '', strength: '', package: '' });
  const [page, setPage] = useState(1);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const debounced = useDebounced(search);
  const query = new URLSearchParams(Object.entries({ ...debounced, page: String(page) }).filter(([, value]) => value)).toString();
  const { data, loading, error, refresh } = useResource<{ products: CatalogProduct[]; hasMore: boolean }>(`/catalog/products?${query}`);
  const filters = useResource<Filters>('/catalog/filters');
  useLiveRefresh(refresh);
  useLiveRefresh(filters.refresh);

  const update = (field: keyof typeof search) => (event: { target: { value: string } }) => {
    setSearch(previous => ({ ...previous, [field]: event.target.value }));
    setPage(1);
  };
  const filtered = Object.values(search).some(Boolean);
  const select = (field: 'form' | 'strength' | 'package', label: string, options: string[] = []) =>
    <label>{label}<select value={search[field]} onChange={update(field)}>
      <option value="">Any {label.toLowerCase()}</option>
      {options.map(option => <option key={option} value={option}>{option}</option>)}
    </select></label>;

  return <main id="main-content" className="offers-page catalog-page">
    <div className="offer-page-intro">
      <div><p className="eyebrow">Medicine directory</p><h1>Medicine catalog</h1><p>Find the exact medicine by brand, generic ingredient, form, strength and pack size.</p></div>
      <a className="button secondary" href="/medicine-offers">Check pharmacy prices and stock</a>
    </div>
    <section className="catalog-workspace" aria-labelledby="catalog-heading">
      <aside className="catalog-sidebar"><h2>Search &amp; filters</h2><p>Find the specific presentation you need.</p><div className="catalog-filters">
        <label className="catalog-search">Brand or generic name
          <input type="search" placeholder="e.g. Napa or Paracetamol" value={search.q} onChange={update('q')} maxLength={100} />
        </label>
        <button type="button" className="button secondary catalog-filter-toggle" aria-expanded={filtersExpanded} aria-controls="catalog-advanced-filters" onClick={() => setFiltersExpanded(value => !value)}>{filtersExpanded ? 'Hide filters' : 'More filters'} <span aria-hidden="true">{filtersExpanded ? '−' : '+'}</span></button>
        <div id="catalog-advanced-filters" className={`catalog-advanced-filters ${filtersExpanded ? 'expanded' : ''}`}>
        {select('form', 'Dosage form', filters.data?.forms)}
        {select('strength', 'Strength', filters.data?.strengths)}
        {select('package', 'Pack size', filters.data?.packages)}
        </div>
        {filtered && <button className="button secondary" onClick={() => { setSearch({ q: '', form: '', strength: '', package: '' }); setPage(1); }}>
          Clear filters
        </button>}
      </div></aside>
      <div className="catalog-results"><div className="offer-results-heading"><div><h2 id="catalog-heading">Catalog results</h2><p role="status">{data?.products.length ?? 0} on this page{data?.hasMore ? " · More results available" : ""}</p></div></div>
      {error ? <p className="panel-message" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></p>
        : loading && !data ? <p className="panel-message" role="status">Loading medicines…</p>
        : !data?.products.length ? <p className="panel-message">{filtered ? 'No medicines match your search.' : 'The catalog is empty.'}</p>
        : <ul className="public-offer-grid" aria-busy={loading}>
          {data.products.map(product => <ProductCard key={product._id} product={product} />)}
        </ul>}
      {(page > 1 || data?.hasMore) && <div className="pagination">
        <button className="button secondary small" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page}</span>
        <button className="button secondary small" disabled={!data?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </div></section>
  </main>;
}

function FavoriteButton({ productId }: { productId: string }) {
  const favorites = useResource<{ favorites: Favorite[] }>('/catalog/favorites');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const saved = favorites.data?.favorites.some(item => item._id === productId);

  async function toggle() {
    setBusy(true);
    setMessage('');
    try {
      await request(saved ? `/catalog/favorites/${productId}/remove` : '/catalog/favorites', { body: saved ? {} : { productId } });
      favorites.refresh();
    } catch (error) {
      setMessage(messageFor(error));
    } finally {
      setBusy(false);
    }
  }

  if (favorites.loading && !favorites.data) return <p role="status">Loading saved status…</p>;
  if (favorites.error) return <button className="button secondary" onClick={favorites.refresh}>Retry saved status</button>;
  return <div>
    <button className={`button ${saved ? 'secondary' : ''}`} onClick={toggle} disabled={busy} aria-pressed={saved}>
      {busy ? 'Saving…' : saved ? '★ Saved to favorites' : '☆ Save to favorites'}
    </button>
    {message && <p role="alert" className="form-message mt-2">{message}</p>}
  </div>;
}

export function MedicineDetails({ id, account }: { id: string; account: Account | null }) {
  const { data, loading, error, refresh } = useResource<{ product: CatalogProduct; related: CatalogProduct[] }>(
    `/catalog/products/${encodeURIComponent(id)}`,
  );
  useLiveRefresh(refresh);
  useEffect(() => {
    if (data) document.title = `${medicineTitle(data.product)} · Sheba-Care`;
  }, [data]);

  if (loading && !data) return <main id="main-content" className="content-narrow"><p role="status">Loading…</p></main>;
  if (error || !data) return <main id="main-content" className="content-narrow">
    <h1>Medicine not found</h1>
    <p role="alert">{error}</p>
    <a className="button mt-6" href="/medicines">Back to catalog</a>
  </main>;

  const { product, related } = data;
  return <main id="main-content" className="patient-home">
    <a className="text-link" href="/medicines">← Medicine catalog</a>
    <div className="page-heading mt-4">
      <div><p className="eyebrow">{product.generic}</p><h1>{medicineTitle(product)}</h1></div>
      {account?.role === 'patient' ? <FavoriteButton productId={product._id} />
        : !account && <a className="button secondary" href="/login">Sign in to save</a>}
    </div>
    <section className="home-link" aria-label="Product details">
      <dl className="catalog-details">
        <div><dt>Brand</dt><dd>{product.brand}</dd></div>
        <div><dt>Generic ingredient</dt><dd>{product.generic}</dd></div>
        <div><dt>Strength</dt><dd>{product.strength}</dd></div>
        <div><dt>Dosage form</dt><dd>{product.form}</dd></div>
        <div><dt>Pack size</dt><dd>{product.packageLabel}</dd></div>
        <div><dt>Sold per</dt><dd>{product.sellingUnit}</dd></div>
        {product.prescriptionRequired && <div><dt>Prescription</dt><dd>Required: bring a valid prescription when you collect it</dd></div>}
      </dl>
    </section>
    <p className="mt-4"><a className="text-link" href={`/medicine-offers?${new URLSearchParams(Object.fromEntries(["brand","generic","strength","form","packageLabel","sellingUnit"].map(key => [key, String(product[key as keyof CatalogProduct])])))}`}>Check pharmacy prices and stock →</a></p>
    {related.length > 0 && <section className="mt-8" aria-labelledby="related-heading">
      <h2 id="related-heading">Other products with a similar name or ingredient</h2>
      <p className="catalog-warning" role="note">
        These are <strong>different products</strong>. A different strength, form or pack size is not a safe substitute.
        Ask your doctor or pharmacist before changing medicine.
      </p>
      <ul className="public-offer-grid catalog-related">
        {related.map(item => <ProductCard key={item._id} product={item} />)}
      </ul>
    </section>}
  </main>;
}

export function FavoriteMedicines() {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('name');
  const debounced = useDebounced(query);
  const { data, loading, error, refresh } = useResource<{ favorites: Favorite[] }>(`/catalog/favorites?${new URLSearchParams({ q: debounced, sort })}`);
  const [message, setMessage] = useState('');
  useLiveRefresh(refresh);

  async function remove(id: string) {
    setMessage('');
    try {
      await request(`/catalog/favorites/${id}/remove`, { body: {} });
      refresh();
    } catch (failure) {
      setMessage(messageFor(failure));
    }
  }

  return <section className="mt-8" aria-labelledby="favorites-heading">
    <div className="page-heading">
      <h2 id="favorites-heading">Favorite medicines</h2>
      <a className="text-link" href="/medicines">Browse catalog</a>
    </div>
    <div className="catalog-favorite-controls"><label>Search saved medicines<input type="search" value={query} onChange={e => setQuery(e.target.value)} maxLength={100} /></label><label>Sort<select value={sort} onChange={e => setSort(e.target.value)}><option value="name">Medicine name</option><option value="recent">Recently saved</option></select></label></div>
    {message && <p role="alert" className="form-message">{message}</p>}
    {error ? <p className="message mt-3" role="alert">{error}</p>
      : loading && !data ? <p role="status">Loading favorites…</p>
      : !data?.favorites.length ? <p className="message mt-3">You haven’t saved any medicines yet.</p>
      : <ul className="offers mt-3">
        {data.favorites.map(item => <li key={item._id} className="listing-card favorite-row">
          <div>
            <h3>{item.active ? <a className="text-link" href={`/medicines/${item._id}`}>{medicineTitle(item)}</a> : medicineTitle(item)}</h3>
            <p>{item.generic} · {item.form} · {item.packageLabel}</p>
            {!item.active && <span className="stock-badge stock-out">No longer in catalog</span>}
          </div>
          <button className="button secondary small" onClick={() => remove(item._id)}>Remove</button>
        </li>)}
      </ul>}
  </section>;
}

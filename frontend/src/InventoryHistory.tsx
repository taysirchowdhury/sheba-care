import { useState } from 'react';
import { useResource } from './client';
import { actionLabel, formattedDate, inventoryPrice, productName, type Action, type Balance, type Product } from './inventory-view';

interface Movement {
  _id: string;
  productId: string;
  product?: Pick<Product, 'brand' | 'strength' | 'form' | 'sellingUnit'>;
  action: { type: Action; reason?: string; listed?: boolean };
  operator: string;
  occurredAt: string;
  before: Balance | null;
  after: Balance;
}

function movementLabel(row: Movement) {
  if (row.action.type === 'listing') return row.action.listed ? 'Offer published' : 'Offer unlisted';
  if ((row.action.type === 'add' || row.action.type === 'publish') && row.before?.removed) return 'Medicine added again';
  return actionLabel[row.action.type];
}

export function InventoryHistory({ products }: { products: Product[] }) {
  const [filters, setFilters] = useState({ product: '', action: '', from: '', to: '', order: 'newest' });
  const [page, setPage] = useState(1);
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
  query.set('page', String(page));
  const { data, loading, error, refresh } = useResource<{ movements: Movement[]; hasMore: boolean }>(
    `/pharmacy-inventory/history?${query}`,
  );

  function setFilter(name: keyof typeof filters, value: string) {
    setPage(1);
    setFilters(current => ({ ...current, [name]: value }));
  }

  return <section className="inventory-panel" aria-labelledby="ledger-heading">
    <div className="inventory-panel-title"><h2 id="ledger-heading">Stock &amp; price activity</h2></div>
    <div className="inventory-toolbar history-filters">
      <label>Medicine<select value={filters.product} onChange={event => setFilter('product', event.target.value)}>
        <option value="">All medicines</option>
        {products.map(product => <option key={product._id} value={product._id}>{productName(product)}</option>)}
      </select></label>
      <div className="form-field"><label htmlFor="history-action">Action</label><select id="history-action" value={filters.action} onChange={event => setFilter('action', event.target.value)}>
        <option value="">All actions</option>
        {Object.entries(actionLabel).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
      </select></div>
      <label>From<input type="date" max={filters.to || undefined} value={filters.from} onChange={event => setFilter('from', event.target.value)} /></label>
      <label>To<input type="date" min={filters.from || undefined} value={filters.to} onChange={event => setFilter('to', event.target.value)} /></label>
      <label>Order<select value={filters.order} onChange={event => setFilter('order', event.target.value)}>
        <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
      </select></label>
    </div>
    {error && <p className="panel-message" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></p>}
    {loading && <p className="panel-message" role="status">Loading activity…</p>}
    {!loading && !error && !data?.movements.length && <p className="panel-message">No movements match these filters.</p>}
    {!loading && !error && <ul className="movement-list">
      {data?.movements.map(row => <li key={row._id}>
        <div>
          <h3>{row.product ? productName(row.product) : row.productId} · {movementLabel(row)}</h3>
          <p>{row.before && row.before.pricePoisha !== row.after.pricePoisha &&
            (row.action.type === 'price' || row.action.type === 'listing')
            ? `${inventoryPrice(row.before.pricePoisha)} → ${inventoryPrice(row.after.pricePoisha)} per ${row.product?.sellingUnit ?? 'unit'}`
            : `On hand: ${row.before ? `${row.before.onHand} → ` : ''}${row.after.onHand} units · Reserved: ${row.after.reserved}`}</p>
          <p>{row.operator}{row.action.reason && ` · ${row.action.reason}`}</p>
        </div>
        <time dateTime={row.occurredAt}>{formattedDate.format(new Date(row.occurredAt))}</time>
      </li>)}
    </ul>}
    {!loading && !error && (page > 1 || data?.hasMore) && <div className="pagination">
      <button className="button secondary" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button>
      <span>Page {page}</span>
      <button className="button secondary" disabled={!data?.hasMore} onClick={() => setPage(value => value + 1)}>Next</button>
    </div>}
  </section>;
}

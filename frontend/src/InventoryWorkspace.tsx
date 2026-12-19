import { ThemeSwitch } from './ThemeSwitch';
import { useState } from 'react';
import { useResource, useStockRefresh, portalHome, type Account } from './client';
import { InventoryDrawer } from './InventoryDrawer';
import { PickupSettingsPanel } from './PickupSettings';
import { BatchWorkspace } from './BatchWorkspace';
import { PharmacyOrders } from './PharmacyOrders';
import { InventoryHistory } from './InventoryHistory';
import { OfferResults } from './MedicineOffers';
import { SignOut } from './PatientAccount';
import {
  available, formattedDate, inventoryPrice, productName, stateLabel, stockState,
  type Offer, type PharmacyInventory, type Product, type StockState,
} from './inventory-view';

const inventoryPath = portalHome.pharmacy;
const historyPath = `${inventoryPath}/history`;
const offersPath = `${inventoryPath}/offers`;
const count = new Intl.NumberFormat('en-BD');

function StockMetrics({ offers }: { offers: Offer[] }) {
  const metrics = [
    ['Total medicines', offers.length, 'Across all inventory listings'],
    ['Available units', offers.reduce((total, offer) => total + available(offer), 0), 'Excludes reserved and ineligible tracked stock'],
    ['Low stock', offers.filter(offer => stockState(offer) === 'low').length, 'At or below reorder level'],
    ['Out of stock', offers.filter(offer => stockState(offer) === 'out').length, 'Listed, with no units available'],
  ] as const;

  return <dl className="inventory-metrics">
    {metrics.map(([title, value, detail]) => <div key={title}>
      <dt>{title}</dt><dd>{count.format(value)}</dd><p>{detail}</p>
    </div>)}
  </dl>;
}

type Row = { offer: Offer; product: Product };
type Sort = 'name' | 'stock' | 'price';
const sorters: Record<Sort, (a: Row, b: Row) => number> = {
  name: (a, b) => productName(a.product).localeCompare(productName(b.product)),
  stock: (a, b) => available(a.offer) - available(b.offer),
  price: (a, b) => (a.offer.pricePoisha ?? Number.MAX_SAFE_INTEGER) - (b.offer.pricePoisha ?? Number.MAX_SAFE_INTEGER),
};
const tabs: [StockState | 'all', string][] = [
  ['all', 'All medicines'], ['low', 'Low stock'], ['out', 'Out of stock'], ['unlisted', 'Not listed'],
];

function exportInventory(rows: Row[]) {
  const cell = (text: string | number) => {
    const value = String(text);
    const safe = /^[\s]*[=+\-@]|^[\r\n\t]/.test(value) ? `'${value}` : value;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const content = [
    ['Medicine', 'Formulation', 'Package', 'Selling unit', 'Price (BDT)', 'On hand', 'Reserved', 'Available', 'Status', 'Updated'],
    ...rows.map(({ offer, product }) => [
      productName(product), product.form, product.packageLabel, product.sellingUnit,
      offer.pricePoisha === null ? '' : (offer.pricePoisha / 100).toFixed(2),
      offer.onHand, offer.reserved, available(offer), stateLabel[stockState(offer)], offer.updatedAt,
    ]),
  ].map(row => row.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'sheba-care-inventory.csv';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function StockTable({ data, manage }: { data: PharmacyInventory; manage: (row: Row) => void }) {
  const [search, setSearch] = useState('');
  const [form, setForm] = useState('');
  const [status, setStatus] = useState<StockState | 'all'>('all');
  const [sort, setSort] = useState<Sort>('name');
  const productById = new Map(data.products.map(product => [product._id, product]));
  const rows = data.offers.flatMap(offer => {
    const product = productById.get(offer.productId);
    return product ? [{ offer, product }] : [];
  });
  const forms = [...new Set(rows.map(row => row.product.form))].sort();
  const term = search.trim().toLowerCase();
  const shown = rows.filter(({ offer, product }) =>
    (status === 'all' || status === stockState(offer)) && (!form || form === product.form) &&
    `${productName(product)} ${product.generic} ${product.packageLabel}`.toLowerCase().includes(term)
  ).sort(sorters[sort]);

  return <section className="inventory-panel" aria-labelledby="inventory-heading">
    <div className="inventory-panel-title">
      <h2 id="inventory-heading">Medicine inventory <span className="row-count">{rows.length}</span></h2>
      <button className="text-link" disabled={!shown.length} onClick={() => exportInventory(shown)}>Export CSV</button>
    </div>
    <div className="inventory-tabs" role="group" aria-label="Stock status">
      {tabs.map(([value, label]) => <button key={value} type="button" aria-pressed={status === value}
        onClick={() => setStatus(value)}>{label}{value !== 'all' && ` ${rows.filter(row => stockState(row.offer) === value).length}`}</button>)}
    </div>
    <div className="inventory-toolbar">
      <input aria-label="Search inventory" type="search" placeholder="Search medicine, generic name or strength…"
        value={search} onChange={event => setSearch(event.target.value)} />
      <select aria-label="Formulation" value={form} onChange={event => setForm(event.target.value)}>
        <option value="">All formulations</option>{forms.map(value => <option key={value}>{value}</option>)}
      </select>
      <select aria-label="Sort inventory" value={sort} onChange={event => setSort(event.target.value as Sort)}>
        <option value="name">Name: A–Z</option><option value="stock">Available: low to high</option><option value="price">Price: low to high</option>
      </select>
    </div>
    {shown.length ? <div className="inventory-scroll" role="region" tabIndex={0} aria-label="Medicine inventory table">
      <table className="stock-table">
        <thead><tr>{['Medicine', 'Unit price', 'On hand', 'Reserved', 'Available', 'Status', 'Updated', 'Actions'].map(label =>
          <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{shown.map(row => {
          const { offer, product } = row;
          const stock = stockState(offer);
          return <tr key={offer.productId}>
            <th scope="row"><strong>{productName(product)}</strong><small>{product.generic} · {product.form} · {product.packageLabel}</small><small>{offer.batchManaged ? 'Batch tracked' : 'Legacy / untracked'}</small></th>
            <td>{inventoryPrice(offer.pricePoisha)}{offer.pricePoisha !== null && <small>per {product.sellingUnit}</small>}</td>
            <td>{count.format(offer.onHand)}</td><td>{count.format(offer.reserved)}</td>
            <td><strong className="available-count">{count.format(available(offer))}</strong></td>
            <td><span className={`stock-badge stock-${stock}`}>{stateLabel[stock]}</span></td>
            <td>{formattedDate.format(new Date(offer.updatedAt))}</td>
            <td><button className="button secondary small" aria-label={`Manage ${productName(product)}`} onClick={() => manage(row)}>Manage</button></td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <p className="panel-message">{rows.length ? 'No medicines match these filters.' : 'Add a medicine to start tracking stock.'}</p>}
    <div className="inventory-panel-foot"><span>Showing {shown.length} of {rows.length} medicines</span><span>Quantities in selling units</span></div>
  </section>;
}

export function InventoryWorkspace({ account, view }: { account: Account; view: 'inventory' | 'history' | 'offers' | 'pickup' | 'batches' | 'orders' }) {
  const history = view === 'history';
  const { data, error, loading, refresh } = useResource<PharmacyInventory>('/pharmacy-inventory');
  useStockRefresh(refresh);
  const [drawer, setDrawer] = useState<'add' | Row | null>(null);
  const [notice, setNotice] = useState('');
  const title = view === 'orders' ? 'Pickup orders' : view === 'batches' ? 'Batches & expiry' : view === 'pickup' ? 'Pickup settings' : history ? 'Movement history' : view === 'offers' ? 'Medicine offers' : 'Inventory';
  const identity = account.provider;
  const existingOffers = new Map(data?.offers.map(offer => [offer.productId, offer]));
  const choices = data?.products.flatMap(product => {
    const offer = existingOffers.get(product._id);
    return product.active && (!offer || offer.removed)
      ? [{ ...product, expectedRevision: offer?.revision ?? 0, removed: offer?.removed }] : [];
  }) ?? [];
  const activeOffers = data?.offers.filter(offer => !offer.removed) ?? [];
  const products = new Map(data?.products.map(product => [product._id, product]));
  const offered = activeOffers.flatMap(offer => {
    const product = products.get(offer.productId);
    return offer.listed && offer.pricePoisha !== null && product?.active ? [{
      ...product, pricePoisha: offer.pricePoisha, available: available(offer), pharmacyName: identity?.organization ?? '',
    }] : [];
  });
  const initials = identity?.organization.split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();

  return <div className="workspace">
    <aside className="workspace-sidebar">
      <a className="brand" href={inventoryPath}><img src="/sheba-mark.svg" alt="" width="40" height="40" />Sheba-Care</a>
      <p className="workspace-caption">Pharmacy workspace</p>
      <div className="workspace-identity">
        <span aria-hidden="true">{initials}</span>
        <div><strong>{identity?.organization}</strong><small>{identity?.location}</small></div>
      </div>
      <nav aria-label="Pharmacy navigation">
        <a href={inventoryPath} aria-current={view === 'inventory' ? 'page' : undefined}>Inventory</a>
        <a href="/home/pharmacy/batches" aria-current={view === 'batches' ? 'page' : undefined}>Batches &amp; expiry</a>
        <a href={historyPath} aria-current={history ? 'page' : undefined}>Movement history</a>
        <a href={offersPath} aria-current={view === 'offers' ? 'page' : undefined}>Medicine offers</a>
        <a href="/home/pharmacy/orders" aria-current={view === 'orders' ? 'page' : undefined}>Pickup orders</a>
        <a href="/home/pharmacy/pickup" aria-current={view === 'pickup' ? 'page' : undefined}>Pickup settings</a>
      </nav>
      <div className="workspace-user"><p>{account.name}</p><SignOut /></div>
    </aside>
    <div className="workspace-content">
      <div className="workspace-bar"><span>Pharmacy</span><span aria-hidden="true">/</span><strong>{title}</strong><ThemeSwitch /></div>
      <main id="main-content" className="inventory-main">
        <div className="page-heading">
          <div><p className="eyebrow">{view === 'orders' ? 'Pharmacy pickup' : 'Stock & availability'}</p><h1>{title}</h1>
            <p>{view === 'orders' ? 'Confirm, prepare and hand over orders. Updates appear live.' : view === 'batches' ? 'Reconcile stock, manage expiry and inspect batch movements.' : view === 'pickup' ? 'Manage pickup hours, pickup windows and closures.' : history ? 'Stock movements and price changes.' : view === 'offers'
              ? identity?.organization : 'Medicine listings, stock and pricing.'}</p></div>
          {view === 'inventory' && data && !error && <button className="button"
            onClick={() => { setNotice(''); setDrawer('add'); }}>＋ Add medicine</button>}
        </div>
        {notice && <p className="inventory-notice" role="status">{notice}</p>}
        {error && <p className="message" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></p>}
        {loading && !data && <p role="status">Loading inventory…</p>}
        {view === 'orders' ? <PharmacyOrders /> : view === 'pickup' ? <PickupSettingsPanel /> : !error && data && <>
          {view !== 'batches' && <StockMetrics offers={activeOffers} />}
          {view === 'batches' ? <BatchWorkspace data={{ ...data, offers: activeOffers }} refreshInventory={refresh} /> : history ? <InventoryHistory products={data.products} /> : view === 'offers' ? <OfferResults offers={offered} />
            : <StockTable data={{ products: data.products, offers: activeOffers }}
              manage={row => { setNotice(''); setDrawer(row); }} />}
        </>}
        {drawer && <InventoryDrawer offer={drawer === 'add' ? undefined : drawer.offer}
          product={drawer === 'add' ? undefined : drawer.product} choices={choices}
          close={() => { setDrawer(null); refresh(); }} saved={message => { setDrawer(null); refresh(); setNotice(message); }} />}
      </main>
    </div>
  </div>;
}

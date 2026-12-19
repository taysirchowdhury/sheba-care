import { useState, type FormEvent } from 'react';
import { messageFor, request, useResource, type Account } from './client';
import { ThemeSwitch } from './ThemeSwitch';
import { SignOut } from './PatientAccount';
import { medicineTitle, RxBadge, type CatalogProduct } from './MedicineCatalog';
import { formattedDate } from './inventory-view';

// F02: administrator management of the shared medicine catalog.

type Status = 'active' | 'archived' | 'submitted';
interface AdminProduct extends CatalogProduct { revision: number; ownerPharmacyId?: string; pharmacyName?: string }
type Medicine = Pick<CatalogProduct, 'brand' | 'generic' | 'strength' | 'form' | 'packageLabel' | 'sellingUnit'>;
interface Change {
  _id: string;
  action: 'create' | 'correct' | 'archive' | 'restore' | 'promote';
  reason?: string;
  actor: string;
  at: string;
  before: (Medicine & { prescriptionRequired?: boolean }) | null;
  after: Medicine & { prescriptionRequired?: boolean };
}

const medicineFields: [keyof Medicine, string, string][] = [
  ['brand', 'Brand name', 'Napa'],
  ['generic', 'Generic ingredient', 'Paracetamol'],
  ['strength', 'Strength', '500 mg'],
  ['form', 'Dosage form', 'Tablet'],
  ['packageLabel', 'Pack size', '10 tablets per strip'],
  ['sellingUnit', 'Selling unit', 'tablet'],
];
const actionLabel: Record<Change['action'], string> = {
  create: 'Added to catalog', correct: 'Details corrected', archive: 'Archived', restore: 'Restored', promote: 'Added from pharmacy entry',
};

export function AdminTabs({ current }: { current: 'applications' | 'catalog' }) {
  return <nav className="inventory-tabs admin-tabs" aria-label="Administration sections">
    <a href="/home/admin" aria-current={current === 'applications' ? 'page' : undefined}>Provider applications</a>
    <a href="/home/admin/catalog" aria-current={current === 'catalog' ? 'page' : undefined}>Medicine catalog</a>
  </nav>;
}

function useSubmit(action: (body: Record<string, FormDataEntryValue>) => Promise<unknown>, done: () => void) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await action(Object.fromEntries(new FormData(event.currentTarget)));
      done();
    } catch (error) {
      setMessage(messageFor(error));
      setBusy(false);
    }
  }
  return { busy, message, submit };
}

function ProductForm({ product, close, saved }: { product?: AdminProduct; close: () => void; saved: () => void }) {
  const { busy, message, submit } = useSubmit(async body => {
    const { reason, ...rest } = body;
    const medicine = Object.fromEntries(medicineFields.map(([field]) => [field, String(rest[field] ?? '')]));
    const prescriptionRequired = rest.prescriptionRequired === 'on';
    if (product) await request(`/catalog-admin/products/${product._id}`, { body: { revision: product.revision, medicine, reason, prescriptionRequired } });
    else await request('/catalog-admin/products', { body: { medicine, prescriptionRequired } });
  }, () => { saved(); close(); });

  return <form className="drawer-form catalog-form" onSubmit={submit} aria-busy={busy}>
    <h3>{product ? `Correct ${medicineTitle(product)}` : 'Add a catalog medicine'}</h3>
    <div className="medicine-fields">
      {medicineFields.map(([field, label, example]) => <label key={field}>{label}
        <input name={field} required maxLength={100} defaultValue={product?.[field]} placeholder={example} />
      </label>)}
    </div>
    <label className="check-row">
      <input type="checkbox" name="prescriptionRequired" defaultChecked={product?.prescriptionRequired === true} />
      <span>Prescription-only medicine<small>Pharmacies must check a valid prescription before handing it over.</small></span>
    </label>
    {product && <label>Reason for correction<input name="reason" required minLength={3} maxLength={240} /></label>}
    {message && <p role="alert" className="form-message">{message}</p>}
    <div className="flex flex-wrap gap-2">
      <button className="button" disabled={busy}>{busy ? 'Saving…' : product ? 'Save correction' : 'Add medicine'}</button>
      <button className="button secondary" type="button" onClick={close} disabled={busy}>Cancel</button>
    </div>
  </form>;
}

function ReasonForm({ product, kind, close, saved }: {
  product: AdminProduct; kind: 'archive' | 'restore' | 'promote'; close: () => void; saved: () => void;
}) {
  const { busy, message, submit } = useSubmit(async ({ reason }) => {
    const path = kind === 'promote' ? 'promote' : 'status';
    await request(`/catalog-admin/products/${product._id}/${path}`, {
      body: { revision: product.revision, reason, ...(kind !== 'promote' && { active: kind === 'restore' }) },
    });
  }, () => { saved(); close(); });
  const label = { archive: 'Archive medicine', restore: 'Restore medicine', promote: 'Add to shared catalog' }[kind];

  return <form className="review-form mt-3" onSubmit={submit} aria-busy={busy}>
    {kind === 'archive' && <p>Archived medicines disappear from search and public offers. Pharmacy stock records are kept.</p>}
    {kind === 'promote' && <p>The medicine keeps its ID, so this pharmacy’s stock and offers carry over. Other pharmacies can then stock it.</p>}
    <label>Reason<input name="reason" required minLength={3} maxLength={240} /></label>
    {message && <p role="alert" className="form-message">{message}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={`button ${kind === 'archive' ? 'danger' : ''}`} disabled={busy}>{busy ? 'Saving…' : label}</button>
      <button className="button secondary" type="button" onClick={close} disabled={busy}>Cancel</button>
    </div>
  </form>;
}

function History({ product }: { product: AdminProduct }) {
  const { data, loading, error } = useResource<{ changes: Change[] }>(`/catalog-admin/products/${product._id}/history`);
  if (loading && !data) return <p role="status">Loading history…</p>;
  if (error) return <p role="alert">{error}</p>;
  if (!data?.changes.length) return <p className="mt-3">No catalog changes recorded. This medicine was added before catalog management.</p>;
  return <ul className="movement-list catalog-history">
    {data.changes.map(change => {
      const edited = change.before && medicineFields.filter(([field]) => change.before?.[field] !== change.after[field]);
      return <li key={change._id}>
        <div>
          <h3>{actionLabel[change.action]}</h3>
          <p>{change.actor}{change.reason && ` · ${change.reason}`}</p>
          {edited && edited.length > 0 && <p>{edited.map(([field, label]) =>
            `${label}: ${change.before?.[field]} → ${change.after[field]}`).join('; ')}</p>}
          {change.before && Boolean(change.before.prescriptionRequired) !== Boolean(change.after.prescriptionRequired) &&
            <p>Prescription-only: {change.after.prescriptionRequired ? 'no → yes' : 'yes → no'}</p>}
        </div>
        <time dateTime={change.at}>{formattedDate.format(new Date(change.at))}</time>
      </li>;
    })}
  </ul>;
}

type Panel = { id: string; kind: 'edit' | 'archive' | 'restore' | 'promote' | 'history' } | null;

export function CatalogAdmin({ account }: { account: Account }) {
  const [status, setStatus] = useState<Status>('active');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const query = new URLSearchParams({ status, page: String(page), ...(search.trim() && { q: search.trim() }) });
  const { data, loading, error, refresh } = useResource<{ products: AdminProduct[]; hasMore: boolean }>(`/catalog-admin/products?${query}`);
  const toggle = (id: string, kind: NonNullable<Panel>['kind']) =>
    setPanel(current => current?.id === id && current.kind === kind ? null : { id, kind });

  return <div className="workspace admin-workspace">
    <aside className="workspace-sidebar admin-sidebar">
      <a className="brand" href="/home/admin"><img src="/sheba-mark.svg" alt="" width="40" height="40" />Sheba-Care</a>
      <p className="workspace-caption">Administration</p>
      <div className="workspace-identity"><span aria-hidden="true">A</span><div><strong>{account.name}</strong><small>Administrator</small></div></div>
      <nav aria-label="Administration navigation"><a href="/home/admin">Provider applications</a><a href="/home/admin/catalog" aria-current="page">Medicine catalog</a></nav>
      <div className="workspace-user"><p>{account.email}</p><SignOut /></div>
    </aside>
    <div className="workspace-content">
      <div className="workspace-bar"><span>Administration</span><span aria-hidden="true">/</span><strong>Medicine catalog</strong><ThemeSwitch /></div>
      <main id="main-content" className="inventory-main admin-main catalog-admin-page">
        <div className="page-heading"><div><h1>Medicine catalog</h1><p>Manage accurate product details and review new catalog submissions.</p></div></div>
    <div className="inventory-toolbar catalog-admin-toolbar">
      <label className="inline-label">Show<select value={status} onChange={event => { setStatus(event.target.value as Status); setPage(1); setPanel(null); }}>
        <option value="active">Active catalog</option>
        <option value="archived">Archived</option>
        <option value="submitted">Pharmacy entries to review</option>
      </select></label>
      <input type="search" aria-label="Search catalog" placeholder="Search brand or generic…" value={search}
        onChange={event => { setSearch(event.target.value); setPage(1); }} maxLength={100} />
      {status === 'active' && !adding && <button className="button" onClick={() => setAdding(true)}>Add medicine</button>}
    </div>
    {adding && <div className="listing-card mb-4"><ProductForm close={() => setAdding(false)} saved={refresh} /></div>}
    {status === 'submitted' && <p className="mb-4">Pharmacies create these entries when a medicine is missing from the shared catalog.
      Check the details, then add them to the shared catalog so patients can find them and other pharmacies can stock them.</p>}

    {error && <div className="message" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></div>}
    {loading && !data && <p role="status">Loading catalog…</p>}
    {data && !data.products.length && <p className="message">No medicines match.</p>}
    <ul className="offers">
      {data?.products.map(product => {
        const open = panel?.id === product._id ? panel.kind : null;
        return <li className="listing-card" key={product._id}>
          <div className="page-heading">
            <div>
              <h2>{medicineTitle(product)}</h2>
              <p>{product.generic} · {product.form} · {product.packageLabel} · sold per {product.sellingUnit}</p>
              {product.pharmacyName && <p>Added by {product.pharmacyName}</p>}
              {product.prescriptionRequired && <RxBadge />}
            </div>
            <div className="flex flex-wrap gap-2">
              {status === 'submitted'
                ? <button className="button small" onClick={() => toggle(product._id, 'promote')}>Add to catalog</button>
                : <>
                  {status === 'active' && <button className="button secondary small" onClick={() => toggle(product._id, 'edit')}>Correct</button>}
                  <button className="button secondary small" onClick={() => toggle(product._id, status === 'active' ? 'archive' : 'restore')}>
                    {status === 'active' ? 'Archive' : 'Restore'}
                  </button>
                </>}
              <button className="button secondary small" onClick={() => toggle(product._id, 'history')}>History</button>
            </div>
          </div>
          {open === 'edit' && <ProductForm product={product} close={() => setPanel(null)} saved={refresh} />}
          {(open === 'archive' || open === 'restore' || open === 'promote') &&
            <ReasonForm product={product} kind={open} close={() => setPanel(null)} saved={refresh} />}
          {open === 'history' && <History product={product} />}
        </li>;
      })}
    </ul>
    {(page > 1 || data?.hasMore) && <div className="pagination">
      <button className="button secondary small" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
      <span>Page {page}</span>
      <button className="button secondary small" disabled={!data?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
      </main>
    </div>
  </div>;
}

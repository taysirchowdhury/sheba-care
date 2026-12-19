import { useRef, useState, type FormEvent } from 'react';
import { messageFor, request, RequestError, useResource, useStockRefresh } from './client';
import { available, productName, type Balance, type PharmacyInventory, type Product } from './inventory-view';
import { InventoryHistory } from './InventoryHistory';

interface Batch {
  _id: string; batchNumber: string; expiryDate: string; quantity: number; reserved: number;
  quarantined: boolean; revision: number; status: 'eligible' | 'near-expiry' | 'expired' | 'quarantined';
}
interface BatchView {
  offer: Balance; today: string; batches: Batch[];
  totals: { valid: boolean; physical: number; held: number; unassigned: number; unassignedReserved: number; available: number; blockedReserved: number; expired: number; quarantined: number };
  ledger: { onHand: number; reserved: number; revision: number } | null;
  pending: { legacy: number; tracked: number };
}
type Operation = 'batch-enable' | 'batch-register' | 'batch-receive' | 'batch-correct' | 'batch-quarantine' | 'batch-release' | 'batch-remainder';
interface Draft { operation: Operation; revision: number; batch?: Batch }
const labels: Record<Operation, string> = {
  'batch-enable': 'Enable batch tracking', 'batch-register': 'Register batch', 'batch-receive': 'Receive into batch', 'batch-correct': 'Correct batch',
  'batch-quarantine': 'Quarantine batch', 'batch-release': 'Release batch', 'batch-remainder': 'Correct unassigned stock',
};
const statuses = { eligible: 'Eligible', 'near-expiry': 'Near expiry', expired: 'Expired', quarantined: 'Quarantined' };
const number = new Intl.NumberFormat('en-BD');

export function BatchWorkspace({ data, refreshInventory }: { data: PharmacyInventory; refreshInventory: () => void }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(() => new URLSearchParams(location.search).get('product') ?? '');
  const productMap = new Map(data.products.map(p => [p._id, p]));
  const rows = data.offers.flatMap(offer => {
    const product = productMap.get(offer.productId);
    return product ? [{ offer, product }] : [];
  }).sort((a, b) => productName(a.product).localeCompare(productName(b.product)));
  const matches = rows.filter(({ offer, product }) => {
    const summary = offer.batchSummary;
    return (filter === 'all' || (filter === 'untracked' && !offer.batchManaged) ||
      (filter === 'unassigned' && !!offer.batchManaged && (summary?.unassigned ?? 0) > 0) ||
      (filter === 'near' && (summary?.near ?? 0) > 0) || (filter === 'expired' && (summary?.expired ?? 0) > 0) ||
      (filter === 'quarantined' && (summary?.quarantined ?? 0) > 0) || (filter === 'blocked' && (summary?.blocked ?? 0) > 0)) &&
      `${productName(product)} ${product.generic} ${product.packageLabel}`.toLowerCase().includes(search.trim().toLowerCase());
  });
  const active = rows.find(row => row.product._id === selected);
  const shownPage = Math.min(page, Math.max(1, Math.ceil(matches.length / 12)));
  return <div className="batch-workspace">
    <section className="inventory-panel batch-selector" aria-label="Medicines to manage">
      <div className="inventory-panel-title"><h2>Medicines <span className="row-count">{rows.length}</span></h2></div>
      <div className="batch-filters">
        <label>Search medicine<input type="search" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} placeholder="Medicine or generic name" /></label>
        <label>Stock condition<select value={filter} onChange={e => { setFilter(e.target.value); setPage(1); }}>
          <option value="all">All medicines</option><option value="untracked">Not batch tracked</option><option value="unassigned">Unassigned stock / holds</option>
          <option value="near">Near expiry (30 days)</option><option value="expired">Expired stock</option><option value="quarantined">Quarantined stock</option><option value="blocked">Blocked reservations</option>
        </select></label>
      </div>
      <div className="batch-medicine-list">
        {matches.slice((shownPage - 1) * 12, shownPage * 12).map(({ offer, product }) => <button key={product._id} className={selected === product._id ? 'selected' : ''} aria-pressed={selected === product._id} onClick={() => setSelected(product._id)}>
          <span><strong>{productName(product)}</strong><small>{product.form} · {product.packageLabel}</small><small>{offer.batchManaged ? 'Tracked' : 'Untracked legacy stock'}{(offer.batchSummary?.expired ?? 0) > 0 ? ' · Expired stock' : ''}{(offer.batchSummary?.near ?? 0) > 0 ? ' · Near expiry' : ''}</small></span>
          <span className="batch-list-count">{number.format(available(offer))}<small>available</small></span>
        </button>)}
        {!matches.length && <p className="panel-message">No medicines match. Add medicines from Inventory first.</p>}
      </div>
      {matches.length > 12 && <div className="pagination"><button className="button secondary small" disabled={shownPage === 1} onClick={() => setPage(shownPage - 1)}>Previous</button><span>{shownPage} / {Math.ceil(matches.length / 12)}</span><button className="button secondary small" disabled={shownPage * 12 >= matches.length} onClick={() => setPage(shownPage + 1)}>Next</button></div>}
    </section>
    {active ? <BatchDetail key={active.product._id} product={active.product} refreshInventory={refreshInventory} /> : <section className="inventory-panel batch-empty"><h2>Select a medicine</h2><p>Review its physical stock, reconcile existing units, and manage its batch records.</p></section>}
  </div>;
}

function BatchDetail({ product, refreshInventory }: { product: Product; refreshInventory: () => void }) {
  const { data, error, refresh } = useResource<BatchView>(`/pharmacy-inventory/batches?product=${encodeURIComponent(product._id)}`);
  useStockRefresh(refresh);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('all');
  const [historyBatch, setHistoryBatch] = useState('');
  const [historyVersion, setHistoryVersion] = useState(0);
  const open = (operation: Operation, batch?: Batch) => { if (data) { setNotice(''); setDraft({ operation, batch, revision: data.offer.revision }); } };

  if (!data || error) return <section className="inventory-panel batch-empty">{error ? <p role="alert">{error} <button className="text-link" onClick={refresh}>Retry</button></p> : <p role="status">Loading batch inventory…</p>}</section>;
  const { offer, totals, today, ledger, pending } = data;
  const mismatch = !totals.valid || Boolean(ledger && (ledger.onHand !== offer.onHand || ledger.reserved !== offer.reserved || ledger.revision !== offer.revision));
  const shown = data.batches.filter(b => filter === 'all' || filter === b.status || (filter === 'quarantined-all' && b.quarantined));
  return <div className="batch-detail">
    <section className="inventory-panel batch-reconciliation">
      <div className="inventory-panel-title"><div><h2>{productName(product)}</h2><p>{product.generic} · {product.packageLabel} · per {product.sellingUnit}</p></div><span className={`stock-badge ${offer.batchManaged ? 'stock-in' : 'stock-low'}`}>{offer.batchManaged ? 'Batch tracked' : 'Untracked'}</span></div>
      <div className="batch-metrics">
        {([['Physical stock', offer.onHand], ['Reserved', offer.reserved], ['Sellable now', totals.available], ['Unassigned', totals.unassigned], ['Expired', totals.expired], ['Quarantined', totals.quarantined]] as const).map(([label, value]) => <div key={label}><span>{label}</span><strong>{number.format(value)}</strong></div>)}
      </div>
      <details open={!offer.batchManaged || totals.unassigned > 0 || mismatch}>
        <summary>Reconciliation preview</summary>
        <dl className="batch-reconcile-lines">
          <div><dt>Assigned to batches</dt><dd>{totals.physical}</dd></div>
          <div><dt>Unassigned, free stock</dt><dd>{totals.unassigned - totals.unassignedReserved}</dd></div>
          <div><dt>Unassigned legacy holds</dt><dd>{totals.unassignedReserved}</dd></div>
          <div><dt>Pending order holds (legacy / tracked)</dt><dd>{pending.legacy} / {pending.tracked}</dd></div>
          <div><dt>Latest ledger</dt><dd>{ledger ? `${ledger.onHand} physical / ${ledger.reserved} reserved` : 'No movement found'}</dd></div>
        </dl>
        <p className="batch-explanation">{offer.batchManaged ? 'Assign existing free units without increasing physical stock. Legacy holds remain protected and cannot be assigned without order-level reconciliation.' : 'Existing stock is not expiry-verified. Enabling tracking excludes all unassigned stock from new sales and reservations until actual batch labels are recorded. Physical totals and old holds do not change.'}</p>
      </details>
      {mismatch && <p className="batch-warning" role="alert">Ledger or batch totals disagree. Stop stock changes and investigate the discrepancy.</p>}
      {(pending.legacy !== totals.unassignedReserved || pending.tracked !== totals.held) && <p className="batch-warning">Recorded holds do not match pending order totals. Do not infer batch provenance; review outstanding reservations.</p>}
      {totals.blockedReserved > 0 && <p className="batch-warning" role="alert">{totals.blockedReserved} reserved units are expired or quarantined. Do not hand them over. Their holds stay reserved until explicitly resolved by the order workflow.</p>}
      {notice && <p className="inventory-notice" role="status">{notice}</p>}
      <div className="batch-actions">
        {!offer.batchManaged ? <button className="button" onClick={() => open('batch-enable')} disabled={mismatch}>Enable batch tracking</button> : <>
          <button className="button" onClick={() => open('batch-register')} disabled={mismatch}>Register batch</button>
          <button className="button secondary" onClick={() => open('batch-remainder')} disabled={mismatch}>Correct unassigned stock</button>
        </>}
      </div>
    </section>
    {draft && <BatchEditor draft={draft} data={data} product={product} close={() => setDraft(null)} saved={() => { setDraft(null); setNotice('Batch inventory saved.'); refresh(); refreshInventory(); setHistoryVersion(v => v + 1); }} />}
    {offer.batchManaged && <section className="inventory-panel batch-table-panel">
      <div className="inventory-panel-title"><div><h2>Batch records <span className="row-count">{data.batches.length}</span></h2><p>Expiry is valid through the printed date (Dhaka time). Next 30 days are marked near expiry.</p></div></div>
      <div className="batch-filter-row"><label>Batch status<select value={filter} onChange={e => setFilter(e.target.value)}><option value="all">All batches</option><option value="eligible">Eligible</option><option value="near-expiry">Near expiry</option><option value="expired">Expired</option><option value="quarantined-all">Quarantined (all)</option></select></label><span>Stock date: {today}</span></div>
      {shown.length ? <div className="inventory-scroll" tabIndex={0} role="region" aria-label="Batch records"><table className="stock-table batch-table"><thead><tr>{['Batch / expiry', 'Physical', 'Held', 'Sellable', 'Status', 'Actions'].map(x => <th scope="col" key={x}>{x}</th>)}</tr></thead>
        <tbody>{shown.map(batch => <tr key={batch._id}><th scope="row">{batch.batchNumber}<small>{batch.expiryDate}</small></th><td data-label="Physical">{batch.quantity}</td><td data-label="Held">{batch.reserved}</td>
          <td data-label="Sellable">{batch.quarantined || batch.status === 'expired' ? 0 : batch.quantity - batch.reserved}</td>
          <td data-label="Status"><span className={`stock-badge stock-${batch.status === 'eligible' ? 'in' : batch.status === 'near-expiry' ? 'low' : 'out'}`}>{statuses[batch.status]}</span>{batch.quarantined && batch.status === 'expired' && <small>Also quarantined</small>}</td>
          <td className="batch-action-cell"><div className="batch-row-actions"><button className="text-link" disabled={mismatch} onClick={() => open('batch-correct', batch)}>Correct</button><button className="text-link" disabled={mismatch} onClick={() => open('batch-receive', batch)}>Receive</button>
            <button className="text-link" disabled={mismatch || (batch.quarantined && batch.status === 'expired')} onClick={() => open(batch.quarantined ? 'batch-release' : 'batch-quarantine', batch)}>{batch.quarantined ? 'Release' : 'Quarantine'}</button>
            <button className="text-link" onClick={() => setHistoryBatch(batch._id)}>History</button></div></td></tr>)}</tbody></table></div>
        : <p className="panel-message">No batches match. Register a batch using its printed identifier and expiry.</p>}
    </section>}
    <section className="batch-history"><div className="batch-history-control"><h2>Batch audit history</h2><label>Batch<select value={historyBatch} onChange={e => setHistoryBatch(e.target.value)}><option value="">All batch activity</option>{data.batches.map(b => <option key={b._id} value={b._id}>{b.batchNumber}</option>)}</select></label></div>
      <InventoryHistory key={`${historyBatch}-${historyVersion}`} products={[product]} batchScope={{ product: product._id, batch: historyBatch }} /></section>
  </div>;
}

function BatchEditor({ draft, data, product, close, saved }: { draft: Draft; data: BatchView; product: Product; close: () => void; saved: () => void }) {
  const [source, setSource] = useState(data.totals.unassigned > data.totals.unassignedReserved ? 'reconcile' : 'receipt');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const retry = useRef<{ signature: string; commandId: string } | null>(null);
  const { operation, batch } = draft;
  const changed = stale || data.offer.revision !== draft.revision;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (changed || busy) return;
    const form = new FormData(event.currentTarget);
    const action = { type: operation, reason: String(form.get('reason')).trim(), ...(batch && { batchId: batch._id, expectedBatchRevision: batch.revision }),
      ...(['batch-register', 'batch-receive', 'batch-correct', 'batch-remainder'].includes(operation) && { quantity: Number(form.get('quantity')) }),
      ...(['batch-register', 'batch-correct'].includes(operation) && { expiryDate: String(form.get('expiryDate')) }),
      ...(operation === 'batch-register' && { batchNumber: String(form.get('batchNumber')), source }) };
    const body = { productId: product._id, expectedRevision: draft.revision, action };
    const signature = JSON.stringify(body);
    if (retry.current?.signature !== signature) retry.current = { signature, commandId: crypto.randomUUID() };
    setError(''); setBusy(true);
    try { await request('/pharmacy-inventory/batches', { body: { ...body, commandId: retry.current.commandId } }); saved(); }
    catch (e) { setError(messageFor(e)); if (e instanceof RequestError && e.status === 409) setStale(true); }
    finally { setBusy(false); }
  }
  return <section className="inventory-panel batch-editor" aria-label={labels[operation]}>
    <div className="inventory-panel-title"><h2>{labels[operation]}{batch && ` · ${batch.batchNumber}`}</h2><button type="button" className="text-link" onClick={close} disabled={busy}>Cancel</button></div>
    <form onSubmit={submit} className="batch-form">
      {operation === 'batch-enable' && <label className="batch-ack"><input type="checkbox" required /> I checked the reconciliation preview and understand that unassigned units will stop being sellable.</label>}
      {operation === 'batch-register' && <>
        <label>Stock source<select value={source} onChange={e => setSource(e.target.value)}><option value="reconcile">Assign existing stock (no quantity increase)</option><option value="receipt">New receipt (increase physical stock)</option></select></label>
        <label>Batch number<input name="batchNumber" required maxLength={80} placeholder="Printed batch number" /></label>
      </>}
      {['batch-register', 'batch-receive', 'batch-correct', 'batch-remainder'].includes(operation) && <label>{operation === 'batch-remainder' ? 'New unassigned physical count' : operation === 'batch-receive' ? 'Newly received quantity' : 'Physical quantity'} ({product.sellingUnit})<input name="quantity" type="number" min={operation === 'batch-register' || operation === 'batch-receive' ? 1 : operation === 'batch-remainder' ? data.totals.unassignedReserved : batch?.reserved ?? 0} max={operation === 'batch-register' && source === 'reconcile' ? data.totals.unassigned - data.totals.unassignedReserved : 1_000_000_000} step="1" defaultValue={operation === 'batch-remainder' ? data.totals.unassigned : operation === 'batch-receive' ? undefined : batch?.quantity} required /></label>}
      {['batch-register', 'batch-correct'].includes(operation) && <label>Printed expiry date<input type="date" name="expiryDate" min="1900-01-01" max="9999-12-31" defaultValue={batch?.expiryDate} required /></label>}
      {operation === 'batch-register' && <p className="batch-explanation">{source === 'reconcile' ? 'Only existing free unassigned units can be assigned. The total physical stock stays unchanged.' : 'Record only newly received physical stock. Expired receipts remain unavailable.'}</p>}
      {operation === 'batch-receive' && <p className="batch-explanation">Only receive stock with the same printed batch number and expiry ({batch?.expiryDate}). Existing quarantine and expiry restrictions stay in effect.</p>}
      {operation === 'batch-quarantine' && <p className="batch-warning">This removes the batch from sales and new reservations immediately. {batch?.reserved ?? 0} existing held units remain reserved and require safe resolution.</p>}
      {operation === 'batch-release' && <p className="batch-explanation">Release only after checking the batch is safe and its printed expiry is still valid.</p>}
      <label className="batch-reason">Reason<textarea name="reason" rows={2} minLength={3} maxLength={240} required placeholder="Record the reason for the audit trail" /></label>
      {(changed || error) && <p role="alert" className="batch-warning">{changed ? 'Stock changed while this form was open. Cancel and reopen with the latest counts.' : error}</p>}
      <div className="batch-actions"><button className="button" disabled={busy || changed} type="submit">{busy ? 'Saving…' : labels[operation]}</button><button className="button secondary" type="button" onClick={close} disabled={busy}>Cancel</button></div>
    </form>
  </section>;
}

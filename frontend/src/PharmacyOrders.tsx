import { useState, type FormEvent } from 'react';
import { messageFor, request, useResource } from './client';
import { taka } from './inventory-view';
import { RxBadge } from './MedicineCatalog';
import { pickupTime } from './PickupPages';
import {
  OrderTimeline, StatusBadge, activeStatuses, needsPrescription, paymentText, sandboxPaidText, useOrderUpdates, type OrderStatus, type PickupOrder,
} from './pickup-orders';

// F10: pharmacy staff confirm, prepare, hand over, reject or close pickup orders.

type Tab = 'active' | 'pending' | 'ready' | 'collected' | 'all';
interface OrderList { orders: PickupOrder[]; page: number; hasMore: boolean; activeCounts: Partial<Record<OrderStatus, number>> }
type Step = 'confirm' | 'prepare' | 'ready' | 'reject' | 'not-collected';

const tabs: [Tab, string][] = [['active', 'Open'], ['pending', 'New'], ['ready', 'Ready'], ['collected', 'Collected'], ['all', 'All orders']];
const stepDone: Record<Step, string> = {
  confirm: 'confirmed', prepare: 'marked as preparing', ready: 'marked ready for pickup', reject: 'rejected; the reservation was released',
  'not-collected': 'marked as not collected; the reservation was released',
};
const paymentMethods = [['cash', 'Cash'], ['card', 'Card'], ['mobile-banking', 'Mobile banking']] as const;

function ReasonForm({ order, step, close, done }: { order: PickupOrder; step: 'reject' | 'not-collected'; close: () => void; done: (step: Step) => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    setBusy(true);
    setMessage('');
    try {
      await request(`/pharmacy-pickup/orders/${order.reference}/${step}`, { body: { revision: order.revision, ...(reason && { reason }) } });
      done(step);
    } catch (failure) {
      setMessage(messageFor(failure));
      setBusy(false);
    }
  }
  const reject = step === 'reject';
  return <form className="review-form order-form" onSubmit={submit} aria-busy={busy}>
    <p>{reject ? 'The patient sees this reason. The reservation is released; expired or quarantined stock remains unavailable.'
      : 'Use this when the patient did not come. The reservation is released; expired or quarantined stock remains unavailable.'}</p>
    <label>{reject ? 'Reason for the patient' : 'Note (optional)'}
      <input name="reason" required={reject} minLength={3} maxLength={240} placeholder={reject ? 'e.g. Out of stock after a damaged delivery' : 'e.g. Called twice, no answer'} />
    </label>
    {message && <p role="alert" className="form-message">{message}</p>}
    <div className="order-actions">
      <button className="button danger" disabled={busy}>{busy ? 'Saving…' : reject ? 'Reject order' : 'Mark not collected'}</button>
      <button className="button secondary" type="button" onClick={close} disabled={busy}>Back</button>
    </div>
  </form>;
}

/** At the counter: the patient shows their reference, staff check any prescription and record the payment. */
function HandoverForm({ order, close, done }: { order: PickupOrder; close: () => void; done: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const rx = needsPrescription(order);
  // F09: a verified sandbox test payment means no counter payment is taken (and none can be recorded).
  const sandboxPaid = order.paymentStatus === 'sandbox-test-paid';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const reference = String(form.get('reference') ?? '').trim().toUpperCase();
    if (reference !== order.reference) {
      setMessage(`The reference shown by the patient does not match ${order.reference}. Check it and try again.`);
      return;
    }
    const amountPoisha = Math.round(Number(form.get('amount')) * 100);
    const receiptNumber = String(form.get('receiptNumber') ?? '').trim();
    const payment = { method: form.get('method'), amountPoisha, ...(receiptNumber && { receiptNumber }) };
    setBusy(true);
    setMessage('');
    try {
      await request('/pharmacy-pickup/orders/handover', { body: {
        reference, revision: order.revision, prescriptionChecked: form.get('prescriptionChecked') === 'on',
        ...(!sandboxPaid && { payment }),
      } });
      done();
    } catch (failure) {
      setMessage(messageFor(failure));
      setBusy(false);
    }
  }
  const id = `handover-${order.reference}`;
  return <form className="review-form order-form" onSubmit={submit} aria-busy={busy} aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>Hand over {order.reference}</h3>
    <label>Reference shown by the patient
      <input name="reference" required autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={11} placeholder="SC-XXXXXXXX" />
    </label>
    {<label className="check-row">
      <input type="checkbox" name="prescriptionChecked" required={rx} />
      <span>I checked a valid prescription if required<small>Prescription-only medicine cannot be handed over without one.</small></span>
    </label>}
    {sandboxPaid ? <p className="sandbox-note" role="note"><strong>{sandboxPaidText}.</strong> This order was paid in the shurjoPay Sandbox for testing.
      No counter payment is recorded for it.</p> : <>
    <div className="medicine-fields">
      <label>Payment method<select name="method" defaultValue="cash">
        {paymentMethods.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Amount received (BDT)
        <input name="amount" type="number" inputMode="decimal" min={0.01} step={0.01} required defaultValue={(order.totalPoisha / 100).toFixed(2)} />
      </label>
    </div>
    <label>Receipt number (optional)<input name="receiptNumber" maxLength={60} autoComplete="off" /></label>
    </>}
    {message && <p role="alert" className="form-message">{message}</p>}
    <div className="order-actions">
      <button className="button" disabled={busy}>{busy ? 'Saving…' : sandboxPaid ? 'Hand over (sandbox test payment)' : `Hand over and record ${taka(order.totalPoisha)}`}</button>
      <button className="button secondary" type="button" onClick={close} disabled={busy}>Back</button>
    </div>
  </form>;
}

function OrderCard({ order, changed }: { order: PickupOrder; changed: (message: string, failed?: boolean) => void }) {
  const [panel, setPanel] = useState<'reject' | 'not-collected' | 'handover' | null>(null);
  const [busy, setBusy] = useState(false);
  const active = activeStatuses.includes(order.status);
  const pastPickup = new Date(order.pickupAt).getTime() + 30 * 60_000 <= Date.now();

  async function step(name: 'confirm' | 'prepare' | 'ready') {
    setBusy(true);
    try {
      await request(`/pharmacy-pickup/orders/${order.reference}/${name}`, { body: { revision: order.revision } });
      changed(`Order ${order.reference} ${stepDone[name]}.`);
    } catch (failure) {
      // Shown above the list: a changed order is re-read, which redraws this card.
      changed(`${order.reference}: ${messageFor(failure)}`, true);
    } finally {
      setBusy(false);
    }
  }
  const finished = (name: Step) => { setPanel(null); changed(`Order ${order.reference} ${stepDone[name]}.`); };

  return <li className="listing-card order-card">
    <div className="page-heading">
      <div>
        <h2>{order.reference}</h2>
        <p>{order.patientName} · pickup <strong>{pickupTime.format(new Date(order.pickupAt))}</strong>{active && pastPickup && ' (time passed)'}</p>
      </div>
      <StatusBadge status={order.status} staff />
    </div>
    <ul className="order-items">{order.items.map(item => <li key={item.productId}>
      <span>{item.brand} {item.strength} · {item.form} × {item.quantity} {item.sellingUnit}{item.prescriptionRequired && <> <RxBadge /></>}</span>
      <span>{taka(item.lineTotalPoisha)}</span>
    </li>)}</ul>
    <p><strong>Total {taka(order.totalPoisha)}</strong> · <span className={order.paymentStatus === 'sandbox-test-paid' ? 'stock-badge sandbox-badge' : ''}>{paymentText(order, true)}</span></p>
    {order.rejectionReason && <p className="field-hint">Reason given: {order.rejectionReason}</p>}
    <details className="order-history"><summary>History</summary><OrderTimeline order={order} /></details>

    {panel === 'handover' ? <HandoverForm order={order} close={() => setPanel(null)} done={() => { setPanel(null); changed(`Order ${order.reference} handed over and payment recorded.`); }} />
      : panel ? <ReasonForm order={order} step={panel} close={() => setPanel(null)} done={finished} />
      : active && <div className="order-actions">
        {order.status === 'pending' && <button className="button" disabled={busy} onClick={() => void step('confirm')}>Confirm order</button>}
        {(order.status === 'confirmed' || order.status === 'preparing') && <button className="button" disabled={busy} onClick={() => void step('ready')}>Mark ready</button>}
        {order.status === 'confirmed' && <button className="button secondary" disabled={busy} onClick={() => void step('prepare')}>Start preparing</button>}
        {order.status === 'ready' && <button className="button" onClick={() => setPanel('handover')}>Hand over</button>}
        {<button className="button secondary" disabled={busy} onClick={() => setPanel('reject')}>Reject</button>}
        {pastPickup && <button className="button secondary" disabled={busy} onClick={() => setPanel('not-collected')}>Not collected</button>}
      </div>}
  </li>;
}

export function PharmacyOrders() {
  const [tab, setTab] = useState<Tab>('active');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState({ text: '', failed: false });
  const reference = search.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 11);
  const query = new URLSearchParams({ status: tab, page: String(page), ...(reference && { reference }) });
  const { data, loading, error, refresh } = useResource<OrderList>(`/pharmacy-pickup/orders?${query}`);
  useOrderUpdates(refresh);
  const counts = data?.activeCounts ?? {};
  const open = activeStatuses.reduce((sum, status) => sum + (counts[status] ?? 0), 0);
  const changed = (text: string, failed = false) => { setNotice({ text, failed }); refresh(); };

  return <div className="pharmacy-orders">
    {notice.text && (notice.failed ? <p className="message form-message" role="alert">{notice.text}</p>
      : <p className="inventory-notice" role="status">{notice.text}</p>)}
    <div className="order-toolbar">
      <div className="order-tabs" role="group" aria-label="Show orders">
        {tabs.map(([value, label]) => <button key={value} type="button" aria-pressed={tab === value}
          onClick={() => { setTab(value); setPage(1); setNotice({ text: '', failed: false }); }}>
          {label}{value === 'active' && open > 0 && <span className="order-count">{open}</span>}
          {(value === 'pending' || value === 'ready') && (counts[value] ?? 0) > 0 && <span className="order-count">{counts[value]}</span>}
        </button>)}
      </div>
      <label className="order-search">Find by pickup reference
        <input type="search" value={search} maxLength={11} autoComplete="off" spellCheck={false} placeholder="SC-…"
          onChange={event => { setSearch(event.target.value); setPage(1); }} />
      </label>
    </div>
    {error && <p className="message" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></p>}
    {loading && !data && <p role="status">Loading orders…</p>}
    {data && !data.orders.length && <p className="panel-message">{reference ? 'No order matches this reference here.' : tab === 'active' ? 'No open pickup orders.' : 'No orders to show.'}</p>}
    <ul className="offers order-list" aria-busy={loading}>
      {data?.orders.map(order => <OrderCard key={`${order.reference}-${order.revision}`} order={order} changed={changed} />)}
    </ul>
    {(page > 1 || data?.hasMore) && <div className="pagination">
      <button className="button secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
      <span>Page {page}</span>
      <button className="button secondary" disabled={!data?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
  </div>;
}

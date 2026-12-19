import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useStockRefresh } from './client';
import { messageFor, request, RequestError, useResource, type Account } from './client';
import { taka } from './inventory-view';
import { CareIcon } from './CareHome';
import { RxBadge } from './MedicineCatalog';
import {
  OrderTimeline, StatusBadge, canTestPay, needsPrescription, patientCanCancel, paymentText, useOrderUpdates, type PickupOrder,
} from './pickup-orders';

// F05: patient pharmacy discovery, cart, pickup time, checkout and orders. F10 adds order status, cancelling and Rx notices.

type Hours = { start: string; end: string } | null;
interface PharmacySummary {
  id: string; name: string; area: string; address: string; openNow: boolean; todayHours: Hours;
  closedFor: { reason: string; until: string } | null; nextPickupAt: string | null;
}
interface PharmacyDetail extends PharmacySummary {
  leadTimeMinutes: number;
  week: { day: number; open: Hours; pickup: { start: string; end: string }[] }[];
  closures: { from: string; to: string; reason: string }[];
  pickupSlots: string[];
}
interface PharmacyOffer {
  productId: string; brand: string; generic: string; strength: string; form: string; packageLabel: string; sellingUnit: string;
  pricePoisha: number; available: number; updatedAt: string; prescriptionRequired?: boolean;
}
interface CartLine {
  productId: string; quantity: number; seenPricePoisha: number; unitPricePoisha: number | null; available: number;
  status: 'ok' | 'unavailable' | 'insufficient'; priceChanged: boolean; lineTotalPoisha: number;
  product?: { brand: string; generic: string; strength: string; form: string; packageLabel: string; sellingUnit: string; prescriptionRequired?: boolean };
}
interface CartView {
  version: string | null;
  pharmacy: PharmacySummary | null; pharmacyAvailable: boolean; lines: CartLine[]; totalPoisha: number;
  pickupAt: string | null; pickupValid: boolean; pickupSlots: string[]; ready: boolean;
}

const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dhaka = { timeZone: 'Asia/Dhaka' } as const;
export const pickupTime = new Intl.DateTimeFormat('en-GB', { ...dhaka, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const slotDay = new Intl.DateTimeFormat('en-GB', { ...dhaka, weekday: 'long', day: 'numeric', month: 'short' });
const slotClock = new Intl.DateTimeFormat('en-GB', { ...dhaka, hour: 'numeric', minute: '2-digit' });
const hoursText = (hours: Hours) => hours ? `${hours.start}–${hours.end}` : 'Closed';

/** Refreshes when inventory or prices change (F01's live stream), so stock and prices stay current. */
const useLiveRefresh = useStockRefresh;

function OpenBadge({ pharmacy }: { pharmacy: PharmacySummary }) {
  return pharmacy.closedFor ? <span className="stock-badge stock-out">Temporarily closed</span>
    : <span className={`stock-badge stock-${pharmacy.openNow ? 'in' : 'low'}`}>{pharmacy.openNow ? 'Open now' : 'Closed now'}</span>;
}

export function PharmacyFinder() {
  const [area, setArea] = useState('');
  const [search, setSearch] = useState('');
  const query = new URLSearchParams({ ...(area && { area }), ...(search.trim() && { q: search.trim() }) });
  const { data, loading, error, refresh } = useResource<{ areas: string[]; pharmacies: PharmacySummary[] }>(`/pharmacies?${query}`);

  return <main id="main-content" className="offers-page pickup-discovery">
    <div className="offer-page-intro">
      <div><p className="eyebrow">Pharmacy pickup</p><h1>Collect close to home.</h1><p>Find a verified pharmacy in your area, check its hours and order medicines to collect.</p></div>
      <a className="button secondary" href="/cart">View cart</a>
    </div>
    <section className="catalog-workspace">
      <aside className="catalog-sidebar"><h2>Find a pickup pharmacy</h2><div className="catalog-filters">
        <label>Area<select value={area} onChange={event => setArea(event.target.value)}>
          <option value="">All areas</option>
          {data?.areas.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label className="catalog-search">Pharmacy name or address
          <input type="search" value={search} onChange={event => setSearch(event.target.value)} maxLength={60} placeholder="e.g. Road 5" />
        </label>
      </div></aside><div className="catalog-results">
      <div className="offer-results-heading"><h2>Pickup pharmacy listings</h2><span>{data?.pharmacies.length ?? 0} results</span></div>
      {error ? <p className="panel-message" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></p>
        : loading && !data ? <p className="panel-message" role="status">Loading pharmacies…</p>
        : !data?.pharmacies.length ? <p className="panel-message">No pharmacies are taking pickup orders{area ? ' in this area' : ''} yet.</p>
        : <ul className="public-offer-grid">
          {data.pharmacies.map(pharmacy => <li key={pharmacy.id} className="public-offer pickup-pharmacy-card"><div className="directory-card-top"><span className="care-service-icon"><CareIcon kind="pharmacy" /></span><OpenBadge pharmacy={pharmacy} /></div>
            <h3><a className="text-link" href={`/pharmacies/${pharmacy.id}`}>{pharmacy.name}</a></h3>
            <p>{pharmacy.address}</p>
            <div className="offer-availability"><span>{pharmacy.area}</span></div>
            <dl className="catalog-facts">
              <div><dt>Today</dt><dd>{hoursText(pharmacy.todayHours)}</dd></div>
              <div><dt>Pickup</dt><dd>{pharmacy.nextPickupAt ? `from ${pickupTime.format(new Date(pharmacy.nextPickupAt))}` : 'No times this week'}</dd></div>
            </dl><a className="catalog-card-link" href={`/pharmacies/${pharmacy.id}`}>Browse medicines <span className="care-arrow" /></a>
          </li>)}
        </ul>}
    </div></section>
  </main>;
}

function AddToCart({ pharmacyId, offer, account }: { pharmacyId: string; offer: PharmacyOffer; account: Account | null }) {
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [replace, setReplace] = useState(false);

  if (account?.role !== 'patient') return account ? null : <a className="text-link" href="/login">Sign in to order</a>;
  if (!offer.available) return <span className="stock-badge stock-out">Out of stock</span>;

  async function add(replaceCart = false) {
    setBusy(true);
    setMessage('');
    try {
      await request('/cart/items', { body: { pharmacyId, productId: offer.productId, quantity, ...(replaceCart && { replaceCart }) } });
      setReplace(false);
      setMessage('Added to cart.');
    } catch (error) {
      if (error instanceof RequestError && error.code === 'other-pharmacy') setReplace(true);
      setMessage(messageFor(error));
    } finally {
      setBusy(false);
    }
  }

  return <div className="add-to-cart">
    <label className="sr-only" htmlFor={`qty-${offer.productId}`}>Quantity</label>
    <input id={`qty-${offer.productId}`} type="number" min={1} max={Math.min(100, offer.available)} value={quantity}
      onChange={event => setQuantity(Math.max(1, Math.min(100, offer.available, Math.floor(Number(event.target.value) || 1))))} />
    <button className="button small" disabled={busy} onClick={() => add()}>{busy ? 'Adding…' : 'Add to cart'}</button>
    {message && <p className={replace ? 'form-message' : 'field-hint'} role="status">{message}</p>}
    {replace && <button className="button secondary small" disabled={busy} onClick={() => add(true)}>Empty cart and add from this pharmacy</button>}
  </div>;
}

export function PharmacyPage({ id, account }: { id: string; account: Account | null }) {
  const details = useResource<PharmacyDetail>(`/pharmacies/${encodeURIComponent(id)}`);
  const offers = useResource<{ offers: PharmacyOffer[] }>(`/pharmacies/${encodeURIComponent(id)}/offers`);
  const [search, setSearch] = useState('');
  const [selectedProduct,setSelectedProduct] = useState(() => new URLSearchParams(window.location.search).get('product') ?? '');
  useLiveRefresh(offers.refresh);
  useLiveRefresh(details.refresh);
  const pharmacy = details.data;
  useEffect(() => { if (pharmacy) document.title = `${pharmacy.name} · Sheba-Care`; }, [pharmacy]);

  if (details.loading && !pharmacy) return <main id="main-content" className="content-narrow"><p role="status">Loading…</p></main>;
  if (details.error || !pharmacy) return <main id="main-content" className="content-narrow">
    <h1>Pharmacy unavailable</h1><p role="alert">{details.error}</p><a className="button mt-6" href="/pharmacy-pickup">All pharmacies</a>
  </main>;

  const term = search.trim().toLowerCase();
  const shown = offers.data?.offers.filter(offer =>
    (!selectedProduct || offer.productId === selectedProduct) && `${offer.brand} ${offer.generic} ${offer.strength} ${offer.form}`.toLowerCase().includes(term)) ?? [];
  return <main id="main-content" className="offers-page">
    <a className="text-link" href="/pharmacy-pickup">← All pharmacies</a>
    <div className="page-heading mt-4">
      <div><p className="eyebrow">{pharmacy.area}</p><h1>{pharmacy.name}</h1><p>{pharmacy.address}</p></div>
      {account?.role === 'patient' && <a className="button" href="/cart">Go to cart</a>}
    </div>
    <div className="pickup-info">
      <section className="listing-card" aria-labelledby="hours-heading">
        <div className="page-heading"><h2 id="hours-heading">Opening hours</h2><OpenBadge pharmacy={pharmacy} /></div>
        <table className="hours-table"><tbody>{pharmacy.week.map(day => <tr key={day.day}>
          <th scope="row">{dayNames[day.day]}</th><td>{hoursText(day.open)}</td>
          <td>{day.pickup.length ? `Pickup ${day.pickup.map(window => `${window.start}–${window.end}`).join(', ')}` : 'No pickup'}</td>
        </tr>)}</tbody></table>
        <p>Orders need at least {pharmacy.leadTimeMinutes} minutes to prepare.
          {pharmacy.nextPickupAt && ` Next pickup: ${pickupTime.format(new Date(pharmacy.nextPickupAt))}.`}</p>
      </section>
      {pharmacy.closures.length > 0 && <section className="listing-card" aria-labelledby="closures-heading">
        <h2 id="closures-heading">Temporary closures</h2>
        <ul className="closure-list">{pharmacy.closures.map(closure => <li key={closure.from}>
          <strong>{pickupTime.format(new Date(closure.from))} – {pickupTime.format(new Date(closure.to))}</strong><span>{closure.reason}</span>
        </li>)}</ul>
      </section>}
    </div>
    <section className="inventory-panel mt-6" aria-labelledby="pharmacy-offers">
      <div className="inventory-panel-title"><h2 id="pharmacy-offers">Medicines for pickup</h2></div>
      <div className="inventory-toolbar">
        {selectedProduct && <button className="button secondary" onClick={()=>setSelectedProduct('')}>Show all medicines</button>}
        <input type="search" aria-label="Search this pharmacy" placeholder="Search medicine, generic name or strength…" value={search} onChange={event => setSearch(event.target.value)} />
      </div>
      {offers.error ? <p className="panel-message" role="alert">{offers.error}</p>
        : offers.loading && !offers.data ? <p className="panel-message" role="status">Loading medicines…</p>
        : !shown.length ? <p className="panel-message">{selectedProduct ? 'The selected offer is no longer shown. Choose Show all medicines to browse.' : search ? 'No medicines match your search.' : 'This pharmacy has no medicines listed yet.'}</p>
        : <ul className="public-offer-grid">{shown.map(offer => <li key={offer.productId} className="public-offer">
          <h3>{offer.brand} {offer.strength}</h3>
          <p>{offer.generic} · {offer.form} · {offer.packageLabel}</p>
          {offer.prescriptionRequired && <RxBadge />}
          <p className="offer-price">{taka(offer.pricePoisha)}</p>
          <p className="offer-unit">per {offer.sellingUnit} · {offer.available ? `${offer.available} available` : 'Out of stock'}</p>
          <div className="mt-3"><AddToCart pharmacyId={pharmacy.id} offer={offer} account={account} /></div>
        </li>)}</ul>}
    </section>
  </main>;
}

const statusText = { ok: '', unavailable: 'No longer offered — remove it', insufficient: 'Not enough stock' };

function CartRow({ line, update, busy }: { line: CartLine; update: (path: string, body: object) => Promise<void>; busy: boolean }) {
  const [quantity, setQuantity] = useState(line.quantity);
  useEffect(() => setQuantity(line.quantity), [line.quantity]);
  const name = line.product ? `${line.product.brand} ${line.product.strength}` : 'Unavailable medicine';
  return <li className="cart-row">
    <div>
      <h3>{name}</h3>
      {line.product && <p>{line.product.generic} · {line.product.form} · {line.product.packageLabel}</p>}
      {line.product?.prescriptionRequired && <RxBadge />}
      {line.status !== 'ok' && <span className="stock-badge stock-out">{statusText[line.status]}{line.status === 'insufficient' && ` (${line.available} available)`}</span>}
      {line.priceChanged && line.unitPricePoisha !== null && <span className="stock-badge stock-low">
        Price changed from {taka(line.seenPricePoisha)} to {taka(line.unitPricePoisha)}</span>}
    </div>
    <div className="cart-row-actions">
      {line.unitPricePoisha !== null && <span>{taka(line.unitPricePoisha)} each</span>}
      {line.status !== 'unavailable' && <form onSubmit={event => { event.preventDefault(); void update(`/cart/items/${line.productId}`, { quantity }); }}>
        <label className="sr-only" htmlFor={`cart-${line.productId}`}>Quantity for {name}</label>
        <input id={`cart-${line.productId}`} type="number" min={1} max={100} value={quantity} disabled={busy}
          onChange={event => setQuantity(Math.max(1, Math.min(100, Number(event.target.value) || 1)))} />
        {quantity !== line.quantity && <button className="button secondary small" disabled={busy}>Update</button>}
      </form>}
      <strong>{taka(line.lineTotalPoisha)}</strong>
      <button className="text-link" disabled={busy} onClick={() => void update(`/cart/items/${line.productId}/remove`, {})}>Remove</button>
    </div>
  </li>;
}

export function CartPage() {
  const { data, loading, error, refresh } = useResource<CartView>('/cart');
  const [cart, setCart] = useState<CartView | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ version: string; id: string } | null>(null);
  const [changes, setChanges] = useState<{ productId: string; confirmedPricePoisha: number | null; currentPricePoisha: number }[]>([]);
  const [placed, setPlaced] = useState<PickupOrder | null>(null);
  useLiveRefresh(refresh);
  useEffect(() => { if (data) setCart(data); }, [data]);

  async function update(path: string, body: object) {
    setBusy(true);
    setMessage('');
    try {
      setCart(await request<CartView>(path, { body }));
      setChanges([]);
    } catch (failure) {
      setMessage(messageFor(failure));
    } finally {
      setBusy(false);
    }
  }

  async function checkout() {
    if (!cart?.version || busy || !cart.ready) return;
    if (attempt.current?.version !== cart.version) attempt.current = { version: cart.version, id: crypto.randomUUID() };
    setBusy(true);
    setMessage('');
    const confirmedPrices = Object.fromEntries(cart.lines.map(line => [line.productId, line.unitPricePoisha ?? 0]));
    try {
      const { order } = await request<{ order: PickupOrder }>('/cart/checkout', { body: { checkoutId: attempt.current.id, cartVersion: cart.version, confirmedPrices } });
      setPlaced(order);
    } catch (failure) {
      setMessage(messageFor(failure));
      if (failure instanceof RequestError && failure.status === 409) {
        // Prices moved: show the new cart (with the new prices) and ask the patient to confirm.
        const fresh = await request<CartView>('/cart').catch(() => cart);
        setChanges(fresh.lines.filter(line => line.unitPricePoisha !== confirmedPrices[line.productId]).map(line => ({
          productId: line.productId, confirmedPricePoisha: confirmedPrices[line.productId] ?? null, currentPricePoisha: line.unitPricePoisha ?? 0,
        })));
        setCart(fresh);
      } else {
        setCart(await request<CartView>('/cart').catch(() => cart));
      }
    } finally {
      setBusy(false);
    }
  }

  if (placed) return <main id="main-content" className="patient-home">
    <p className="eyebrow">Order placed</p>
    <h1>Pickup reference {placed.reference}</h1>
    <section className="home-link">
      <div>
        <p>Collect from <strong>{placed.pharmacyName}</strong>, {placed.pharmacyAddress}, at <strong>{pickupTime.format(new Date(placed.pickupAt))}</strong>.</p>
        <p>Total {taka(placed.totalPoisha)}, payable at the pharmacy. Show this reference at the counter.</p>
        <p>The pharmacy will confirm your order. You can follow it, or cancel it until it is ready, in My orders. There you can also try a shurjoPay Sandbox test payment (no real money).</p>
        {needsPrescription(placed) && <p className="catalog-warning mt-3" role="note">
          This order includes prescription-only medicine. Bring a valid prescription: the pharmacy checks it before handing the medicine over.</p>}
      </div>
    </section>
    <div className="mt-5 flex flex-wrap gap-3"><a className="button" href="/orders">My orders</a><a className="button secondary" href="/pharmacy-pickup">Back to pharmacies</a></div>
  </main>;

  const slotsByDay = new Map<string, string[]>();
  for (const slot of cart?.pickupSlots ?? []) {
    const key = slotDay.format(new Date(slot));
    slotsByDay.set(key, [...slotsByDay.get(key) ?? [], slot]);
  }
  return <main id="main-content" className="offers-page pickup-cart-page">
    <div className="offer-page-intro"><div><p className="eyebrow">Pharmacy pickup</p><h1>Your cart</h1><p>Review stock, exact prices and a collection time.</p></div>
      {cart && cart.lines.length > 0 && <button className="button secondary" disabled={busy} onClick={() => void update('/cart/clear', {})}>Empty cart</button>}</div>
    {error && <p className="message mt-4" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></p>}
    {loading && !cart && <p role="status">Loading cart…</p>}
    {message && <p className="message mt-4 form-message" role="alert">{message}</p>}
    {cart && !cart.lines.length && <section className="message mt-4">
      <p>Your cart is empty.</p><a className="button mt-4" href="/pharmacy-pickup">Find a pharmacy</a>
    </section>}
    {cart && cart.lines.length > 0 && <>
      {cart.pharmacy ? <p className="mt-2">Collect from <a className="text-link" href={`/pharmacies/${cart.pharmacy.id}`}>{cart.pharmacy.name}</a> · {cart.pharmacy.address}</p>
        : <p className="form-message mt-2">This pharmacy is not taking pickup orders now. Empty your cart and choose another pharmacy.</p>}
      <div className="checkout-grid"><div><ul className="cart-list" aria-busy={busy}>{cart.lines.map(line => <CartRow key={line.productId} line={line} update={update} busy={busy} />)}</ul>
      </div><aside className="checkout-summary"><section className="listing-card" aria-labelledby="pickup-heading">
        <h2 id="pickup-heading">Pickup time</h2>
        {cart.lines.some(line => line.product?.prescriptionRequired) && <p className="field-hint" role="note">
          Bring a valid prescription for the medicines marked Rx when you collect them.</p>}
        {!cart.pickupSlots.length ? <p>No pickup times are available this week.</p>
          : <label className="inline-label">Collect at
            <select value={cart.pickupValid && cart.pickupAt ? new Date(cart.pickupAt).toISOString() : ''} disabled={busy}
              onChange={event => void update('/cart/pickup-time', { pickupAt: event.target.value })}>
              <option value="" disabled>Choose a time</option>
              {[...slotsByDay].map(([day, slots]) => <optgroup key={day} label={day}>
                {slots.map(slot => <option key={slot} value={slot}>{slotClock.format(new Date(slot))}</option>)}
              </optgroup>)}
            </select></label>}
        {cart.pickupAt && !cart.pickupValid && <p className="form-message">Your chosen time is no longer available. Choose another.</p>}
      </section>
      {changes.length > 0 && <div className="catalog-warning mt-4" role="alert">
        <strong>Prices changed before your order was placed.</strong>
        <ul>{changes.map(change => {
          const line = cart.lines.find(item => item.productId === change.productId);
          return <li key={change.productId}>{line?.product ? `${line.product.brand} ${line.product.strength}` : 'Medicine'}:{' '}
            {change.confirmedPricePoisha !== null && `${taka(change.confirmedPricePoisha)} → `}{taka(change.currentPricePoisha)} each</li>;
        })}</ul>
        The total below uses the new prices. Confirm to place the order.
      </div>}
      <div className="cart-total">
        <div><span>Total, pay at pharmacy</span><strong>{taka(cart.totalPoisha)}</strong></div>
        <button className="button" disabled={busy || !cart.ready} onClick={() => void checkout()}>
          {busy ? 'Please wait…' : changes.length ? 'Confirm new total and order' : 'Place pickup order'}
        </button>
      </div>
      {!cart.ready && <p className="field-hint">{!cart.pickupValid ? 'Choose a pickup time to continue.' : 'Fix the highlighted medicines to continue.'}</p>}</aside></div>
    </>}
  </main>;
}

/** Cancelling asks once more, because releasing the reservation changes eligibility immediately. */
function CancelOrder({ order, changed }: { order: PickupOrder; changed: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function cancel() {
    setBusy(true);
    setMessage('');
    try {
      await request(`/pickup-orders/${order.reference}/cancel`, { body: { revision: order.revision } });
      changed();
    } catch (failure) {
      setMessage(messageFor(failure));
      setAsking(false);
      changed();
    } finally {
      setBusy(false);
    }
  }
  return <div className="order-cancel">
    {!asking ? <button className="button secondary small" onClick={() => setAsking(true)}>Cancel order</button>
      : <div role="group" aria-label={`Cancel order ${order.reference}?`}>
        <p>Cancel this order? The pharmacy will stop preparing it and eligible stock becomes available again.</p>
        <div className="flex flex-wrap gap-2">
          <button className="button danger small" disabled={busy} onClick={() => void cancel()}>{busy ? 'Cancelling…' : 'Yes, cancel order'}</button>
          <button className="button secondary small" disabled={busy} onClick={() => setAsking(false)}>Keep order</button>
        </div>
      </div>}
    {message && <p className="form-message" role="alert">{message}</p>}
  </div>;
}

/** Same rule as the server: only https checkout pages on shurjoPay's sandbox hosts. */
function isSandboxCheckout(value: string) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && !url.username && !url.port && host.endsWith('.shurjopayment.com') && host.split('.').includes('sandbox');
  } catch {
    return false;
  }
}

/** F09: a clearly labelled shurjoPay Sandbox test payment. The phone number goes to the sandbox only. */
function SandboxPayment({ order }: { order: PickupOrder }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const { data: paymentAttempt, refresh } = useResource<{ enabled: boolean; attempt: { status: string; orderId?: string } | null; history: { status: string; createdAt: string; appliedToOrder: boolean }[] }>(`/pickup-orders/${order.reference}/sandbox-payments`);
  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const phone = String(new FormData(event.currentTarget).get('phone') ?? '');
    setBusy(true);
    setMessage('');
    try {
      const { checkoutUrl } = await request<{ checkoutUrl: string }>(`/pickup-orders/${order.reference}/sandbox-payments`, { body: { phone } });
      if (!isSandboxCheckout(checkoutUrl)) throw new Error('unexpected checkout link');
      window.location.assign(checkoutUrl);
    } catch (failure) {
      setMessage(failure instanceof RequestError ? failure.message : 'The test payment could not start. Try again.');
      setBusy(false);
      refresh();
    }
  }
  const id = `sandbox-phone-${order.reference}`;
  return <div className="sandbox-payment">
    {paymentAttempt?.attempt?.orderId && <a className="button secondary small" href={`/orders/payment-return?order_id=${encodeURIComponent(paymentAttempt.attempt.orderId)}`}>Check existing test payment</a>}
    {paymentAttempt?.history.length ? <details className="order-history"><summary>Test payment history</summary><ul>{paymentAttempt.history.map((entry, i) => <li key={i}>{entry.status === 'verified' ? entry.appliedToOrder ? 'Verified test payment' : 'Verified — not applied to order' : entry.status} · {pickupTime.format(new Date(entry.createdAt))}</li>)}</ul></details> : null}
    {canTestPay(order) && paymentAttempt?.enabled && (!open ? <button className="button secondary" onClick={() => setOpen(true)}>Test payment (shurjoPay Sandbox)</button>
      : <form onSubmit={start} aria-busy={busy}>
        <p className="sandbox-note"><strong>Test only: no real money is taken.</strong> You will go to shurjoPay’s test checkout and come back here.
          Use a synthetic test number, never a real customer's contact information. The test number and request IP are sent to shurjoPay’s test system; the number is not stored by Sheba-Care.</p>
        <label htmlFor={id}>Test mobile number</label>
        <input id={id} name="phone" type="tel" inputMode="tel" autoComplete="off" required maxLength={16} placeholder="01712345678"
          pattern="(?:\+?88)?01[3-9][0-9]{8}" title="A Bangladeshi mobile number, for example 01712345678" />
        {message && <p className="form-message" role="alert">{message}</p>}
        <div className="order-actions">
          <button className="button" disabled={busy}>{busy ? 'Opening test checkout…' : `Pay ${taka(order.totalPoisha)} in the sandbox`}</button>
          <button className="button secondary" type="button" disabled={busy} onClick={() => setOpen(false)}>Back</button>
        </div>
      </form>)}
  </div>;
}

type ReturnResult = { result: 'paid' | 'failed' | 'cancelled' | 'unverified'; reference: string; message: string };

/** Where shurjoPay's test checkout sends the patient back. The server confirms the result with shurjoPay itself. */
export function PaymentReturn() {
  const orderId = new URLSearchParams(window.location.search).get('order_id') ?? '';
  const [state, setState] = useState<{ data?: ReturnResult; error?: string; busy: boolean }>({ busy: true });
  const check = useCallback(() => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) {
      setState({ busy: false, error: 'This return link has no test payment id. Open My orders to see your order.' });
      return;
    }
    setState(previous => ({ ...previous, busy: true }));
    request<ReturnResult>('/pickup-orders/sandbox-payments/verify', { body: { orderId } }).then(
      data => setState({ data, busy: false }),
      failure => setState({ error: messageFor(failure), busy: false }),
    );
  }, [orderId]);
  useEffect(check, [check]);
  const { data, error, busy } = state;
  const heading = data?.result === 'paid' ? 'Test payment verified' : data?.result === 'unverified' ? 'Waiting for confirmation'
    : data ? 'Test payment not completed' : busy ? 'Checking your test payment…' : 'We could not check this payment';
  return <main id="main-content" className="patient-home">
    <p className="eyebrow">shurjoPay Sandbox · test only</p>
    <h1>{heading}</h1>
    <section className="home-link" aria-live="polite">
      <div>
        {busy && <p role="status">Asking shurjoPay’s test system for the result…</p>}
        {data && <>
          <p className={data.result === 'paid' ? 'inventory-notice' : data.result === 'unverified' ? '' : 'catalog-warning'}>{data.message}</p>
          <p>Order <strong>{data.reference}</strong>. This was a sandbox test, so no real money moved.</p>
        </>}
        {error && <p className="form-message" role="alert">{error}</p>}
      </div>
    </section>
    <div className="mt-5 order-actions">
      {(data?.result === 'unverified' || error) && <button className="button" disabled={busy} onClick={check}>Check again</button>}
      <a className="button secondary" href="/orders">My orders</a>
    </div>
  </main>;
}

export function MyOrders() {
  const { data, loading, error, refresh } = useResource<{ orders: PickupOrder[] }>('/pickup-orders');
  useOrderUpdates(refresh);
  return <main id="main-content" className="patient-home">
    <div className="page-heading"><div><p className="eyebrow">Pharmacy pickup</p><h1>My orders</h1></div>
      <a className="button secondary" href="/pharmacy-pickup">Order medicines</a></div>
    {error && <p className="message mt-4" role="alert">{error} <button className="text-link ml-2" onClick={refresh}>Try again</button></p>}
    {loading && !data && <p role="status">Loading orders…</p>}
    {data && !data.orders.length && <p className="message mt-4">You have no pickup orders yet.</p>}
    <ul className="offers mt-4">{data?.orders.map(order => <li key={order.reference} className="listing-card order-card">
      <div className="page-heading">
        <div><h2>{order.reference}</h2><p>{order.pharmacyName} · pickup {pickupTime.format(new Date(order.pickupAt))}</p></div>
        <span aria-live="polite"><StatusBadge status={order.status} /></span>
      </div>
      {order.status === 'ready' && <p className="inventory-notice">Your order is ready. Show reference <strong>{order.reference}</strong> at {order.pharmacyName}, {order.pharmacyAddress}.</p>}
      {order.status === 'rejected' && order.rejectionReason && <p className="catalog-warning">The pharmacy could not fill this order: {order.rejectionReason}</p>}
      <ul className="order-items">{order.items.map(item => <li key={item.productId}>
        <span>{item.brand} {item.strength} × {item.quantity}{item.prescriptionRequired && <> <RxBadge /></>}</span><span>{taka(item.lineTotalPoisha)}</span>
      </li>)}</ul>
      <p><strong>Total {taka(order.totalPoisha)}</strong> · <span className={order.paymentStatus === 'sandbox-test-paid' ? 'stock-badge sandbox-badge' : ''}>{paymentText(order)}</span></p>
      {needsPrescription(order) && (patientCanCancel(order.status) || order.status === 'ready') &&
        <p className="field-hint" role="note">Bring a valid prescription for the medicines marked Rx.</p>}
      <details className="order-history"><summary>Order history</summary><OrderTimeline order={order} /></details>
      <SandboxPayment order={order} />
      {patientCanCancel(order.status) && <CancelOrder order={order} changed={refresh} />}
    </li>)}</ul>
  </main>;
}

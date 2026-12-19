import { useEffect, useRef, useState, type FormEvent } from 'react';
import { messageFor, request, RequestError } from './client';
import { available, inventoryPrice, productName, type Offer, type Product } from './inventory-view';

type Operation = 'receipt' | 'walk-in-sale' | 'adjust' | 'price' | 'listing' | 'clear' | 'remove';
const operations: Record<Operation, string> = {
  receipt: 'Receive stock',
  'walk-in-sale': 'Record walk-in sale',
  adjust: 'Adjust stock count',
  price: 'Update unit price',
  listing: 'Change listing status',
  clear: 'Clear stock',
  remove: 'Remove medicine',
};
const medicineFields = [
  ['brand', 'Brand name'], ['generic', 'Generic name'], ['strength', 'Strength'],
  ['form', 'Dosage form'], ['packageLabel', 'Pack size'], ['sellingUnit', 'Selling unit'],
] as const;

export function InventoryDrawer({ offer, product, choices, close, saved }: {
  offer?: Offer; product?: Product; choices: (Product & { expectedRevision: number; removed?: boolean })[];
  close: () => void; saved: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const retry = useRef<{ signature: string; commandId: string } | null>(null);
  const [operation, setOperation] = useState<Operation>(offer?.batchManaged ? 'walk-in-sale' : 'receipt');
  const [medicineSource, setMedicineSource] = useState(choices.length ? 'existing' : 'new');
  const [selected, setSelected] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const choice = choices.find(item => item._id === selected);
  const entersNewMedicine = !offer && medicineSource === 'new';
  const reducesToZero = operation === 'clear' || operation === 'remove';
  const blockedByReservations = reducesToZero && (offer?.reserved ?? 0) > 0;
  const reasonRequired = operation === 'adjust' || reducesToZero;
  const listingLabel = offer?.listed ? 'Unlist offer' : 'Publish offer';

  useEffect(() => { dialog.current?.showModal(); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || blockedByReservations) return;
    const form = new FormData(event.currentTarget);
    const reason = String(form.get('reason') ?? '').trim();
    const note = reason ? { reason } : {};
    const number = (field: string) => Number(form.get(field));
    const pricePoisha = form.get('price') ? Math.round(number('price') * 100) : undefined;
    const action = !offer ? {
      type: 'add', pricePoisha, openingUnits: number('opening'),
      ...(form.get('reorder') ? { reorderLevel: number('reorder') } : {}),
    } : operation === 'receipt' || operation === 'walk-in-sale' ? { type: operation, units: number('quantity'), ...note }
      : operation === 'adjust' ? { type: operation, onHand: number('quantity'), reason }
      : operation === 'price' ? { type: operation, pricePoisha, ...note }
      : operation === 'listing' ? { type: operation, listed: !offer.listed, pricePoisha }
      : { type: operation, reason };
    const body = entersNewMedicine ? {
      medicine: Object.fromEntries(medicineFields.map(([field]) => [field, String(form.get(field) ?? '').trim()])), action,
    } : { productId: offer?.productId ?? selected, expectedRevision: offer?.revision ?? choice?.expectedRevision ?? 0, action };
    const signature = JSON.stringify(body);
    if (retry.current?.signature !== signature) retry.current = { signature, commandId: crypto.randomUUID() };
    setError('');
    setBusy(true);
    try {
      await request(entersNewMedicine ? '/pharmacy-inventory/medicines' : '/pharmacy-inventory/changes',
        { body: { ...body, commandId: retry.current.commandId } });
      saved(!offer ? 'Medicine added to stock.' : operation === 'listing'
        ? (offer.listed ? 'Offer removed from public listings.' : 'Offer published.')
        : operation === 'clear' ? 'Stock cleared.'
        : operation === 'remove' ? 'Medicine removed from inventory.'
        : 'Inventory change saved.');
    } catch (failure) {
      setError(messageFor(failure));
      if (failure instanceof RequestError && failure.status === 409) setStale(true);
    } finally {
      setBusy(false);
    }
  }

  const stockOperation = operation === 'receipt' || operation === 'walk-in-sale' || operation === 'adjust';
  const resulting = offer && amount !== '' && stockOperation
    ? operation === 'adjust' ? Number(amount) : offer.onHand + (operation === 'receipt' ? Number(amount) : -Number(amount))
    : undefined;
  const saveLabel = !offer ? 'Add to inventory' : reducesToZero ? operations[operation]
    : operation === 'listing' ? listingLabel : 'Save changes';

  return <dialog ref={dialog} className="inventory-drawer" aria-labelledby="drawer-title"
    onClose={close} onCancel={event => { if (busy) event.preventDefault(); }}>
    <form onSubmit={submit} className="drawer-form" aria-busy={busy}>
      <div className="page-heading">
        <div><p className="eyebrow">Inventory action</p><h2 id="drawer-title">{product ? productName(product) : 'Add medicine'}</h2></div>
        <button className="button secondary close-drawer" type="button" aria-label="Close" onClick={close} disabled={busy}>×</button>
      </div>
      {offer ? <>
        <dl className="drawer-balance">
          <div><dt>On hand</dt><dd>{offer.onHand}</dd></div>
          <div><dt>Reserved</dt><dd>{offer.reserved}</dd></div>
          <div><dt>Available</dt><dd>{available(offer)}</dd></div>
        </dl>
        <div className="form-field"><label htmlFor="inventory-action">Action</label><select id="inventory-action" value={operation} onChange={event => {
          setOperation(event.target.value as Operation);
          setAmount('');
          setError('');
        }}>{Object.entries(operations).filter(([value]) => !offer.batchManaged || !['receipt', 'adjust'].includes(value)).map(([value, label]) => <option key={value} value={value}>
          {value === 'listing' ? listingLabel : label}
        </option>)}</select></div>
        {offer.batchManaged && <p className="drawer-result">Receipts and count corrections: <a href={`/home/pharmacy/batches?product=${encodeURIComponent(offer.productId)}`}>Batches &amp; expiry</a>. Walk-in sales use earliest eligible expiry first.</p>}
        {stockOperation && <label>{operation === 'adjust' ? 'New on-hand count' : 'Quantity'}
          <input name="quantity" type="number" value={amount} min={operation === 'adjust' ? offer.reserved : 1}
            max={operation === 'walk-in-sale' ? available(offer) : 1_000_000_000}
            step="1" required onChange={event => setAmount(event.target.value)} />
        </label>}
        {(operation === 'price' || (operation === 'listing' && !offer.listed)) && <label key={`price-${operation}`}>Unit price (BDT)
          <input name="price" type="number" min="0.01" max="10000000" step="0.01" required
            defaultValue={offer.pricePoisha === null ? '' : (offer.pricePoisha / 100).toFixed(2)} />
        </label>}
        {operation !== 'listing' && <label key={operation}>Reason{reasonRequired ? '' : ' (optional)'}
          <input name="reason" minLength={3} maxLength={240} required={reasonRequired} />
        </label>}
        {resulting !== undefined && <p className="drawer-result">Resulting on hand: {resulting} · Available: {offer.batchManaged ? available(offer) - Number(amount) : resulting - offer.reserved}</p>}
        {operation === 'price' && <p className="drawer-result">Current unit price: {inventoryPrice(offer.pricePoisha)}</p>}
        {operation === 'listing' && <p className="drawer-result">
          {offer.listed ? 'Unlisting hides this offer from patients and keeps its stock and history.' : 'Publishing makes this offer and its price visible to patients.'}
        </p>}
        {reducesToZero && <p className="drawer-result">
          {blockedByReservations ? 'Complete or cancel outstanding reservations before continuing.'
            : operation === 'clear' ? 'This sets the on-hand quantity to zero and keeps the current listing status.'
            : 'This clears the stock and removes the medicine from your inventory and public offers. Movement history is kept.'}
        </p>}
      </> : <>
        <label>Medicine source<select value={medicineSource} onChange={event => {
          setMedicineSource(event.target.value);
          setError('');
        }}>
          <option value="existing" disabled={!choices.length}>Existing medicine</option>
          <option value="new">New medicine</option>
        </select></label>
        {entersNewMedicine ? <div className="medicine-fields">
          {medicineFields.map(([field, label]) => <label key={field}>{label}<input name={field} required maxLength={100} /></label>)}
        </div> : <>
          <label>Existing medicine<select name="product" value={selected} onChange={event => setSelected(event.target.value)} required>
            <option value="">Select medicine</option>
            {choices.map(item => <option key={item._id} value={item._id}>
              {productName(item)} · {item.packageLabel}{item.removed ? ' (previously removed)' : ''}
            </option>)}
          </select></label>
          {choice && <p className="drawer-result">{choice.generic} · {choice.form} · Selling unit: {choice.sellingUnit}</p>}
        </>}
        <label>Unit price in BDT (optional)<input name="price" type="number" min="0.01" max="10000000" step="0.01" /></label>
        <label>Opening stock<input name="opening" type="number" min="0" max="1000000000" step="1" defaultValue="0" required /></label>
        <label>Low-stock threshold (optional)<input name="reorder" type="number" min="0" max="1000000000" step="1" /></label>
        <p className="drawer-result">This medicine stays in your inventory until you publish an offer from Manage.</p>
      </>}
      {error && <p role="alert" className="form-message">{error}</p>}
      <div className="drawer-buttons">
        <button className="button secondary" type="button" onClick={close} disabled={busy}>{stale ? 'Close and reload' : 'Cancel'}</button>
        <button className={reducesToZero ? 'button danger' : 'button'} type="submit" disabled={busy || stale || blockedByReservations}>
          {busy ? 'Saving…' : saveLabel}
        </button>
      </div>
    </form>
  </dialog>;
}

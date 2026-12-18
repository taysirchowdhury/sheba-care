import { lazy, Suspense, useCallback, useRef, useState, type FormEvent } from 'react';
import { CareIcon } from './CareHome';
import { PracticeMap, type PlaceMatch } from './DoctorDiscovery';
import { messageFor, request, RequestError, useResource, type Account } from './client';

import type { Pin } from './PracticePinPicker';

const PracticePinPicker = lazy(() => import('./PracticePinPicker').then(module => ({ default: module.PracticePinPicker })));

interface Practice {
  clinic: string; specialty: string; area: string; address: string;
  feePoisha: number; active: boolean; revision: number; confirmedAddress: string; matchKind: string;
}
interface Lookups { lookupId: string; matches: PlaceMatch[] }
type PracticeForm = Pick<Practice, 'clinic' | 'specialty' | 'area' | 'address' | 'active'> & { fee: string };

export function DoctorPracticePage({ account }: { account: Account }) {
  const { data, error, loading, refresh } = useResource<{ practice: Practice | null }>('/doctor-practice');
  return <main id="main-content" className="inventory-main doctor-practice">
    <header className="doctor-practice-heading"><div><h1>Practice listing</h1>
      <p>Manage the clinic details, fee and confirmed location patients see in the doctor directory.</p></div>
      <a className="button secondary" href="/doctors">Open doctor directory</a>
    </header>
    {loading ? <p role="status">Loading your listing…</p>
      : error ? <div className="doctor-empty" role="alert"><p>{error}</p><button className="button secondary" onClick={refresh}>Try again</button></div>
        : <PracticeEditor current={data?.practice ?? null} account={account} reload={refresh} />}
  </main>;
}

function PracticeEditor({ current, account, reload }: { current: Practice | null; account: Account; reload: () => void }) {
  const [saved, setSaved] = useState(current);
  const [form, setForm] = useState<PracticeForm>({
    clinic: current?.clinic ?? account.provider?.organization ?? '', specialty: current?.specialty ?? '',
    area: current?.area ?? '', address: current?.address ?? account.provider?.location ?? '',
    fee: current ? String(current.feePoisha / 100) : '', active: current?.active ?? true,
  });
  const [lookup, setLookup] = useState<Lookups | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState<'locate' | 'center' | 'pin' | 'save' | null>(null);
  const [center, setCenter] = useState<PlaceMatch | null>(null);
  const [pin, setPin] = useState<Pin | null>(null);
  const pinRevision = useRef(0);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [stale, setStale] = useState(false);
  const validAddress = form.address.trim().length >= 6 && form.area.trim().length >= 2;
  const unchangedLocation = saved && form.address.trim() === saved.address && form.area.trim() === saved.area;
  const candidate = lookup && selected !== null ? lookup.matches[selected] : null;
  const canSave = Boolean(candidate || (!center && unchangedLocation));

  const movePin = useCallback((next: Pin) => {
    pinRevision.current++;
    setPin(next); setLookup(null); setSelected(null); setError(''); setStatus('');
  }, []);

  function closeMap() {
    pinRevision.current++;
    setCenter(null); setPin(null); setLookup(null); setSelected(null);
  }

  async function openMap() {
    setBusy('center'); setError(''); setStatus(''); closeMap();
    try {
      const result = await request<{ center: PlaceMatch }>('/doctor-practice/map-center', { body: { area: form.area.trim() } });
      setCenter(result.center);
    } catch (failure) {
      setError(messageFor(failure));
    } finally {
      setBusy(null);
    }
  }

  async function confirmPin() {
    if (!pin || busy || !validAddress) return;
    const revision = pinRevision.current;
    setBusy('pin'); setError(''); setStatus('');
    try {
      const result = await request<Lookups>('/doctor-practice/locations/pin', {
        body: { ...pin, area: form.area.trim(), address: form.address.trim() },
      });
      if (pinRevision.current !== revision) return;
      setLookup(result); setSelected(0);
      setStatus('Pin confirmed. Save the listing to keep this location.');
    } catch (failure) {
      if (pinRevision.current === revision) setError(messageFor(failure));
    } finally {
      setBusy(null);
    }
  }

  function setField<K extends keyof PracticeForm>(key: K, value: PracticeForm[K]) {
    setForm(previous => ({ ...previous, [key]: value }));
    setStatus('');
    setError('');
    if (key === 'address' || key === 'area') closeMap();
  }

  async function resolveAddress() {
    setBusy('locate'); setError(''); setStatus(''); closeMap();
    try {
      setLookup(await request<Lookups>('/doctor-practice/locations',
        { body: { area: form.area.trim(), address: form.address.trim() } }));
    } catch (failure) {
      setError(messageFor(failure));
    } finally {
      setBusy(null);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || busy || stale) return;
    const fee = form.fee.trim();
    if (!/^\d+(?:\.\d{1,2})?$/.test(fee) || Number(fee) > 100_000) {
      setError('Enter a fee between ৳0 and ৳100,000 with up to two decimal places.');
      return;
    }
    setBusy('save'); setError(''); setStatus('');
    try {
      const { practice } = await request<{ practice: Practice }>('/doctor-practice', { method: 'PATCH', body: {
        clinic: form.clinic, specialty: form.specialty, area: form.area, address: form.address,
        feePoisha: Math.round(Number(fee) * 100), active: form.active, expectedRevision: saved?.revision ?? 0,
        ...(lookup && selected !== null && { selection: { lookupId: lookup.lookupId, index: selected } }),
      } });
      setSaved(practice); closeMap();
      setForm({ clinic: practice.clinic, specialty: practice.specialty, area: practice.area,
        address: practice.address, fee: String(practice.feePoisha / 100), active: practice.active });
      setStatus(practice.active ? 'Practice listing published.' : 'Practice saved and hidden from the directory.');
    } catch (failure) {
      setError(messageFor(failure));
      if (failure instanceof RequestError && failure.status === 409) setStale(true);
    } finally {
      setBusy(null);
    }
  }

  return <form className="doctor-editor" onSubmit={save}>
    <fieldset className="doctor-editor-fields" disabled={Boolean(busy) || stale}>
      <div className="doctor-editor-panel">
        <h2>Practice details</h2>
        <div className="doctor-editor-grid">
          <label>Clinic or practice name<input required minLength={2} maxLength={100} value={form.clinic}
            onChange={event => setField('clinic', event.target.value)} /></label>
          <label>Specialty<input required minLength={2} maxLength={80} value={form.specialty} placeholder="e.g. Dermatology"
            onChange={event => setField('specialty', event.target.value)} /></label>
          <label>Consultation fee (BDT)<input required type="number" min="0" max="100000" step="0.01" inputMode="decimal" value={form.fee}
            onChange={event => setField('fee', event.target.value)} /></label>
          <label className="doctor-toggle"><input type="checkbox" checked={form.active}
            onChange={event => setField('active', event.target.checked)} /><span><strong>Visible to patients</strong><small>Show this practice in the public directory after saving.</small></span></label>
        </div>
      </div>
      <div className="doctor-editor-panel">
        <h2>Confirm the practice location</h2>
        <p>Enter a public clinic address. Check the result before publishing it to the map.</p>
        <div className="doctor-editor-grid doctor-editor-address">
          <label>Practice area<input required minLength={2} maxLength={90} value={form.area} placeholder="e.g. Dhanmondi, Dhaka"
            onChange={event => setField('area', event.target.value)} /></label>
          <label>Street address<input required minLength={6} maxLength={180} value={form.address} placeholder="Building and road"
            onChange={event => setField('address', event.target.value)} /></label>
        </div>
        <div className="doctor-filter-actions">
          <button type="button" className="button secondary" disabled={!validAddress || Boolean(busy)} onClick={resolveAddress}>
            {busy === 'locate' ? 'Finding the address…' : 'Find address on map'}
          </button>
          {!center ? <button type="button" className="button secondary" disabled={!validAddress || Boolean(busy)} onClick={openMap}>
            {busy === 'center' ? 'Opening the map…' : 'Choose on map'}
          </button> : <button type="button" className="button secondary" onClick={closeMap}>Close map</button>}
        </div>
        {unchangedLocation && !lookup && !center && <p className="doctor-confirmed"><CareIcon kind="shield" />
          <span>Confirmed location · {saved?.confirmedAddress}</span></p>}
        {center && <Suspense fallback={<p role="status">Opening the map…</p>}>
          <PracticePinPicker center={center} onPin={movePin} busy={Boolean(busy)} />
          <p><strong>Practice address</strong> {form.address}, {form.area}</p>
          {pin && <p><strong>Selected pin</strong> {pin.latitude.toFixed(6)}, {pin.longitude.toFixed(6)}</p>}
          {candidate && <p className="doctor-confirmed"><CareIcon kind="pin" /> <span>Nearest mapped address · {candidate.label}</span></p>}
          <button className="button secondary" type="button" disabled={!pin || Boolean(busy) || Boolean(candidate)} onClick={confirmPin}>
            {busy === 'pin' ? 'Checking pin…' : candidate ? 'Pin confirmed' : 'Confirm pin'}
          </button>
        </Suspense>}
        {lookup && !center && <fieldset className="doctor-location-choices">
          <legend>Choose the result that matches your practice</legend>
          {lookup.matches.map((match, index) => <label className="doctor-location-choice" key={`${match.latitude},${match.longitude}`}>
            <input type="radio" name="practice-location" checked={index === selected} onChange={() => setSelected(index)} />
            <span><strong>{match.label}</strong><small>{match.kind === 'street' ? 'Street-level match' : 'Practice address match'}</small></span>
          </label>)}
        </fieldset>}
        {lookup && candidate && !center && <PracticeMap key={`${lookup.lookupId}/${selected}`}
          src={`/api/v1/doctor-practice/locations/${lookup.lookupId}/${selected}/map`} address={candidate.label} />}
      </div>
    </fieldset>
    {error && <p className="doctor-feedback" role="alert">{error}</p>}
    {status && <p className="doctor-confirmed" role="status">{status}</p>}
    <div className="doctor-editor-actions">
      <button className="button" type="submit" disabled={!canSave || Boolean(busy) || stale}>
        {busy === 'save' ? 'Saving…' : form.active ? 'Save and publish' : 'Save as hidden'}
      </button>
      {stale && <button type="button" className="button secondary" onClick={reload}>Reload listing</button>}
      {!canSave && <p>Select an address match or confirm a map pin to save your listing.</p>}
    </div>
  </form>;
}

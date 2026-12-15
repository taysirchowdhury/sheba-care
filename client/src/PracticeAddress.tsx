import { useEffect, useState, type FormEvent } from "react";
import { api, type Place, type Practice } from "./api";
import DoctorMap from "./Map";
import "./sheba.css";

const labels = {
  doctorName: "Doctor name",
  specialty: "Specialty",
  clinicName: "Clinic name",
  fee: "Consultation fee (৳)",
  publicPhone: "Public phone (optional)",
  area: "Practice area",
  address: "Street address",
};

type Form = Record<keyof typeof labels, string>;
const empty = Object.fromEntries(Object.keys(labels).map(k => [k, ""])) as Form;

type ExistingPractice = Practice & { address?: string };

export default function PracticeAddress() {
  const [form, setForm] = useState<Form>(empty);
  const [places, setPlaces] = useState<Place[]>([]);
  const [chosen, setChosen] = useState<Place>();
  const [existingCoords, setExistingCoords] = useState<{ lat: number; lng: number; formatted: string }>();
  const [addressDirty, setAddressDirty] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<ExistingPractice | null>("/practices/mine")
      .then(d => {
        if (!d) return;
        setForm(
          Object.fromEntries(
            Object.keys(labels).map(k => [k, String((d as Record<string, unknown>)[k] ?? "")])
          ) as Form
        );
        if (d.location?.coordinates?.length === 2) {
          setExistingCoords({
            lng: d.location.coordinates[0],
            lat: d.location.coordinates[1],
            formatted: d.formattedAddress || d.address || `${d.clinicName}, ${d.area}`,
          });
        }
      })
      .catch(e => setMsg(e.message));
  }, []);

  const change = (k: keyof Form, v: string) => {
    setForm(f => ({ ...f, [k]: v }));
    if (k === "address" || k === "area") {
      setPlaces([]);
      setChosen(undefined);
      setAddressDirty(true);
    }
  };

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setMsg("");
    try {
      await task();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const find = (e: FormEvent) => {
    e.preventDefault();
    if (!form.address.trim() || !form.area.trim()) {
      setMsg("Please enter both practice area and street address before searching.");
      return;
    }
    run(async () => {
      setPlaces([]);
      setChosen(undefined);
      const results = await api<Place[]>("/practices/geocode", {
        method: "POST",
        body: JSON.stringify(form),
      });
      setPlaces(results);
      if (!results.length) {
        setMsg("No matching address found. Try including a nearby road or landmark.");
      }
    });
  };

  const save = () =>
    run(async () => {
      const payload = chosen ? { ...form, token: chosen.token } : { ...form };
      await api("/practices/mine", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      if (chosen) {
        setExistingCoords({ lat: chosen.lat, lng: chosen.lng, formatted: chosen.formatted });
        setAddressDirty(false);
      }
      setMsg("Practice saved. New or relocated practices appear in search after admin verification.");
    });

  // Allow saving if a new geocode match is selected OR if an existing practice hasn't changed its address
  const canSave = !busy && (Boolean(chosen) || (Boolean(existingCoords) && !addressDirty));
  const mapPreview = chosen ?? existingCoords;

  return (
    <main className="sheba min-h-screen p-4 md:p-10">
      <h1 className="text-3xl font-bold">Your practice location</h1>
      <p className="opacity-70 mb-6">Find your address, confirm the pin, then save.</p>

      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={find} className="card space-y-3">
          {(Object.keys(labels) as (keyof Form)[]).map(k => (
            <label key={k} className="block text-sm font-semibold">
              {labels[k]}
              <input
                className="field w-full mt-1 font-normal"
                type={k === "fee" ? "number" : k === "publicPhone" ? "tel" : "text"}
                min={k === "fee" ? 0 : undefined}
                required={k !== "publicPhone"}
                value={form[k]}
                onChange={e => change(k, e.target.value)}
              />
            </label>
          ))}
          <button
            type="submit"
            className="btn btn-dark w-full"
            disabled={busy || !form.address.trim() || !form.area.trim()}
          >
            {busy ? "Please wait…" : "Find address"}
          </button>
        </form>

        <section className="space-y-3">
          <div className="h-72 overflow-hidden rounded-3xl isolate">
            <DoctorMap
              center={mapPreview}
              pins={
                mapPreview
                  ? [
                      {
                        id: "c",
                        lat: mapPreview.lat,
                        lng: mapPreview.lng,
                        label: mapPreview.formatted,
                        active: true,
                      },
                    ]
                  : []
              }
            />
          </div>

          {places.map(p => (
            <button
              key={p.token}
              type="button"
              aria-pressed={chosen?.token === p.token}
              onClick={() => setChosen(p)}
              className={`card w-full text-left ${chosen?.token === p.token ? "card-active" : ""}`}
            >
              {p.formatted}
              <span className="block text-xs opacity-60">Match level: {p.precision}</span>
            </button>
          ))}

          {addressDirty && !chosen && (
            <p className="text-xs opacity-75">
              Address or area changed — click <strong>Find address</strong> and select a pin to confirm your new location.
            </p>
          )}

          <button type="button" className="btn btn-accent w-full" disabled={!canSave} onClick={save}>
            {chosen ? "Confirm and save location" : "Save practice details"}
          </button>

          {msg && (
            <p role="status" className="card">
              {msg}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
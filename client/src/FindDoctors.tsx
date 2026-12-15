

import { useEffect, useRef, useState, type FormEvent } from "react";
import { io } from "socket.io-client";
import { api, BASE, type Place, type Practice } from "./api";
import DoctorMap from "./Map";
import "./sheba.css";

export default function FindDoctors() {
  const [filters, setFilters] = useState({ specialties: [] as string[], areas: [] as string[] });
  const [specialty, setSpecialty] = useState("");
  const [area, setArea] = useState("");
  const [km, setKm] = useState(5);
  const [query, setQuery] = useState("");
  const [center, setCenter] = useState<{ lat: number; lng: number; name: string }>();
  const [list, setList] = useState<Practice[]>([]);
  const [active, setActive] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);

  const cardRefs = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    const socket = io(BASE);
    socket.on("practices:changed", () => setVersion(v => v + 1));
    return () => {
      socket.disconnect();
    };
  }, []);

  useEffect(() => {
    api<typeof filters>("/practices/filters")
      .then(setFilters)
      .catch(e => setError(e.message));
  }, [version]);

  useEffect(() => {
    const ctrl = new AbortController();
    const q = new URLSearchParams({
      specialty,
      area,
      ...(center && { lat: `${center.lat}`, lng: `${center.lng}`, km: `${km}` }),
    });
    setLoading(true);
    api<Practice[]>(`/practices?${q}`, { signal: ctrl.signal })
      .then(d => {
        setList(d);
        setError("");
        setLoading(false);
      })
      .catch(e => {
        if (!ctrl.signal.aborted) {
          setError(e.message);
          setList([]);
          setLoading(false);
        }
      });
    return () => ctrl.abort();
  }, [specialty, area, center, km, version]);

  // Smoothly scroll the selected doctor card into view when a map pin is clicked
  useEffect(() => {
    if (active && cardRefs.current[active]) {
      cardRefs.current[active]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [active]);

  async function findPlace(e: FormEvent) {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setNotice("Please enter a neighborhood, area, or landmark.");
      return;
    }
    setNotice("");
    try {
      const results = await api<Place[]>(`/places?text=${encodeURIComponent(trimmed)}`);
      const [p] = results;
      if (!p) {
        setNotice("Place not found. Try a nearby landmark or click directly on the map.");
        return;
      }
      setCenter({ lat: p.lat, lng: p.lng, name: p.formatted });
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  const locate = () => {
    if (!("geolocation" in navigator)) {
      setNotice("Geolocation is not supported by your browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      p => {
        setNotice("");
        setCenter({
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          name: "your current location",
        });
      },
      () => setNotice("Location access failed. Type a place or click the map.")
    );
  };

  return (
    <main className="sheba min-h-screen">
      <header className="sheba-hero px-4 pt-8 pb-10 md:px-10">
        <h1 className="text-3xl md:text-5xl font-bold max-w-2xl">Find a verified doctor near you</h1>
        <form onSubmit={findPlace} className="mt-6 flex flex-wrap gap-2 max-w-3xl">
          <input
            className="field flex-1 min-w-52"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Where are you? e.g. Mohakhali"
            aria-label="Location"
          />
          <button type="submit" className="btn btn-accent">
            Search here
          </button>
          <button type="button" onClick={locate} className="btn btn-ghost">
            Use my location
          </button>
        </form>
        {notice && (
          <p role="alert" className="mt-3 text-amber-200">
            {notice}
          </p>
        )}
      </header>

      <div className="grid gap-6 p-4 md:px-10 lg:grid-cols-2">
        <section>
          <div className="grid grid-cols-2 gap-3">
            <select
              className="field"
              value={specialty}
              onChange={e => setSpecialty(e.target.value)}
              aria-label="Specialty"
            >
              <option value="">All specialties</option>
              {filters.specialties.map(s => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              className="field"
              value={area}
              onChange={e => setArea(e.target.value)}
              aria-label="Practice area"
            >
              <option value="">All areas</option>
              {filters.areas.map(s => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Distance">
            {[2, 5, 10, 25].map(n => (
              <button
                key={n}
                type="button"
                disabled={!center}
                aria-pressed={!!center && km === n}
                onClick={() => setKm(n)}
                className="chip"
              >
                {n} km
              </button>
            ))}
            {center && (
              <button
                type="button"
                className="underline text-sm"
                onClick={() => setCenter(undefined)}
              >
                Clear location
              </button>
            )}
          </div>

          <p className="my-4 text-sm opacity-70" aria-live="polite">
            {loading
              ? "Searching…"
              : `${list.length} practice${list.length === 1 ? "" : "s"} ${
                  center
                    ? `within ${km} km of ${center.name}`
                    : "found. Choose a location to filter by distance."
                }`}
          </p>

          {error && (
            <p role="alert" className="text-red-700">
              {error}
            </p>
          )}
          {!loading && !error && !list.length && (
            <p className="card">No doctors match. Try a wider distance or another specialty.</p>
          )}

          <ul className="space-y-3">
            {list.map(p => (
              <li key={p._id}>
                <article
                  ref={el => {
                    cardRefs.current[p._id] = el;
                  }}
                  tabIndex={0}
                  onFocus={() => setActive(p._id)}
                  onClick={() => setActive(p._id)}
                  className={`card flex gap-4 cursor-pointer ${active === p._id ? "card-active" : ""}`}
                >
                  {p.distance !== undefined && (
                    <div className="ring">
                      <strong>{(p.distance / 1000).toFixed(1)}</strong>
                      <span>km</span>
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <h2 className="text-lg font-bold">{p.doctorName}</h2>
                    <p className="text-teal-700 font-semibold">{p.specialty}</p>
                    <p className="text-sm mt-1">
                      {p.clinicName}, {p.area}
                    </p>
                    <p className="text-sm opacity-70">{p.formattedAddress}</p>
                    {p.publicPhone && (
                      <a
                        className="text-sm underline"
                        href={`tel:${p.publicPhone}`}
                        onClick={e => e.stopPropagation()}
                      >
                        {p.publicPhone}
                      </a>
                    )}
                  </div>
                  <p className="text-right font-bold whitespace-nowrap">
                    ৳{p.fee}
                    <span className="block text-xs font-normal opacity-60">per visit</span>
                  </p>
                </article>
              </li>
            ))}
          </ul>
        </section>

        <aside className="h-80 lg:h-[calc(100vh-2rem)] lg:sticky lg:top-4 overflow-hidden rounded-3xl isolate">
          <DoctorMap
            center={center}
            km={center ? km : undefined}
            onPin={setActive}
            onPick={(lat, lng) =>
              setCenter({
                lat,
                lng,
                name: `selected point (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
              })
            }
            pins={list.map(p => ({
              id: p._id,
              lng: p.location.coordinates[0],
              lat: p.location.coordinates[1],
              label: p.doctorName,
              active: p._id === active,
            }))}
          />
        </aside>
      </div>
    </main>
  );
}

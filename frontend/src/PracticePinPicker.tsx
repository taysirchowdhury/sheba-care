import { useEffect, useRef, useState } from 'react';
import { divIcon, map, marker, tileLayer, type Map as LeafletMap, type Marker } from 'leaflet';
import type { PlaceMatch } from './DoctorDiscovery';
import 'leaflet/dist/leaflet.css';

export type Pin = Pick<PlaceMatch, 'latitude' | 'longitude'>;
const pinIcon = divIcon({
  className: 'practice-pin-marker', iconSize: [24, 30], iconAnchor: [12, 29],
});

export function PracticePinPicker({ center, onPin, busy }: {
  center: PlaceMatch; onPin: (pin: Pin) => void; busy: boolean;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const currentMap = useRef<LeafletMap | null>(null);
  const placeMarker = useRef<((latitude: number, longitude: number) => void) | null>(null);
  const callback = useRef(onPin);
  const blocked = useRef(busy);
  const [tiles, setTiles] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => { callback.current = onPin; blocked.current = busy; }, [onPin, busy]);

  useEffect(() => {
    if (!surface.current) return;
    let ready = false;
    let placed: Marker | undefined;
    const view = map(surface.current, { scrollWheelZoom: false, minZoom: 4, maxZoom: 19 })
      .setView([center.latitude, center.longitude], 15);
    currentMap.current = view;
    const layer = tileLayer('/api/v1/doctor-practice/tiles/{z}/{x}/{y}', {
      noWrap: true,
      attribution: '<a href="https://www.geoapify.com/" target="_blank" rel="noreferrer">Geoapify</a> &middot; &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
    });
    layer.on('tileload', () => { ready = true; setTiles('ready'); });
    layer.on('tileerror', () => { if (!ready) setTiles('error'); });
    layer.addTo(view);

    function place(latitude: number, longitude: number) {
      if (!ready || blocked.current) return;
      const coordinates = { latitude: Number(latitude.toFixed(6)), longitude: Number(longitude.toFixed(6)) };
      if (placed) {
        placed.setLatLng([coordinates.latitude, coordinates.longitude]);
      } else {
        placed = marker([coordinates.latitude, coordinates.longitude], { icon: pinIcon, draggable: true, title: 'Practice location pin' }).addTo(view);
        placed.on('dragend', () => {
          const position = placed?.getLatLng();
          if (position) place(position.lat, position.lng);
        });
      }
      callback.current(coordinates);
    }
    placeMarker.current = place;
    view.on('click', event => place(event.latlng.lat, event.latlng.lng));
    const resize = new ResizeObserver(() => view.invalidateSize({ pan: false }));
    resize.observe(surface.current);
    return () => {
      resize.disconnect();
      placeMarker.current = null;
      currentMap.current = null;
      view.remove();
    };
  }, [center.latitude, center.longitude, attempt]);

  return <section className="practice-pin-picker" aria-label="Practice map pin picker" aria-busy={busy}>
    <p>Click the clinic on the map, or pan to it and use <strong>Place pin at map center</strong>. Drag the pin to make adjustments.</p>
    <div ref={surface} className="practice-pin-surface" role="region" aria-label="Interactive clinic map" />
    {tiles === 'loading' && <p role="status">Loading map tiles…</p>}
    {tiles === 'error' && <div className="doctor-feedback" role="alert">
      Map tiles could not load. <button type="button" className="doctor-text-button" onClick={() => {
        setTiles('loading'); setAttempt(value => value + 1);
      }}>Retry map</button>
    </div>}
    <button className="button secondary" type="button" disabled={tiles !== 'ready' || busy} onClick={() => {
      const centerPoint = currentMap.current?.getCenter();
      if (centerPoint) placeMarker.current?.(centerPoint.lat, centerPoint.lng);
    }}>Place pin at map center</button>
  </section>;
}

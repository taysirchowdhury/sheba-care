import { useEffect } from "react";
import { MapContainer, TileLayer, Circle, CircleMarker, Popup, useMap, useMapEvents } from "react-leaflet";
import "leaflet/dist/leaflet.css";

export interface Pin {
  id: string;
  lat: number;
  lng: number;
  label: string;
  active?: boolean;
}

interface Props {
  center?: { lat: number; lng: number };
  km?: number;
  pins: Pin[];
  onPick?: (lat: number, lng: number) => void;
  onPin?: (id: string) => void;
}

function Controller({ center, km, onPick }: Pick<Props, "center" | "km" | "onPick">) {
  const map = useMap();

  useMapEvents({
    click: e => onPick?.(e.latlng.lat, e.latlng.lng),
  });

  // Ensure Leaflet recalculates container dimensions properly on mount/resize
  useEffect(() => {
    const timer = setTimeout(() => map.invalidateSize(), 100);
    return () => clearTimeout(timer);
  }, [map]);

  useEffect(() => {
    if (center) {
      const zoom = km && km > 10 ? 11 : km && km > 3 ? 12 : 14;
      map.flyTo(center, zoom, { duration: 0.6 });
    }
  }, [center?.lat, center?.lng, km, map]);

  return null;
}

export default function DoctorMap({ center, km, pins, onPick, onPin }: Props) {
  const apiKey = import.meta.env.VITE_GEOAPIFY_MAP_KEY;

  return (
    <MapContainer center={center ?? { lat: 23.7806, lng: 90.4074 }} zoom={12} className="h-full w-full">
      {apiKey ? (
        <TileLayer
          attribution="Powered by Geoapify | © OpenStreetMap contributors"
          url={`https://maps.geoapify.com/v1/tile/osm-bright/{z}/{x}/{y}.png?apiKey=${apiKey}`}
        />
      ) : (
        <TileLayer
          attribution="© OpenStreetMap contributors"
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
      )}

      <Controller center={center} km={km} onPick={onPick} />

      {center && km && (
        <>
          <Circle
            center={center}
            radius={km * 1000}
            pathOptions={{ color: "#0b6e69", weight: 1.5, fillOpacity: 0.07 }}
          />
          <CircleMarker
            center={center}
            radius={6}
            pathOptions={{ color: "#fff", fillColor: "#102a2c", fillOpacity: 1 }}
          />
        </>
      )}

      {pins.map(p => (
        <CircleMarker
          key={p.id}
          center={p}
          radius={p.active ? 13 : 9}
          eventHandlers={{ click: () => onPin?.(p.id) }}
          pathOptions={{
            color: "#fff",
            weight: 3,
            fillColor: p.active ? "#e8890c" : "#0b6e69",
            fillOpacity: 1,
          }}
        >
          <Popup>{p.label}</Popup>
        </CircleMarker>
      ))}
    </MapContainer>
  );
}
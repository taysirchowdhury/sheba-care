import { z } from 'zod';

export interface PlaceMatch {
  label: string;
  latitude: number;
  longitude: number;
  kind: string;
}

export class DoctorDiscoveryError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const addressTypes = new Set(['amenity', 'building', 'street']);
const areaTypes = new Set(['suburb', 'district', 'city', 'county', 'postcode']);
const geoapifyResult = z.object({
  formatted: z.string().trim().min(1).max(400),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  result_type: z.string(),
  country_code: z.literal('bd'),
});

export type FindPlaces = (text: string, mode: 'practice' | 'area', area?: string) => Promise<PlaceMatch[]>;
export type ConfirmMapPoint = (point: Pick<PlaceMatch, 'latitude' | 'longitude'>, area: string) => Promise<PlaceMatch>;
export type GetMapTile = (zoom: number, x: number, y: number) => Promise<{ bytes: Buffer; type: string }>;

function normalizeArea(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

export function matchesPracticeArea(label: string, area: string) {
  const words = ` ${normalizeArea(label)} `;
  const parts = area.split(',').map(normalizeArea).filter(part => part && part !== 'bangladesh');
  return parts.length > 0 && parts.every(part => words.includes(` ${part} `));
}
export type GetPracticeMap = (point: PlaceMatch) => Promise<{ bytes: Buffer; type: string }>;

function apiKey() {
  const key = process.env.GEOAPIFY_API_KEY?.trim();
  if (!key) throw new DoctorDiscoveryError(503, 'Location services are unavailable. Try again later.');
  return key;
}

async function geoapify(url: URL) {
  url.searchParams.set('apiKey', apiKey());
  const unavailable = () => new DoctorDiscoveryError(503, 'Location services are temporarily unavailable. Try again shortly.');
  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw unavailable();
    return response;
  } catch {
    throw unavailable();
  }
}

export function parsePlaceMatches(payload: unknown, mode: 'practice' | 'area', practiceArea?: string): PlaceMatch[] {
  const envelope = z.object({ results: z.array(z.unknown()).max(20) }).safeParse(payload);
  if (!envelope.success) throw new DoctorDiscoveryError(503, 'The location service returned an invalid response.');
  const supported = mode === 'practice' ? addressTypes : areaTypes;
  const matches: PlaceMatch[] = [];
  for (const item of envelope.data.results) {
    const result = geoapifyResult.safeParse(item);
    if (!result.success || !supported.has(result.data.result_type)) continue;
    const { formatted: label, lat: latitude, lon: longitude, result_type: kind } = result.data;
    if (practiceArea && !matchesPracticeArea(label, practiceArea)) continue;
    if (!matches.some(match => match.latitude === latitude && match.longitude === longitude)) {
      matches.push({ label, latitude, longitude, kind });
    }
  }
  return matches.slice(0, 5);
}

export const findPlaces: FindPlaces = async (text, mode, area) => {
  const url = new URL('https://api.geoapify.com/v1/geocode/search');
  url.search = new URLSearchParams({ text, format: 'json', filter: 'countrycode:bd', limit: '8', lang: 'en' }).toString();
  const response = await geoapify(url);
  return parsePlaceMatches(await response.json().catch(() => null), mode, area);
};

export const getPracticeMap: GetPracticeMap = async ({ latitude, longitude, kind }) => {
  const coords = `lonlat:${longitude},${latitude}`;
  const url = new URL('https://maps.geoapify.com/v1/staticmap');
  url.search = new URLSearchParams({
    style: 'osm-bright', width: '720', height: '450', center: coords,
    zoom: kind === 'street' ? '16' : '17', marker: `${coords};color:#06756c;size:medium`, format: 'png',
  }).toString();
  const response = await geoapify(url);
  const type = response.headers.get('content-type')?.split(';')[0];
  if (type !== 'image/png') throw new DoctorDiscoveryError(503, 'The map preview is temporarily unavailable.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 2_000_000) throw new DoctorDiscoveryError(503, 'The map preview is temporarily unavailable.');
  return { bytes, type };
};

export const confirmMapPoint: ConfirmMapPoint = async (point, area) => {
  const url = new URL('https://api.geoapify.com/v1/geocode/reverse');
  url.search = new URLSearchParams({
    lat: String(point.latitude), lon: String(point.longitude), format: 'json', lang: 'en',
  }).toString();
  const response = await geoapify(url);
  const payload = await response.json().catch(() => null);
  const envelope = z.object({ results: z.array(z.unknown()).max(20) }).safeParse(payload);
  if (!envelope.success) throw new DoctorDiscoveryError(503, 'The location service returned an invalid response.');
  // Reverse geocoding can return a nearby feature. Validate the area, then keep
  // the doctor's original coordinates rather than snapping to that feature.
  const result = geoapifyResult.safeParse(envelope.data.results[0]);
  if (!result.success || !matchesPracticeArea(result.data.formatted, area)) {
    throw new DoctorDiscoveryError(422, 'The pin could not be verified in the entered practice area. Move it or check the area.');
  }
  return { ...point, label: result.data.formatted, kind: 'manual-pin' };
};

export const getMapTile: GetMapTile = async (zoom, x, y) => {
  const url = new URL(`https://maps.geoapify.com/v1/tile/osm-bright/${zoom}/${x}/${y}.png`);
  const response = await geoapify(url);
  const type = response.headers.get('content-type')?.split(';')[0];
  if (type !== 'image/png') throw new DoctorDiscoveryError(503, 'The map tile is temporarily unavailable.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 1_000_000) throw new DoctorDiscoveryError(503, 'The map tile is temporarily unavailable.');
  return { bytes, type };
};

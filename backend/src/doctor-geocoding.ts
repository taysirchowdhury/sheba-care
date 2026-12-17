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

export type FindPlaces = (text: string, mode: 'practice' | 'area') => Promise<PlaceMatch[]>;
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

export function parsePlaceMatches(payload: unknown, mode: 'practice' | 'area'): PlaceMatch[] {
  const envelope = z.object({ results: z.array(z.unknown()).max(20) }).safeParse(payload);
  if (!envelope.success) throw new DoctorDiscoveryError(503, 'The location service returned an invalid response.');
  const supported = mode === 'practice' ? addressTypes : areaTypes;
  const matches: PlaceMatch[] = [];
  for (const item of envelope.data.results) {
    const result = geoapifyResult.safeParse(item);
    if (!result.success || !supported.has(result.data.result_type)) continue;
    const { formatted: label, lat: latitude, lon: longitude, result_type: kind } = result.data;
    if (!matches.some(match => match.latitude === latitude && match.longitude === longitude)) {
      matches.push({ label, latitude, longitude, kind });
    }
  }
  return matches.slice(0, 5);
}

export const findPlaces: FindPlaces = async (text, mode) => {
  const url = new URL('https://api.geoapify.com/v1/geocode/search');
  url.search = new URLSearchParams({ text, format: 'json', filter: 'countrycode:bd', limit: '8', lang: 'en' }).toString();
  const response = await geoapify(url);
  return parsePlaceMatches(await response.json().catch(() => null), mode);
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

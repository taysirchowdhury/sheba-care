import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmMapPoint, findPlaces, getMapTile, getPracticeMap, parsePlaceMatches } from './doctor-geocoding.ts';

const valid = { formatted: 'Clinic Road, Dhaka, Bangladesh', lat: 23.75, lon: 90.38, result_type: 'building', country_code: 'bd' };
const match = { label: valid.formatted, latitude: valid.lat, longitude: valid.lon, kind: 'building' };

test('doctor location candidates must be precise, valid Bangladesh results', () => {
  const area = { ...valid, lat: 23.76, result_type: 'suburb', formatted: 'Dhanmondi, Dhaka' };
  const payload = { results: [valid, valid, area, { ...valid, lat: 91 }, { ...valid, lon: '90.38' },
    { ...valid, country_code: 'in' }, { ...valid, formatted: '' }] };
  assert.deepEqual(parsePlaceMatches(payload, 'practice'), [match]);
  assert.deepEqual(parsePlaceMatches(payload, 'area'), [{ label: area.formatted, latitude: area.lat, longitude: area.lon, kind: 'suburb' }]);
  assert.deepEqual(parsePlaceMatches({ results: [] }, 'practice'), []);
  assert.throws(() => parsePlaceMatches({ results: null }, 'practice'), /invalid response/);
});

test('Geoapify adapters use documented endpoints and keep their key server-side', async context => {
  const original = process.env.GEOAPIFY_API_KEY;
  process.env.GEOAPIFY_API_KEY = 'test-key';
  context.after(() => {
    if (original === undefined) delete process.env.GEOAPIFY_API_KEY;
    else process.env.GEOAPIFY_API_KEY = original;
  });
  const calls: URL[] = [];
  context.mock.method(globalThis, 'fetch', async (url: URL) => {
    calls.push(new URL(url));
    return url.hostname === 'api.geoapify.com'
      ? Response.json({ results: [valid] })
      : new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } });
  });
  assert.deepEqual(await findPlaces('Clinic Road, Dhaka', 'practice'), [match]);
  assert.equal(calls[0].origin + calls[0].pathname, 'https://api.geoapify.com/v1/geocode/search');
  assert.equal(calls[0].searchParams.get('filter'), 'countrycode:bd');
  assert.equal(calls[0].searchParams.get('text'), 'Clinic Road, Dhaka');
  assert.equal(calls[0].searchParams.get('apiKey'), 'test-key');
  assert.equal((await getPracticeMap(match)).type, 'image/png');
  assert.equal(calls[1].origin + calls[1].pathname, 'https://maps.geoapify.com/v1/staticmap');
  assert.equal(calls[1].searchParams.get('center'), 'lonlat:90.38,23.75');
});

test('missing Geoapify configuration returns a clean error without making a call', async context => {
  const original = process.env.GEOAPIFY_API_KEY;
  delete process.env.GEOAPIFY_API_KEY;
  context.after(() => {
    if (original !== undefined) process.env.GEOAPIFY_API_KEY = original;
  });
  const spy = context.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected provider call'); });
  await assert.rejects(findPlaces('Clinic Road, Dhaka', 'practice'), { status: 503 });
  assert.equal(spy.mock.callCount(), 0);
});

test('address lookup rejects real-looking results outside the entered neighborhood or city', () => {
  const correct = { ...valid, formatted: 'Road 2, Dhanmondi, Dhaka, Bangladesh' };
  const wrongNeighborhood = { ...valid, formatted: 'Road 16, Mohammadpur, Dhaka, Bangladesh' };
  const wrongCity = { ...valid, formatted: 'House 6, Dhanmondi, Chattogram, Bangladesh' };
  const unrelated = { ...valid, formatted: 'Laksam College Road, Cumilla, Bangladesh' };
  assert.deepEqual(parsePlaceMatches({ results: [wrongNeighborhood, wrongCity, unrelated, correct] }, 'practice', 'Dhanmondi, Dhaka'), [
    { ...match, label: correct.formatted },
  ]);
  assert.deepEqual(parsePlaceMatches({ results: [wrongNeighborhood, wrongCity, unrelated] }, 'practice', 'Dhanmondi, Dhaka'), []);
});

test('reverse geocoding confirms the area without moving the selected pin, and tiles use the same provider', async context => {
  const original = process.env.GEOAPIFY_API_KEY;
  process.env.GEOAPIFY_API_KEY = 'test-key';
  context.after(() => {
    if (original === undefined) delete process.env.GEOAPIFY_API_KEY;
    else process.env.GEOAPIFY_API_KEY = original;
  });
  const calls: URL[] = [];
  const address = 'Road 2, Dhanmondi, Dhaka, Bangladesh';
  context.mock.method(globalThis, 'fetch', async (url: URL) => {
    calls.push(new URL(url));
    return url.hostname === 'api.geoapify.com'
      ? Response.json({ results: [{ ...valid, formatted: address }] })
      : new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } });
  });
  const pin = { latitude: 23.741234, longitude: 90.389876 };
  assert.deepEqual(await confirmMapPoint(pin, 'Dhanmondi, Dhaka'), { ...pin, label: address, kind: 'manual-pin' });
  assert.equal(calls[0].pathname, '/v1/geocode/reverse');
  assert.equal(calls[0].searchParams.get('lat'), String(pin.latitude));
  await assert.rejects(confirmMapPoint(pin, 'Uttara, Dhaka'), { status: 422 });
  assert.equal((await getMapTile(15, 120, 300)).type, 'image/png');
  assert.equal(calls[2].pathname, '/v1/tile/osm-bright/15/120/300.png');
});

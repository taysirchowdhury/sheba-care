import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore } from './auth.ts';
import { DoctorDiscoveryError } from './doctor-geocoding.ts';
import { createDoctorDiscovery } from './doctor-practice.ts';
import { connectDatabase } from './database.ts';

test('F03 publishes confirmed practices and applies role, ownership, revision and radius rules', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) {
    throw new Error('SHEBA_TEST_URI must point to an isolated loopback replica set.');
  }
  const db = await connectDatabase(uri, `sheba_care_doctor_it_${randomUUID().slice(0, 8)}`);
  try {
    const store = await createAccountStore(db);
    async function user(name: string, role: 'patient' | 'doctor', status: 'approved' | 'pending' = 'approved') {
      const account = await store.accounts.create({ name, email: `${name}@example.test`, passwordHash: 'unused', role,
        ...(role === 'doctor' && { provider: { organization: 'Test Practice', location: 'Dhaka', registration: name, status, reviews: [] } }) });
      const token = randomBytes(32).toString('base64url');
      await store.sessions.create({ _id: createHash('sha256').update(token).digest('hex'),
        accountId: account.id, expiresAt: new Date(Date.now() + 60_000) });
      return { cookie: `sheba_session=${token}`, id: account.id };
    }
    const first = await user('First', 'doctor');
    const second = await user('Second', 'doctor');
    const blocked = await user('Pending', 'doctor', 'pending');
    const patient = await user('Patient', 'patient');
    const app = express();
    const routers = await createDoctorDiscovery(db, store, async (text, mode) => {
      if (text.includes('Unknown')) return [];
      return [{ label: 'Confirmed Dhanmondi, Dhaka location', latitude: text.includes('Far') ? 24.1 : 23.75, longitude: 90.38,
        kind: mode === 'area' ? 'suburb' : 'building' }];
    }, async () => ({ bytes: Buffer.from([137, 80, 78, 71]), type: 'image/png' }), async (point) => {
      if (point.latitude < 23) throw new DoctorDiscoveryError(422, 'Pin outside the practice area.');
      return { ...point, label: 'Road 2, Dhanmondi, Dhaka', kind: 'manual-pin' };
    }, async () => ({ bytes: Buffer.from([137, 80, 78, 71]), type: 'image/png' }));
    app.use('/practice', routers.practice);
    app.use('/directory', routers.directory);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const base = `http://127.0.0.1:${address.port}`;
      async function call(path: string, cookie = '', body?: object, method = body ? 'POST' : 'GET') {
        const response = await fetch(base + path, { method, headers: {
          ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json', 'X-Sheba-Request': '1' }),
        }, ...(body && { body: JSON.stringify(body) }) });
        return { status: response.status, body: response.headers.get('content-type')?.startsWith('image/')
          ? await response.arrayBuffer() : await response.json() };
      }
      const clinic = { clinic: 'Central Care', area: 'Dhanmondi', address: '22 Clinic Road', specialty: 'Dermatology',
        feePoisha: 75000, active: true, expectedRevision: 0 };
      assert.equal((await call('/practice')).status, 401);
      assert.equal((await call('/practice', patient.cookie)).status, 403);
      assert.equal((await call('/practice', blocked.cookie)).status, 403);
      assert.equal((await call('/practice', first.cookie, clinic, 'PATCH')).status, 422);
      assert.equal((await call('/practice/locations', first.cookie, { area: clinic.area, address: 'Unknown Road' })).status, 422);

      const locate = (cookie: string, address: string) => call('/practice/locations', cookie, { address, area: clinic.area });
      const found = await locate(first.cookie, clinic.address);
      assert.equal(found.status, 200);
      const selection = { lookupId: found.body.lookupId, index: 0 };
      assert.equal((await call(`/practice/locations/${selection.lookupId}/0/map`, second.cookie)).status, 404);
      assert.equal((await call(`/practice/locations/${selection.lookupId}/0/map`, first.cookie)).status, 200);
      assert.equal((await call('/practice', second.cookie, { ...clinic, selection }, 'PATCH')).status, 422);
      assert.equal((await call('/practice', first.cookie, { ...clinic, address: 'Changed Road', selection }, 'PATCH')).status, 422);
      assert.equal((await call('/practice', first.cookie, { ...clinic, selection, latitude: 0 }, 'PATCH')).status, 400);
      assert.equal((await call('/practice', first.cookie, { ...clinic, selection }, 'PATCH')).status, 200);
      assert.equal((await call('/practice', first.cookie, { ...clinic, selection }, 'PATCH')).status, 409);

      const far = 'Far Clinic Road';
      const farLookup = await locate(second.cookie, far);
      assert.equal((await call('/practice', second.cookie, {
        ...clinic, address: far, clinic: 'Far Care', specialty: 'Pediatrics',
        selection: { lookupId: farLookup.body.lookupId, index: 0 },
      }, 'PATCH')).status, 200);
      const browse = await call('/directory');
      assert.equal(browse.status, 200);
      assert.deepEqual(browse.body.doctors.map((item: { name: string }) => item.name), ['First', 'Second']);
      assert.deepEqual(Object.keys(browse.body.doctors[0]).sort(), ['address', 'area', 'clinic', 'feePoisha', 'id', 'name', 'specialty']);
      assert.equal((await call('/directory?search=.*')).body.doctors.length, 0);
      assert.equal((await call('/directory?area=dhanmondi&specialty=dermatology')).body.doctors.length, 1);
      assert.deepEqual((await call('/directory/specialties')).body.specialties, ['Dermatology', 'Pediatrics']);
      assert.equal((await call('/directory?latitude=23.75')).status, 400);
      const nearby = await call('/directory?latitude=23.75&longitude=90.38&radiusKm=5');
      assert.equal(nearby.status, 200);
      assert.deepEqual(nearby.body.doctors.map((item: { name: string }) => item.name), ['First']);
      assert.equal(nearby.body.doctors[0].distanceMeters, 0);
      assert.equal((await call('/directory/areas?query=Dhanmondi')).body.matches[0].kind, 'suburb');
      assert.equal((await call(`/directory/${first.id}/map`)).status, 200);
      assert.equal((await call('/practice/tiles/15/1/1')).status, 401);
      assert.equal((await call('/practice/tiles/15/1/1', patient.cookie)).status, 403);
      assert.equal((await call('/practice/tiles/15/1/1', first.cookie)).status, 200);
      assert.equal((await call('/practice/tiles/4/16/1', first.cookie)).status, 400);
      const center = await call('/practice/map-center', first.cookie, { area: clinic.area });
      assert.equal(center.status, 200);
      assert.equal(center.body.center.kind, 'suburb');
      const pin = { latitude: 23.746321, longitude: 90.381234 };
      const pinBody = { ...pin, address: clinic.address, area: clinic.area };
      assert.equal((await call('/practice/locations/pin', first.cookie, { ...pinBody, latitude: 100 })).status, 400);
      assert.equal((await call('/practice/locations/pin', first.cookie, { ...pinBody, latitude: 22 })).status, 422);
      const pinned = await call('/practice/locations/pin', first.cookie, pinBody);
      assert.equal(pinned.status, 200);
      const manual = { lookupId: pinned.body.lookupId, index: 0 };
      assert.equal((await call('/practice', second.cookie, { ...clinic, expectedRevision: 1, selection: manual }, 'PATCH')).status, 422);
      const savedPin = await call('/practice', first.cookie, { ...clinic, expectedRevision: 1, selection: manual }, 'PATCH');
      assert.equal(savedPin.status, 200);
      assert.equal(savedPin.body.practice.matchKind, 'manual-pin');
      assert.deepEqual(savedPin.body.practice.location.coordinates, [pin.longitude, pin.latitude]);
      const persisted = await call('/practice', first.cookie);
      assert.deepEqual(persisted.body.practice.location.coordinates, [pin.longitude, pin.latitude]);
      assert.equal((await call('/practice', first.cookie, { ...clinic, active: false, expectedRevision: 2 }, 'PATCH')).status, 200);
      assert.equal((await call(`/directory/${first.id}/map`)).status, 404);
      assert.equal((await call('/directory')).body.doctors.length, 1);
      await store.accounts.updateOne({ _id: second.id }, { $set: { 'provider.status': 'suspended' } });
      assert.equal((await call('/practice', second.cookie)).status, 403);
      assert.equal((await call('/directory')).body.doctors.length, 0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    try { await db.dropDatabase(); } finally { await db.close(); }
  }
});

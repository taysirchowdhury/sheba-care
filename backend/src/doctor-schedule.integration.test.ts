import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore, createAuthRouter } from './auth.ts';
import { consultationDateAfter } from './consultation-rules.ts';
import { connectDatabase } from './database.ts';
import { createConsultationSchedules } from './doctor-schedule.ts';

test('F06 protects doctor schedules and history, and exposes current public availability', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) {
    throw new Error('SHEBA_TEST_URI must point to an isolated loopback replica set.');
  }
  const db = await connectDatabase(uri, `sheba_care_schedule_it_${randomUUID().slice(0, 8)}`);
  try {
    const store = await createAccountStore(db);
    async function user(name: string, role: 'doctor' | 'patient', status: 'approved' | 'pending' = 'approved') {
      const account = await store.accounts.create({ name, role, email: `${name}@example.test`, passwordHash: 'unused',
        ...(role === 'doctor' && { provider: { organization: 'Test Practice', location: 'Dhaka', registration: name, status, reviews: [] } }) });
      const token = randomBytes(32).toString('base64url');
      await store.sessions.create({ _id: createHash('sha256').update(token).digest('hex'), accountId: account.id,
        expiresAt: new Date(Date.now() + 60_000) });
      return { id: account.id, cookie: `sheba_session=${token}` };
    }
    const first = await user('First', 'doctor');
    const second = await user('Second', 'doctor');
    const pending = await user('Pending', 'doctor', 'pending');
    const patient = await user('Patient', 'patient');
    const app = express();
    const now = new Date('2026-12-18T11:00:00Z');
    const schedule = await createConsultationSchedules(db, store, () => now);
    app.use('/auth', createAuthRouter(store));
    app.use('/schedule', schedule.doctor);
    app.use('/availability', schedule.availability);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const base = `http://127.0.0.1:${address.port}`;
      async function call(path: string, cookie = '', body?: object) {
        const response = await fetch(base + path, { method: body ? 'PATCH' : 'GET', headers: {
          ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json', 'X-Sheba-Request': '1' }),
        }, ...(body && { body: JSON.stringify(body) }) });
        return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
      }
      const hours = { day: 6, start: '09:00', end: '11:00', slotMinutes: 30, capacity: 2 };
      const input = { expectedRevision: 0, published: true, reason: 'Set Saturday hours', windows: [hours], closures: [] };
      const date = '2026-12-19';
      const browse = `/availability/${first.id}?date=${date}`;

      assert.equal((await call('/schedule')).status, 401);
      assert.equal((await call('/schedule', patient.cookie)).status, 403);
      assert.equal((await call('/schedule', pending.cookie)).status, 403);
      assert.equal((await call('/schedule', first.cookie, input)).status, 422);
      assert.equal((await call(browse)).status, 404);

      await store.accounts.updateOne({ _id: first.id }, { $set: { doctorPractice: {
        clinic: 'Central Care', specialty: 'Dermatology', area: 'Dhanmondi', address: '22 Clinic Road', feePoisha: 75000,
        active: true, revision: 1, location: { type: 'Point', coordinates: [90.38, 23.75] },
        matchKind: 'building', confirmedAddress: '22 Clinic Road', updatedAt: now,
      } } });
      assert.equal((await call(browse)).body.published, false);
      assert.equal((await call('/schedule', first.cookie, { ...input, doctorId: second.id })).status, 422);
      const edits = await Promise.all([call('/schedule', first.cookie, input), call('/schedule', first.cookie, input)]);
      assert.deepEqual(edits.map(edit => edit.status).sort(), [200, 409]);
      assert.equal((await call('/schedule', second.cookie)).body.schedule.revision, 0);
      assert.deepEqual((await call('/schedule/history', second.cookie)).body.entries, []);
      assert.equal((await call('/schedule/history', first.cookie)).body.entries[0].reason, input.reason);
      assert.equal((await call('/schedule', first.cookie, { ...input, expectedRevision: 1 })).body.schedule.revision, 1);
      assert.equal((await call('/schedule/history', first.cookie)).body.entries.length, 1);

      const exposed = await call(browse);
      assert.equal(exposed.status, 200);
      assert.equal(exposed.cache, 'no-store');
      assert.deepEqual(Object.keys(exposed.body.doctor).sort(), ['address', 'area', 'clinic', 'feePoisha', 'id', 'name', 'specialty']);
      assert.equal(exposed.body.slots.length, 4);
      assert.deepEqual((await call(`/availability/${first.id}?date=2026-12-20`)).body.slots, []);
      assert.equal((await call(`/availability/${first.id}?date=2026-12-17`)).status, 400);
      assert.equal((await call(`/availability/${first.id}?date=2027-04-01`)).status, 400);

      const committed = exposed.body.slots[0];
      await schedule.Commitments.create({ _id: 'confirmed-booking', doctorId: first.id, startAt: committed.startAt, endAt: committed.endAt, seats: 2 });
      const change = { ...input, expectedRevision: 1, reason: 'Adjust clinic availability' };
      assert.equal((await call('/schedule', first.cookie, { ...change, published: false })).status, 409);
      assert.equal((await call('/schedule', first.cookie, { ...change, windows: [{ ...hours, capacity: 1 }] })).status, 409);
      assert.equal((await call('/schedule', first.cookie, { ...change, windows: [{ ...hours, start: '09:30' }] })).status, 409);
      assert.equal((await call('/schedule/history', first.cookie)).body.entries.length, 1);
      const saved = await call('/schedule', first.cookie, { ...change, closures: [
        { fromDate: date, fromTime: '09:30', toDate: date, toTime: '10:00', reason: 'Break' },
      ] });
      assert.equal(saved.status, 200);
      assert.equal(saved.body.schedule.revision, 2);
      const updated = await call(browse);
      assert.equal(updated.body.slots.length, 2);
      assert.equal(updated.body.slots[0].startAt, '2026-12-19T04:00:00.000Z');
      const { entries } = (await call('/schedule/history', first.cookie)).body;
      assert.equal(entries[0].before.closures.length, 0);
      assert.equal(entries[0].after.closures.length, 1);
      assert.equal(entries[0].actorId, undefined);

      const reason = '\u09ac'.repeat(240);
      const largeSchedule = {
        expectedRevision: 0, published: false, reason,
        windows: Array.from({ length: 28 }, (_, index) => ({
          ...hours, day: Math.floor(index / 4), start: `0${index % 4}:00`, end: `0${index % 4 + 1}:00`,
        })),
        closures: Array.from({ length: 40 }, (_, index) => {
          const day = consultationDateAfter(date, index);
          return { fromDate: day, toDate: day, fromTime: '09:30', toTime: '10:00', reason };
        }),
      };
      assert.ok(Buffer.byteLength(JSON.stringify(largeSchedule)) > 30 * 1024);
      assert.equal((await call('/schedule', second.cookie, largeSchedule)).status, 200);
      const reloaded = (await call('/schedule', second.cookie)).body.schedule;
      assert.equal(reloaded.revision, 1);
      assert.deepEqual(reloaded.windows, largeSchedule.windows);
      assert.deepEqual(reloaded.closures, largeSchedule.closures);
      assert.equal((await call('/schedule', second.cookie, { ...largeSchedule, expectedRevision: 1, reason: 'x'.repeat(41 * 1024) })).status, 413);
      assert.equal((await call('/auth/session', second.cookie, largeSchedule)).status, 413);
      assert.equal((await call('/schedule/history', second.cookie)).body.entries.length, 1);

      await store.accounts.updateOne({ _id: first.id }, { $set: { 'doctorPractice.active': false } });
      assert.equal((await call(browse)).status, 404);
      await store.accounts.updateOne({ _id: first.id }, { $set: { 'doctorPractice.active': true, 'provider.status': 'suspended' } });
      assert.equal((await call(browse)).status, 404);
      assert.equal((await call('/schedule', first.cookie)).status, 403);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    try { await db.dropDatabase(); } finally { await db.close(); }
  }
});

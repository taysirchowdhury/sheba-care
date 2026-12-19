import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createAccountStore } from './auth.ts';
import { connectDatabase } from './database.ts';
import { createConsultationSchedules } from './doctor-schedule.ts';
import { createAppointments } from './appointments.ts';

test('F07 serializes booking, release, moves and F06 edits, protects private records and replays requests', async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) throw new Error('Use an isolated loopback replica set.');
  const db = await connectDatabase(uri, 'sheba_care_appt_it_' + randomUUID().slice(0, 8));
  try {
    const accounts = await createAccountStore(db);
    let now = new Date('2026-12-18T12:00:00.000Z');
    async function user(name: string, role: 'doctor' | 'patient', status: 'approved' | 'pending' = 'approved') {
      const account = await accounts.accounts.create({ name, role, email: name + '@example.test', passwordHash: 'unused',
        ...(role === 'doctor' && { provider: { organization: name + ' Clinic', location: 'Dhaka', registration: name, status, reviews: [] },
          doctorPractice: { clinic: name + ' Clinic', specialty: 'Dermatology', area: 'Dhanmondi', address: 'Test clinic street', feePoisha: 75000,
            active: true, revision: 1, location: { type: 'Point', coordinates: [90.38, 23.75] }, matchKind: 'building', confirmedAddress: 'Test clinic street', updatedAt: now } }) });
      const token = randomBytes(32).toString('base64url');
      await accounts.sessions.create({ _id: createHash('sha256').update(token).digest('hex'), accountId: account.id, expiresAt: new Date(Date.now() + 300_000) });
      return { id: account.id, name, cookie: 'sheba_session=' + token };
    }
    const doc = await user('Doctor', 'doctor'), other = await user('Other', 'doctor'), pending = await user('Pending', 'doctor', 'pending');
    const a = await user('PatientA', 'patient'), b = await user('PatientB', 'patient'), c = await user('PatientC', 'patient');
    const schedules = await createConsultationSchedules(db, accounts, () => now);
    const bookings = await createAppointments(db, accounts, schedules, () => now);
    const app = express();
    app.use('/schedule', schedules.doctor); app.use('/availability', schedules.availability);
    app.use('/appointments', bookings.patient); app.use('/doctor-appointments', bookings.doctor);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      const base = 'http://127.0.0.1:' + address.port;
      async function call(path: string, cookie = '', body?: object, method = body ? 'POST' : 'GET') {
        const response = await fetch(base + path, { method, headers: { ...(cookie && { Cookie: cookie }),
          ...(body && { 'Content-Type': 'application/json', 'X-Sheba-Request': '1' }) }, ...(body && { body: JSON.stringify(body) }) });
        return { status: response.status, body: await response.json() };
      }
      const date = '2026-12-19', browse = '/availability/' + doc.id + '?date=' + date;
      const hours = { day: 6, start: '09:00', end: '11:00', slotMinutes: 30, capacity: 1 };
      const plan = { expectedRevision: 0, published: true, reason: 'Publish hours', windows: [hours, { ...hours, start: '11:00', end: '12:00', capacity: 2 }], closures: [] };
      assert.equal((await call('/schedule', doc.cookie, plan, 'PATCH')).status, 200);
      const publicSlots = async () => (await call(browse)).body.slots as { startAt: string; endAt: string; remaining: number }[];
      const slots = await publicSlots(); assert.equal(slots.length, 6);
      const payload = (slot: typeof slots[number], extras = {}) => ({ doctorId: doc.id, startAt: slot.startAt, endAt: slot.endAt, expectedFeePoisha: 75000, requestKey: randomUUID(), ...extras });
      assert.equal((await call('/appointments')).status, 401);
      assert.equal((await call('/appointments', doc.cookie)).status, 403);
      assert.equal((await call('/doctor-appointments', pending.cookie)).status, 403);
      assert.equal((await call('/appointments', a.cookie, payload(slots[0], { expectedFeePoisha: 1 }))).status, 409);
      assert.equal((await call('/appointments', a.cookie, payload(slots[0], { endAt: slots[1].endAt }))).status, 409);
      assert.equal((await call('/appointments', a.cookie, payload(slots[0], { startAt: now.toISOString() }))).status, 409);
      assert.equal((await call('/appointments', a.cookie, payload(slots[0], { doctorId: pending.id }))).status, 409);
      await accounts.accounts.updateOne({ _id: doc.id }, { $set: { 'doctorPractice.active': false } });
      assert.equal((await call('/appointments', a.cookie, payload(slots[0]))).status, 409);
      await accounts.accounts.updateOne({ _id: doc.id }, { $set: { 'doctorPractice.active': true } });
      const inputs = [payload(slots[0]), payload(slots[0])], people = [a, b];
      const race = await Promise.all(people.map((person, i) => call('/appointments', person.cookie, inputs[i])));
      assert.deepEqual(race.map(x => x.status).sort(), [201, 409]);
      const winnerIndex = race.findIndex(x => x.status === 201), winner = people[winnerIndex], loser = people[1 - winnerIndex];
      const won = race[winnerIndex].body.appointment;
      assert.equal(won.status, 'confirmed'); assert.match(won.reference, /^SC-A-/);
      assert.equal(won.practice.feePoisha, 75000);
      assert.equal(won.patientId, undefined); assert.equal(won.patientName, undefined);
      assert.equal(await bookings.Appointments.countDocuments(), 1);
      assert.equal(await schedules.Commitments.countDocuments(), 1);
      assert.equal((await publicSlots()).some(slot => slot.startAt === slots[0].startAt), false);
      const replay = await call('/appointments', winner.cookie, inputs[winnerIndex]);
      assert.equal(replay.status, 200); assert.equal(replay.body.appointment.reference, won.reference);
      assert.equal((await call('/appointments', winner.cookie, { ...inputs[winnerIndex], startAt: slots[1].startAt })).status, 409);
      assert.equal((await call('/appointments/' + won.reference, loser.cookie)).status, 404);
      assert.equal((await call('/doctor-appointments/' + won.reference, other.cookie)).status, 404);
      assert.equal((await call('/doctor-appointments?date=' + date, doc.cookie)).body.appointments[0].patientName, winner.name);
      assert.equal((await call('/doctor-appointments?date=' + date, other.cookie)).body.appointments.length, 0);

      const occupied = await call('/appointments', loser.cookie, payload(slots[1]));
      assert.equal(occupied.status, 201);
      const move = (slot: typeof slots[number], revision = 1) => ({ startAt: slot.startAt, endAt: slot.endAt, expectedRevision: revision, requestKey: randomUUID() });
      const moveUrl = '/appointments/' + won.reference + '/reschedule';
      assert.equal((await call(moveUrl, winner.cookie, move(slots[1]))).status, 409);
      assert.equal((await call('/appointments/' + won.reference, winner.cookie)).body.appointment.startAt, slots[0].startAt);
      assert.equal((await call('/schedule', doc.cookie, { ...plan, expectedRevision: 1, published: false }, 'PATCH')).status, 409);
      await accounts.accounts.updateOne({ _id: doc.id }, { $set: { 'doctorPractice.feePoisha': 90000 } });
      const moveInput = move(slots[2]);
      const moved = await call(moveUrl, winner.cookie, moveInput);
      assert.equal(moved.status, 200); assert.equal(moved.body.appointment.revision, 2); assert.equal(moved.body.appointment.practice.feePoisha, 75000);
      assert.equal((await call(moveUrl, winner.cookie, moveInput)).body.appointment.revision, 2);
      assert.equal((await call(moveUrl, winner.cookie, move(slots[3]))).status, 409);
      assert.equal((await publicSlots()).some(slot => slot.startAt === slots[0].startAt), true);
      assert.equal((await publicSlots()).some(slot => slot.startAt === slots[2].startAt), false);
      const cancel = { expectedRevision: 2, requestKey: randomUUID() };
      assert.equal((await call('/doctor-appointments/' + won.reference + '/cancel', doc.cookie, cancel)).status, 422);
      const cancelUrl = '/appointments/' + won.reference + '/cancel';
      assert.equal((await call(cancelUrl, loser.cookie, cancel)).status, 404);
      assert.equal((await call(cancelUrl, winner.cookie, cancel)).body.appointment.status, 'cancelled');
      assert.equal((await call(cancelUrl, winner.cookie, cancel)).status, 200);
      assert.equal((await call(cancelUrl, winner.cookie, { ...cancel, requestKey: randomUUID() })).status, 200);
      const history = (await call('/appointments/' + won.reference, winner.cookie)).body;
      assert.deepEqual(history.events.map((event: { action: string }) => event.action), ['cancelled', 'rescheduled', 'booked']);
      assert.equal(history.events[0].appointmentId, undefined);
      assert.equal(await schedules.Commitments.countDocuments(), 1);
      assert.equal((await call('/appointments?status=cancelled', winner.cookie)).body.appointments.length, 1);

      const doubleInput = payload(slots[4], { expectedFeePoisha: 90000 });
      const double = await Promise.all([call('/appointments', c.cookie, doubleInput), call('/appointments', c.cookie, doubleInput)]);
      assert.deepEqual(double.map(x => x.status).sort(), [200, 201]);
      const secondRef = double[0].body.appointment.reference;
      assert.equal(secondRef, double[1].body.appointment.reference);
      assert.equal((await call('/appointments', c.cookie, { ...doubleInput, requestKey: randomUUID() })).status, 409);
      assert.equal((await publicSlots()).find(slot => slot.startAt === slots[4].startAt)?.remaining, 1);
      const docCancel = await call('/doctor-appointments/' + secondRef + '/cancel', doc.cookie, { expectedRevision: 1, requestKey: randomUUID(), reason: 'Clinic maintenance' });
      assert.equal(docCancel.body.appointment.status, 'cancelled');
      assert.equal((await call('/appointments/' + secondRef, c.cookie)).body.events[0].reason, 'Clinic maintenance');

      const closure = { ...plan, expectedRevision: 1, reason: 'Emergency closure', closures: [{ fromDate: date, toDate: date, fromTime: '10:30', toTime: '11:00', reason: 'Closure test' }] };
      const concurrent = await Promise.all([call('/appointments', c.cookie, payload(slots[3], { expectedFeePoisha: 90000 })), call('/schedule', doc.cookie, closure, 'PATCH')]);
      assert.ok((concurrent[0].status === 201 && concurrent[1].status === 409) || (concurrent[0].status === 409 && concurrent[1].status === 200));
      assert.equal((await publicSlots()).some(slot => slot.startAt === slots[3].startAt), false);
      await accounts.accounts.updateOne({ _id: doc.id }, { $set: { 'doctorPractice.active': false } });
      assert.equal((await call(browse)).status, 404);
      assert.equal((await call('/appointments/' + won.reference, winner.cookie)).status, 200);
      assert.equal((await call('/doctor-appointments?date=' + date, doc.cookie)).status, 200);
      now = new Date(slots[1].startAt);
      assert.equal((await call('/appointments/' + occupied.body.appointment.reference + '/cancel', loser.cookie, { expectedRevision: 1, requestKey: randomUUID() })).status, 409);
      assert.equal((await call('/appointments?status=past', loser.cookie)).body.appointments[0].stage, 'started');
      assert.equal(await bookings.Appointments.countDocuments({ status: 'confirmed' }), await schedules.Commitments.countDocuments());
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  } finally { try { await db.dropDatabase(); } finally { await db.close(); } }
});

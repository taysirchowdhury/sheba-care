import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { connectDatabase } from './database.ts';

test('hosted API session and direct Socket.IO grants preserve private order rooms', { timeout: 70_000 }, async () => {
  const uri = process.env.SHEBA_TEST_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/\?replicaSet=\w+$/.test(uri)) throw new Error('Use an isolated loopback replica set.');
  const dbName = 'sheba_care_deploy_it_' + randomUUID().slice(0, 8);
  const db = await connectDatabase(uri, dbName);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const origin = 'https://frontend.example.test';
  const base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port), APP_ORIGIN: origin,
      MONGODB_URI: uri, MONGODB_DB: dbName, RENDER: 'false', GEMINI_API_KEY: '', GEOAPIFY_API_KEY: '',
      SHURJOPAY_SANDBOX_USERNAME: '', SHURJOPAY_SANDBOX_PASSWORD: '', SHURJOPAY_SANDBOX_PREFIX: '' },
    stdio: 'pipe',
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const sockets: Socket[] = [];
  try {
    let healthy = false;
    for (let i = 0; i < 150; ++i) {
      if (child.exitCode !== null) break;
      try { healthy = (await fetch(base + '/api/v1/health')).ok; } catch { /* booting */ }
      if (healthy) break;
      await delay(200);
    }
    assert.ok(healthy, 'Production server did not start: ' + logs);
    async function call(path: string, cookie = '', body?: object, requestOrigin = origin) {
      const response = await fetch(base + '/api/v1/auth' + path, {
        method: body ? 'POST' : 'GET',
        headers: { Cookie: cookie, Origin: requestOrigin, ...(body && { 'Content-Type': 'application/json', 'X-Sheba-Request': '1' }) },
        ...(body && { body: JSON.stringify(body) }),
      });
      return { status: response.status, headers: response.headers, data: response.status === 204 ? null : await response.json() };
    }
    async function patient(name: string) {
      const email = name.toLowerCase().replace(/ /g, '.') + '@example.test';
      const result = await call('/signup', '', { email, name, password: 'Synthetic-only-password!42' });
      assert.equal(result.status, 201);
      const header = result.headers.get('set-cookie')!;
      assert.match(header, /HttpOnly/i);
      assert.match(header, /Secure/i);
      assert.match(header, /SameSite=Lax/i);
      assert.equal(result.headers.get('cache-control'), 'no-store');
      const cookie = header.split(';')[0];
      const account = await db.db!.collection('auth_accounts').findOne({ email });
      assert.ok(account);
      assert.equal((await call('/session', cookie)).data.account.name, name);
      return { cookie, id: account._id.toString() };
    }
    const alice = await patient('Alice Patient');
    const bob = await patient('Bob Patient');
    const charlie = await patient('Charlie Patient');
    const grantFor = async (cookie: string) => {
      const result = await call('/socket-grant', cookie, {});
      assert.equal(result.status, 200);
      return result.data.grant as string | null;
    };
    assert.equal(await grantFor(''), null);
    assert.equal((await call('/socket-grant', alice.cookie, {}, 'https://wrong.example.test')).status, 403);
    const aliceGrant = await grantFor(alice.cookie);
    const bobGrant = await grantFor(bob.cookie);
    assert.ok(aliceGrant && bobGrant);
    assert.ok(!alice.cookie.includes(aliceGrant));
    async function connect(grant?: string, cookie?: string, from = origin) {
      const socket = io(base, { transports: ['websocket'], reconnection: false, forceNew: true, timeout: 3500,
        extraHeaders: { Origin: from, ...(cookie && { Cookie: cookie }) }, auth: grant ? { grant } : {} });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      return socket;
    }
    const a = await connect(aliceGrant);
    const b = await connect(bobGrant);
    const replay = await connect(aliceGrant);
    const cookieOnly = await connect(undefined, alice.cookie);
    const anonymous = await connect();
    const revoked = await grantFor(charlie.cookie);
    assert.ok(revoked);
    assert.equal((await call('/logout', charlie.cookie, {})).status, 204);
    assert.equal(await grantFor(charlie.cookie), null);
    const stale = await connect(revoked);
    const received = new Map<Socket, number>();
    for (const socket of [a,b,replay,cookieOnly,anonymous,stale]) socket.on('pickup-orders:changed', () => received.set(socket, (received.get(socket) ?? 0) + 1));
    await assert.rejects(connect(undefined, undefined, 'https://wrong.example.test'));
    // Isolated database only: synthetic collection changes exercise the actual production change-stream
    // and room delivery without creating medical records or using a payment provider.
    await delay(800);
    await db.db!.collection('pickup_orders').insertOne({ accountId: alice.id, pharmacyId: 'none', reference: 'SOCKET-CHECK', status: 'pending' });
    for (let i = 0; i < 50 && !received.get(a); ++i) await delay(100);
    await delay(350);
    assert.equal(received.get(a), 1, 'The authenticated owner receives the invalidation.');
    for (const socket of [b,replay,cookieOnly,anonymous,stale]) assert.equal(received.get(socket) ?? 0, 0, 'Private event must not reach an unauthorized connection.');
    // The other patient's own event still arrives.
    await db.db!.collection('pickup_orders').insertOne({ accountId: bob.id, pharmacyId: 'none', reference: 'SOCKET-CHECK-B', status: 'pending' });
    for (let i = 0; i < 50 && !received.get(b); ++i) await delay(100);
    assert.equal(received.get(b), 1);
    assert.equal(received.get(a), 1);
  } finally {
    for (const socket of sockets) socket.disconnect();
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await Promise.race([exited, delay(3000)]);
      if (child.exitCode === null) { child.kill('SIGKILL'); await exited; }
    }
    await db.dropDatabase();
    await db.close();
  }
});

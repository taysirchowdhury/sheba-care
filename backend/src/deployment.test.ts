import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deploymentConfig } from './deployment-config.ts';
import { createSocketGrants } from './socket-grants.ts';

test('local startup stays loopback-only; production requires an exact secure website origin', () => {
  assert.deepEqual(deploymentConfig({}), { production: false, origin: 'http://127.0.0.1:5173', host: '127.0.0.1', trustProxy: false });
  assert.deepEqual(deploymentConfig({ NODE_ENV: 'production', APP_ORIGIN: 'https://test.example.test', RENDER: 'true' }), {
    production: true, origin: 'https://test.example.test', host: '0.0.0.0', trustProxy: true,
  });
  for (const origin of ['', 'http://test.example.test', 'https://test.example.test/', 'https://test.example.test/path', '*', 'https://user:pass@test.example.test'])
    assert.throws(() => deploymentConfig({ NODE_ENV: 'production', APP_ORIGIN: origin }));
});

test('socket grants are opaque, single-use, expire at their deadline, and reject malformed input', () => {
  let time = 1000;
  const grants = createSocketGrants({ now: () => time, lifetimeMs: 30, capacity: 2 });
  const first = grants.issue('session-digest')!;
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first, 'session-digest');
  assert.equal(grants.consume({ token: first }), null);
  assert.equal(grants.consume('nope'), null);
  assert.equal(grants.consume(first), 'session-digest');
  assert.equal(grants.consume(first), null);
  const second = grants.issue('second')!;
  time = 1030;
  assert.equal(grants.consume(second), null);
});

test('grant store has bounded capacity and reclaims expired slots', () => {
  let time = 0;
  const grants = createSocketGrants({ now: () => time, lifetimeMs: 10, capacity: 1 });
  assert.ok(grants.issue('one'));
  assert.equal(grants.issue('two'), null);
  time = 10;
  const token = grants.issue('two')!;
  assert.equal(grants.consume(token), 'two');
});

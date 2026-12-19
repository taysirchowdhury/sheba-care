import { createHash, randomBytes } from 'node:crypto';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Short-lived, opaque, single-use grants. Never return the HTTP session cookie or digest to the browser. */
export function createSocketGrants({ now = Date.now, lifetimeMs = 30_000, capacity = 4096 } = {}) {
  const grants = new Map<string, { session: string; expiresAt: number }>();

  function issue(session: string) {
    const time = now();
    for (const [key, grant] of grants) {
      if (grant.expiresAt <= time) grants.delete(key);
    }
    if (grants.size >= capacity) return null;
    const token = randomBytes(32).toString('base64url');
    grants.set(hash(token), { session, expiresAt: time + lifetimeMs });
    return token;
  }

  function consume(token: unknown) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const key = hash(token);
    const grant = grants.get(key);
    grants.delete(key);
    return grant && grant.expiresAt > now() ? grant.session : null;
  }

  return { issue, consume };
}

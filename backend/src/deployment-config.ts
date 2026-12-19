/** Validate configuration before opening a public listener. Production has exactly one allowed browser origin. */
export function deploymentConfig(env: NodeJS.ProcessEnv = process.env) {
  const production = env.NODE_ENV === 'production';
  const origin = env.APP_ORIGIN ?? (production ? '' : 'http://127.0.0.1:5173');
  let url: URL;
  try { url = new URL(origin); } catch { throw new Error('APP_ORIGIN must be the website origin.'); }
  if (url.origin !== origin || (production && url.protocol !== 'https:') || !['http:', 'https:'].includes(url.protocol))
    throw new Error('APP_ORIGIN must be an exact HTTPS origin in production, without a trailing slash.');
  return { production, origin, host: production ? '0.0.0.0' : '127.0.0.1', trustProxy: production && env.RENDER === 'true' };
}

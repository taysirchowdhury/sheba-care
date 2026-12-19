// Vercel reads this programmatic config at build time (repository root).
// The same public backend origin is compiled into the browser's Socket.IO client by Vite.
const value = process.env.VITE_SHEBA_BACKEND_ORIGIN?.trim();
if (!value) throw new Error('Configure VITE_SHEBA_BACKEND_ORIGIN with the deployed Render HTTPS origin.');
const url = new URL(value);
if (url.protocol !== 'https:' || url.origin !== value)
  throw new Error('VITE_SHEBA_BACKEND_ORIGIN must be an HTTPS origin without a trailing slash.');
export const config = {
  framework: 'vite',
  installCommand: 'npm ci --include=dev',
  buildCommand: 'npm run build --workspace frontend',
  outputDirectory: 'frontend/dist',
  rewrites: [
    { source: '/api/:path*', destination: value + '/api/:path*' },
    { source: '/:path*', destination: '/index.html' },
  ],
  headers: [
    { source: '/api/:path*', headers: [{ key: 'x-vercel-enable-rewrite-caching', value: '0' }] },
  ],
};

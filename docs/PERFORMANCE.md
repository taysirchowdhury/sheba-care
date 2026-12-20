# Frontend startup and loading behaviour

The hosted public landing page contains static React content. It no longer waits for the authentication session request before rendering. The same-origin session request still starts when the application mounts. Until it resolves successfully, account-specific controls remain unavailable; a confirmed signed-in session still follows the existing role-specific redirect. Private pages and workspace authentication checks are not bypassed.

After a slow session request begins, the public interface explains that account services are connecting. A failed request or a 90-second deadline shows a retry action rather than treating a server failure as a guest session. The deadline applies only to the read-only session check. Other API requests and all write operations retain their existing behavior. Route modules and the signed-in patient assistant are loaded on demand, with a page-loading placeholder and reload fallback if a module cannot open. Existing shared styles, theme switching, public data requests and live-update logic are preserved.

## Production build comparison

Measured with the same npm lockfile and hosted backend origin, before and after this change. The numbers below describe generated bundles, not measured production request latency.

| Initial bundle | Before | After |
| --- | ---: | ---: |
| JavaScript (minified) | 500.20 kB | 295.47 kB |
| JavaScript (gzip) | 143.75 kB | 92.45 kB |
| Shared CSS (minified) | 122.95 kB | 124.18 kB |
| Shared CSS (gzip) | 24.60 kB | 24.88 kB |

Feature and map bundles remain available and are fetched when applicable. This does not reduce the amount of data every feature may eventually need.

## Verification

Build from the repository root:

```sh
npm ci --include=dev
npm run build
npm test
```

Optional browser regression (Python and Playwright, independent of the app's npm dependencies):

```sh
python -m pip install playwright
python -m playwright install chromium
python frontend/tests/loading_smoke.py
```

The smoke test uses a local server and synthetic responses. It exercises a held session request, initial page rendering, mobile layout, deferred downloads, a temporary server failure, retry, the session deadline, guest protection on private routes, independent public directory loading, all four portal redirects, the patient assistant, role mismatch and recovery from a failed module download. It does not contact the public deployment or use real accounts. Run the existing backend integration tests using a dedicated test MongoDB replica set as described in the project documentation.

## Hosting limits

Render Free may still sleep after inactivity. An immediate static landing page does not make database-backed operations, authentication, live events or external API requests available before the backend has started. Open the backend health endpoint before a scheduled demonstration and wait for a successful database connection. Use the browser Network panel to compare an initial request after inactivity with subsequent warm requests. Do not infer actual response-time gains from the build size comparison alone.

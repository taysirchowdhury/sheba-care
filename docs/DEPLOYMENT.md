# Deploy Sheba-Care (Vercel + Render + Atlas)

This is a public coursework demonstration, not a production healthcare service. Use synthetic accounts and a new database (suggested name: `sheba_care_demo_public`). Do not copy real health data or use live payment credentials. Keep the local test database untouched.

## 1. Release source

Merge the reviewed deployment branch into `main` only after `npm run build` and `npm test` pass. Keep private environment files, passwords, seed credentials and generated local test files out of version control.

The root `vercel.json` defines static routing to the deployed Render backend. If the backend hostname changes, update both the API rewrite destination and VITE_SHEBA_BACKEND_ORIGIN. The root `render.yaml` provides an optional free web-service Blueprint; the equivalent manual settings are below.

## 2. Atlas

Use a new database-specific user with readWrite access scoped to the demonstration database. Do not reuse a broad-permission development user. Render's regional shared outbound CIDR ranges are available under the service's Connect > Outbound tab. Add these ranges to the project's Atlas IP Access List (plus your local IP for seeding), not 0.0.0.0/0. If current project access contains broad entries, review them with teammates before removal. Do not share database credentials.

## 3. Render (backend)

In the Render Dashboard create a **Web Service** linked to the GitHub repository and the `main` branch. Choose the Free instance type if available; check costs before creating any other plan. Leave the root directory empty (repository root, npm workspaces).

| Setting | Value |
| --- | --- |
| Runtime | Node |
| Branch | main |
| Build Command | `npm ci --include=dev && npm run build --workspace backend` |
| Start Command | `npm run start --workspace backend` |
| Health Check Path | `/api/v1/health` |

Node 24 is required by the package. Render uses its assigned PORT, and the production server listens on 0.0.0.0. Set the following in Render's private environment panel, not on GitHub or Vercel:

| Variable | Meaning |
| --- | --- |
| NODE_ENV | production |
| MONGODB_URI | scoped demo database user's connection URI |
| MONGODB_DB | sheba_care_demo_public (or your chosen isolated demo DB) |
| APP_ORIGIN | exact Vercel production HTTPS origin, with no trailing slash |
| GEMINI_API_KEY, GEMINI_MODEL | existing Gemini configuration |
| GEOAPIFY_API_KEY | server-only map key |
| SHURJOPAY_SANDBOX_USERNAME, SHURJOPAY_SANDBOX_PASSWORD, SHURJOPAY_SANDBOX_PREFIX | sandbox-only configuration; omit all if disabled |

If the Vercel production domain is not known yet, temporarily set APP_ORIGIN to `https://not-configured.invalid`. This deliberately disallows normal browser writes from public sites until the real origin is set. Do not seed or share the site in that state. Obtain Render's actual HTTPS URL from its dashboard. Add applicable outbound range(s) to Atlas and redeploy if a first launch happened before they were allowed. Verify `https://<actual-render-host>/api/v1/health` reports database connected.

## 4. Vercel (frontend)

Create a project by importing the same GitHub repo. Use the repository root (`.`), not the frontend subdirectory, so both the lockfile and root Vercel config are available. Choose Vite and Node 24 when required. Static vercel.json configuration sets the install command, build command and frontend output. If prompted, use:

- Install: `npm ci --include=dev`
- Build: `npm run build --workspace frontend`
- Output: `frontend/dist`
- Production branch: `main`

In Vercel environment variables set only `VITE_SHEBA_BACKEND_ORIGIN` to the real Render HTTPS origin with no trailing slash. This is intentionally public; never put MongoDB or provider secrets on Vercel. Do not use the sample host or a localhost URL. Deploy. Copy the canonical production Vercel URL (not a preview URL) and replace Render's placeholder APP_ORIGIN with that exact origin. Redeploy Render and re-check the health endpoint. Configure only the canonical origin; arbitrary preview domains are deliberately not authorized. A custom domain would require updating APP_ORIGIN.

Vercel proxies `/api/*` to Render before falling back to index.html for SPA routes. HTTP cookies thus stay same-origin; Vercel API rewrite caching is disabled. Socket.IO connects directly to Render over secure WebSocket and uses short-lived, single-use opaque socket grants obtained via the same-origin API. Grants are held in the single Render instance, expire in 30 seconds and revalidate the session; private invalidation events carry no patient records. A reconnect obtains a new grant. The app retains polling fallback. Production does not trust a cookie sent directly to the Render socket.

Render's ingress is trusted for one proxy hop for rate limiting. Because Vercel traffic may appear behind a shared egress address, conservative rate limits can affect multiple visitors; do not loosen them indiscriminately. This single-instance free design is intended for coursework, not scaling to multiple backend instances or real medical operations.

## 5. Validate before sharing the URL

1. Verify health directly on Render and via the Vercel domain's `/api/v1/health`.
2. Check nested URLs by navigating and refreshing (e.g. /doctors and /home/doctor).
3. Create an isolated synthetic data set with the local seeder, using a private separate environment file pointing only to the demo database and a new run label. Keep generated credentials off GitHub. Do not overwrite backend/.env.
4. Verify sign-in, refresh and sign-out in patient, approved doctor, pharmacy and admin portals. Confirm protected endpoints remain role-scoped.
5. Verify live F01 stock, F07 slot changes, F10 pickup order updates and F12 queue movement across different signed-in browser profiles without manual refresh. In DevTools, do not share cookie or grant values; inspect statuses only.
6. Test F03 Geoapify and F04 Gemini. Verify F09 success/cancel/verification through the real sandbox dashboard only; no live money or real patient data.
7. Review all twelve features, especially expired/blocked stock and reserved quantities. Never rely on the 30-second polling fallback as proof that WebSockets work.

A free Render instance can take time to wake after idle. A fresh website or external provider may also apply quotas or account-verification requirements. Review the free plans and limits in the official dashboards, and do not activate paid plans without approval.

Official docs: [Vercel programmatic configuration](https://vercel.com/docs/project-configuration/vercel-ts), [Vercel rewrites](https://vercel.com/docs/routing/rewrites), [Render web services](https://render.com/docs/web-services), [Render WebSockets](https://render.com/docs/websocket), [Render outbound IPs](https://render.com/docs/outbound-ip-addresses), [Atlas IP access list](https://www.mongodb.com/docs/atlas/security/ip-access-list/).

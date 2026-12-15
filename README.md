# ShebaCare: Location-Aware Doctor Discovery

## Install
Server: npm i express cors mongoose socket.io jsonwebtoken express-rate-limit dotenv
        npm i -D typescript tsx @types/express @types/cors @types/jsonwebtoken @types/node
Client (Vite react-ts + Tailwind): npm i leaflet react-leaflet socket.io-client
        npm i -D @types/leaflet
React 18 projects must use react-leaflet@4.

## Environment
server/.env: MONGODB_URI, GEOAPIFY_KEY, JWT_SECRET, CLIENT_URL, PORT
client/.env: VITE_API_URL, VITE_GEOAPIFY_MAP_KEY (a second key, restricted to your domain)

## Run
1. In server: npx tsx src/seed.ts   (demo doctors, real geocoding, prints test tokens)
2. In server: npx tsx src/index.ts
3. Route <FindDoctors /> and <PracticeAddress /> in your React app.
4. For the doctor page, run in the browser console: localStorage.setItem("token", "<doctor token>")
5. Verify a new practice: PATCH /api/practices/:id/status with the admin token and {"isVerified": true}

## Deploy
Render: root = server, build = npm install, start = npx tsx src/index.ts
Vercel: root = client; add the VITE_ variables; add an SPA rewrite if you use React Router.

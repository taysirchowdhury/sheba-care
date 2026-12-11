import { defineConfig, loadEnv } from 'vite';
import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // Follow the API port set in backend/.env (PORT), so the dev proxy keeps working if it is not 5000.
  // Only PORT is read here; nothing from backend/.env is exposed to browser code.
  const apiPort = loadEnv(mode, '../backend', '').PORT || '5000';
  const api = `http://127.0.0.1:${apiPort}`;
  return {
    plugins: [react(), tailwind()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': api,
        '/socket.io': { target: api, ws: true },
      },
    },
  };
});

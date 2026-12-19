import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const backendEnv = loadEnv(mode, resolve(import.meta.dirname, '../backend'), 'PORT');
  const backend = `http://127.0.0.1:${backendEnv.PORT || 5000}`;
  return {
    plugins: [react(), tailwind()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': backend,
        '/socket.io': { target: backend, ws: true },
      },
    },
  };
});

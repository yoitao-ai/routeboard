import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// `npm start` (Node API on :3000) + `npm run dev` here: the dev server proxies /api to the Node server.
// Override the target with VITE_API_TARGET, e.g. VITE_API_TARGET=http://127.0.0.1:4173 npm run dev.
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, import.meta.dirname, 'VITE_'), ...process.env };
  return {
    plugins: [react(), tailwindcss()],
    server: {
      // Keep the browser's Host header: the API accepts writes only when Origin matches http://<Host>.
      proxy: { '/api': { target: env.VITE_API_TARGET ?? 'http://127.0.0.1:3000', changeOrigin: false } },
    },
    build: { outDir: 'dist', emptyOutDir: true },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/testing/setup.ts'],
      include: ['src/**/*.test.tsx'],
    },
  };
});

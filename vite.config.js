import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Relative base works for GitHub project Pages.
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      // Proxy auth, API, and sync status to local `wrangler dev` BFF worker.
      '/auth': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
      '/sync-status': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
    },
  },
  optimizeDeps: {
    exclude: ['sql.js'],
  },
});

// Concept: static assets. Vite builds the app into hashed files that Nginx serves.
// In development it forwards API calls to the running Compose stack.
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:8088', '/lab-api': 'http://127.0.0.1:8088' } },
  build: { chunkSizeWarningLimit: 900 },
});

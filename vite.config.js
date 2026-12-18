import { defineConfig } from 'vite';

// In development (`npm run dev`) the /api calls go to the Python audio server.
// AUDIO_SERVER=http://192.168.1.20:8787 npm run dev  to use a server on another computer.
const AUDIO_SERVER = process.env.AUDIO_SERVER || 'http://127.0.0.1:8787';

export default defineConfig({
  server: {
    proxy: {
      '/api': { target: AUDIO_SERVER, changeOrigin: true },
    },
  },
});

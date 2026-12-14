import { defineConfig } from 'vite';

// In sviluppo (`npm run dev`) le chiamate /api vanno al server audio Python.
// AUDIO_SERVER=http://192.168.1.20:8787 npm run dev  per usare un server su un altro computer.
const AUDIO_SERVER = process.env.AUDIO_SERVER || 'http://127.0.0.1:8787';

export default defineConfig({
  server: {
    proxy: {
      '/api': { target: AUDIO_SERVER, changeOrigin: true },
    },
  },
});

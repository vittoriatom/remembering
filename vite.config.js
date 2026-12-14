import { defineConfig } from 'vite';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// Elenco automatico dei modelli: ogni file .glb messo in public/ compare nel menù.
// Si usa con  import models from 'virtual:models'  (un array di nomi di file).
const VIRTUAL_ID = 'virtual:models';
const RESOLVED_ID = '\0' + VIRTUAL_ID;

function modelsList() {
  return {
    name: 'remembering-models-list',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID;
    },
    load(id) {
      if (id !== RESOLVED_ID) return;
      const dir = resolve(import.meta.dirname, 'public');
      let files = [];
      try {
        files = readdirSync(dir).filter(f => f.toLowerCase().endsWith('.glb')).sort();
      } catch { /* cartella public/ assente: elenco vuoto */ }
      return `export default ${JSON.stringify(files)};`;
    },
    // in sviluppo (npm run dev): se aggiungi o togli un .glb, la pagina si ricarica con il menù aggiornato
    configureServer(server) {
      const publicDir = resolve(import.meta.dirname, 'public');
      server.watcher.add(publicDir);
      const refresh = file => {
        if (!file.toLowerCase().endsWith('.glb') || !resolve(file).startsWith(publicDir)) return;
        const mod = server.moduleGraph.getModuleById(RESOLVED_ID);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: 'full-reload' });
      };
      server.watcher.on('add', refresh);
      server.watcher.on('unlink', refresh);
    },
  };
}

export default defineConfig({
  plugins: [modelsList()],
});
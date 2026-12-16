// =====================================================================
//  INTERFACCIA OVERLAY (selezione modello .glb, ricordo, stato audio)
// =====================================================================

// Tutti i .glb in public/: Vite li elenca da solo (e aggiorna l'elenco se ne aggiungi o togli uno)
const MODEL_FILES = Object.keys(import.meta.glob('/public/*.glb', { query: '?url', import: 'default' }))
  .map(path => path.split('/').pop());

const DEFAULT_MODEL = 'render_gtahouse.glb';

// Nomi più leggibili per i modelli che conosciamo; gli altri prendono il nome dal file
const MODEL_LABELS = {
  'render_gtahouse.glb': 'GTA house',
  'render_museo.glb': 'Museum',
};

function labelFromFile(file) {
  if (MODEL_LABELS[file]) return MODEL_LABELS[file];
  const base = file.replace(/\.glb$/i, '');
  const name = base.replace(/^render[_-]?/i, '').replace(/[_-]+/g, ' ').trim() || base;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// Il modello predefinito per primo, poi gli altri in ordine alfabetico
export const PRESET_MODELS = [...MODEL_FILES]
  .sort((a, b) => (b === DEFAULT_MODEL) - (a === DEFAULT_MODEL) || a.localeCompare(b))
  .map(file => ({ id: file, label: `${labelFromFile(file)} (${file})` }));

export function isTypingInInput(event) {
  const el = event?.target;
  if (!el || !(el instanceof HTMLElement)) return false;
  return el.matches('input, textarea, select') || el.isContentEditable;
}

export function initUI({
  initialModel = DEFAULT_MODEL,
  onSelectModel,
  onEnter,
  onAccessCode,
}) {
  const intro = document.getElementById('intro');
  const panel = document.getElementById('setup-panel');
  const modelSelect = document.getElementById('model-select');
  const fileInput = document.getElementById('glb-file');
  const fileNameLabel = document.getElementById('file-name');
  const memoryInput = document.getElementById('memory-input');
  const anchorsList = document.getElementById('anchors-list');   // non c'è più nella pagina: setAnchors non fa nulla
  const enterBtn = document.getElementById('enter-btn');
  const moodStatusEl = document.getElementById('mood-status');
  const statusEl = document.getElementById('load-status');
  const serverEl = document.getElementById('server-status');
  const codeRow = document.getElementById('code-row');
  const codeInput = document.getElementById('code-input');
  const codeBtn = document.getElementById('code-btn');

  let activeObjectUrl = null;
  let busy = false;                 // sta caricando: il pulsante non si può premere
  let dirty = false;

  // Popola i preset disponibili in public/
  modelSelect.innerHTML = '';
  for (const m of PRESET_MODELS) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label;
    modelSelect.appendChild(opt);
  }
  if (!PRESET_MODELS.some(m => m.id === initialModel)) {
    const customOpt = document.createElement('option');
    customOpt.value = initialModel;
    customOpt.textContent = `${initialModel} (URL)`;
    modelSelect.appendChild(customOpt);
  }
  modelSelect.value = initialModel;

  function revokeActiveObjectUrl() {
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
    }
  }

  // I click dentro il pannello di configurazione non devono attivare il PointerLock
  panel.addEventListener('click', e => e.stopPropagation());

  modelSelect.addEventListener('change', () => {
    const file = modelSelect.value;
    revokeActiveObjectUrl();
    fileInput.value = '';
    fileNameLabel.textContent = '';
    onSelectModel({ url: '/' + file, name: file, isBlob: false });   // il modello non si scarica ora, ma quando si preme il pulsante
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    revokeActiveObjectUrl();
    activeObjectUrl = URL.createObjectURL(file);
    fileNameLabel.textContent = file.name;
    onSelectModel({ url: activeObjectUrl, name: file.name, isBlob: true });
  });

  memoryInput?.addEventListener('input', () => { dirty = true; });

  const submitCode = e => {
    e.stopPropagation();
    e.preventDefault();
    const code = codeInput?.value.trim();
    if (code) onAccessCode?.(code);
  };
  codeBtn?.addEventListener('click', submitCode);
  codeInput?.addEventListener('keydown', e => { if (e.key === 'Enter') submitCode(e); });
  codeRow?.addEventListener('click', e => e.stopPropagation());

  // Si entra solo col pulsante: un clic sullo sfondo del menu non fa più niente
  // (prima faceva partire subito lo spazio e la musica per sbaglio).
  enterBtn.addEventListener('click', e => {
    e.stopPropagation();
    if (busy) return;
    onEnter();
  });

  window.addEventListener('beforeunload', revokeActiveObjectUrl);

  return {
    getMemoryText() {
      return (memoryInput?.value || '').trim();
    },
    isDirty() {
      return dirty;
    },
    markDirty() {
      dirty = true;
    },
    clearDirty() {
      dirty = false;
    },
    setAnchors(anchors = []) {
      if (!anchorsList) return;
      anchorsList.innerHTML = '';
      if (!anchors.length) {
        const empty = document.createElement('span');
        empty.className = 'anchor-chip';
        empty.textContent = 'Analysing...';
        anchorsList.appendChild(empty);
        return;
      }
      anchors.forEach((a, idx) => {
        const chip = document.createElement('span');
        chip.className = 'anchor-chip';
        const badge = document.createElement('span');
        badge.textContent = `${idx + 1}`;
        chip.appendChild(badge);
        chip.appendChild(document.createTextNode(a.title || a.id));
        if (a.prompt) chip.title = a.prompt;               // prompt di Stable Audio 3 al passaggio del mouse
        if (a.clips) {
          const st = document.createElement('em');
          st.textContent = a.clips.length ? '♪' : '…';
          chip.appendChild(st);
        }
        anchorsList.appendChild(chip);
      });
    },
    setMusicState(state) {
      if (!moodStatusEl) return;
      if (!state) { moodStatusEl.textContent = ''; return; }
      if (state.streams?.length) this.setAnchors(state.streams);
      const id = state.identity;
      const parts = [];
      if (id) {
        parts.push(`Stable Audio 3 · ${id.genre} · ${id.mood.join(', ')} · ${id.key} · ${id.bpm} BPM`);
        if (state.source === 'fallback') parts.push('without Qwen-VL');
      }
      if (state.message && state.message !== 'Listening') parts.push(state.message);
      if (state.warning) parts.push(state.warning);
      moodStatusEl.textContent = parts.join(' · ');
    },
    setServerStatus(health, label) {
      if (!serverEl) return;
      const needCode = !!(health?.needsCode && !health.codeOk);
      if (codeRow) codeRow.hidden = !needCode;
      if (needCode) {
        serverEl.textContent = codeInput?.value
          ? 'Wrong access code: try again'
          : 'The access code is needed to hear the music';
        serverEl.className = 'bad';
      } else if (!health || health.unreachable) {
        serverEl.textContent = `Audio server not reachable at ${label}: start it with ./server/run.sh`;
        serverEl.className = 'bad';
      } else if (!health.ready) {
        serverEl.textContent = health.error ? `Audio server: error (${health.error})` : 'Audio server: loading Stable Audio 3...';
        serverEl.className = health.error ? 'bad' : '';
      } else {
        const vlm = health.vlm ? ' + Qwen2.5-VL' : ' (without Qwen-VL)';
        serverEl.textContent = `Audio server ready: ${health.model}${vlm}`;
        serverEl.className = 'ok';
      }
    },
    setGenerating() { /* il testo di stato (setMusicState) basta: non c'è più un pulsante "Genera musica" */ },
    // Fasi del pulsante: idle ("Load the place") → loading → ready ("Enter the place")
    setIdle(message) {
      busy = false;
      enterBtn.disabled = false;
      enterBtn.textContent = 'Load the place';
      statusEl.textContent = message || 'The 3D model is downloaded only when you press the button.';
    },
    setLoading(message) {
      busy = true;
      enterBtn.disabled = true;
      enterBtn.textContent = 'Loading...';
      statusEl.textContent = message || 'Loading the place...';
    },
    setReady(summary, label = 'Enter the place') {
      busy = false;
      enterBtn.disabled = false;
      enterBtn.textContent = label;
      statusEl.textContent = summary || '';
    },
    setVisible(visible) {
      intro.style.display = visible ? 'flex' : 'none';
    },
  };
}
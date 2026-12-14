// =====================================================================
//  INTERFACCIA OVERLAY (selezione modello .glb, qualità punti, stato)
// =====================================================================

// Tutti i .glb in public/: Vite li elenca da solo (e aggiorna l'elenco se ne aggiungi o togli uno)
const MODEL_FILES = Object.keys(import.meta.glob('/public/*.glb', { query: '?url', import: 'default' }))
  .map(path => path.split('/').pop());

const DEFAULT_MODEL = 'render_gtahouse.glb';

// Nomi più leggibili per i modelli che conosciamo; gli altri prendono il nome dal file
const MODEL_LABELS = {
  'render_gtahouse.glb': 'Casa GTA',
  'render_museo.glb': 'Museo',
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
  onRegenerate,
  onEnter,
}) {
  const intro = document.getElementById('intro');
  const panel = document.getElementById('setup-panel');
  const modelSelect = document.getElementById('model-select');
  const fileInput = document.getElementById('glb-file');
  const fileNameLabel = document.getElementById('file-name');
  const memoryInput = document.getElementById('memory-input');
  const anchorsList = document.getElementById('anchors-list');
  const regenBtn = document.getElementById('regen-btn');
  const enterBtn = document.getElementById('enter-btn');
  const moodStatusEl = document.getElementById('mood-status');
  const statusEl = document.getElementById('load-status');

  let activeObjectUrl = null;
  let ready = false;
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
    onSelectModel({ url: '/' + file, name: file, isBlob: false });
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

  regenBtn?.addEventListener('click', e => {
    e.stopPropagation();
    if (!ready) return;
    onRegenerate?.();
  });

  enterBtn.addEventListener('click', e => {
    e.stopPropagation();
    if (!ready) return;
    onEnter();
  });

  // Mantiene il comportamento originale: cliccando sullo sfondo dell'overlay si entra subito
  intro.addEventListener('click', () => {
    if (!ready) return;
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
        empty.textContent = 'Analisi in corso...';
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
        if (a.lead?.type) {
          const voice = document.createElement('em');
          voice.textContent = `(${a.lead.type})`;
          chip.appendChild(voice);
        }
        anchorsList.appendChild(chip);
      });
    },
    setProfileInfo(info) {
      if (!moodStatusEl) return;
      if (!info) { moodStatusEl.textContent = ''; return; }
      const modeTag = info.source === 'gemini' ? 'Gemini Flash' : 'Modalità locale';
      const warn = info.warning ? ` · ${info.warning}` : '';
      moodStatusEl.textContent = `${modeTag} · ${info.moodLabel} · Tonica ${info.rootNote} · ${info.bpm} BPM${warn}`;
    },
    setGenerating(isGen) {
      if (!regenBtn) return;
      regenBtn.disabled = isGen || !ready;
      regenBtn.textContent = isGen ? 'Genero...' : 'Rigenera musica';
    },
    setLoading(message) {
      ready = false;
      enterBtn.disabled = true;
      if (regenBtn) regenBtn.disabled = true;
      enterBtn.textContent = 'Caricamento...';
      statusEl.textContent = message || 'Caricamento modello...';
    },
    setReady(summary) {
      ready = true;
      enterBtn.disabled = false;
      if (regenBtn) regenBtn.disabled = false;
      enterBtn.textContent = 'Entra nello spazio';
      statusEl.textContent = summary || '';
    },
    setVisible(visible) {
      intro.style.display = visible ? 'flex' : 'none';
    },
  };
}
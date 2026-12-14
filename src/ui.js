// =====================================================================
//  INTERFACCIA OVERLAY (selezione modello .glb, qualità punti, ricordo, stato audio)
// =====================================================================

export const PRESET_MODELS = [
  { id: 'render.glb',        label: 'Spazio predefinito (render.glb)' },
  { id: 'render_25.1.3.glb', label: 'Render 25.1.3 (render_25.1.3.glb)' },
  { id: 'render_museo.glb',  label: 'Museo (render_museo.glb)' },
];

export const QUALITY_PRESETS = {
  low:    { label: 'Bassa (600k punti)', maxPoints: 600000 },
  medium: { label: 'Media (1M punti)',   maxPoints: 1000000 },
  high:   { label: 'Alta (2M punti)',    maxPoints: 2000000 },
};

export function isTypingInInput(event) {
  const el = event?.target;
  if (!el || !(el instanceof HTMLElement)) return false;
  return el.matches('input, textarea, select') || el.isContentEditable;
}

export function initUI({
  initialModel = 'render.glb',
  initialQuality = 'medium',
  onSelectModel,
  onChangeQuality,
  onRegenerate,
  onEnter,
  onAccessCode,
}) {
  const intro = document.getElementById('intro');
  const panel = document.getElementById('setup-panel');
  const modelSelect = document.getElementById('model-select');
  const fileInput = document.getElementById('glb-file');
  const fileNameLabel = document.getElementById('file-name');
  const qualitySelect = document.getElementById('quality-select');
  const memoryInput = document.getElementById('memory-input');
  const anchorsList = document.getElementById('anchors-list');
  const regenBtn = document.getElementById('regen-btn');
  const enterBtn = document.getElementById('enter-btn');
  const moodStatusEl = document.getElementById('mood-status');
  const statusEl = document.getElementById('load-status');
  const serverEl = document.getElementById('server-status');
  const codeRow = document.getElementById('code-row');
  const codeInput = document.getElementById('code-input');
  const codeBtn = document.getElementById('code-btn');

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

  // Popola i preset qualità
  qualitySelect.innerHTML = '';
  for (const [key, q] of Object.entries(QUALITY_PRESETS)) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = q.label;
    qualitySelect.appendChild(opt);
  }
  qualitySelect.value = QUALITY_PRESETS[initialQuality] ? initialQuality : 'medium';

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

  qualitySelect.addEventListener('change', () => {
    const preset = QUALITY_PRESETS[qualitySelect.value] || QUALITY_PRESETS.medium;
    onChangeQuality(preset.maxPoints);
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
    getMaxPoints() {
      return (QUALITY_PRESETS[qualitySelect.value] || QUALITY_PRESETS.medium).maxPoints;
    },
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
        if (state.source === 'fallback') parts.push('senza Qwen-VL');
      }
      if (state.message && state.message !== 'In ascolto') parts.push(state.message);
      if (state.warning) parts.push(state.warning);
      moodStatusEl.textContent = parts.join(' · ');
    },
    setServerStatus(health, label) {
      if (!serverEl) return;
      const needCode = !!(health?.needsCode && !health.codeOk);
      if (codeRow) codeRow.hidden = !needCode;
      if (needCode) {
        serverEl.textContent = codeInput?.value
          ? "Codice d'accesso sbagliato: riprova"
          : "Serve il codice d'accesso per ascoltare la musica";
        serverEl.className = 'bad';
      } else if (!health || health.unreachable) {
        serverEl.textContent = `Server audio non raggiungibile su ${label}: avvialo con ./server/run.sh`;
        serverEl.className = 'bad';
      } else if (!health.ready) {
        serverEl.textContent = health.error ? `Server audio: errore (${health.error})` : 'Server audio: carico Stable Audio 3...';
        serverEl.className = health.error ? 'bad' : '';
      } else {
        const vlm = health.vlm ? ' + Qwen2.5-VL' : ' (senza Qwen-VL)';
        serverEl.textContent = `Server audio pronto: ${health.model}${vlm}`;
        serverEl.className = 'ok';
      }
    },
    setGenerating(isGen) {
      if (!regenBtn) return;
      regenBtn.disabled = isGen || !ready;
      regenBtn.textContent = isGen ? 'Compongo...' : 'Genera musica';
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

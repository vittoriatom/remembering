// =====================================================================
//  INTERFACCIA OVERLAY (selezione modello .glb, qualità punti, stato)
// =====================================================================

export const PRESET_MODELS = [
  { id: 'render_gtahouse.glb', label: 'Casa GTA (render_gtahouse.glb)' },
  { id: 'render_25.1.3.glb',   label: 'Render 25.1.3 (render_25.1.3.glb)' },
  { id: 'render_museo.glb',    label: 'Museo (render_museo.glb)' },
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
  initialModel = 'render_gtahouse.glb',
  initialQuality = 'medium',
  onSelectModel,
  onChangeQuality,
  onRegenerate,
  onEnter,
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

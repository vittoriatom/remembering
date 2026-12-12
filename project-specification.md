# Remembering — Specifiche Prototipo (Consegna 1 settimana)

## 1. Obiettivo del prototipo

Realizzare un **vertical slice funzionante al 100% nel browser** che permetta all'utente di:

1. Caricare un modello 3D `.glb` arbitrario (o selezionare uno dei modelli già presenti in `public/`).
2. Inserire un **ricordo testuale globale** dello spazio e posizionare **2–4 punti-ricordo (ancore)** cliccando nello spazio 3D, ciascuno con un breve testo/emozione.
3. Esplorare lo spazio in prima persona (point cloud + `PointerLockControls`) accompagnati da una **musica generativa in tempo reale (Tone.js)** che:
   * riflette il mood del testo e le caratteristiche geometriche/cromatiche del `.glb`;
   * transita in modo fluido e armonicamente consonante avvicinandosi/guardando le diverse ancore.

---

## 2. Stack tecnologico e vincoli

* **Stack attuale**: Vite, Vanilla JS, Three.js (`GLTFLoader`, `MeshSurfaceSampler`, `PointerLockControls`), Tone.js.
* **100% Web-Native**: nessun backend obbligatorio, nessun ponte SuperCollider/OSC in questa fase.
* **Budget zero**: usare il tier gratuito di un LLM (es. Gemini Flash via API key configurabile da `.env` o UI) **con fallback locale deterministico obbligatorio** se la chiave manca o l'API fallisce.
* **Preservare ciò che funziona**: non rompere lo shader a pallini (`dotMaterial`), i controlli WASD/mouse e il sistema di debug esistente.

---

## 3. Requisiti funzionali (Scope congelato)

### A. Caricamento `.glb` e calibrazione automatica

* Aggiungere un'interfaccia minimale (overlay iniziale o pannello richiudibile) per:
  * caricare un file `.glb` locale (`<input type="file" accept=".glb">` tramite `URL.createObjectURL` o `GLTFLoader.parse`);
  * scegliere in alternativa uno dei modelli in `public/`.
* Rimuovere la dipendenza da costanti hardcoded (`BOUNDS`, `FLOOR_Y`, `START_AT`) quando si carica un `.glb` generico:
  * ricavare `BOUNDS` e centro dal `THREE.Box3` della scena;
  * stimare `FLOOR_Y` dai vertici/punti con normale verso l'alto (`normal.y > 0.85`) nella fascia inferiore;
  * posizionare la camera a `FLOOR_Y + 1.6` in un punto sicuro.
* Rendere il numero di punti campionati sostenibile su modelli arbitrari (es. `800_000`–`1_200_000` punti o selettore qualità).

### B. Estrazione feature dal `.glb` (integrando `src/analyze.js`)

Usare geometria e colori già campionati per modulare parametri audio continui:

* **Volume / dimensioni dello spazio** $\rightarrow$ `reverb` (`decay` e send wet/dry).
* **Luminosità e temperatura colore locale** $\rightarrow$ cutoff del filtro passa-basso e calore timbrico.
* **Densità di dettagli (varianza delle normali)** $\rightarrow$ modulazione della `density` delle note.

Tradurre il testo del ricordo (+ feature estratte dal `.glb`) in un JSON strutturato. **Regola armonica fondamentale**: tutte le ancore dello stesso spazio condividono la **stessa tonica** (es. `D`) variando modo/scala, registro, timbro e densità, così le sovrapposizioni non stonano mai.

```json
{
  "rootNote": "D",
  "global": {
    "bpm": 72,
    "reverbDecay": 5.5,
    "reverbWet": 0.5,
    "droneNotes": ["D2", "A2"],
    "pad": {
      "notes": ["D3", "A3", "D4", "F#4"],
      "wave": "triangle",
      "cutoff": 1400,
      "attack": 2.5,
      "release": 4.0,
      "vol": -18
    }
  },
  "anchors": [
    {
      "id": "a1",
      "title": "Finestra sul cortile",
      "text": "Luce calda del pomeriggio...",
      "pos": [1.2, 1.6, -3.4],
      "radius": 6.0,
      "bpm": 68,
      "lead": {
        "type": "bell",
        "notes": ["D4", "E4", "F#4", "A4", "B4", "D5"],
        "density": 0.35,
        "dur": 1.8,
        "cutoff": 2400,
        "vol": -14
      },
      "perc": {
        "kind": "tinkle",
        "every": 2,
        "prob": 0.25,
        "vol": -24
      }
    }
  ]
}
```

* **Fallback locale**: se l'LLM non è disponibile, mappare parole chiave/emozioni del testo (es. calma, nostalgia, tensione, gioia) su 4–5 preset ben calibrati compatibili con lo stesso schema JSON.

### D. Upgrade del motore audio (Tone.js)

* **Spazializzazione 3D reale**: usare `Tone.Panner3D` (`panningModel: 'HRTF'`) per ogni ancora e aggiornare `Tone.getListener()` in `animate()` con posizione e orientamento della camera.
* **Transizioni fluide**: mantenere lo smoothing esponenziale (filtro passa-basso IIR del primo ordine) sui pesi `w` di distanza + direzione dello sguardo (`facing`), con rampa morbida sui guadagni e sui filtri.
* **Gestione memoria (Cleanup)**: implementare una funzione `disposeAudio()` che ferma e chiama `.dispose()` su tutti i `Tone.Loop`, synth, filtri, panner e `Gain` prima di caricare un nuovo modello o rigenerare la musica.

---

## 4. Esplicitamente FUORI SCOPE per questa settimana (rimandato a fine gennaio)

* Segmentazione automatica multi-stanza su `.glb` complessi.
* Estrazione accordi/feature da brani MP3 e generazione via Markov Chains o RNN.
* Migrazione DSP verso Python + SuperCollider via OSC.
* Occlusione acustica attraverso i muri.

---

## 5. Istruzioni operative per Antigravity

1. **Prima di modificare qualsiasi file**, leggi `package.json`, `index.html`, `src/main.js` e `src/analyze.js` per capire cosa è già stato implementato.
2. Proponi un **piano di implementazione a step** allineato a quanto già presente in `analyze.js` e `main.js`.
3. Mantieni il codice modulare (es. separando `audioEngine.js`, `profileGenerator.js`, `ui.js` se utile) senza introdurre dipendenze npm pesanti o non necessarie.
4. Verifica che l'app si avvii pulita con `npm run dev` senza errori in console, sia con API key configurata sia in modalità fallback locale.
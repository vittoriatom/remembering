# Come far girare Remembering su un altro computer

Remembering ha due parti:

- il **server audio**: un Mac con Apple Silicon che genera la musica e serve la pagina web;
- i **client**: i computer dei visitatori, che aprono la pagina nel browser.

Si installa qualcosa solo sul server. I client non installano nulla: basta un browser.

## Cosa serve

| | Server audio | Client |
| --- | --- | --- |
| Computer | Mac con Apple Silicon (M1 o successivi), macOS 14 o più recente | Qualsiasi computer, sulla stessa rete del server |
| RAM | 8 GB minimo, 16 GB consigliati | — |
| Disco | Circa 5 GB (modelli e ambiente Python) | — |
| Software | Git, Node.js 22 (o 20.19+), uv **oppure** conda | Chrome o Edge recente, cuffie |
| Rete | Internet al primo avvio, per scaricare i modelli | Stessa rete del server |

MLX gira solo sulla GPU dei Mac Apple Silicon, quindi il server non funziona su Windows, Linux o Mac Intel. Quei computer possono comunque fare da client.

## File delle dipendenze

| File | Cosa contiene |
| --- | --- |
| [`server/requirements-lock.txt`](server/requirements-lock.txt) | Versioni Python esatte testate. È quello che usa `./server/run.sh`. |
| [`server/requirements.txt`](server/requirements.txt) | Le stesse librerie con intervalli di versione, per provare versioni più nuove. |
| [`server/environment.yml`](server/environment.yml) | Ambiente conda equivalente, per chi usa conda invece di uv. |
| [`package.json`](package.json) e [`package-lock.json`](package-lock.json) | Librerie JavaScript della pagina web (Three.js e Vite), con le versioni esatte. |
| [`.nvmrc`](.nvmrc) | Versione di Node.js da usare (22). |

I pesi dei modelli non sono nel repository: il server li scarica da Hugging Face al primo avvio.

## Installazione sul server (una volta sola)

### 1. Strumenti di base

Se mancano, installa [Homebrew](https://brew.sh), poi:

```bash
brew install git node@22 uv
```

Al posto di uv puoi usare conda (vedi il passo 3b).

### 2. Scarica il progetto e costruisci la pagina web

```bash
git clone https://github.com/vittoriatom/remembering.git
cd remembering
npm ci
npm run build
```

`npm ci` installa esattamente le versioni di `package-lock.json`. `npm run build` crea la cartella `dist/`, che il server poi serve ai client.

### 3a. Avvia il server con uv (consigliato)

```bash
./server/run.sh
```

Al primo avvio lo script crea `server/.venv` e installa le librerie di `server/requirements-lock.txt` (qualche minuto). Poi il server scarica Stable Audio 3 e Qwen2.5-VL da Hugging Face, circa 4 GB. Dal secondo avvio parte subito.

### 3b. In alternativa, avvia il server con conda

```bash
conda env create -f server/environment.yml
PYTHON=$(conda run -n remembering-audio which python) ./server/run.sh
```

Funziona anche con un ambiente Python già pronto: `PYTHON=/percorso/del/python ./server/run.sh`.

### 4. Apri la pagina

Il server stampa i suoi indirizzi, per esempio:

```
http://localhost:8787        (questo Mac)
http://192.168.1.20:8787     (altri computer sulla stessa rete)
```

Sui client apri il secondo indirizzo in Chrome o Edge, metti le cuffie e clicca **Entra nello spazio**. La prima musica arriva dopo circa mezzo minuto.

## Avvii successivi

```bash
cd remembering
./server/run.sh
```

Dopo un `git pull` che cambia la pagina web, ricostruiscila con `npm ci && npm run build`. Se cambia `server/requirements-lock.txt`, cancella `server/.venv` e riavvia `./server/run.sh`, che la ricrea.

## Sviluppo della pagina web

Per modificare la pagina con il ricaricamento automatico, tieni il server acceso e in un altro terminale lancia:

```bash
npm run dev
```

Vite inoltra le richieste `/api` al server sullo stesso Mac. Se il server è su un altro computer:

```bash
AUDIO_SERVER=http://192.168.1.20:8787 npm run dev
```

## Problemi comuni

| Problema | Soluzione |
| --- | --- |
| `uv not found` | `brew install uv`, oppure usa conda (passo 3b). |
| Il client non apre la pagina | Il client deve essere sulla stessa rete del server. Al primo avvio macOS può chiedere se permettere a Python di accettare connessioni: rispondi Consenti. |
| La pagina dice "Server audio non raggiungibile" | Il server è spento, oppure hai aperto la pagina da un indirizzo diverso da quello del server. Puoi indicare il server con `?server=http://192.168.1.20:8787` alla fine dell'indirizzo. |
| La pagina si vede ma senza ultime modifiche | Rilancia `npm run build`. |
| Download dei modelli lento o bloccato | Crea un token gratuito su Hugging Face e fai una volta `server/.venv/bin/hf auth login`. |
| Errore di memoria su un Mac da 8 GB | Chiudi le altre app. Il server scarica già Stable Audio 3 mentre Qwen legge lo spazio (`--offload auto`). In casi estremi usa `./server/run.sh --no-vlm`. |

Altre opzioni del server: `./server/run.sh --help`.

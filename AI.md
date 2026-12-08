# Optional AI adapters (fully client-side, privacy-preserving)

The checker is **offline by default** — nothing leaves the browser. The following
optional adapters upgrade accuracy *only if you choose to load them*. Each one is a
plain global object, `window.ATS_AI`, defined before `app.js` runs. If it is absent,
the built-in offline logic is used instead.

## 1. Semantic similarity (transformers.js + MiniLM)

**Active by default (fully local).** `index.html` ships a module adapter that defines
`window.ATS_AI.embed`. It upgrades the **JD relevance** metric from
synonym-normalised TF‑IDF to true sentence embeddings using
`Xenova/all-MiniLM-L6-v2`. Runs entirely in-browser (WASM); the model weights are
**vendored in the repo** (`vendor/models/Xenova/all-MiniLM-L6-v2/`) and loaded
from the same origin — **nothing is downloaded from the internet** and the
resume/JD text never leaves the page. If loading fails, the built-in offline
TF‑IDF value stands.

For reference, the adapter is already bundled in `index.html`:

```js
import { pipeline, env } from './transformers.min.js';
env.allowRemoteModels = false;
env.backends.onnx.wasm.wasmPaths = './vendor/';
env.localModelPath = './vendor/models';
window.ATS_AI.embed = async (text) => {
  const pipe = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
  const out = await pipe(text, { pooling: 'mean', normalize: true });
  return Array.from(out.data);
};
```
```

`app.js` calls `ATS_AI.embed(jd)` and `ATS_AI.embed(resume)`, computes cosine
similarity, and repaints the "JD relevance" KPI. With no adapter, the offline
TF‑IDF value stands.

## 2. OCR for scanned PDFs (Tesseract.js)

**Active by default (lazy).** `index.html` already ships a small loader that defines
`window.ATS_AI.ocrPdf`. Tesseract.js is **not** downloaded until a PDF with no text
layer (a scanned document) is uploaded — so normal use stays fast. OCR runs in a
local worker; the page image never leaves the browser.

`app.js`'s `extractPdf` checks for `ATS_AI.ocrPdf(pdf, { numPages })` only when the
text layer is empty, renders each page to a canvas via PDF.js, and runs Tesseract on
it. If the adapter returns more text than the empty layer, that text is used and the
report notes "Recovered via OCR adapter". If Tesseract can't load (offline/CDN
blocked), it silently falls back to the PDF's own text layer.

For reference, the adapter's core is:

```js
window.ATS_AI.ocrPdf = async (pdf, opts) => {
  const worker = await Tesseract.createWorker('eng');
  const parts = [];
  for (let p = 1; p <= (opts.numPages || pdf.numPages); p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width; canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const { data } = await worker.recognize(canvas);
    parts.push(data.text);
  }
  await worker.terminate();
  return parts.join('\n\n');
};
```

If the adapter returns more text than the empty text layer, the result is used and
the report notes "Recovered via OCR adapter".

## Notes

- Both adapters are **opt-in**. The committed site ships without them, so the repo
  stays light and the privacy promise ("nothing leaves the browser") holds.
- `compromise` (bundled at `vendor/compromise.min.js`) is a *local* NLP library used
  for candidate-name extraction — it also never makes a network call.
- Keeping model/worker URLs on a CDN is fine: the *model weights* are public and
  contain no user data; only inference happens locally.

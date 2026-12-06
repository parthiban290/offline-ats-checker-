# Optional AI adapters (fully client-side, privacy-preserving)

The checker is **offline by default** — nothing leaves the browser. The following
optional adapters upgrade accuracy *only if you choose to load them*. Each one is a
plain global object, `window.ATS_AI`, defined before `app.js` runs. If it is absent,
the built-in offline logic is used instead.

## 1. Semantic similarity (transformers.js + MiniLM)

Upgrades the **JD relevance** metric from synonym-normalised TF‑IDF to true sentence
embeddings. Runs entirely in-browser (WASM/WebGPU); the model is downloaded once by
the browser and cached — the resume text is never sent anywhere.

```html
<!-- after the vendor scripts, before app.js -->
<script type="module">
  import { pipeline } from 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2';
  const embedder = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
  window.ATS_AI = window.ATS_AI || {};
  window.ATS_AI.embed = async (text) => {
    const out = await embedder(text, { pooling: 'mean', normalize: true });
    return Array.from(out.data);
  };
</script>
```

`app.js` calls `ATS_AI.embed(jd)` and `ATS_AI.embed(resume)`, computes cosine
similarity, and repaints the "JD relevance" KPI. With no adapter, the offline
TF‑IDF value stands.

## 2. OCR for scanned PDFs (Tesseract.js)

If a PDF has no text layer (it looks scanned), `extractPdf` checks for
`ATS_AI.ocrPdf(pdf, { numPages })`. Supply one that renders each page to a canvas
via PDF.js and runs Tesseract on it. Tesseract.js runs in a worker, fully local.

```html
<script src="https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js"></script>
<script>
  window.ATS_AI = window.ATS_AI || {};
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
</script>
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

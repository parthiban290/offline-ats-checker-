# Semantic analysis (fully client-side, privacy-preserving)

The checker is **offline by default** — nothing leaves the browser. An optional
embedding + cross-encoder pass upgrades accuracy when you ask for it. It is exposed
as the global `window.ATS_AI`, defined before `app.js` runs. If it is absent (or the
models cannot load), the synchronous offline engine is used instead and the report
says so.

## When the deep pass is available

The MiniLM and ms-marco models plus the ONNX runtime are vendored in the repo, but
browsers block the model fetch on `file://`. Deep analysis therefore needs one of:

- `http://127.0.0.1:8787` (run `Open ATS Checker.bat` or `node server.js`)
- the deployed Vercel URL

On `file://` the app still scores resumes normally with the offline engine.

## What the deep pass adds

`app.js` exposes `analyzeDeep(jdText, resumeText, meta, opts)` (also on
`window.ATS_ENGINE`). It starts from the normal report and then:

1. Parses the posting with `extractJdRequirements`: requirement sections only,
   with must/nice importance, years/degree metadata, and canonical skill anchors.
   It ignores About, benefits, EEO, and most responsibilities prose.
2. Extracts candidate keyphrases from the posting's requirement lines
   (`keyphraseCandidates`) and ranks them KeyBERT-style with **MMR** over MiniLM
   vectors (`mmrSelect`, diversity 0.5). The top phrases are added to the keyword
   ledger, so wording the dictionary missed still counts.
3. Embeds each requirement sentence and each resume bullet/sentence, then checks
   the top 10–20 requirement/evidence pairs with the `ms-marco-MiniLM-L-6-v2`
   cross-encoder. Cosine similarity alone sets **≥ 0.56 = covered, ≥ 0.40 =
   partial**; a lexical match is used as a floor so exact/alias evidence is never
   downgraded by a weak embedding score. The meaning score becomes
   `16 × coverage + 4 × normalised document similarity`.
4. Records the reranked resume line as evidence for every requirement sentence
   (`rep.meaning.units`), shown in the report.

Bulk mode uses a cheap variant first: `applyDocSimilarity` embeds the JD once and
each resume once to refine the wording-similarity half of the meaning score. The
**Deep AI pass** button then runs the full per-resume analysis on demand.

`analyze()` itself stays synchronous and fully offline, so command-line tests and
`file://` use never depend on the model.

## Adapter contract

The bundled adapter in `index.html` defines:

```js
window.ATS_AI.embed(text) -> Promise<number[]>
window.ATS_AI.embedBatch(texts) -> Promise<number[][]>
window.ATS_AI.ready() -> Promise<boolean>
window.ATS_AI.rerankPairs(pairs) -> Promise<number[]>
window.ATS_AI.rerankReady() -> Promise<boolean>
```

The embedding methods cache results by text, so repeated phrases (and the JD in bulk
mode) are embedded once. `rerankPairs` accepts `{query, passage}` objects and
returns one raw logit per pair; app.js uses those scores only to choose evidence,
with cosine/lexical matching as the fallback. `env.allowRemoteModels = false`,
`env.localModelPath = './vendor/models'` and
`env.backends.onnx.wasm.wasmPaths = './vendor/'` keep all model traffic on the same
origin. The models are `Xenova/all-MiniLM-L6-v2` and
`Xenova/ms-marco-MiniLM-L-6-v2` (quantized ONNX); inference runs in-browser via
WASM. No resume or job text is sent anywhere.

Any other adapter that implements the same contract can replace it — for example, a
different local model or an in-house embedding service.

## OCR for scanned PDFs (Tesseract.js)

**Active by default (lazy).** `index.html` ships a loader that defines
`window.ATS_AI.ocrPdf`. Tesseract.js is **not** downloaded until a PDF with no text
layer is uploaded, so normal use stays fast. OCR runs in a local worker; the page
image never leaves the browser. If Tesseract cannot load (offline/CDN blocked), the
app falls back to the PDF's own text layer and flags the file as scanned.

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

## Notes

- The semantic pass is **opt-in** in single mode (checkbox) and background/optional
  in bulk mode. The privacy promise ("nothing leaves the browser") holds in all
  modes.
- `compromise` (bundled at `vendor/compromise.min.js`) is a *local* NLP library used
  for candidate-name extraction — it never makes a network call either.
- The O*NET software taxonomy at `data/onet-skills.js` is embedded at build time; it
  is not fetched at runtime.

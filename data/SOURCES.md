# Third-party sources

## Vendored libraries

| Library | License | Location |
|---------|---------|----------|
| PDF.js | Apache-2.0 | `vendor/pdf*.js` |
| Mammoth.js | BSD-2-Clause | `vendor/mammoth.browser.min.js` |
| fflate | MIT | `vendor/fflate.js` |

The vendored libraries are unmodified copies of their published distributions.

## On-demand OCR

Scanned PDFs can be OCR'd by loading Tesseract.js from jsDelivr when needed. The
page image and recognized text stay in the browser worker; the Tesseract.js script
itself is fetched only when a PDF has no usable text layer.

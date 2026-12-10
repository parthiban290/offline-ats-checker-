# Third-party data sources

## O*NET 31.0 Software Skills

`data/onet-skills.js` is derived from the **O*NET 31.0 Database — Software Skills**
published by the U.S. Department of Labor, Employment and Training Administration
(USDOL/ETA).

- Source: https://www.onetcenter.org/database.html
- License: Creative Commons Attribution 4.0 International (CC BY 4.0)
  https://creativecommons.org/licenses/by/4.0/
- Modifications: entries were deduplicated, generic commodity labels were filtered,
  vendor prefixes were normalised, and each entry was tagged with the O*NET "hot
  technology" flag. USDOL/ETA has not approved, endorsed, or tested these changes.
- Regenerate with:

  ```bash
  node tools/build-onet-skills.mjs "path/to/db_31_0_text/Software Skills.txt"
  ```

O*NET® is a trademark of the U.S. Department of Labor, Employment and Training
Administration.

## Vendored libraries

| Library | License | Location |
|---------|---------|----------|
| PDF.js | Apache-2.0 | `vendor/pdf*.js` |
| Mammoth.js | BSD-2-Clause | `vendor/mammoth.browser.min.js` |
| fflate | MIT | `vendor/fflate.js` |
| compromise | MIT | `vendor/compromise.min.js` |
| transformers.js | Apache-2.0 | `vendor/transformers.min.js` |
| all-MiniLM-L6-v2 (ONNX export) | Apache-2.0 | `vendor/models/Xenova/all-MiniLM-L6-v2/` |

The vendored libraries are unmodified copies of their published distributions.

#!/usr/bin/env node
/*
 * Builds data/onet-skills.js from the O*NET 31.0 "Software Skills.txt" file.
 *
 * Usage:
 *   1. Download https://www.onetcenter.org/dl_files/database/db_31_0_text.zip
 *   2. Unzip and run:
 *      node tools/build-onet-skills.mjs path/to/db_31_0_text/"Software Skills.txt"
 *
 * The generated list is filtered to names that can realistically appear in a
 * resume or job posting; generic commodity labels ("Data base reporting
 * software") are dropped.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = process.argv[2];
if (!src) {
  console.error('Usage: node tools/build-onet-skills.mjs <path to "Software Skills.txt">');
  process.exit(1);
}

const lines = fs.readFileSync(src, 'utf8').split(/\r?\n/);
const header = lines[0].split('\t');
const idx = {
  example: header.indexOf('Workplace Example'),
  hot: header.indexOf('Hot Technology')
};
if (idx.example < 0) {
  console.error('Unexpected header:', header);
  process.exit(1);
}

const GENERIC_TAIL = /\s+(software|system|systems|suite|platform|environment|application|applications|tools?|technology|technologies|services?|package|program|programs|databases?)$/i;
const GENERIC_WORDS = new Set([
  'software', 'system', 'systems', 'suite', 'platform', 'environment',
  'application', 'applications', 'tool', 'tools', 'technology', 'technologies',
  'service', 'services', 'package', 'program', 'programs', 'data', 'base',
  'database', 'reporting', 'management', 'information', 'business', 'office',
  'document', 'documents', 'documentation', 'email', 'spreadsheet', 'word',
  'processing', 'presentation', 'calendar', 'scheduling', 'project', 'content',
  'workflow', 'graphic', 'video', 'web', 'page', 'desktop', 'publishing',
  'instant', 'messaging', 'enterprise', 'resource', 'planning', 'accounting',
  'financial', 'analysis', 'analytics', 'intelligence', 'customer', 'relation',
  'relationship', 'human', 'development', 'integration', 'middleware',
  'network', 'storage', 'security', 'backup', 'server', 'client', 'cloud',
  'map', 'creation', 'point', 'sale', 'procurement', 'inventory', 'medical',
  'reference', 'search', 'engine', 'portal', 'transaction', 'processing',
  'design', 'graphic', 'graphics', 'modeling', 'simulation', '3d', '2d',
  'visualization', 'authoring', 'editing', 'publishing', 'conversion',
  'recording', 'monitoring', 'scanning', 'imaging', 'statistical', 'math',
  'mathematical', 'scientific', 'engineering', 'manufacturing', 'industrial',
  'warehouse', 'retail', 'healthcare', 'clinical', 'legal', 'insurance',
  'payroll', 'tax', 'compliance', 'reporting', 'communication', 'collaboration',
  'productivity', 'utilities', 'utility', 'security', 'networking'
]);

const VENDOR_PREFIX = [
  [/^Adobe Systems\s+/i, 'Adobe '],
  [/^Microsoft\s+/i, 'Microsoft '],
  [/^IBM\s+/i, 'IBM '],
  [/^The MathWorks\s+/i, 'MathWorks ']
];

const HOT = new Map();

function clean(name) {
  let s = String(name || '').replace(/\s+/g, ' ').trim();
  for (const [re, rep] of VENDOR_PREFIX) s = s.replace(re, rep);
  // "Adobe Creative Cloud software" -> "Adobe Creative Cloud"
  let guard = 0;
  while (GENERIC_TAIL.test(s) && guard++ < 2) s = s.replace(GENERIC_TAIL, '').trim();
  return s;
}

function isNoise(name) {
  const n = name.toLowerCase();
  const w = n.split(' ');
  if (n.length < 2 || n.length > 44) return true;
  if (w.length > 5) return true;
  if (/^\d/.test(n)) return true;
  if (/^[a-z][\s\d]/i.test(name)) return true;
  if (/^[a-z]$/i.test(name)) return true;
  if (/[<>{}]/.test(n)) return true;
  if (GENERIC_TAIL.test(n)) return true;
  if (GENERIC_WORDS.has(w[0])) return true;
  if (GENERIC_WORDS.has(w[w.length - 1]) && w.length <= 2) return true;
  if (/\b(and|or)\b/.test(n) && w.length > 3) return true;
  const meaningful = w.filter((x) => !GENERIC_WORDS.has(x) && !/^(the|of|for|in|on|with|to|a|an)$/.test(x));
  if (meaningful.length === 0) return true;
  if (w.length === 1 && n.length <= 2 && !/[+#]/.test(n)) return true;
  return false;
}

for (let i = 1; i < lines.length; i++) {
  const cols = lines[i].split('\t');
  if (cols.length < 2) continue;
  const raw = clean(cols[idx.example]);
  if (!raw || isNoise(raw)) continue;
  const key = raw.toLowerCase();
  const hot = idx.hot >= 0 && String(cols[idx.hot] || '').trim().toUpperCase() === 'Y';
  HOT.set(key, (HOT.get(key) || false) || hot);
  if (!HOT.has('__display:' + key)) HOT.set('__display:' + key, raw);
}

const rows = [];
for (const [key, hot] of HOT) {
  if (key.startsWith('__display:')) continue;
  rows.push([HOT.get('__display:' + key), hot ? 1 : 0]);
}
rows.sort((a, b) => a[0].localeCompare(b[0]));

const out = `/*!
 * O*NET 31.0 Software Skills (technology examples).
 * Source: O*NET 31.0 Database by the U.S. Department of Labor, Employment and
 * Training Administration (USDOL/ETA). Used under the CC BY 4.0 license.
 * O*NET is a trademark of USDOL/ETA. This project has modified the data by
 * deduplicating, filtering generic commodity labels, and normalising vendor
 * prefixes. USDOL/ETA has not approved, endorsed, or tested these changes.
 * https://www.onetcenter.org/database.html
 *
 * Format: [name, isHotTechnology]
 */
(function (g) {
  var data = ${JSON.stringify(rows)};
  g.ATS_ONET_SKILLS = data;
  if (typeof module !== 'undefined' && module.exports) module.exports = data;
})(typeof window !== 'undefined' ? window : globalThis);
`;

const dest = path.join(__dirname, '..', 'data', 'onet-skills.js');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, out);

console.log('entries:', rows.length, '| hot:', rows.filter((r) => r[1]).length);
console.log('file:', dest, (out.length / 1024).toFixed(0) + ' KB');
const sample = rows.filter((r) => r[1]).slice(0, 40).map((r) => r[0]);
console.log('hot sample:', sample.join(', '));

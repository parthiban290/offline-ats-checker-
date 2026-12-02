/* Rebuilds the test fixtures with fflate so the ZIPs use forward-slash
   entry names (PowerShell's Compress-Archive writes backslashes, which
   JSZip and Word both reject).

   Run: node test/build-fixtures.js
*/
const fs = require('fs');
const path = require('path');
const { zipSync, strToU8 } = require(path.join(__dirname, '..', 'vendor', 'fflate.js'));

const root = path.join(__dirname, '..');
const out = __dirname;

/* ---------- 1. a valid .docx ---------- */
const paras = [
  'Priya Ramesh',
  'Chennai, Tamil Nadu | priya.ramesh@example.com | +91 98400 12345 | linkedin.com/in/priyaramesh',
  'SUMMARY',
  'Finance professional with 6 years of experience in accounting operations, month-end close and statutory compliance.',
  'WORK EXPERIENCE',
  'Senior Accounts Executive - Sundaram Precision Pvt Ltd, Chennai',
  'Jun 2021 - Present',
  'Managed accounts payable and receivable for 180 vendors, reducing overdue payables by 32%',
  'Filed GST returns and TDS statements for 3 entities with zero late-filing penalties',
  'Led bank reconciliation and intercompany reconciliation for 4 group companies',
  'Accounts Executive - Anand Associates, Coimbatore',
  'Aug 2018 - May 2021',
  'Maintained Tally ERP entries across 2,400 vouchers per month',
  'EDUCATION',
  'B.Com, Bharathiar University, 2018',
  'SKILLS',
  'Tally ERP, GST, TDS, Accounts Payable, Accounts Receivable, Financial Reporting, Variance Analysis, Bank Reconciliation, Advanced Excel, Pivot Tables, VLOOKUP, IFRS, Statutory Audit'
];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const body = paras.map((p) => `<w:p><w:r><w:t xml:space="preserve">${esc(p)}</w:t></w:r></w:p>`).join('');

const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
  + '</Types>';

const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
  + '</Relationships>';

const document = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
  + body + '<w:sectPr/></w:body></w:document>';

const docx = zipSync({
  '[Content_Types].xml': strToU8(contentTypes),
  '_rels/.rels': strToU8(rels),
  'word/document.xml': strToU8(document)
}, { level: 6 });

fs.writeFileSync(path.join(out, 'sample-resume.docx'), docx);
console.log('wrote sample-resume.docx  ' + docx.length + ' bytes');

/* ---------- 2. the bulk zip ---------- */
const bulkDir = path.join(out, 'bulk');
const files = {};
(function walk(dir, prefix) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return walk(full, prefix + e.name + '/');
    files[prefix + e.name] = new Uint8Array(fs.readFileSync(full));
  });
})(bulkDir, '');

// keep the fresh docx in the zip, not the stale PowerShell one
files['Arun_Kumar_Resume.docx'] = new Uint8Array(docx);

const zip = zipSync(files, { level: 6 });
fs.writeFileSync(path.join(out, 'sample-bulk.zip'), zip);
console.log('wrote sample-bulk.zip     ' + zip.length + ' bytes, ' + Object.keys(files).length + ' entries');
Object.keys(files).sort().forEach((k) => console.log('   ' + k));

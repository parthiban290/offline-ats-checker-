/* Sample data used by the "Load sample" button and by the test suite. */
(function (global) {
  'use strict';

  var JD = [
    'Senior Accounts Executive — Finance Shared Services',
    '',
    'We are looking for an experienced Accounts Executive to join our finance team in Chennai.',
    '',
    'Responsibilities:',
    '- Own day-to-day bookkeeping, accounts payable and accounts receivable cycles',
    '- Prepare monthly financial reporting packs and variance analysis for management',
    '- Handle GST returns, TDS compliance and support the annual statutory audit',
    '- Drive month-end close, bank reconciliation and intercompany reconciliation',
    '- Improve process efficiency using Excel models, pivot tables and VLOOKUP',
    '',
    'Requirements:',
    '- 4+ years of experience in accounting or finance operations',
    '- Strong knowledge of Tally ERP and TDS compliance',
    '- Advanced Excel (pivot tables, VLOOKUP, macros preferred)',
    '- Working knowledge of IFRS and statutory audit requirements',
    '- Experience with SAP or similar ERP is required',
    '- Excellent stakeholder management and communication skills',
    '',
    'Nice to have:',
    '- Power BI dashboards',
    '- Six Sigma or Lean process improvement certification',
    '- Experience with shared services centres'
  ].join('\n');

  var RESUME = [
    'PRIYA RAMESH',
    'Chennai, Tamil Nadu | priya.ramesh@example.com | +91 98400 12345 | linkedin.com/in/priyaramesh',
    '',
    'SUMMARY',
    'Finance professional with 6 years of experience in accounting operations, month-end close and statutory compliance for mid-sized manufacturing businesses.',
    '',
    'WORK EXPERIENCE',
    'Senior Accounts Executive — Sundaram Precision Pvt Ltd, Chennai',
    'Jun 2021 - Present',
    '- Managed accounts payable and receivable for a book of 180 vendors, reducing overdue payables by 32%',
    '- Prepared monthly financial reporting packs and variance analysis reviewed by the CFO',
    '- Filed GST returns and TDS statements for 3 entities with zero late-filing penalties',
    '- Led bank reconciliation and intercompany reconciliation for 4 group companies',
    '- Automated a VLOOKUP-based reconciliation workbook that cut month-end close from 9 to 5 days',
    '',
    'Accounts Executive — Anand Associates, Coimbatore',
    'Aug 2018 - May 2021',
    '- Maintained Tally ERP entries across 2,400 vouchers per month',
    '- Supported statutory audit and prepared schedules for the auditors',
    '',
    'EDUCATION',
    'B.Com, Bharathiar University, 2018',
    '',
    'SKILLS',
    'Tally ERP, GST, TDS, Accounts Payable, Accounts Receivable, Financial Reporting, Variance Analysis, Bank Reconciliation, Advanced Excel, Pivot Tables, VLOOKUP, IFRS, Statutory Audit'
  ].join('\n');

  var api = { jd: JD, resume: RESUME };
  global.ATS_SAMPLES = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);

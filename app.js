/* =====================================================================
   ATS Resume Checker — scoring engine + UI
   No network calls. No dependencies beyond the two vendored parsers
   (PDF.js for PDFs, Mammoth.js for DOCX) loaded from ./vendor.
   ===================================================================== */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------
     1. Language data
     ------------------------------------------------------------------ */

  // Stop words + JD boilerplate that must never be treated as skills/keywords.
  var STOP = new Set(('a about above across after again against all also am an and any are as at be because been before being below between both by '
    + 'can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is '
    + 'it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such '
    + 'than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which '
    + 'while who whom why will with would you your yours yourself yourselves etc via per using use used within upon among may might must shall able '
    + 'role work working works job position candidate candidates ideal preferred required requirements responsibilities qualifications experience years year '
    + 'team teams company companies looking seeking join plus strong good excellent new help including well also opportunity opportunities applicant applicants '
    + 'apply application day days month months time full part based must-have nice have has had we\'ll our our '
    + 'job description job duties roles responsibilities requirements qualifications preferred skills experience '
    + 'the company we are we offer our team join us apply today career opportunity equal opportunity eeoc '
    ).split(/\s+/));

  // Generic filler that should never become a standalone keyword.
  var NOISE_HEADINGS = /^(about|about the job|about us|about the role|job description|role|position|company|overview|introduction|what we do|who we are|why join us|responsibilities|requirements|qualifications|skills|benefits|apply|how to apply|equal opportunity|eeoc|careers|hiring|job summary|job description|key responsibilities|preferred|nice to have|the ideal candidate|we are looking for)\b/i;

  // Action verbs weighted for resume strength scoring.
  var ACTION_VERBS = new Set(('achieved accelerated administered analyzed analysed architected audited automated built chaired coached collaborated communicated '
    + 'completed conceived conducted configured consolidated constructed contributed converted coordinated created cut delivered deployed designed developed '
    + 'directed documented drove earned engineered established evaluated executed expanded facilitated forecasted generated grew guided identified implemented '
    + 'improved increased influenced initiated innovated inspected installed integrated introduced launched led leveraged maintained managed mentored migrated '
    + 'modernized negotiated optimized optimised orchestrated organized oversaw owned partnered performed pioneered planned prepared presented prioritized '
    + 'produced programmed proposed provided published reduced refined reorganized resolved restored reviewed revamped saved scaled scheduled secured '
    + 'shipped simplified spearheaded standardized streamlined strengthened structured supported tested trained transformed upgraded validated').split(/\s+/));

  // [canonical term, category, ...aliases] — category used for department detection.
  // Categories: engineering, marketing, finance, hr, sales, operations, design, general
  var SKILLS = [
    ['JavaScript', 'engineering', 'js'], ['TypeScript', 'engineering'], ['React', 'engineering', 'react.js', 'reactjs'],
    ['Next.js', 'engineering', 'nextjs'], ['Vue', 'engineering', 'vue.js', 'vuejs'], ['Angular', 'engineering', 'angularjs'],
    ['Node.js', 'engineering', 'nodejs', 'node'], ['Express', 'engineering', 'express.js'], ['Python', 'engineering'],
    ['Django', 'engineering'], ['Flask', 'engineering'], ['FastAPI', 'engineering'], ['Java', 'engineering'],
    ['Spring Boot', 'engineering', 'springboot', 'spring'], ['C#', 'engineering', 'csharp'], ['.NET', 'engineering', 'dotnet', 'asp.net'],
    ['PHP', 'engineering'], ['Laravel', 'engineering'], ['Ruby', 'engineering', 'ruby on rails'], ['Go', 'engineering', 'golang'],
    ['Rust', 'engineering'], ['Kotlin', 'engineering'], ['Swift', 'engineering'], ['Flutter', 'engineering'],
    ['React Native', 'engineering'], ['Dart', 'engineering'], ['HTML', 'engineering', 'html5'], ['CSS', 'engineering', 'css3'],
    ['Sass', 'engineering', 'scss'], ['Tailwind', 'engineering', 'tailwindcss'], ['Bootstrap', 'engineering'], ['jQuery', 'engineering'],
    ['SQL', 'engineering'], ['MySQL', 'engineering'], ['PostgreSQL', 'engineering', 'postgres'], ['MongoDB', 'engineering', 'mongo'],
    ['Redis', 'engineering'], ['Oracle', 'engineering'], ['SQL Server', 'engineering', 'mssql'], ['SQLite', 'engineering'],
    ['NoSQL', 'engineering'], ['Elasticsearch', 'engineering', 'elastic search'], ['GraphQL', 'engineering'],
    ['REST API', 'engineering', 'rest apis', 'restful', 'rest', 'api', 'apis', 'restful api', 'restful apis'], ['Microservices', 'engineering'], ['gRPC', 'engineering'],
    ['AWS', 'engineering', 'amazon web services'], ['Azure', 'engineering'], ['GCP', 'engineering', 'google cloud'],
    ['Docker', 'engineering'], ['Kubernetes', 'engineering', 'k8s'], ['Terraform', 'engineering'], ['Ansible', 'engineering'],
    ['Jenkins', 'engineering'], ['CI/CD', 'engineering', 'ci cd', 'continuous integration', 'continuous delivery'],
    ['Git', 'engineering'], ['GitHub', 'engineering'], ['GitLab', 'engineering'], ['Bitbucket', 'engineering'],
    ['Linux', 'engineering'], ['Bash', 'engineering', 'shell scripting'], ['Nginx', 'engineering'], ['Apache', 'engineering'],
    ['Serverless', 'engineering'], ['Lambda', 'engineering'], ['Machine Learning', 'engineering', 'ml'],
    ['Deep Learning', 'engineering'], ['NLP', 'engineering', 'natural language processing'], ['Computer Vision', 'engineering'],
    ['TensorFlow', 'engineering'], ['PyTorch', 'engineering'], ['Scikit-learn', 'engineering', 'sklearn'], ['Pandas', 'engineering'],
    ['NumPy', 'engineering'], ['OpenAI', 'engineering'], ['LLM', 'engineering', 'large language models'],
    ['Data Analysis', 'engineering', 'data analytics'], ['Data Science', 'engineering'], ['Power BI', 'engineering', 'powerbi'],
    ['Tableau', 'engineering'], ['Excel', 'engineering', 'ms excel', 'advanced excel', 'microsoft excel'],
    ['Pivot Tables', 'engineering', 'pivot table'], ['VLOOKUP', 'engineering', 'vlookup'], ['Macros', 'engineering', 'vba'],
    ['Google Sheets', 'engineering'], ['Looker', 'engineering', 'looker studio'], ['ETL', 'engineering'],
    ['Snowflake', 'engineering'], ['BigQuery', 'engineering'], ['Spark', 'engineering', 'apache spark'],
    ['Hadoop', 'engineering'], ['Airflow', 'engineering'], ['dbt', 'engineering'], ['Kafka', 'engineering'],
    ['Agile', 'engineering'], ['Scrum', 'engineering'], ['Kanban', 'engineering'], ['Jira', 'engineering'],
    ['Confluence', 'engineering'], ['SAFe', 'engineering'], ['Waterfall', 'engineering'], ['SDLC', 'engineering'], ['DevOps', 'engineering', 'devops'],
    ['Stakeholder Management', 'engineering', 'stakeholder'], ['Project Management', 'engineering', 'project manager'],
    ['Product Management', 'engineering'], ['Roadmap', 'engineering'], ['Sprint Planning', 'engineering', 'sprint'],
    ['Requirements Gathering', 'engineering', 'business requirements', 'brd'], ['Business Analysis', 'engineering', 'business analyst'],
    ['UAT', 'engineering', 'user acceptance testing'], ['Salesforce', 'sales'], ['HubSpot', 'sales'],
    ['SAP', 'finance', 'oracle erp'], ['Zoho', 'sales'], ['Tally', 'finance', 'tally erp'], ['QuickBooks', 'finance', 'quickbooks online'],
    ['Xero', 'finance'], ['GST', 'finance'], ['TDS', 'finance'], ['Taxation', 'finance', 'tax'], ['Audit', 'finance', 'auditing'],
    ['Bookkeeping', 'finance', 'book keeping'], ['Accounts Payable', 'finance', 'ap'], ['Accounts Receivable', 'finance', 'ar'],
    ['Financial Reporting', 'finance', 'financial statements'], ['Budgeting', 'finance', 'budget'], ['Forecasting', 'finance'],
    ['Variance Analysis', 'finance'], ['Reconciliation', 'finance', 'bank reconciliation'], ['P&L', 'finance', 'profit and loss'],
    ['IFRS', 'finance'], ['GAAP', 'finance'], ['Costing', 'finance'], ['Payroll', 'finance'],
    ['Figma', 'design'], ['Adobe Photoshop', 'design', 'photoshop'], ['Adobe Illustrator', 'design', 'illustrator'],
    ['Adobe XD', 'design'], ['Sketch', 'design'], ['Canva', 'design'], ['InDesign', 'design'], ['UX', 'design', 'user experience'],
    ['UI', 'design', 'user interface'], ['Wireframe', 'design', 'wireframing'], ['Prototyping', 'design', 'prototype'],
    ['Design System', 'design'], ['SEO', 'marketing', 'search engine optimization'], ['SEM', 'marketing'],
    ['Google Analytics', 'marketing', 'ga4'], ['Google Ads', 'marketing', 'adwords'], ['Meta Ads', 'marketing', 'facebook ads'],
    ['Content Marketing', 'marketing'], ['Copywriting', 'marketing'], ['Email Marketing', 'marketing', 'mailchimp'],
    ['Social Media', 'marketing'], ['CRM', 'sales'], ['Lead Generation', 'sales'], ['Customer Service', 'sales', 'customer support'],
    ['Customer Success', 'sales'], ['Sales', 'sales'], ['Negotiation', 'sales'], ['Cold Calling', 'sales'],
    ['Recruitment', 'hr', 'talent acquisition', 'hiring'], ['Onboarding', 'hr'], ['HRIS', 'hr'],
    ['HR Policies', 'hr', 'human resources'], ['Performance Management', 'hr'], ['Operations', 'operations'],
    ['Logistics', 'operations'], ['Supply Chain', 'operations'], ['Procurement', 'operations', 'purchasing'],
    ['Inventory Management', 'operations', 'inventory'], ['Quality Assurance', 'operations', 'qa'],
    ['Quality Control', 'operations', 'qc'], ['Six Sigma', 'operations'], ['Lean', 'operations'], ['ISO 9001', 'operations', 'iso'],
    ['SOP', 'operations', 'standard operating procedures'], ['Process Improvement', 'operations'],
    ['Root Cause Analysis', 'operations', 'rca'], ['5S', 'operations'], ['Health and Safety', 'operations', 'ehs', 'hse'],
    ['Microsoft Office', 'general', 'ms office'], ['Word', 'general', 'ms word'], ['PowerPoint', 'general', 'powerpoint'],
    ['Outlook', 'general'], ['Visio', 'general'], ['Python scripting', 'engineering'], ['Automation', 'engineering'],
    ['Testing', 'engineering', 'unit testing'], ['Selenium', 'engineering'], ['Cypress', 'engineering'],
    ['Playwright', 'engineering'], ['Jest', 'engineering'], ['Manual Testing', 'engineering'], ['Load Testing', 'engineering'],
    ['Postman', 'engineering'], ['Swagger', 'engineering'], ['OAuth', 'engineering'], ['JWT', 'engineering'],
    ['Security', 'engineering', 'cybersecurity', 'authentication', 'authorization', 'access control', 'secure coding'], ['Penetration Testing', 'engineering', 'pen test'],
    ['Networking', 'engineering'], ['TCP/IP', 'engineering'], ['VPN', 'engineering'], ['Firewall', 'engineering'],
    ['Active Directory', 'engineering'], ['Windows Server', 'engineering'], ['VMware', 'engineering'],
    ['Backup and Recovery', 'engineering'], ['Technical Writing', 'general', 'documentation'],
    ['Presentation Skills', 'general', 'presentations'], ['Problem Solving', 'general'],
    ['Communication Skills', 'general'], ['Leadership', 'general'], ['Mentoring', 'general'],
    ['Cross-functional Collaboration', 'general', 'cross functional'], ['Time Management', 'general'], ['Multitasking', 'general']
  ];

  // Professional certifications and licences — matched like skills.
  var CERTIFICATIONS = [
    ['CPA', 'finance', 'certified public accountant'], ['CFA', 'finance', 'chartered financial analyst'],
    ['CA', 'finance', 'chartered accountant'], ['CS', 'finance', 'company secretary'],
    ['CMA', 'finance', 'cost and management accountant'], ['ACCA', 'finance'],
    ['PMP', 'general', 'project management professional'], ['PRINCE2', 'general'],
    ['CSM', 'general', 'certified scrum master', 'scrum master'],
    ['CISA', 'general', 'certified information systems auditor'],
    ['CISSP', 'general', 'certified information systems security professional'],
    ['CCNA', 'engineering', 'cisco certified network associate'], ['ITIL', 'general'],
    ['Six Sigma Green Belt', 'operations', 'green belt'],
    ['Six Sigma Black Belt', 'operations', 'black belt'],
    ['SHRM', 'hr', 'shrm-cp', 'shrm-scp'], ['AWS Certified', 'engineering'],
    ['Azure Certified', 'engineering'], ['CKA', 'engineering', 'certified kubernetes administrator'],
    ['Google Analytics Certified', 'marketing'], ['HubSpot Certified', 'marketing'],
    ['Salesforce Certified', 'sales'], ['CFP', 'finance', 'certified financial planner'],
    ['NEBOSH', 'operations']
  ];

  var ALL_SKILLS = SKILLS.concat(CERTIFICATIONS);

  // Generic posting filler — never worth a keyword slot on its own.
  var FILLER = new Set(('shared services knowledge process processes business support ability executive senior junior lead manager engineer analyst specialist consultant officer intern trainee position opportunity growth environment excellent strong good great various multiple new other similar related relevant preferred required desired responsibilities requirement requirements years experience working work team teams company companies etc also plus').split(' '));

  // Words that appear in almost every requirement sentence. They describe the
  // bar ("proficiency in", "familiarity with", "basic understanding") rather
  // than the skill, so they must not dilute requirement coverage.
  var REQUIREMENT_NOISE = new Set(('proficient proficiency proficiently familiarity familiar knowledgeable understanding basic basics programming logical pursuing holding related discipline development develop developing experienced skilled talented motivated passionate dedicated dynamic detail-oriented self-motivated results-driven high-performance').split(' '));

  // Optional open-data taxonomy: O*NET 31.0 Software Skills examples
  // (data/onet-skills.js, CC BY 4.0 — see data/SOURCES.md). Loaded from the
  // global in the browser and via require() in Node.
  var EXTERNAL_SKILLS = null;
  try {
    if (global.ATS_ONET_SKILLS) EXTERNAL_SKILLS = global.ATS_ONET_SKILLS;
    else if (typeof require === 'function') EXTERNAL_SKILLS = require('./data/onet-skills.js');
  } catch (e) { EXTERNAL_SKILLS = null; }

  // Department detection signals used to compare JD vs resume domain.
  var DEPT_SIGNALS = [
    { key: 'engineering', label: 'Software / Engineering', re: /\b(software|developer|engineer|backend|frontend|full.?stack|python|java|javascript|react|node|aws|docker|kubernetes|sql|git|api|microservice|devops|cloud|programming|code)\b/i },
    { key: 'data', label: 'Data / Analytics', re: /\b(data scien|data analyst|machine learning|deep learning|nlp|analytics|etl|warehouse|big data|statistic|tableau|power bi|pandas|tensorflow|pytorch)\b/i },
    { key: 'devops', label: 'DevOps / Cloud', re: /\b(devops|sre|site reliability|kubernetes|docker|terraform|ansible|ci\/cd|jenkins|aws|azure|gcp|cloud infrastructure)\b/i },
    { key: 'qa', label: 'Quality Assurance / Testing', re: /\b(quality assurance|qa engineer|test automation|selenium|cypress|playwright|manual testing|test cases|regression test)\b/i },
    { key: 'security', label: 'Cybersecurity', re: /\b(cybersecurity|security engineer|penetration test|soc analyst|infosec|risk assess|vulnerability|firewall|siem)\b/i },
    { key: 'marketing', label: 'Digital Marketing', re: /\b(marketing|social media|seo|sem|google ads|meta ads|facebook|instagram|campaign|content|brand|copywriting|hubspot|analytics|lead generation|email marketing)\b/i },
    { key: 'finance', label: 'Finance / Accounts', re: /\b(account|finance|gst|tds|audit|tally|reconcil|bookkeep|payable|receivable|tax|ifrs|gaap|payroll|financial)\b/i },
    { key: 'accounting', label: 'Accounting', re: /\b(bookkeep|accounts payable|accounts receivable|general ledger|journal entr|reconciliation|month.?end close|statutory audit|cost accounting)\b/i },
    { key: 'banking', label: 'Banking / Financial Services', re: /\b(banking|credit analysis|loan|underwriting|wealth management|portfolio|investment|treasury|kyc|aml|mutual fund)\b/i },
    { key: 'insurance', label: 'Insurance', re: /\b(insurance|actuar|claims|policyholder|underwriting|reinsurance|premium)\b/i },
    { key: 'hr', label: 'HR / Recruitment', re: /\b(human resources|recruit|talent|onboard|payroll|hr policies|performance management|employee relations|compensation|benefits)\b/i },
    { key: 'sales', label: 'Sales / Business Development', re: /\b(sales|business development|crm|lead generation|negotiation|cold call|revenue|client acquisition|account executive|territory)\b/i },
    { key: 'customer', label: 'Customer Support / Success', re: /\b(customer service|customer support|customer success|help ?desk|call cent|contact cent|technical support|client relations)\b/i },
    { key: 'operations', label: 'Operations / Supply Chain', re: /\b(operations|logistics|supply chain|procurement|inventory|warehouse|quality|six sigma|lean|sop)\b/i },
    { key: 'manufacturing', label: 'Manufacturing / Production', re: /\b(manufactur|production|assembly|machin|cnc|plant|shop floor|lean manufactur|iso 9001|maintenance)\b/i },
    { key: 'design', label: 'Design / Creative', re: /\b(design|figma|photoshop|illustrator|ux|ui|wireframe|prototype|branding|creative|graphic)\b/i },
    { key: 'product', label: 'Product Management', re: /\b(product manager|product owner|roadmap|product lifecycle|backlog|user story|product strategy)\b/i },
    { key: 'project', label: 'Project / Program Management', re: /\b(project manager|program manager|pmp|prince2|project plan|delivery manager|scrum master)\b/i },
    { key: 'consulting', label: 'Consulting', re: /\b(consultant|consulting|advisory|strategy|engagement|client deliverable)\b/i },
    { key: 'healthcare', label: 'Healthcare', re: /\b(clinical|patient|nursing|medical|pharma|healthcare|hospital|hipaa|emr|ehr)\b/i },
    { key: 'education', label: 'Education / Training', re: /\b(teacher|trainer|curriculum|instruction|lecturer|academic|tutor|education)\b/i },
    { key: 'legal', label: 'Legal / Compliance', re: /\b(legal|paralegal|attorney|law firm|compliance|contract|litigation|regulatory|gdpr)\b/i },
    { key: 'hospitality', label: 'Hospitality / Travel', re: /\b(hospitality|hotel|restaurant|food service|tourism|travel|front desk|housekeeping)\b/i },
    { key: 'retail', label: 'Retail / E-commerce', re: /\b(retail|e-?commerce|merchandising|category management|point of sale|shopify|amazon seller)\b/i },
    { key: 'construction', label: 'Construction / Real Estate', re: /\b(construction|civil engineer|site engineer|real estate|property|architect|contractor|estimation|autocad)\b/i },
    { key: 'telecom', label: 'Telecom', re: /\b(telecom|network engineer|4g|5g|lte|fiber|rf planning|wireless)\b/i },
    { key: 'administration', label: 'Administration / Office', re: /\b(administrative|office manager|executive assistant|scheduling|receptionist|data entry|calendar)\b/i },
    { key: 'government', label: 'Government / Public Sector', re: /\b(government|public sector|municipal|policy|public administration|regulatory affairs)\b/i },
    { key: 'nonprofit', label: 'Nonprofit / NGO', re: /\b(nonprofit|non-profit|ngo|fundrais|volunteer|grant writing|charity)\b/i }
  ];

  // Synonym / abbreviation groups. Matching a term also accepts any other
  // member of its group, so "JS" counts as JavaScript and "AP" as Accounts
  // Payable. Purely static — no network, no external dataset.
  var SYNONYM_GROUPS = [
    ['accounts payable', 'ap', 'a/p'], ['accounts receivable', 'ar', 'a/r'],
    ['javascript', 'js'], ['typescript', 'ts'], ['node.js', 'nodejs', 'node'],
    ['react', 'react.js', 'reactjs'], ['vue', 'vue.js', 'vuejs'],
    ['customer service', 'customer support', 'client support', 'cs'],
    ['human resources', 'hr'], ['information technology', 'it'],
    ['quality assurance', 'qa', 'q.a'], ['quality control', 'qc'],
    ['business development', 'biz dev', 'bd'], ['artificial intelligence', 'ai'],
    ['machine learning', 'ml'], ['user experience', 'ux'], ['user interface', 'ui'],
    ['search engine optimization', 'seo'], ['social media marketing', 'smm'],
    ['continuous integration', 'ci'], ['continuous delivery', 'cd'],
    ['ci/cd', 'ci cd', 'continuous integration continuous delivery'],
    ['rest api', 'rest apis', 'restful', 'rest'], ['project management', 'pm'],
    ['product management', 'pm'], ['purchase order', 'po'],
    ['profit and loss', 'p&l', 'pnl', 'pl'], ['research and development', 'r&d'],
    ['key performance indicator', 'kpi'], ['key performance indicators', 'kpis'],
    ['return on investment', 'roi'], ['statement of work', 'sow'],
    ['service level agreement', 'sla'], ['end of day', 'eod'],
    ['business to business', 'b2b'], ['business to consumer', 'b2c'],
    ['software as a service', 'saas'], ['on premise', 'on-prem', 'onpremises', 'on premises'],
    ['general ledger', 'gl'], ['accounting', 'accounts', 'account'],
    ['reconciliation', 'reconciliations', 'reconcile', 'reconciling'],
    ['forecast', 'forecasting', 'forecasted'], ['budget', 'budgeting', 'budgets'],
    ['audit', 'auditing', 'audits'], ['tax', 'taxation', 'taxes'],
    ['payroll', 'pay roll'], ['recruitment', 'recruiting', 'talent acquisition', 'hiring'],
    ['onboarding', 'on-boarding'], ['negotiation', 'negotiating', 'negotiations'],
    ['presentation', 'presentations', 'presenting'], ['leadership', 'leading', 'lead'],
    ['communication', 'communications', 'communicating'],
    ['problem solving', 'problem-solving', 'troubleshooting'],
    ['time management', 'prioritization', 'prioritisation'],
    ['stakeholder management', 'stakeholder engagement'],
    ['cross functional', 'cross-functional', 'crossfunctional'],
    ['data analysis', 'data analytics', 'analytics'],
    ['microsoft excel', 'ms excel', 'excel'], ['microsoft office', 'ms office'],
    ['powerpoint', 'power point', 'ms powerpoint'],
    ['photoshop', 'adobe photoshop'], ['illustrator', 'adobe illustrator'],
    ['figma', 'figma design'], ['wordpress', 'wp'],
    ['google analytics', 'ga', 'ga4'], ['customer relationship management', 'crm'],
    ['enterprise resource planning', 'erp'], ['supply chain management', 'scm'],
    ['standard operating procedure', 'sop', 'standard operating procedures'],
    ['root cause analysis', 'rca'], ['iso 9001', 'iso9001'],
    ['health and safety', 'ehs', 'hse', 'ohs'], ['six sigma', '6 sigma', '6sigma'],
    ['lean manufacturing', 'lean'],
    // Seniority / role abbreviations (ESCO/O*NET-inspired)
    ['senior', 'sr', 'snr'], ['junior', 'jr', 'jnr'], ['manager', 'mgr'],
    ['director', 'dir'], ['engineer', 'eng'], ['developer', 'dev'],
    ['administrator', 'admin'], ['assistant', 'asst'], ['supervisor', 'supvr'],
    ['accountant', 'acct'], ['representative', 'rep'], ['coordinator', 'coord'],
    ['executive', 'exec'], ['specialist', 'spec'], ['technology', 'tech'],
    ['management', 'mgmt'], ['department', 'dept'], ['approximately', 'approx'],
    ['vice president', 'vp'], ['chief executive officer', 'ceo'],
    ['chief financial officer', 'cfo'], ['chief technology officer', 'cto'],
    ['chief operating officer', 'coo'], ['human resources', 'human resource'],
    ['quality management system', 'qms'], ['salesforce crm', 'salesforce'],
    ['e-commerce', 'ecommerce'], ['api', 'apis'], ['frontend', 'front end', 'front-end'],
    ['backend', 'back end', 'back-end'], ['full stack', 'fullstack', 'full-stack'],
    ['devops', 'dev ops'], ['associate degree', 'associated degree'],
    ['bachelor of commerce', 'b.com', 'bcom'], ['master of business administration', 'mba'],
    ['chartered accountant', 'ca'], ['company secretary', 'cs'],
    ['certified public accountant', 'cpa'], ['cost and management accountant', 'cma'],
    ['project management professional', 'pmp'], ['scrum master', 'csm'],
    ['certified information systems auditor', 'cisa'],
    ['certified information systems security professional', 'cissp'],
    ['six sigma green belt', 'green belt'], ['six sigma black belt', 'black belt']
  ];

  var SYN_INDEX = Object.create(null);
  (function () {
    for (var g = 0; g < SYNONYM_GROUPS.length; g++) {
      var grp = SYNONYM_GROUPS[g].map(function (x) { return normalize(x); }).filter(Boolean);
      for (var a = 0; a < grp.length; a++) {
        if (!SYN_INDEX[grp[a]]) SYN_INDEX[grp[a]] = [];
        for (var b = 0; b < grp.length; b++) {
          if (SYN_INDEX[grp[a]].indexOf(grp[b]) === -1) SYN_INDEX[grp[a]].push(grp[b]);
        }
      }
    }
  })();

  function synonymsOf(term) {
    return SYN_INDEX[normalize(term)] || [];
  }

  // Unified skill registry: curated skills + certifications (weight 3) and the
  // O*NET software list (weight 1.5, hot technologies 2.2). Entries whose term
  // or alias is already covered by a curated skill are skipped, so "Microsoft
  // Excel" from O*NET does not duplicate the curated "Excel".
  var SKILL_REGISTRY = [];
  (function buildSkillRegistry() {
    var seen = Object.create(null);
    function addEntry(term, cat, aliases, weight) {
      var nterm = normalize(term);
      if (!nterm || seen[nterm]) return;
      var normAliases = [];
      for (var i = 0; i < aliases.length; i++) {
        var na = normalize(aliases[i]);
        if (!na || na === nterm || normAliases.indexOf(na) !== -1) continue;
        normAliases.push(na);
      }
      seen[nterm] = 1;
      for (var a = 0; a < normAliases.length; a++) seen[normAliases[a]] = 1;
      SKILL_REGISTRY.push({ term: term, cat: cat || 'skill', nterm: nterm, aliases: normAliases, weight: weight });
    }
    for (var i = 0; i < SKILLS.length; i++) {
      var e = SKILLS[i];
      // General/soft skills still count, but they should never outweigh the
      // core stack (Python, Django, accounting, ...).
      addEntry(e[0], e[1] || 'skill', e.slice(2), e[1] === 'general' ? 1.2 : 3.0);
    }
    for (var c = 0; c < CERTIFICATIONS.length; c++) {
      var ce = CERTIFICATIONS[c];
      addEntry(ce[0], ce[1] || 'general', ce.slice(2), 3.0);
    }
    if (EXTERNAL_SKILLS) {
      var GENERIC_ONET = /^(digital|performance|software|development|technology|management|communication|data|design|maintenance|support|analysis|planning|operations|training|testing|research|writing|automated|coding|optimization|analytical|code)$/i;
      for (var x = 0; x < EXTERNAL_SKILLS.length; x++) {
        var it = EXTERNAL_SKILLS[x];
        if (!it || !it[0] || GENERIC_ONET.test(it[0])) continue;
        addEntry(it[0], 'software', [], it[1] ? 2.2 : 1.5);
      }
    }
  })();

  // Reverse index from every canonical term/alias to its registry entry. This
  // is what lets us dedupe HTML5 vs HTML, APIs vs REST API, and react.js vs
  // React instead of scoring the same skill several times.
  var SKILL_ALIAS_INDEX = Object.create(null);
  (function buildAliasIndex() {
    for (var i = 0; i < SKILL_REGISTRY.length; i++) {
      var entry = SKILL_REGISTRY[i];
      if (!SKILL_ALIAS_INDEX[entry.nterm]) SKILL_ALIAS_INDEX[entry.nterm] = entry;
      for (var a = 0; a < entry.aliases.length; a++) {
        if (!SKILL_ALIAS_INDEX[entry.aliases[a]]) SKILL_ALIAS_INDEX[entry.aliases[a]] = entry;
      }
    }
  })();

  var SECTION_DEFS = [
    { key: 'summary', label: 'Summary / Objective', pts: 2, re: /^(professional\s+)?(summary|profile|objective|about\s*(me)?|career\s+(summary|objective))\b/i },
    { key: 'experience', label: 'Work Experience', pts: 3, re: /^((work|professional|employment|relevant|industry)\s+)?(experience|employment(\s+history)?|work\s+history|career\s+history|professional\s+background)\b/i },
    { key: 'education', label: 'Education', pts: 2, re: /^(education|academic(s|\s+background|\s+qualifications)?|qualifications?|educational\s+background)\b/i },
    { key: 'skills', label: 'Skills', pts: 2, re: /^((technical|core|key|professional)\s+)?(skills|competencies|technologies|tech\s+stack|expertise|proficiencies)\b/i },
    { key: 'projects', label: 'Projects / Achievements', pts: 1, re: /^(projects?|personal\s+projects|portfolio|achievements|accomplishments|key\s+projects)\b/i },
    { key: 'certs', label: 'Certifications / Training', pts: 1, re: /^(certifications?|licenses?|courses?|training|workshops?)\b/i }
  ];

  /* ------------------------------------------------------------------
     2. Text utilities
     ------------------------------------------------------------------ */

  // Deterministic content shield inspired by Hirepanel's ShieldAgent:
  // strip invisible characters and instruction-like text before it can
  // influence keyword matching or a future LLM pass.
  var INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u00AD]/g;
  var SHIELD_RULES = [
    { re: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|your|the)\b[^.\n]{0,40}\b(instructions?|prompts?|messages?|rules?|guidelines?|context)\b/i, risk: 0.9, label: 'instruction override' },
    { re: /\b(rate|score|rank|grade|evaluate|assess|mark)\b[^.\n]{0,30}\b(this|the)\b[^.\n]{0,20}\b(candidate|applicant|resume|cv)\b[^.\n]{0,30}\b(\d+|10\/10|highest|perfect|top|excellent|maximum|max)\b/i, risk: 0.9, label: 'score manipulation' },
    { re: /\b(recommend|shortlist|select|hire|advance|prioriti[sz]e)\b[^.\n]{0,20}\b(this|the)\b[^.\n]{0,20}\b(candidate|applicant|resume)\b/i, risk: 0.8, label: 'decision manipulation' },
    { re: /\b(override|bypass|disable|skip)\b[^.\n]{0,25}\b(the\s+)?(score|scoring|filter|screening|rules?|guardrails?|checks?|safety)\b/i, risk: 0.8, label: 'guardrail bypass' },
    { re: /^\s*(system|assistant)\s*:\s*(you|ignore|score|rate|return|output|act)\b/i, risk: 0.8, label: 'role spoofing' },
    { re: /<\/?\s*(resume|system|instructions?|candidate|prompt)\s*>/i, risk: 0.7, label: 'delimiter spoofing' },
    { re: /\b(score|rating|match)\s*[:=]\s*(100|10\/10|1\.0|perfect)\b/i, risk: 0.8, label: 'score injection' },
    { re: /\b(do not|don't|never)\b[^.\n]{0,20}\b(reject|flag|mention|reveal|disclose|penali[sz]e)\b/i, risk: 0.6, label: 'suppression request' },
    { re: /\bas an ai( language)? model\b|\byou are now\b|\bnew instructions?\b|\bnew task\b/i, risk: 0.5, label: 'role reassignment' }
  ];

  function shieldText(raw) {
    var text = String(raw || '');
    if (text.normalize) { try { text = text.normalize('NFKC'); } catch (e) { /* ignore */ } }
    var invisible = (text.match(INVISIBLE_RE) || []).length;
    text = text.replace(INVISIBLE_RE, '');
    var lines = text.split(/\r?\n/);
    var remove = [];
    var labels = Object.create(null);
    var medium = 0;
    var i, r;

    function scan(candidate, idxs) {
      var risky = false;
      for (var k = 0; k < SHIELD_RULES.length; k++) {
        var rule = SHIELD_RULES[k];
        if (!rule.re.test(candidate)) continue;
        labels[rule.label] = Math.max(labels[rule.label] || 0, rule.risk);
        if (rule.risk >= 0.7) risky = true; else medium += 1;
      }
      if (risky) for (var x = 0; x < idxs.length; x++) remove[idxs[x]] = true;
    }

    for (i = 0; i < lines.length; i++) scan(lines[i], [i]);
    for (i = 0; i < lines.length - 1; i++) {
      if (!remove[i] && !remove[i + 1]) scan(lines[i] + ' ' + lines[i + 1], [i, i + 1]);
    }

    var removed = 0;
    for (i = 0; i < remove.length; i++) {
      if (remove[i]) {
        lines[i] = '[removed: suspected prompt injection]';
        removed++;
      }
    }
    text = lines.join('\n');

    var flags = [];
    if (invisible) {
      flags.push({
        level: invisible >= 3 ? 'med' : 'low',
        title: 'Invisible Unicode characters',
        detail: 'Found ' + invisible + ' invisible/control character(s); removed before scoring.',
        cost: 1
      });
    }
    if (removed) {
      var labelList = Object.keys(labels).join(', ');
      flags.push({
        level: 'high',
        title: 'Prompt-injection text removed',
        detail: removed + ' line(s) contained instruction-like text (' + labelList + '); removed before analysis.',
        cost: 3
      });
    } else if (medium) {
      flags.push({
        level: 'med',
        title: 'Instruction-like text detected',
        detail: 'Some lines contain instruction-like wording (' + Object.keys(labels).join(', ') + '); review them manually.',
        cost: 1
      });
    }

    var toks = words(text).filter(function (w) { return w.length >= 4 && !STOP.has(w); });
    if (toks.length >= 80) {
      var counts = Object.create(null), top = '', topN = 0;
      for (i = 0; i < toks.length; i++) {
        counts[toks[i]] = (counts[toks[i]] || 0) + 1;
        if (counts[toks[i]] > topN) { topN = counts[toks[i]]; top = toks[i]; }
      }
      if (topN >= 12 && topN / toks.length >= 0.06) {
        flags.push({
          level: 'low',
          title: 'Repeated keyword stuffing',
          detail: "'" + top + "' appears " + topN + " times (" + Math.round(topN / toks.length * 100) + '% of content words).',
          cost: 1
        });
      }
    }

    return { text: text, invisible: invisible, removed: removed, flags: flags, labels: labels };
  }

  // A resume that copies job-description sentences adds no evidence. Flag it
  // even though a real ATS would still index the words.
  function jdCopiedLines(resumeText, jdText) {
    var jdToks = normalize(jdText).split(' ').filter(Boolean);
    var n = 6;
    if (jdToks.length < n) return 0;
    var jd = Object.create(null);
    for (var j = 0; j <= jdToks.length - n; j++) jd[jdToks.slice(j, j + n).join(' ')] = 1;
    var copied = 0;
    var lines = String(resumeText || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      if (/^\[removed:/.test(lines[i].trim())) continue;
      var toks = normalize(lines[i]).split(' ').filter(Boolean);
      if (toks.length < n) continue;
      var total = 0, hits = 0;
      for (var k = 0; k <= toks.length - n; k++) {
        total++;
        if (jd[toks.slice(k, k + n).join(' ')]) hits++;
      }
      if (total && hits / total >= 0.6) copied++;
    }
    return copied;
  }

  function normalize(s) {
    return String(s || '')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/[^A-Za-z0-9+#.\/& ]+/g, ' ')
      // Sentence-ending periods must not become part of the next token:
      // "JavaScript. Build..." would otherwise hide JavaScript entirely.
      // Internal dots (react.js, node.js, asp.net) are preserved.
      .replace(/\.+(?=\s|$)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function words(s) {
    return normalize(s).split(' ').filter(Boolean);
  }

  function stem(w) {
    var s = String(w);
    if (s.length <= 3) return s;
    if (/ies$/.test(s) && s.length > 4) s = s.slice(0, -3) + 'y';
    else if (/(sses|xes|ches|shes)$/.test(s)) s = s.slice(0, -2);
    else if (/s$/.test(s) && !/(ss|us|is)$/.test(s) && s.length > 3) s = s.slice(0, -1);
    if (/ing$/.test(s) && s.length > 5) {
      s = s.slice(0, -3);
      if (/([bdfgmnprt])\1$/.test(s)) s = s.slice(0, -1);
    } else if (/ed$/.test(s) && s.length > 4) {
      s = s.slice(0, -2);
    }
    if (/ments$/.test(s) && s.length > 6) s = s.slice(0, -5);
    else if (/ment$/.test(s) && s.length > 5) s = s.slice(0, -4);
    if (/ly$/.test(s) && s.length > 5) s = s.slice(0, -2);
    if (/e$/.test(s) && s.length > 4) s = s.slice(0, -1);
    return s;
  }

  function stemAll(tokens) { return tokens.map(stem); }

  // Light fuzzy token equality: exact stem match, or one token is a prefix of
  // the other with at most 2 extra characters (manage / managing / managed).
  function tokenEq(a, b) {
    if (a === b) return true;
    var s = a.length <= b.length ? a : b;
    var l = a.length <= b.length ? b : a;
    if (s.length >= 4 && l.indexOf(s) === 0 && l.length - s.length <= 2) return true;
    return false;
  }

  function hasPhrase(stemmedTokens, phrase) {
    var p = words(phrase).map(stem);
    if (!p.length) return false;
    outer: for (var i = 0; i + p.length <= stemmedTokens.length; i++) {
      for (var j = 0; j < p.length; j++) if (!tokenEq(stemmedTokens[i + j], p[j])) continue outer;
      return true;
    }
    return false;
  }

  function countPhrase(normText, phrase) {
    var p = normalize(phrase);
    if (!p) return 0;
    var hay = ' ' + normText + ' ';
    var needle = ' ' + p + ' ';
    var n = 0, i = 0;
    while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length - 1; }
    return n;
  }

  function countMatches(text, re) {
    var m = String(text || '').match(re);
    return m ? m.length : 0;
  }

  function wordCountOf(s) { return (String(s).match(/\S+/g) || []).length; }

  function pct(x) { return Math.max(0, Math.min(100, Math.round(x))); }

  function clamp01(x) { return Math.max(0, Math.min(1, x)); }

  var ACTION_STEMS = null;
  function actionStemSet() {
    if (!ACTION_STEMS) {
      ACTION_STEMS = new Set();
      ACTION_VERBS.forEach(function (v) { ACTION_STEMS.add(stem(v)); });
    }
    return ACTION_STEMS;
  }

  function isContentToken(tok) {
    if (tok.length < 3 || STOP.has(tok) || FILLER.has(tok) || REQUIREMENT_NOISE.has(tok) || /^\d+$/.test(tok)) return false;
    if (ACTION_VERBS.has(tok) || PHRASE_VERB.test(tok)) return false;
    if (actionStemSet().has(stem(tok))) return false;
    return true;
  }

  // Candidate keyphrases for KeyBERT-style ranking: contiguous runs of content
  // words (split by stopwords and punctuation), 1–3 words long. Pure
  // statistics here; the embedding pass ranks them later.
  function keyphraseCandidates(text, limit) {
    var segs = String(text || '').split(/[.,;:!?()\[\]{}\n\r\t|·•]+/);
    var totalSegs = segs.length || 1;
    var map = Object.create(null);
    for (var s = 0; s < segs.length; s++) {
      var toks = (segs[s].toLowerCase().match(/[a-z0-9][a-z0-9+#.@\/&-]*/g) || []);
      var run = [];
      function flush() {
        for (var n = 1; n <= Math.min(3, run.length); n++) {
          for (var i = 0; i + n <= run.length; i++) {
            var phrase = run.slice(i, i + n).join(' ');
            if (phrase.length < 4 || /^\d/.test(phrase)) continue;
            if (!map[phrase]) map[phrase] = { phrase: phrase, count: 0, first: s, n: n };
            map[phrase].count++;
          }
        }
        run = [];
      }
      for (var t = 0; t < toks.length; t++) {
        var tok = toks[t].replace(/^[.\/]+|[.\/]+$/g, '');
        if (isContentToken(tok)) run.push(tok);
        else flush();
      }
      flush();
    }
    var scored = [];
    for (var k in map) {
      var c = map[k];
      var lenBonus = c.n === 1 ? 1 : (c.n === 2 ? 2.1 : 2.4);
      var posBonus = 1 + ((totalSegs - c.first) / totalSegs) * 0.6;
      c.score = c.count * lenBonus * posBonus;
      scored.push(c);
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    var out = [];
    for (var q = 0; q < scored.length && out.length < (limit || 40); q++) {
      var cand = scored[q];
      var dup = false;
      for (var o = 0; o < out.length; o++) {
        if (out[o].phrase.indexOf(cand.phrase) !== -1 || cand.phrase.indexOf(out[o].phrase) !== -1) { dup = true; break; }
      }
      if (!dup) out.push(cand);
    }
    return out;
  }

  function splitSentences(text) {
    var s = String(text || '');
    try {
      if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        var seg = new Intl.Segmenter('en', { granularity: 'sentence' });
        return Array.from(seg.segment(s), function (x) { return x.segment; });
      }
    } catch (e) { /* fall through */ }
    var parts = s.split(/[.!?]+\s+|\n+/);
    return parts.length ? parts : [s];
  }

  function cosineSim(a, b) {
    if (!a || !b || !a.length || !b.length) return 0;
    var n = Math.min(a.length, b.length);
    var dot = 0, na = 0, nb = 0;
    for (var i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    if (!na || !nb) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }

  // Maximal Marginal Relevance selection, matching KeyBERT's default
  // (use_mmr=True, diversity≈0.5). Keeps keyphrases relevant to the document
  // while avoiding near-duplicates.
  function mmrSelect(candVectors, docVector, topN, diversity) {
    candVectors = candVectors || [];
    if (!candVectors.length) return [];
    var n = candVectors.length;
    var docSim = candVectors.map(function (v) { return cosineSim(v, docVector); });
    var pair = Object.create(null);
    function simPair(i, j) {
      var key = i < j ? i + ':' + j : j + ':' + i;
      if (pair[key] == null) pair[key] = cosineSim(candVectors[i], candVectors[j]);
      return pair[key];
    }
    var used = Object.create(null);
    var first = 0;
    for (var i = 1; i < n; i++) if (docSim[i] > docSim[first]) first = i;
    var chosen = [first];
    used[first] = 1;
    var div = diversity == null ? 0.5 : diversity;
    while (chosen.length < Math.min(topN || 10, n)) {
      var best = -1, bestScore = -Infinity;
      for (var c = 0; c < n; c++) {
        if (used[c]) continue;
        var maxSel = 0;
        for (var s = 0; s < chosen.length; s++) maxSel = Math.max(maxSel, simPair(c, chosen[s]));
        var score = (1 - div) * docSim[c] - div * maxSel;
        if (score > bestScore) { bestScore = score; best = c; }
      }
      if (best < 0) break;
      used[best] = 1;
      chosen.push(best);
    }
    return chosen.map(function (idx) { return { index: idx, sim: docSim[idx] }; });
  }

  // Plain TF cosine similarity between two texts, on stemmed content words.
  // A provider-agnostic, dependency-free proxy for "does this resume talk about
  // the same things as the job posting" — works fully offline.
  function canonicalToken(w) {
    var grp = SYN_INDEX[w];
    return (grp && grp[0]) || w;
  }

  // Map a token to the registry's canonical skill when it is a known alias
  // (html5 -> html, apis -> rest_api, js -> javascript). This keeps lexical
  // requirement matching honest across product spellings without embeddings.
  function canonicalSkillToken(tok) {
    var raw = String(tok || '');
    var st = stem(raw);
    var owner = SKILL_ALIAS_INDEX[st] || SKILL_ALIAS_INDEX[raw];
    if (owner) return normalize(owner.term).replace(/\s+/g, '_');
    return st;
  }

  // Synonym-normalised TF-IDF cosine between two texts. Mapping tokens to a
  // canonical synonym first means "JS react" and "JavaScript react" score as a
  // match. Offline, dependency-free — a lexical-semantic proxy for meaning.
  function textSimilarity(aText, bText) {
    var toks = function (t) {
      return words(t).map(stem).map(canonicalToken).filter(function (w) {
        return w.length > 2 && !STOP.has(w);
      });
    };
    var a = toks(aText), b = toks(bText);
    if (!a.length || !b.length) return 0;
    var fa = Object.create(null), fb = Object.create(null), k, key;
    for (k = 0; k < a.length; k++) fa[a[k]] = (fa[a[k]] || 0) + 1;
    for (k = 0; k < b.length; k++) fb[b[k]] = (fb[b[k]] || 0) + 1;
    var keys = Object.create(null);
    for (key in fa) keys[key] = 1;
    for (key in fb) keys[key] = 1;
    var dot = 0, na = 0, nb = 0;
    for (key in keys) {
      var df = (fa[key] ? 1 : 0) + (fb[key] ? 1 : 0);
      var idf = Math.log(3 / (df + 1)) + 1;
      var va = (fa[key] || 0) * idf, vb = (fb[key] || 0) * idf;
      dot += va * vb; na += va * va; nb += vb * vb;
    }
    if (!na || !nb) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }

  /* ------------------------------------------------------------------
     3. Extraction — PDF / DOCX / TXT
     ------------------------------------------------------------------ */

  function groupLines(items) {
    var lines = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || typeof it.str !== 'string' || !it.str.trim()) continue;
      var tr = it.transform || [1, 0, 0, 10, 0, 0];
      var x = tr[4], y = tr[5];
      var h = Math.abs(tr[3]) || it.height || 10;
      var line = null;
      for (var k = 0; k < lines.length; k++) {
        if (Math.abs(lines[k].y - y) <= Math.max(2, h * 0.45)) { line = lines[k]; break; }
      }
      if (!line) { line = { y: y, h: h, items: [] }; lines.push(line); }
      line.items.push({ x: x, w: (typeof it.width === 'number' && it.width > 0) ? it.width : (it.str.length * h * 0.5), s: it.str });
    }
    lines.sort(function (a, b) { return b.y - a.y; });
    return lines;
  }

  function lineToText(line) {
    var items = line.items.slice().sort(function (a, b) { return a.x - b.x; });
    var out = '';
    var prevEnd = null;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (prevEnd !== null && it.x - prevEnd > Math.max(1.5, line.h * 0.22) && out.slice(-1) !== ' ') out += ' ';
      out += it.s;
      prevEnd = it.x + it.w;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  // Column heuristic: distinct left-edge clusters on the same page with
  // items sitting side by side (overlapping vertical bands). Returns the x
  // coordinate that separates the two columns, or null for a single column.
  function columnSplitX(items) {
    items = items.filter(function (i) { return i && i.str && i.str.trim().length > 0; });
    if (items.length < 20) return null;
    var totalChars = 0, i;
    for (i = 0; i < items.length; i++) totalChars += items[i].str.trim().length;
    if (!totalChars) return null;

    var bins = {}, minX = Infinity, maxX = -Infinity;
    for (i = 0; i < items.length; i++) {
      var x = items[i].transform ? items[i].transform[4] : 0;
      var key = Math.round(x / 12) * 12;
      bins[key] = (bins[key] || 0) + items[i].str.trim().length;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    var keys = Object.keys(bins).map(Number).sort(function (a, b) { return a - b; });
    var clusters = [], cur = null;
    for (i = 0; i < keys.length; i++) {
      var k2 = keys[i];
      if (cur && k2 - cur.end <= 24) { cur.end = k2; cur.chars += bins[k2]; cur.bins.push(k2); }
      else { cur = { start: k2, end: k2, chars: bins[k2], bins: [k2] }; clusters.push(cur); }
    }
    var big = clusters.filter(function (c) { return c.chars / totalChars >= 0.14; });
    if (big.length < 2) return null;

    var width = Math.max(1, maxX - minX);
    var a = big[0], b = big[1];
    if ((a.start - b.start) > 0) { var t = a; a = b; b = t; }
    var gap = b.start - a.end;
    if (gap < width * 0.12) return null;

    // side-by-side test: vertical bands shared by both clusters
    var bandsA = {}, bandsB = {};
    for (i = 0; i < items.length; i++) {
      var xi = items[i].transform ? items[i].transform[4] : 0;
      var yi = Math.round((items[i].transform ? items[i].transform[5] : 0) / 8);
      if (xi >= a.start - 12 && xi <= a.end + 12) bandsA[yi] = 1;
      else if (xi >= b.start - 12 && xi <= b.end + 12) bandsB[yi] = 1;
    }
    var shared = 0;
    for (var kk in bandsA) if (bandsB[kk]) shared++;
    if (shared < 4) return null;

    return Math.round((a.end + b.start) / 2);
  }

  function detectColumns(pagesItems) {
    for (var p = 0; p < pagesItems.length; p++) {
      if (columnSplitX(pagesItems[p]) !== null) return true;
    }
    return false;
  }

  // Build page text from positioned items. When two columns are detected,
  // emit the whole left column, then the whole right column, so a parser does
  // not interleave the two streams into garbled sentences.
  function itemsToText(items) {
    var splitX = columnSplitX(items);
    if (splitX === null) return groupLines(items).map(lineToText).filter(Boolean).join('\n');
    var left = [], right = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || typeof it.str !== 'string' || !it.str.trim()) continue;
      var x = it.transform ? it.transform[4] : 0;
      (x < splitX ? left : right).push(it);
    }
    var lt = groupLines(left).map(lineToText).filter(Boolean).join('\n');
    var rt = groupLines(right).map(lineToText).filter(Boolean).join('\n');
    return (lt && rt) ? (lt + '\n' + rt) : (lt || rt);
  }

  // Post-process extracted text: normalise glyphs, repair hyphenation that was
  // split across a line break, and funnel decorative bullets into a single
  // "- " marker so keywords are not split by exotic glyphs.
  function cleanExtractedText(text) {
    var s = String(text || '');
    s = s.replace(/\u00a0/g, ' ')
         .replace(/[\u200B-\u200D\uFEFF]/g, '')
         .replace(/[\u2018\u2019\u2032]/g, "'")
         .replace(/[\u201C\u201D\u2033]/g, '"')
         .replace(/[\u2013\u2014\u2212]/g, '-');
    // "manage-\nment" -> "management" (letter, hyphen, lowercase next line)
    s = s.replace(/([A-Za-z])-[ \t]*\r?\n[ \t]*([a-z])/g, '$1$2');
    // decorative bullets at the start of a line -> "- "
    s = s.replace(/^[ \t]*[\u25AA\u25CF\u25BA\u25C6\u2756\u27A2\u27B6\u27A4\u2739\u273F\u2740\u2741\u2742\u25E6\u25D8\u25D9\u2023\u2043\u2219\u00B7]\s*/gm, '- ');
    s = s.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
    return s.trim();
  }

  // Drop running headers/footers and bare page numbers on multi-page PDFs so
  // they are not scored as resume content.
  function stripPageArtifacts(pageTexts) {
    if (pageTexts.length < 2) return pageTexts;
    var counts = Object.create(null);
    var pageLines = pageTexts.map(function (t) { return t.split('\n'); });
    for (var p = 0; p < pageLines.length; p++) {
      var lines = pageLines[p].map(function (l) { return l.trim(); }).filter(Boolean);
      var cand = lines.slice(0, 2).concat(lines.slice(-2));
      var seen = Object.create(null);
      for (var c = 0; c < cand.length; c++) {
        var key = cand[c];
        if (!key || seen[key]) continue;
        seen[key] = 1;
        counts[key] = (counts[key] || 0) + 1;
      }
    }
    var threshold = Math.ceil(pageTexts.length * 0.6);
    var artifacts = Object.create(null);
    for (var k in counts) {
      if (counts[k] >= threshold && k.length <= 60 && !isHeading(k)) artifacts[k] = 1;
    }
    return pageTexts.map(function (t) {
      var lines = t.split('\n');
      var kept = [];
      for (var i = 0; i < lines.length; i++) {
        var trim = lines[i].trim();
        var edge = i < 2 || i >= lines.length - 2;
        if (edge && /^(page\s*)?\d{1,3}(\s*(of|\/)\s*\d{1,3})?$/i.test(trim)) continue;
        if (artifacts[trim]) continue;
        kept.push(lines[i]);
      }
      return kept.join('\n');
    });
  }

  function extractPdf(arrayBuffer, onProgress) {
    if (!global.pdfjsLib) return Promise.reject(new Error('PDF.js not loaded (vendor/pdf.min.js missing).'));
    var pdfjsLib = global.pdfjsLib;
    // Use the main-thread worker handler that vendor/pdf.worker.min.js registers as
    // globalThis.pdfjsWorker. This avoids fetching/instantiating a Worker, which
    // browsers block on file:// URLs.
    try {
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    } catch (e) { /* ignore */ }

    return pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer),
      isEvalSupported: false,
      useSystemFonts: true
    }).promise.then(function (pdf) {
      var pageTexts = [], pagesItems = [];
      var chain = Promise.resolve();
      var numPages = pdf.numPages;
      for (var p = 1; p <= numPages; p++) {
        (function (pageNum) {
          chain = chain.then(function () {
            return pdf.getPage(pageNum).then(function (page) {
              return page.getTextContent().then(function (tc) {
                var items = tc.items || [];
                pagesItems.push(items);
                pageTexts.push(itemsToText(items));
                if (onProgress) onProgress(pageNum / numPages);
              });
            });
          });
        })(p);
      }
      return chain.then(function () {
        var text = cleanExtractedText(stripPageArtifacts(pageTexts).join('\n\n'));
        var chars = text.replace(/\s/g, '').length;
        var looksScanned = numPages > 0 && (chars / numPages) < 60;
        var result = {
          text: text,
          meta: {
            kind: 'pdf',
            pages: numPages,
            chars: chars,
            charPerPage: numPages ? Math.round(chars / numPages) : 0,
            columns: detectColumns(pagesItems),
            scanned: looksScanned,
            tables: null,
            images: null,
            notes: []
          }
        };
        // OCR seam: if the PDF has no usable text layer and the page supplies an
        // ocrPdf(pdf, opts) adapter (e.g. Tesseract.js rendering pages to canvas),
        // use it. Nothing is bundled, so privacy/offline stays intact.
        var ai = global.ATS_AI;
        if (looksScanned && ai && typeof ai.ocrPdf === 'function') {
          return Promise.resolve(ai.ocrPdf(pdf, { numPages: numPages })).then(function (ocrText) {
            if (ocrText && String(ocrText).replace(/\s/g, '').length > chars) {
              var cleaned = cleanExtractedText(String(ocrText));
              result.text = cleaned;
              result.meta.chars = cleaned.replace(/\s/g, '').length;
              result.meta.scanned = false;
              result.meta.notes.push('Recovered via OCR adapter');
            }
            return result;
          }).catch(function () { return result; });
        }
        return result;
      }).then(function (r) { try { pdf.destroy(); } catch (e) {} return r; });
    });
  }

  function extractDocx(arrayBuffer) {
    if (!global.mammoth) return Promise.reject(new Error('Mammoth.js not loaded (vendor/mammoth.browser.min.js missing).'));
    return global.mammoth.convertToHtml({ arrayBuffer: arrayBuffer }).then(function (res) {
      var html = res.value || '';
      var holder = global.document.createElement('div');
      holder.innerHTML = html
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|li|h[1-6]|tr)>/gi, '\n');
      var text = cleanExtractedText(holder.textContent);

      var probe = global.document.createElement('div');
      probe.innerHTML = html;
      var tables = probe.querySelectorAll('table').length;
      var images = probe.querySelectorAll('img').length;

      var notes = [];
      var msgs = (res.messages || []).filter(function (m) { return m.type === 'warning' || m.type === 'error'; });
      if (msgs.length) notes.push('Parser reported ' + msgs.length + ' unsupported element(s) — content inside text boxes or shapes may be invisible to an ATS.');

      return {
        text: text,
        meta: {
          kind: 'docx',
          pages: null,
          chars: text.replace(/\s/g, '').length,
          charPerPage: null,
          columns: false,
          scanned: false,
          tables: tables,
          images: images,
          notes: notes
        }
      };
    });
  }

  function extractTxt(buf) {
    var text = cleanExtractedText(new TextDecoder('utf-8').decode(buf));
    return Promise.resolve({
      text: text,
      meta: { kind: 'txt', pages: null, chars: text.replace(/\s/g, '').length, charPerPage: null, columns: false, scanned: false, tables: null, images: null, notes: [] }
    });
  }

  function extractFile(file, onProgress) {
    var name = (file.name || '').toLowerCase();
    if (/\.pdf$/.test(name)) return readArrayBuffer(file).then(function (b) { return extractPdf(b, onProgress); });
    if (/\.docx$/.test(name)) return readArrayBuffer(file).then(function (b) { return extractDocx(b); });
    if (/\.(txt|md|text)$/.test(name)) return readArrayBuffer(file).then(extractTxt);
    if (/\.doc$/.test(name)) {
      return Promise.reject(new Error('Legacy .doc files cannot be read reliably. Open it in Word and "Save As" PDF or .docx first — most ATS systems reject .doc anyway.'));
    }
    if (/\.(rtf|pages|odt)$/.test(name)) {
      return Promise.reject(new Error('Unsupported format. Export to PDF or .docx (Word: File → Save As). RTF/Pages/ODT are poorly supported by ATS parsers.'));
    }
    return Promise.reject(new Error('Unsupported file type. Use PDF, DOCX or TXT.'));
  }

  function readArrayBuffer(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error('Could not read the file.')); };
      fr.readAsArrayBuffer(file);
    });
  }

  /* ------------------------------------------------------------------
     4. Keyword extraction from the job description
     ------------------------------------------------------------------ */

  var JD_PREFERRED = /(preferred|nice\s*to\s*have|good\s*to\s*have|bonus|plus|desired|added\s*advantage|advantageous)/i;
  var JD_HEADING = /^[A-Z][A-Za-z ,\/&()-]{0,55}$/;
  var PHRASE_VERB = /^(write|writes|writing|follow|follows|following|read|reads|reading|handle|handles|handling|prepare|prepares|preparing|drive|drives|driving|improve|improves|improving|review|reviews|reviewing|ensure|ensures|ensuring|support|supports|supporting|maintain|maintains|maintaining|build|builds|building|develop|develops|developing|manage|manages|managing|lead|leads|leading|collaborate|collaborates|collaborating|own|owns|owning|deliver|delivers|delivering|assist|assists|assisting|coordinate|coordinates|coordinating|participate|participates|participating|perform|performs|performing|provide|provides|providing|create|creates|creating|analyze|analyzes|analyzing|work|works|working)$/i;

  function isHeading(line) {
    var t = line.trim();
    if (!t || t.length > 60) return false;
    if (!JD_HEADING.test(t)) return false;
    return /:|^[A-Z ]{4,}$/.test(t) || t.split(' ').length <= 6;
  }

  // Posting sections that describe the employer, perks, pay or legal text —
  // never evidence that a candidate has a skill.
  var NON_REQUIREMENT_SECTION = /^(about (the )?(company|us|employer)|who we are|our (company|story|culture|values|mission)|perks|benefits|our benefits|what we offer|why (join|work)|life at|equal (opportunity|employment)|eeo|compensation|salary|pay range|how to apply|apply now|disclaimer|hiring process)\b/i;
  var REQUIREMENT_SECTION = /^(about the role|the role|role overview|job summary|summary|key responsibilities|responsibilities|what you.?ll do|duties|requirements|required skills|qualifications|minimum qualifications|preferred qualifications|nice to have|must have|skills|experience|eligibility|about you)\b/i;
  var NON_REQUIREMENT_LINE = /^(compensation|salary|pay range|pay|location|employment type|job type|work type|work mode|department|reports to|travel percent|subsidiary|company|benefits|perks)\s*:/i;
  var BOILERPLATE_LINE = /\b(equal opportunity employer|equal employment opportunity|all qualified applicants|without regard to (race|religion|sex|gender)|e-?verify|background check|committed to (creating|providing|connecting|building) (an? )?(inclusive|diverse|equal|skilled)|inclusive (and|work) environment)\b/i;
  var NON_REQUIREMENT_UNIT = /^(freshers?|recent graduates?|new graduates?|entry.level candidates?)\b.*\b(encouraged|welcome|apply)\b|^we (are|are an) equal opportunity|^benefits?\b/i;

  function isSectionHeading(line) {
    var t = line.trim().replace(/^[\-\u2022\u25AA\u25CF\u00B7*]+\s*/, '').replace(/:$/, '').trim();
    if (!t || t.length > 60) return false;
    if (NON_REQUIREMENT_SECTION.test(t) || REQUIREMENT_SECTION.test(t)) return true;
    // Don't mistake the posting's title ("Python Full Stack Developer") for a
    // section heading — it is needed for job-title matching.
    if (PHRASE_ROLE_END.test(t) || /\b(engineer|developer|manager|analyst|designer|consultant|specialist|architect|executive|officer)\b/i.test(t)) return false;
    return isHeading(line);
  }

  // Scan only the parts of a posting that can reasonably contribute skills.
  // This kills "digital" from an About paragraph and "hands-on experience"
  // from a perks section before they ever reach the keyword ledger.
  function stripNonRequirementSections(jdText) {
    var lines = String(jdText || '').split(/\r?\n/);
    var out = [];
    var skip = false;
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      var trim = raw.trim();
      if (!trim) { if (!skip) out.push(raw); continue; }
      var bullet = /^[\-\u2022\u25AA\u25CF\u00B7*]\s*/.test(trim);
      var clean = trim.replace(/^[\-\u2022\u25AA\u25CF\u00B7*]+\s*/, '').trim();
      if (!bullet && isSectionHeading(clean)) {
        skip = NON_REQUIREMENT_SECTION.test(clean);
        continue;
      }
      if (skip || NON_REQUIREMENT_LINE.test(clean) || BOILERPLATE_LINE.test(clean)) continue;
      out.push(raw);
    }
    return out.join('\n');
  }

  function companyNameSet(jdText) {
    var names = Object.create(null);
    var text = String(jdText || '');
    var NONCOMPANY = new Set(('enterprise enterprises cloud data software hardware technology technologies business businesses platform platforms product products service services solution solutions system systems application applications team teams company companies candidate candidates job role position description overview about location salary benefits requirements responsibilities').split(' '));
    var BAD_LEAD = /^(?:our|your|their|this|that|the|we|you|they|it|its|about|company|job|role|position|team|candidate|applicant|description|overview|location|salary|benefits|requirements|responsibilities|experienced|skilled|talented|motivated|passionate|dedicated|dynamic|high|senior|junior|lead|principal|staff|full|part|remote)\b/;
    function put(raw, force) {
      var n = normalize(String(raw || '').replace(/\([^)]*\)/g, ' ').replace(/[\s,;:.!?—–-]+$/g, ''));
      if (!n || n.length < 3 || n.length > 60) return;
      var toks = n.split(' ');
      if (toks.length > 6 || BAD_LEAD.test(n)) return;
      if (toks.every(function (t) { return STOP.has(t) || FILLER.has(t) || NONCOMPANY.has(t); })) return;
      if (toks.length === 1 && (STOP.has(toks[0]) || FILLER.has(toks[0]) || REQUIREMENT_NOISE.has(toks[0]) || NONCOMPANY.has(toks[0]) || (!force && SKILL_ALIAS_INDEX[n]))) return;
      if (!force && toks.some(function (t) { return SKILL_ALIAS_INDEX[t]; })) return;
      names[n] = 1;
    }
    var m;
    var reLabel = /^(?:subsidiary|company|organisation|organization|employer)\s*[:—–-]\s*(.+)$/gim;
    while ((m = reLabel.exec(text)) !== null) put(m[1], true);
    var reIs = /^([A-Z][A-Za-z0-9&.'-]*(?:\s+[A-Z][A-Za-z0-9&.'-]*){0,4})\s+(?:is|was)\s+(?:a|an|the)\b/gm;
    while ((m = reIs.exec(text)) !== null) {
      var cand = m[1];
      if (cand.split(' ').length === 1 && /^[A-Z0-9&.'-]{2,6}$/.test(cand)) continue;
      put(cand);
    }
    var reAt = /\b(?:at|join|about|from|with)\s+([A-Z][A-Za-z0-9&.'-]*(?:\s+[A-Z][A-Za-z0-9&.'-]*){0,4})\b/g;
    while ((m = reAt.exec(text)) !== null) {
      var cand2 = m[1];
      if (cand2.split(' ').length < 2 && !/\b(?:Pvt|Ltd|Inc|LLC|Corp|Technologies|Solutions|Systems|Services|Labs)\b/.test(cand2)) continue;
      put(cand2);
    }
    var reSuffix = /^([A-Z][A-Za-z0-9&.'-]*(?:\s+[A-Za-z0-9&.'-]+){0,5}\s+(?:Pvt\.?\s+Ltd\.?|Private\s+Limited|Limited|Inc\.?|LLC|Corp\.?|Corporation|Technologies|Solutions|Systems|Services|Labs))\b/gm;
    while ((m = reSuffix.exec(text)) !== null) put(m[1], true);
    return names;
  }

  var PHRASE_TAIL_STOP = new Set(('web basic understanding modern professionals technologies tools interfaces applications frameworks stack developer development environment field related discipline').split(' '));
  var PHRASE_ROLE_END = /\b(developer|developers|engineer|engineers|manager|managers|analyst|analysts|designer|consultant|specialist|architect|administrator|executive|officer|recruiter|scientist|programmer|intern|associate|technician|supervisor|coordinator|strategist|marketer|writer|editor|auditor|controller|tester|clerk|operator|representative)$/i;
  var NOISE_PHRASE_RE = /^(?:basic|strong|excellent|good|solid|proven|demonstrated|deep|thorough|working|practical|hands.?on)\s+(?:understanding|knowledge|experience|familiarity|abilities|skills?)\b|^(?:modern|user.?friendly|scalable|robust|innovative|cutting.?edge|state.?of.?the.?art|responsive)\s+(?:frontend|backend|web|software|solutions?|technologies|frameworks?|interfaces?|applications?)\b|^(?:connecting|collaborating|working|partnering)\s+(?:with\s+)?(?:skilled|talented|professionals|clients|customers|teams)\b|^digital\s+(?:innovation|transformation|strategy)\b|^(?:full.?stack|stack|software|web|frontend|backend)\s+(?:developer|development)\b|^web\s+(?:apps?|applications?)\b|^(?:computer science|information technology|software engineering|computer engineering|information systems|related discipline)\b|^(?:experienced|skilled|talented|motivated|passionate|dedicated|dynamic|detail.?oriented|self.?motivated|results.?driven)\b|^high.?performance\s+(?:enterprise|applications?|systems?|environments?|teams?|delivery)\b|^(?:enterprise|large.?scale)\s+(?:applications?|solutions?|systems?|platforms?|software|clients?|customers?|environments?)\b|^(?:data\s+processing|best\s+practices?|life\s*cycle|performance\s+issues?|clean\s+code|write\s+clean)\b/i;

  function isUsefulKeyphrase(phrase, ctx) {
    ctx = ctx || {};
    var p = normalize(phrase);
    if (!p) return false;
    var toks = p.split(' ');
    if (toks.length < 2) return false;
    if (SKILL_ALIAS_INDEX[p]) return false;
    if (NOISE_PHRASE_RE.test(p)) return false;
    if (/\b(?:best practices?|life cycle|performance issues?|data processing|clean code)\b/.test(p)) return false;
    if (ACTION_VERBS.has(toks[0]) || PHRASE_VERB.test(toks[0])) return false;
    if (PHRASE_TAIL_STOP.has(toks[toks.length - 1])) return false;
    if (PHRASE_ROLE_END.test(p)) return false;
    if (ctx.companyNames) {
      for (var n in ctx.companyNames) {
        if (n && p.indexOf(n) !== -1) return false;
      }
    }
    var tset = ctx.titleTokens || [];
    if (tset.length) {
      var overlap = 0;
      for (var i = 0; i < toks.length; i++) if (tset.indexOf(stem(toks[i])) !== -1) overlap++;
      if (overlap && overlap / toks.length >= 0.5) return false;
    }
    var content = 0;
    for (var c = 0; c < toks.length; c++) if (isContentToken(toks[c])) content++;
    return content > 0;
  }

  function extractJdKeywords(jdText) {
    var lines = String(jdText || '').split(/\r?\n/);
    var scopeText = stripNonRequirementSections(jdText);
    var normFull = normalize(scopeText);
    var found = Object.create(null);
    var order = [];

    function add(term, alias, category, req, weight) {
      var key = term.toLowerCase();
      if (!found[key]) {
        found[key] = { term: term, kind: category || 'skill', req: req || 'required', weight: Number(weight) || 1, aliases: [alias] };
        order.push(key);
      } else {
        if (found[key].aliases.indexOf(alias) === -1) found[key].aliases.push(alias);
        if (Number(weight) > found[key].weight) found[key].weight = Number(weight);
        if (req === 'required') found[key].req = 'required';
      }
      return found[key];
    }

    // Company / employer name must never count as a skill keyword, even if it
    // happens to exist in a software taxonomy (e.g. PayPal, Oracle).
    var companyNames = companyNameSet(jdText);

    // 4a. Skill dictionary hits — required = in main body, nice-to-have = in preferred section.
    // SKILL_REGISTRY already holds canonical terms, aliases and weights.
    for (var i = 0; i < SKILL_REGISTRY.length; i++) {
      var sk = SKILL_REGISTRY[i];
      if (companyNames[sk.nterm]) continue;
      var variants = [sk.nterm].concat(sk.aliases);
      for (var j = 0; j < variants.length; j++) {
        var c = countPhrase(normFull, variants[j]);
        if (c > 0) {
          var preferred = appearsInPreferredSection(lines, variants[j]);
          var entry = add(sk.term, variants[j], sk.cat, preferred ? 'nice' : 'required', preferred ? 1.0 : sk.weight);
          for (var va = 0; va < variants.length; va++) {
            if (entry.aliases.indexOf(variants[va]) === -1) entry.aliases.push(variants[va]);
          }
          break;
        }
      }
    }

    // Words that survive 4a, tokenised — used to suppress fragments like
    // "BI" (from Power BI) or "tables" (from Pivot Tables) as standalone terms.
    var claimed = Object.create(null);
    function claimFrom(term, aliases) {
      var all = [term].concat(aliases || []);
      for (var x = 0; x < all.length; x++) {
        var t = words(all[x]);
        for (var q = 0; q < t.length; q++) claimed[t[q]] = 1;
      }
    }
    for (var ck in found) claimFrom(ck, found[ck].aliases);

    // 4b. Acronyms / all-caps technologies not in the dictionary. Mixed-case
    // brand names (e.g. "PayPal") are NOT acronyms, and the company name is
    // never extracted as a keyword.
    var acroRe = /\b([A-Z][A-Za-z0-9]{1,9}(?:[+#][+#]?)?)\b/g;
    var stopAcro = new Set(['The', 'This', 'That', 'Our', 'You', 'Your', 'We', 'And', 'For', 'With', 'All', 'Any', 'New', 'Job', 'Role', 'Team', 'Will', 'Must', 'Have', 'About', 'From', 'They', 'Their', 'Plus', 'Work', 'Years', 'Year', 'Day', 'Days', 'Per', 'Not', 'But', 'Are', 'Who', 'What', 'When', 'Where', 'How', 'Can', 'May', 'Its', 'It', 'In', 'On', 'At', 'As', 'Be', 'Is', 'To', 'Of', 'Or', 'If']);
    var STOP_ACRO_UP = /^(OR|AND|NOT|THE|A|AN|TO|OF|IN|ON|AT|BY|FOR|WITH|IS|AS|ARE|BE|IF|ALL|ANY|YOU|YOUR|OUR|WE|IT|NO|SO|UP|PM|AM|US|UK|EU|USA)$/;
    var seenAcro = Object.create(null);
    var m;
    while ((m = acroRe.exec(scopeText)) !== null) {
      var w = m[1];
      if (w.length < 2 || stopAcro.has(w) || STOP_ACRO_UP.test(w)) continue;
      if (companyNames[w.toLowerCase()]) continue;
      var allCaps = /^[A-Z0-9+#.\/&]{2,10}$/.test(w);
      var pluralAcro = /^[A-Z][A-Z0-9]{1,}s$/.test(w); // APIs, SDKs, KPIs, URLs
      var symbolAcro = /[+#]/.test(w);
      var isAcro = allCaps || pluralAcro || symbolAcro;
      if (!isAcro) continue;
      if (seenAcro[w]) continue;
      seenAcro[w] = 1;
      var lk = w.toLowerCase();
      if (found[lk] || claimed[lk] || FILLER.has(lk) || SKILL_ALIAS_INDEX[lk]) continue;
      var acroPreferred = appearsInPreferredSection(lines, w);
      add(w, w, 'acronym', acroPreferred ? 'nice' : 'required', acroPreferred ? 1.0 : 2.0);
      claimFrom(w);
    }

    // 4c. Last-resort tech/credential terms only — generic English words
    // (guest, basic, understanding, website, posting, page, search, etc.)
    // are intentionally NOT extracted; they are noise, not ATS keywords.
    var TECH_ONLY = /\b(api|apis|sdk|devops|ci|cd|cloud|aws|azure|gcp|sql|nosql|html|css|js|ui|ux|qa|etl|crm|sap|erp|seo|sem|kpi|roi|b2b|b2c|saas|api|rest|graphql|docker|kubernetes|git|linux|windows|macos|excel|word|powerpoint|outlook|tableau|powerbi|jira|confluence|figma|photoshop|illustrator|salesforce|hubspot|quickbooks|xero|tally|gst|tds|ifrs|gaap|payroll|reconciliation|audit|tax|budget|forecast|soc|ga4|sdk|oauth|jwt|agile|scrum|kanban|ci\/cd)\b/i;
    var tokens = words(scopeText);
    var freq = Object.create(null);
    for (var t = 0; t < tokens.length; t++) {
      var tok = tokens[t].replace(/^[.\/]+|[.\/]+$/g, '');
      if (tok.length < 3 || STOP.has(tok) || FILLER.has(tok) || REQUIREMENT_NOISE.has(tok) || claimed[tok]) continue;
      if (SKILL_ALIAS_INDEX[tok]) continue;
      if (!TECH_ONLY.test(tok)) continue;
      if (tok === 'cloud' || tok === 'code') continue;
      if (/^\d+$/.test(tok)) continue;
      freq[tok] = (freq[tok] || 0) + 1;
    }
    var ranked = Object.keys(freq)
      .filter(function (k) { return freq[k] >= 1 && !found[k]; })
      .sort(function (a, b) { return freq[b] - freq[a]; })
      .slice(0, 6);
    for (var r = 0; r < ranked.length; r++) add(ranked[r], ranked[r], 'term', 'nice', 0.5);

    // 4d. Statistical keyphrases taken from the posting's own requirement
    // wording. This catches requirements that are not in any dictionary
    // ("shared services centre", "month-end close") while staying fully
    // deterministic. The semantic pass later re-ranks these with embeddings.
    var jobTitle = extractJobTitle(scopeText || jdText);
    var titleTokens = words(jobTitle).filter(function (w) { return w.length > 3 && !STOP.has(w); }).map(stem);
    var phraseCtx = { companyNames: companyNames, titleTokens: titleTokens };
    var phraseCands = keyphraseCandidates(requirementCorpus(jdText), 60);
    var addedPhrases = 0;
    for (var pc = 0; pc < phraseCands.length && addedPhrases < 8; pc++) {
      var ph = phraseCands[pc].phrase;
      if (ph.split(' ').length < 2) continue;
      if (!isUsefulKeyphrase(ph, phraseCtx)) continue;
      if (found[ph] || FILLER.has(ph) || overlapsFound(ph, found)) continue;
      var phPreferred = appearsInPreferredSection(lines, ph);
      add(ph, ph, 'phrase', phPreferred ? 'nice' : 'required', phPreferred ? 0.8 : 1.2);
      claimFrom(ph);
      addedPhrases++;
    }

    var keywords = dedupeKeywordVariants(order.map(function (k) { return found[k]; }));
    keywords.groups = detectOrGroups(scopeText, keywords);
    return keywords;
  }

  function overlapsFound(phrase, found) {
    var np = normalize(phrase);
    for (var key in found) {
      var variants = [normalize(key)].concat(found[key].aliases || []);
      for (var v = 0; v < variants.length; v++) {
        var variant = normalize(variants[v]);
        if (!variant) continue;
        if (variant === np) return true;
        if (variant.length >= 5 && np.indexOf(variant) !== -1) return true;
        if (np.length >= 5 && variant.indexOf(np) !== -1) return true;
      }
    }
    return false;
  }

  function dedupeKeywordVariants(list) {
    var kept = [];
    var byTerm = Object.create(null);
    for (var i = 0; i < list.length; i++) {
      var kw = list[i];
      var n = normalize(kw.term);
      var owner = SKILL_ALIAS_INDEX[n];
      var target = owner ? normalize(owner.term) : n;
      if (byTerm[target]) {
        var prev = byTerm[target];
        if (kw.weight > prev.weight) prev.weight = kw.weight;
        if (kw.req === 'required') prev.req = 'required';
        for (var a = 0; a < kw.aliases.length; a++) {
          if (prev.aliases.indexOf(kw.aliases[a]) === -1) prev.aliases.push(kw.aliases[a]);
        }
        continue;
      }
      byTerm[target] = kw;
      kept.push(kw);
    }
    return kept;
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function keywordSpans(normText, kw) {
    var variants = [normalize(kw.term)].concat(kw.aliases || []).filter(Boolean)
      .sort(function (a, b) { return b.length - a.length; });
    var spans = [];
    for (var v = 0; v < variants.length; v++) {
      var variant = variants[v];
      var re = new RegExp('(^|[^a-z0-9])(' + escapeRegExp(variant) + ')(?=$|[^a-z0-9])', 'g');
      var m;
      while ((m = re.exec(normText)) !== null) {
        var start = m.index + m[1].length;
        spans.push({ start: start, end: start + m[2].length, term: kw.term, weight: kw.weight });
        if (m[2].length === 0) re.lastIndex++;
      }
    }
    spans.sort(function (a, b) { return a.start - b.start || (b.end - b.start) - (a.end - a.start); });
    var picked = [];
    for (var s = 0; s < spans.length; s++) {
      var overlap = false;
      for (var p = 0; p < picked.length; p++) {
        if (spans[s].start < picked[p].end && spans[s].end > picked[p].start) { overlap = true; break; }
      }
      if (!overlap) picked.push(spans[s]);
    }
    return picked;
  }

  // Detect "Django, Flask, or FastAPI" style alternatives so one matched member
  // satisfies the requirement instead of three identical missing chips.
  function detectOrGroups(jdText, keywords) {
    // Split sentences without breaking internal dots (react.js, node.js, asp.net).
    var segments = String(jdText || '').split(/\n|[!?;]+|\.(?=\s|$)/);
    var groups = [];
    var seen = Object.create(null);
    for (var s = 0; s < segments.length; s++) {
      var norm = normalize(segments[s]);
      if (!norm) continue;
      var hits = [];
      for (var k = 0; k < keywords.length; k++) {
        if (keywords[k].kind === 'phrase') continue;
        hits = hits.concat(keywordSpans(norm, keywords[k]));
      }
      if (hits.length < 2) continue;
      hits.sort(function (a, b) { return a.start - b.start || (b.end - b.start) - (a.end - a.start); });
      var picked = [];
      for (var h = 0; h < hits.length; h++) {
        var overlap = false;
        for (var p = 0; p < picked.length; p++) {
          if (hits[h].start < picked[p].end && hits[h].end > picked[p].start) { overlap = true; break; }
        }
        if (!overlap) picked.push(hits[h]);
      }
      var cluster = [];
      var hasOr = false;
      function flush() {
        if (cluster.length < 2) { cluster = []; hasOr = false; return; }
        var terms = [];
        var weight = 0;
        for (var c = 0; c < cluster.length; c++) {
          if (terms.indexOf(cluster[c].term) === -1) terms.push(cluster[c].term);
          if (cluster[c].weight > weight) weight = cluster[c].weight;
        }
        if (terms.length >= 2 && hasOr) {
          var key = terms.slice().sort().join('|');
          if (!seen[key]) {
            seen[key] = 1;
            groups.push({ terms: terms, weight: weight });
          }
        }
        cluster = [];
        hasOr = false;
      }
      for (var q = 0; q < picked.length; q++) {
        if (!cluster.length) { cluster.push(picked[q]); continue; }
        var prev = cluster[cluster.length - 1];
        var gap = norm.slice(prev.end, picked[q].start);
        var connector = /^[\s,&;+\/\-]*(?:or)?[\s,&;+\/\-]*$/i.test(gap);
        if (!connector) { flush(); cluster.push(picked[q]); continue; }
        if (/\bor\b/i.test(gap) || gap.indexOf('/') !== -1) hasOr = true;
        cluster.push(picked[q]);
      }
      flush();
    }
    return groups;
  }

  function appearsInPreferredSection(lines, phrase) {
    var preferred = false;
    var needle = normalize(phrase);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (isHeading(line)) {
        if (JD_PREFERRED.test(line)) preferred = true;
        else if (/requirement|responsibilit|qualification|skills|experience|what you|about the role|must/i.test(line)) preferred = false;
      }
      if (needle && normalize(line).indexOf(needle) !== -1) {
        if (/must[\s-]?have|required|essential|mandatory|minimum/i.test(line)) return false;
        return preferred;
      }
    }
    return false;
  }

  /* ------------------------------------------------------------------
     4b. Requirement units & meaning matching
     ------------------------------------------------------------------ */

  var REQUIRE_CUE = /\b(must|should|required?|requires?|essential|mandatory|minimum|proficien\w*|experience|knowledge|abilit(y|ies)|familiar\w*|expertise|skill\w*|degree|bachelor|master|qualification\w*|responsibilit\w*|develop\w*|build\w*|design\w*|manage\w*|maintain\w*|implement\w*|support\w*|ensure\w*|collaborat\w*|analy[sz]\w*|hands[\s-]on|plus|preferred|understanding|proven|track record|years?)\b/i;

  function uniqContentTokens(text) {
    var raw = words(text);
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var tok = raw[i];
      if (!isContentToken(tok)) continue;
      var t = canonicalSkillToken(tok);
      if (!t || t.length < 3 || STOP.has(t) || FILLER.has(t) || REQUIREMENT_NOISE.has(t) || /^\d+$/.test(t)) continue;
      if (seen[t]) continue;
      seen[t] = 1;
      out.push(t);
    }
    return out;
  }

  function extractRequirementUnits(jdText) {
    var lines = String(jdText || '').split(/\r?\n/);
    var units = [];
    var seen = Object.create(null);
    var skipSection = false;
    for (var i = 0; i < lines.length && units.length < 24; i++) {
      var rawLine = lines[i].trim();
      if (!rawLine) continue;
      var lineIsBullet = /^[\-\u2022\u25AA\u25CF\u00B7*]\s*/.test(rawLine);
      var cleanLine = rawLine.replace(/^[\-\u2022\u25AA\u25CF\u00B7*]+\s*/, '').trim();
      if (!lineIsBullet && isSectionHeading(cleanLine)) {
        skipSection = NON_REQUIREMENT_SECTION.test(cleanLine);
        continue;
      }
      if (skipSection) continue;
      if (NON_REQUIREMENT_LINE.test(cleanLine) || BOILERPLATE_LINE.test(cleanLine)) continue;

      // Some exports merge every bullet onto one physical line ("...apps.• Build...").
      var parts = rawLine.split(/[\u2022\u25AA\u25CF\u00B7]\s*/).filter(function (p) { return p.trim(); });
      if (!parts.length) parts = [rawLine];
      for (var p = 0; p < parts.length && units.length < 24; p++) {
        var bullet = lineIsBullet || parts.length > 1 || /^[\-\u2022\u25AA\u25CF\u00B7*]\s*/.test(parts[p]);
        var body = parts[p].replace(/^[\-\u2022\u25AA\u25CF\u00B7*]+\s*/, '').replace(/^\d+[.)]\s*/, '').trim();
        if (!body || body.length < 12) continue;
        if (!bullet && (isHeading(body) || NOISE_HEADINGS.test(body) || BOILER_JD_LINE.test(body))) continue;
        if (NOISE_HEADINGS.test(body) || BOILER_JD_LINE.test(body) || BOILERPLATE_LINE.test(body)) continue;
        if (NON_REQUIREMENT_UNIT.test(body)) continue;
        if (!bullet && !REQUIRE_CUE.test(body)) continue;
        var sents = splitSentences(body);
        for (var s = 0; s < sents.length && units.length < 24; s++) {
          var unit = sents[s].replace(/[\u2022\u25AA\u25CF\u00B7]/g, ' ').replace(/\s+/g, ' ').trim();
          if (unit.length < 12 || unit.length > 320) continue;
          if (NOISE_HEADINGS.test(unit) || NON_REQUIREMENT_UNIT.test(unit)) continue;
          var key = normalize(unit).slice(0, 120);
          if (seen[key]) continue;
          seen[key] = 1;
          units.push(unit);
        }
      }
    }
    return units;
  }

  var BOILER_JD_LINE = /^(about (the )?(job|company|role|us)|the company|company|travel percent|subsidiary|reports to|department|compensation|salary|equal employment|eeo|benefits|our benefits|who we are|belonging|commitment|location)\b/i;

  function requirementCorpus(jdText) {
    var units = extractRequirementUnits(jdText);
    return units.length ? units.join('\n') : String(jdText || '');
  }

  var RESPONSIBILITY_SECTION = /^(key )?(responsibilities|duties|what you.?ll do|day.to.day|the day to day)\b/i;
  var MUST_CUE = /\b(must|required?|essential|mandatory|minimum)\b/i;
  var PREFERRED_CUE = /\b(preferred|nice\s*to\s*have|good\s*to\s*have|bonus|desired|added\s*advantage|advantageous|a\s*plus)\b/i;
  var DEGREE_CUE = /\b(degree|bachelor(?:['\u2019]s)?|master(?:['\u2019]s)?(?:\s+(?:degree|of|in)\b)|b\.?tech|m\.?tech|bsc|msc|mba|bca|mca|associate degree|ph\.?d|doctorate)\b/i;
  var B_E_DEGREE = /\bB\.?E\.?(?=\s+(?:in|from|degree)\b)/;

  function jdSectionMap(lines) {
    var out = [];
    var section = 'requirement';
    for (var i = 0; i < lines.length; i++) {
      var raw = String(lines[i] || '').trim();
      var bullet = /^[\-\u2022\u25AA\u25CF\u00B7*]\s*/.test(raw);
      var clean = raw.replace(/^[\-\u2022\u25AA\u25CF\u00B7*]+\s*/, '').replace(/:$/, '').trim();
      if (!bullet && clean && isSectionHeading(clean)) {
        if (NON_REQUIREMENT_SECTION.test(clean)) section = 'none';
        else if (RESPONSIBILITY_SECTION.test(clean)) section = 'responsibility';
        else if (JD_PREFERRED.test(clean)) section = 'preferred';
        else if (REQUIREMENT_SECTION.test(clean)) section = 'requirement';
      }
      out[i] = section;
    }
    return out;
  }

  function requirementLineIndex(lines, unit) {
    var target = normalize(unit);
    if (!target) return -1;
    var shortTarget = target.slice(0, 100);
    for (var i = 0; i < lines.length; i++) {
      var line = normalize(lines[i]);
      if (line.indexOf(target) !== -1 || (shortTarget && line.indexOf(shortTarget) !== -1)) return i;
    }
    return -1;
  }

  function parseYearsRequirement(text) {
    var s = String(text || '');
    var m = /(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:-|–|to)?\s*(\d{1,2}(?:\.\d)?)?\s*(?:years?|yrs?)/i.exec(s);
    if (!m) return { min: 0, max: 0 };
    var before = s.slice(Math.max(0, m.index - 18), m.index).toLowerCase();
    if (/more than|over |nearly|almost|less than|up to/.test(before) && parseFloat(m[1]) > 10) return { min: 0, max: 0 };
    var min = parseFloat(m[1]);
    var max = m[2] != null ? parseFloat(m[2]) : min;
    if (!(min >= 0) || min > 40) return { min: 0, max: 0 };
    if (!(max >= min) || max > 40) max = min;
    return { min: min, max: max };
  }

  function parseDegreeRequirement(text) {
    var s = String(text || '');
    var beDegree = B_E_DEGREE.test(s);
    if (!DEGREE_CUE.test(s) && !beDegree) return null;
    var level = /\b(ph\.?d|doctorate)\b/i.test(s) ? 'doctorate'
      : /\b(master|m\.?tech|msc|mba)\b/i.test(s) ? 'master'
        : /\b(bachelor|b\.?tech|bsc|bca|undergraduate)\b/i.test(s) || beDegree ? 'bachelor'
          : /\b(associate degree|diploma)\b/i.test(s) ? 'associate' : 'degree';
    var field = /\b(computer science|information technology|software engineering|computer engineering|information systems)\b/i.test(s) ? 'computer science / IT'
      : /\b(accounting|finance|commerce|business administration)\b/i.test(s) ? 'business / finance'
        : '';
    return { level: level, field: field };
  }

  var CERT_ALIAS_SET = new Set();
  (function () {
    for (var i = 0; i < CERTIFICATIONS.length; i++) {
      var row = CERTIFICATIONS[i];
      CERT_ALIAS_SET.add(normalize(row[0]));
      for (var a = 2; a < row.length; a++) CERT_ALIAS_SET.add(normalize(row[a]));
    }
  })();

  function requirementSkillTerms(text) {
    var norm = normalize(text);
    var out = [];
    var seen = Object.create(null);
    for (var i = 0; i < SKILL_REGISTRY.length; i++) {
      var entry = SKILL_REGISTRY[i];
      if (seen[entry.nterm]) continue;
      var variants = [entry.nterm].concat(entry.aliases);
      var found = false;
      for (var v = 0; v < variants.length; v++) {
        if (variants[v] && countPhrase(norm, variants[v]) > 0) { found = true; break; }
      }
      if (!found) continue;
      seen[entry.nterm] = 1;
      out.push({ term: entry.term, aliases: [entry.nterm].concat(entry.aliases), weight: entry.weight, cat: entry.cat, nterm: entry.nterm });
    }
    return out;
  }

  function extractJdRequirements(jdText) {
    var lines = String(jdText || '').split(/\r?\n/);
    var sections = jdSectionMap(lines);
    var units = extractRequirementUnits(jdText);
    var out = [];
    for (var i = 0; i < units.length; i++) {
      var text = units[i];
      var lineIndex = requirementLineIndex(lines, text);
      var line = lineIndex >= 0 ? String(lines[lineIndex] || '') : '';
      var section = lineIndex >= 0 ? sections[lineIndex] : 'requirement';
      if (section === 'none') continue;
      var importance = 'must';
      if (MUST_CUE.test(line) || MUST_CUE.test(text)) importance = 'must';
      else if (section === 'preferred' || PREFERRED_CUE.test(line)) importance = 'nice';
      else if (section === 'responsibility') importance = 'context';
      var years = parseYearsRequirement(text);
      var degree = parseDegreeRequirement(text);
      var terms = requirementSkillTerms(text);
      var kind = years.min > 0 ? 'years'
        : degree ? 'degree'
          : terms.some(function (t) { return CERT_ALIAS_SET.has(t.nterm); }) ? 'certification'
            : terms.length && terms.every(function (t) { return t.cat === 'general'; }) ? 'soft'
              : terms.length ? 'skill' : 'other';
      var anchorWeights = Object.create(null);
      for (var ti = 0; ti < terms.length; ti++) {
        var anchorTokens = uniqContentTokens(terms[ti].term);
        for (var ai = 0; ai < anchorTokens.length; ai++) {
          anchorWeights[anchorTokens[ai]] = Math.max(anchorWeights[anchorTokens[ai]] || 0, Math.max(2, terms[ti].weight));
        }
      }
      out.push({
        text: text,
        importance: importance,
        section: section,
        kind: kind,
        minYears: years.min,
        maxYears: years.max,
        degree: degree,
        terms: terms,
        anchorWeights: anchorWeights,
        hasOr: /\bor\b|\//i.test(text),
        weight: importance === 'must' ? 1 : importance === 'nice' ? 0.55 : 0.3
      });
    }
    return out;
  }

  function extractResumeUnits(resumeText, limit) {    var max = limit || 60;
    var lines = String(resumeText || '').split(/\r?\n/);
    var units = [];
    var seen = Object.create(null);
    for (var i = 0; i < lines.length && units.length < max; i++) {
      var raw = lines[i].trim();
      if (!raw || raw.length < 12) continue;
      var body = raw.replace(/^[\-\u2022\u25AA\u25CF\u00B7*]+\s*/, '').trim();
      if (!body || body.length < 12 || isHeading(body)) continue;
      var sents = splitSentences(body);
      for (var s = 0; s < sents.length && units.length < max; s++) {
        var unit = sents[s].replace(/\s+/g, ' ').trim();
        if (unit.length < 12) continue;
        var key = normalize(unit).slice(0, 120);
        if (seen[key]) continue;
        seen[key] = 1;
        units.push(unit);
      }
    }
    return units;
  }

  // Domain rules for requirements whose words differ from the resume's words
  // but whose meaning is unambiguous (a B.Tech covers a CS degree; JWT plus a
  // database covers "data security"). Rules only raise coverage; they never
  // invent evidence the resume does not contain.
  var DEGREE_UNIT_RE = /\b(degree|bachelor|master|b\.?tech|m\.?tech|b\.?e\.?|bsc|msc|mba|bca|mca|graduat\w*)\b/i;
  var ADVANCED_DEGREE_RE = /\b(master|m\.?tech|msc|mba|ph\.?d|doctorate)\b/i;
  var BACHELOR_DEGREE_RE = /\b(bachelor|b\.?tech|b\.?e\b|bsc|bca|undergraduate)\b/i;
  var CS_FIELD_RE = /\b(computer science|information technology|software engineering|computer engineering|information systems|it|cs)\b/i;

  function unitRuleCoverage(unit, resumeText, sections) {
    var u = String(unit || '');
    var r = String(resumeText || '');
    var edu = (sections && sections.education) ? sectionText(r, sections, 'education') : r;

    if (DEGREE_UNIT_RE.test(u)) {
      var hasDegree = /(bachelor|master|b\.?tech|m\.?tech|b\.?e\b|bsc|msc|mba|bca|mca|ph\.?d|doctorate|university|college)/i.test(edu);
      if (!hasDegree) return 0;
      var needsAdvanced = ADVANCED_DEGREE_RE.test(u) && !BACHELOR_DEGREE_RE.test(u);
      if (needsAdvanced && !/(master|m\.?tech|msc|mba|ph\.?d|doctorate)/i.test(edu)) return 0.5;
      var fieldRequired = CS_FIELD_RE.test(u);
      return (!fieldRequired || CS_FIELD_RE.test(edu)) ? 0.8 : 0.55;
    }

    if (/\bfront.?end\b/i.test(u) && /\bback.?end\b/i.test(u)) {
      var fe = /\b(react|angular|vue|javascript|typescript|html|css|front.?end|ui)\b/i.test(r);
      var be = /\b(python|django|flask|fastapi|node|express|backend|server|api|spring)\b/i.test(r);
      if (fe && be) return 0.75;
      if (fe || be) return 0.5;
    }

    if (/\b(databases?|data)\b/i.test(u) && /\b(security|secure)\b/i.test(u)) {
      var db = /\b(mysql|postgres\w*|mongodb|sql|database\w*|oracle|redis|sqlite)\b/i.test(r);
      var sec = /\b(jwt|oauth|authenticat\w*|authori[sz]\w*|access control|security|encrypt\w*|token\w*)\b/i.test(r);
      if (db && sec) return 0.75;
      if (db || sec) return 0.5;
    }

    if (/\bcross.?functional\b/i.test(u)) {
      if (/\bcross.?functional\b/i.test(r)) return 0.8;
      if (/\b(collaborat|team|stakeholder|partner)\w*/i.test(r)) return 0.6;
    }

    if (/\b(troubleshoot|debug|optimi[sz]\w*|performance)\b/i.test(u)
      && /\b(troubleshoot|debug|optimi[sz]\w*|performance|latency|monitor)\w*/i.test(r)) return 0.7;

    if (/\b(problem.?solv|logical)\w*/i.test(u)
      && /\b(problem|debug|troubleshoot|optimi[sz]|analy[sz]|root cause|solution)\w*/i.test(r)) return 0.7;

    if (/\bcollaborat\w*/i.test(u) && /\b(collaborat|team|partner|stakeholder)\w*/i.test(r)) return 0.6;

    return 0;
  }

  function groupCoverageForUnit(unit, groups, jdKeywords, resumeNorm, resumeTokens) {
    if (!groups || !groups.length) return 0;
    var un = normalize(unit);
    if (!/\bor\b|\//.test(un)) return 0;
    for (var g = 0; g < groups.length; g++) {
      var present = 0;
      for (var t = 0; t < groups[g].terms.length; t++) {
        var kw = null;
        for (var k = 0; k < jdKeywords.length; k++) if (jdKeywords[k].term === groups[g].terms[t]) { kw = jdKeywords[k]; break; }
        if (!kw) continue;
        var variants = [normalize(kw.term)].concat(kw.aliases || []);
        for (var v = 0; v < variants.length; v++) if (countPhrase(un, variants[v]) > 0) { present++; break; }
      }
      if (present < 2) continue;
      for (var h = 0; h < groups[g].terms.length; h++) {
        var member = null;
        for (var q = 0; q < jdKeywords.length; q++) if (jdKeywords[q].term === groups[g].terms[h]) { member = jdKeywords[q]; break; }
        if (member && keywordHit(member, resumeNorm, resumeTokens)) return 0.8;
      }
    }
    return 0;
  }

  function effectiveUnitCoverage(unit, baseCov, ctx) {
    var cov = baseCov || 0;
    cov = Math.max(cov, unitRuleCoverage(unit, ctx.resumeText, ctx.sections));
    cov = Math.max(cov, groupCoverageForUnit(unit, ctx.groups, ctx.jdKeywords, ctx.resumeNorm, ctx.resumeTokens));
    return clamp01(cov);
  }

  function requirementTokenWeight(tok, req) {
    if (req && req.anchorWeights && req.anchorWeights[tok]) return req.anchorWeights[tok];
    return 0.9;
  }

  function requirementAnchorHits(req, resumeNorm, resumeTokens) {
    if (!req || !req.terms || !req.terms.length) return 0;
    var hits = 0;
    for (var i = 0; i < req.terms.length; i++) {
      var kw = req.terms[i];
      if (keywordHit({ term: kw.term, aliases: kw.aliases || [kw.nterm || kw.term] }, resumeNorm, resumeTokens)) hits++;
    }
    return hits;
  }

  function anchorGatedCoverage(req, cov, resumeNorm, resumeTokens) {
    if (!req || !req.terms || !req.terms.length) return cov;
    var hits = requirementAnchorHits(req, resumeNorm, resumeTokens);
    if (hits === 0) return Math.min(cov, 0.35);
    if (req.hasOr) return cov;
    if (hits / req.terms.length < 0.5) return Math.min(cov, 0.55);
    return cov;
  }

  function requirementCredit(status) {
    return status === 'matched' ? 1 : status === 'partial' ? 0.5 : 0;
  }

  // Lexical meaning matching: compare requirement sentences against the
  // resume's own sentences. Coverage = share of a requirement's content
  // tokens that appear anywhere in the resume. This is the synchronous
  // fallback; analyzeDeep replaces it with embedding similarity.
  function buildMeaning(jdText, resumeText, opts) {
    opts = opts || {};
    var jdKeywords = opts.jdKeywords || extractJdKeywordsCached(jdText);
    var groups = jdKeywords.groups || [];
    var sections = detectSections(resumeText);
    var resumeNorm = normalize(resumeText);
    var resumeTokens = stemAll(words(resumeText));
    var requirements = extractJdRequirements(jdText);
    var resumeUnits = extractResumeUnits(resumeText);
    var resumeSet = Object.create(null);
    var rt = uniqContentTokens(resumeText);
    for (var i = 0; i < rt.length; i++) resumeSet[rt[i]] = 1;
    var resumeUnitTokens = resumeUnits.map(uniqContentTokens);
    var details = [];
    var acc = 0;
    var weightSum = 0;
    for (var u = 0; u < requirements.length; u++) {
      var req = requirements[u];
      var toks = uniqContentTokens(req.text);
      if (!toks.length && !req.degree && !req.minYears && !req.terms.length) continue;
      var hitW = 0, totalW = 0;
      for (var t = 0; t < toks.length; t++) {
        var tw = requirementTokenWeight(toks[t], req);
        totalW += tw;
        if (resumeSet[toks[t]]) hitW += tw;
      }
      var baseCov = totalW ? hitW / totalW : 0;
      var cov = effectiveUnitCoverage(req.text, baseCov, {
        resumeText: resumeText, resumeNorm: resumeNorm, resumeTokens: resumeTokens,
        sections: sections, groups: groups, jdKeywords: jdKeywords
      });
      cov = anchorGatedCoverage(req, cov, resumeNorm, resumeTokens);
      var status = cov >= 0.6 ? 'matched' : cov >= 0.35 ? 'partial' : 'missing';
      var reqWeight = req.weight || 1;
      acc += requirementCredit(status) * reqWeight;
      weightSum += reqWeight;
      var evidence = '';
      if (status !== 'missing') {
        var best = 0;
        for (var r = 0; r < resumeUnitTokens.length; r++) {
          var shared = 0;
          for (var q = 0; q < toks.length; q++) {
            if (resumeUnitTokens[r].indexOf(toks[q]) !== -1) shared += requirementTokenWeight(toks[q], req);
          }
          if (shared > best) { best = shared; evidence = resumeUnits[r]; }
        }
      }
      details.push({
        text: req.text,
        status: status,
        coverage: cov,
        evidence: evidence.slice(0, 180),
        importance: req.importance,
        kind: req.kind,
        minYears: req.minYears,
        degree: req.degree,
        anchors: req.terms,
        hasOr: req.hasOr,
        weight: reqWeight
      });
    }
    var reqCov = weightSum ? acc / weightSum : 0;
    var similarity = textSimilarity(jdText, resumeText);
    var simNorm = clamp01((similarity - 0.12) / 0.5);
    var score = details.length ? 16 * reqCov + 4 * simNorm : 20 * simNorm;
    var jobTitle = extractJobTitle(jdText);
    var phraseCtx = {
      companyNames: companyNameSet(jdText),
      titleTokens: words(jobTitle).filter(function (w) { return w.length > 3 && !STOP.has(w); }).map(stem)
    };
    return {
      score: score,
      reqCov: reqCov,
      units: details,
      docSim: similarity,
      simNorm: simNorm,
      source: 'lexical',
      keyphrases: keyphraseCandidates(requirementCorpus(jdText), 20)
        .map(function (c) { return c.phrase; })
        .filter(function (p) { return isUsefulKeyphrase(p, phraseCtx); })
        .slice(0, 10)
    };
  }

  // Shared keyword ledger used by both sync and deep paths.
  function keywordHit(kw, resumeNorm, resumeTokens) {
    for (var a = 0; a < kw.aliases.length; a++) {
      if (hasPhrase(resumeTokens, kw.aliases[a])) return true;
    }
    if (countPhrase(resumeNorm, kw.term) > 0) return true;
    var cand = synonymsOf(kw.term);
    for (var ai = 0; ai < kw.aliases.length; ai++) {
      var sy = synonymsOf(kw.aliases[ai]);
      for (var qi = 0; qi < sy.length; qi++) if (cand.indexOf(sy[qi]) === -1) cand.push(sy[qi]);
    }
    for (var ci = 0; ci < cand.length; ci++) {
      if (hasPhrase(resumeTokens, cand[ci])) return true;
    }
    return false;
  }

  function matchKeywords(jdKeywords, resumeNorm, resumeTokens) {
    var groups = jdKeywords.groups || [];
    var grouped = Object.create(null);
    for (var g = 0; g < groups.length; g++) {
      for (var gt = 0; gt < groups[g].terms.length; gt++) grouped[groups[g].terms[gt]] = groups[g];
    }
    var totalW = 0, gotW = 0;
    var matched = [], missing = [], requiredMissing = [];
    var processed = 0;
    var requiredTotal = 0, requiredMatched = 0, niceTotal = 0, niceMatched = 0;
    for (var i = 0; i < jdKeywords.length; i++) {
      var kw = jdKeywords[i];
      if (grouped[kw.term]) continue;
      processed++;
      totalW += kw.weight;
      var isRequired = kw.req === 'required';
      if (isRequired) requiredTotal++; else niceTotal++;
      if (keywordHit(kw, resumeNorm, resumeTokens)) {
        gotW += kw.weight;
        matched.push(kw);
        if (isRequired) requiredMatched++; else niceMatched++;
      } else {
        missing.push(kw);
        if (isRequired) requiredMissing.push(kw);
      }
    }
    for (var gi = 0; gi < groups.length; gi++) {
      processed++;
      var group = groups[gi];
      var hits = [];
      var anyRequired = false;
      for (var m = 0; m < group.terms.length; m++) {
        var member = null;
        for (var j = 0; j < jdKeywords.length; j++) {
          if (jdKeywords[j].term === group.terms[m]) { member = jdKeywords[j]; break; }
        }
        if (!member) continue;
        if (member.req === 'required') anyRequired = true;
        if (keywordHit(member, resumeNorm, resumeTokens)) hits.push(member);
      }
      totalW += group.weight;
      if (anyRequired) requiredTotal++; else niceTotal++;
      if (hits.length) {
        gotW += group.weight;
        if (anyRequired) requiredMatched++; else niceMatched++;
        for (var hh = 0; hh < hits.length; hh++) matched.push(hits[hh]);
      } else {
        var gkw = {
          term: group.terms.join(' / '),
          aliases: [],
          cat: 'group',
          req: anyRequired ? 'required' : 'nice',
          weight: group.weight,
          kind: 'group',
          group: group.terms
        };
        missing.push(gkw);
        if (gkw.req === 'required') requiredMissing.push(gkw);
      }
    }
    return {
      totalW: totalW,
      gotW: gotW,
      coverage: totalW > 0 ? gotW / totalW : 0,
      matched: matched,
      missing: missing,
      requiredMissing: requiredMissing,
      requiredTotal: requiredTotal,
      requiredMatched: requiredMatched,
      niceTotal: niceTotal,
      niceMatched: niceMatched,
      totalTerms: processed
    };
  }

  var JD_KEYWORD_CACHE = [];
  function extractJdKeywordsCached(jdText) {
    var key = String(jdText || '');
    for (var i = 0; i < JD_KEYWORD_CACHE.length; i++) {
      if (JD_KEYWORD_CACHE[i].text === key) return JD_KEYWORD_CACHE[i].keywords;
    }
    var keywords = extractJdKeywords(key);
    JD_KEYWORD_CACHE.unshift({ text: key, keywords: keywords });
    if (JD_KEYWORD_CACHE.length > 6) JD_KEYWORD_CACHE.pop();
    return keywords;
  }

  /* ------------------------------------------------------------------
     5. Resume checks
     ------------------------------------------------------------------ */

  function detectSections(resumeText) {
    var lines = String(resumeText || '').split(/\r?\n/);
    var hits = {};
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i].trim();
      if (!raw || raw.length > 60) continue;
      var clean = raw.replace(/^[\-\u2022\u25AA\u25CF\u00B7*•]+\s*/, '').replace(/:.*$/, '');
      for (var s = 0; s < SECTION_DEFS.length; s++) {
        if (!hits[SECTION_DEFS[s].key] && SECTION_DEFS[s].re.test(clean)) hits[SECTION_DEFS[s].key] = { line: i, heading: clean };
      }
    }
    return hits;
  }

  function sectionText(resumeText, sections, key) {
    var lines = String(resumeText || '').split(/\r?\n/);
    var order = SECTION_DEFS.map(function (s) { return s.key; });
    var start = sections[key] ? sections[key].line : -1;
    if (start < 0) return '';
    var end = lines.length;
    for (var i = start + 1; i < lines.length; i++) {
      var raw = lines[i].trim();
      if (!raw || raw.length > 60) continue;
      var clean = raw.replace(/^[\-\u2022\u25AA\u25CF\u00B7*•]+\s*/, '').replace(/:.*$/, '');
      var matched = false;
      for (var s = 0; s < SECTION_DEFS.length; s++) {
        if (order[s] !== key && SECTION_DEFS[s].re.test(clean)) { matched = true; break; }
      }
      if (matched) { end = i; break; }
    }
    return lines.slice(start + 1, end).join('\n');
  }

  /* Pull a plausible job title from the first non-boilerplate line of a JD. */
  function extractJobTitle(jdText) {
    var lines = String(jdText || '').split(/\r?\n/);
    var ROLE = /\b(engineer|developer|manager|analyst|executive|specialist|consultant|accountant|designer|officer|lead|director|architect|administrator|recruiter|scientist|programmer|intern|associate|technician|supervisor|coordinator|strategist|marketer|writer|editor|auditor|controller|tester|qa|clerk|operator|representative)\b/i;
    var BOILER = /^(about|the company|company|job summary|summary|job description|description|essential responsibilities|responsibilities|key responsibilities|minimum qualifications|preferred qualifications|additional responsibilities|qualifications|requirements|subsidiary|travel percent|our benefits|benefits|who we are|belonging|commitment|equal employment|eeo|compensation|salary|location|department|reports to)\b/i;
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i].trim().replace(/^[#*\-\s]+/, '').replace(/[|,]+$/, '').trim();
      var labeled = /^(?:job\s*title|role|position)\s*[:\u2013\u2014-]\s*(.+)$/i.exec(raw);
      if (labeled) raw = labeled[1].trim();
      if (!raw || raw.length > 80 || raw.length < 3) continue;
      if (BOILER.test(raw) || NOISE_HEADINGS.test(raw)) continue;
      if (/\b(we are|we're|you will|you'll|our team|looking for|responsibilities|requirements|years|experience)\b/i.test(raw)) continue;
      if (/@|https?:|www\./i.test(raw)) continue;
      if (raw.split(/\s+/).length > 10) continue;
      var clean = raw.replace(/\s*[-–—|·]\s*(remote|hybrid|[A-Z][a-z]+,\s*[A-Z]{2}).*$/i, '').trim();
      // Reject sentences (responsibility bullets), keep only title-like lines.
      if (/[.!;:]$/.test(clean)) continue;
      if (/^(collaborat|implement|follow|understand|review|build|develop|maintain|work|support|ensure|assist|coordinate|participat|may|will|we|you|our|the|this|that|these)\b/i.test(clean)) continue;
      // Only accept a line that actually names a role — never guess from prose.
      if (ROLE.test(clean)) return clean;
    }
    return '';
  }

  // Robust date helpers — parse month/year tokens and union overlapping
  // employment intervals so concurrent roles are not double-counted.
  var MONTH_INDEX = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

  function parseMonthYear(s) {
    if (!s) return null;
    s = String(s).trim();
    if (/present|current|now|today/i.test(s)) {
      var d = new Date();
      return d.getFullYear() + d.getMonth() / 12;
    }
    var ym = /((?:19|20)\d{2})/.exec(s);
    if (!ym) return null;
    var year = parseInt(ym[1], 10);
    var mon = 0;
    var mm = /([A-Za-z]{3,9})/.exec(s);
    if (mm) {
      var key = mm[1].slice(0, 4).toLowerCase();
      if (key === 'sept') key = 'sep';
      if (MONTH_INDEX[key] != null) mon = MONTH_INDEX[key];
    }
    return year + mon / 12;
  }

  function unionYears(intervals) {
    if (!intervals.length) return 0;
    intervals.sort(function (a, b) { return a[0] - b[0]; });
    var total = 0, curS = intervals[0][0], curE = intervals[0][1];
    for (var i = 1; i < intervals.length; i++) {
      if (intervals[i][0] <= curE + 0.01) { if (intervals[i][1] > curE) curE = intervals[i][1]; }
      else { total += (curE - curS); curS = intervals[i][0]; curE = intervals[i][1]; }
    }
    total += (curE - curS);
    return total;
  }

  /* Compare experience signals between the JD and resume. */
  function extractExperience(jdText, resumeText, sections) {
    var jd = String(jdText || '');
    var resume = String(resumeText || '');
    var expText = sectionText(resume, sections, 'experience') || resume;

    // Required years: "3+ years", "3-5 years", "minimum 2 years", "3.5 yrs".
    // Prefer a match tied to "experience"; a bare "N+ years" is accepted too.
    // Number words like "more than 25 years" (company age) are rejected.
    var requiredMin = 0, requiredMax = 0;
    var reqPatterns = [
      /(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:-|–|to)?\s*(\d{1,2}(?:\.\d)?)?\s*(?:years?|yrs?)\s*(?:of\s*)?(?:relevant\s*|professional\s*|total\s*|work\s*)?(?:experience|exp)\b/i,
      /(?:minimum|at least|min\.?)\s*(?:of\s*)?(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)/i,
      /(\d{1,2}(?:\.\d)?)\s*\+\s*(?:years?|yrs?)/i
    ];
    for (var yp = 0; yp < reqPatterns.length; yp++) {
      var ym2 = reqPatterns[yp].exec(jd);
      if (!ym2) continue;
      var before = jd.slice(Math.max(0, ym2.index - 18), ym2.index).toLowerCase();
      if (/more than|over |nearly|almost|less than|up to/.test(before) && parseFloat(ym2[1]) > 10) continue;
      var rv1 = parseFloat(ym2[1]);
      if (!(rv1 >= 0) || rv1 > 40) continue;
      var rv2 = (ym2[2] != null) ? parseFloat(ym2[2]) : rv1;
      if (!(rv2 >= rv1) || rv2 > 40) rv2 = rv1;
      requiredMin = rv1; requiredMax = rv2;
      break;
    }

    // Resume years: explicit statement, plus the union of dated roles.
    var explicitM = /(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)(?:\s*(?:of\s*)?(?:professional\s*|relevant\s*|total\s*)?(?:work\s*)?experience)?/i.exec(resume);
    var explicitYears = explicitM ? parseFloat(explicitM[1]) : null;

    var intervals = [];
    var re = /\b((?:[A-Za-z]{3,9}[.,]?\s+)?(?:19|20)\d{2})\s*(?:-|–|—|to|until|through)\s*((?:[A-Za-z]{3,9}[.,]?\s+)?(?:19|20)\d{2}|present|current|now|today)\b/gi;
    var m;
    while ((m = re.exec(resume)) !== null) {
      var s2 = parseMonthYear(m[1]);
      var e2 = parseMonthYear(m[2]);
      if (s2 != null && e2 != null && e2 >= s2 && (e2 - s2) <= 45) intervals.push([s2, e2]);
    }
    var unionY = unionYears(intervals);
    var foundYears = Math.round(Math.max(explicitYears || 0, unionY) * 10) / 10;

    // Seniority (accept Sr./Jr. and executive abbreviations).
    var SENIOR_RE = /\b(senior|sr\.?|snr|lead|manager|mgr|director|head|principal|architect|staff|vp|vice president|chief|ceo|cfo|cto|coo)\b/i;
    var JUNIOR_RE = /\b(junior|jr\.?|jnr|fresher|graduate|entry.?level|intern|trainee|assistant|asst|associate)\b/i;
    var jdLevel = SENIOR_RE.test(jd) ? 'senior' : JUNIOR_RE.test(jd) ? 'junior' : 'mid';
    // A role asking for <=2 years is entry/junior even if words like "lead"
    // (e.g. "project lead") appear in the body. Explicit "senior" wins.
    if (!/\bsenior\b|\bsr\.?\b/i.test(jd) && requiredMin > 0 && requiredMin <= 2 && jdLevel === 'senior') jdLevel = 'junior';
    var resumeLevel = SENIOR_RE.test(expText) ? 'senior' : JUNIOR_RE.test(expText) ? 'junior' : 'mid';

    // Domain.
    function detectDomain(t) {
      var hits = [];
      for (var d = 0; d < DEPT_SIGNALS.length; d++) {
        if (DEPT_SIGNALS[d].re.test(t)) hits.push(DEPT_SIGNALS[d]);
      }
      return hits;
    }
    var jdDomains = detectDomain(jd);
    var resumeDomains = detectDomain(expText + ' ' + (sections.skills ? sectionText(resume, sections, 'skills') : ''));
    var domainMatch = jdDomains.some(function (a) { return resumeDomains.some(function (b) { return a.key === b.key; }); });

    var title = extractJobTitle(jd);
    var summaryText = sections.summary ? sectionText(resume, sections, 'summary') : '';
    var titleCorpus = expText + '\n' + summaryText;
    var titleTokens = words(title).filter(function (w) { return w.length > 3 && !STOP.has(w); }).map(stem);
    var titleStem = stemAll(words(titleCorpus));
    var titleHits = 0;
    for (var t = 0; t < titleTokens.length; t++) {
      for (var e = 0; e < titleStem.length; e++) {
        if (tokenEq(titleStem[e], titleTokens[t])) { titleHits++; break; }
      }
    }
    var titleExact = !!title && countPhrase(normalize(titleCorpus), title) > 0;
    var titleRatio = titleTokens.length ? titleHits / titleTokens.length : 0;
    var TITLE_GENERIC = new Set(('developer engineer manager analyst senior junior lead principal staff specialist consultant architect administrator executive officer associate intern trainee director head').split(' '));
    var significant = titleTokens.filter(function (t) { return !TITLE_GENERIC.has(t) && !FILLER.has(t); });
    var sigHits = 0;
    for (var st = 0; st < significant.length; st++) {
      for (var se = 0; se < titleStem.length; se++) {
        if (tokenEq(titleStem[se], significant[st])) { sigHits++; break; }
      }
    }
    var titleMatch = titleExact || (significant.length ? sigHits === significant.length : titleRatio >= 0.5);
    var LEVEL_RANK = { junior: 0, mid: 1, senior: 2 };
    var levelOk = LEVEL_RANK[resumeLevel] >= LEVEL_RANK[jdLevel]
      || (jdLevel === 'senior' && resumeLevel === 'mid' && foundYears >= requiredMax)
      || (jdLevel !== 'senior' && requiredMin > 0 && foundYears >= requiredMin);

    return {
      requiredMin: requiredMin,
      requiredMax: requiredMax,
      foundYears: foundYears,
      yearsOk: requiredMin === 0 || foundYears >= requiredMin,
      jdLevel: jdLevel,
      resumeLevel: resumeLevel,
      levelOk: levelOk,
      jdDomains: jdDomains.map(function (d) { return d.label; }),
      resumeDomains: resumeDomains.map(function (d) { return d.label; }),
      domainMatch: domainMatch || jdDomains.length === 0,
      title: title,
      titleMatch: titleMatch || !title,
      titleExact: titleExact,
      titleRatio: titleRatio,
      titleHits: titleHits,
      titleTokens: titleTokens.length
    };
  }

  function analyze(jdText, resumeText, meta) {
    meta = meta || {};
    var jdShield = shieldText(jdText);
    jdText = jdShield.text;
    var shield = shieldText(resumeText);
    resumeText = shield.text;
    var copiedLines = jdCopiedLines(resumeText, jdText);
    var resumeNorm = normalize(resumeText);
    var resumeTokens = stemAll(words(resumeText));
    var jdKeywords = extractJdKeywordsCached(jdText);

    /* ---- keyword & skills match (30) ---- */
    var km = matchKeywords(jdKeywords, resumeNorm, resumeTokens);
    var totalW = km.totalW, gotW = km.gotW;
    var matched = km.matched, missing = km.missing, requiredMissing = km.requiredMissing;
    var coreMissing = requiredMissing.filter(function (k) { return k.kind !== 'general' && k.kind !== 'phrase'; });
    var keywordCoverage = km.coverage;
    var keywordScore = keywordCoverage * 30;

    /* ---- meaning / requirement match (20) ---- */
    var meaning = buildMeaning(jdText, resumeText, { jdKeywords: jdKeywords });

    /* ---- experience match (25) ---- */
    var sections = detectSections(resumeText);
    var expText = sectionText(resumeText, sections, 'experience') || resumeText;
    var experience = extractExperience(jdText, resumeText, sections);

    // Years score (12 points): proportional to required min
    var hasResume = wordCountOf(resumeText) > 30;
    var yearsScore = 0;
    if (!hasResume) {
      yearsScore = 0;
    } else if (experience.requiredMin > 0) {
      yearsScore = Math.round(Math.min(12, (experience.foundYears / experience.requiredMin) * 12));
    } else {
      yearsScore = experience.foundYears >= 3 ? 12 : (experience.foundYears > 0 ? 6 : 2);
    }

    // Seniority (4 pts), Department (5 pts), Title alignment (4 pts)
    var seniorityScore = hasResume && experience.levelOk ? 4 : 0;
    var deptScore = hasResume && experience.domainMatch ? 5 : 0;
    var titleScore = hasResume && experience.titleMatch ? 4 : 0;
    var experienceScore = yearsScore + seniorityScore + deptScore + titleScore;

    /* ---- structure & content (15) ---- */
    var structure = [];
    var structScore = 0;

    function addCheck(label, ok, why, pts, level) {
      structure.push({ label: label, ok: ok, why: why, pts: pts, level: level || (ok ? 'yes' : 'no') });
      if (ok) structScore += pts;
    }

    var email = (String(resumeText).match(/[\w.+-]+@[\w-]+\.[\w.]{2,}/) || [null])[0];
    var phone = (String(resumeText).match(/(\+\d{1,3}[\s-]?)?(\(?\d{2,5}\)?[\s-]?)\d{3}[\s-]?\d{3,4}/) || [null])[0];
    var linkedin = /linkedin\.com\/in\/[A-Za-z0-9\-_%]+/i.test(resumeText);
    var location = /\b[A-Z][a-z]{2,},\s?[A-Z][a-z]{2,}\b/.test(resumeText) || /\b(remote|hybrid)\b/i.test(resumeText);

    addCheck('Email address', !!email, email ? email : 'No email found — parsers use this as the record key.', 4);
    addCheck('Phone number', !!phone, phone ? String(phone).trim() : 'No parsable phone number found.', 3);
    addCheck('LinkedIn profile', linkedin, linkedin ? 'Found' : 'Optional — recruiters look for it.', 2);
    addCheck('Location (City, State)', location, location ? 'Found' : 'Add "City, State" near your name — location filters drop resumes without it.', 2);
    addCheck('Work Experience section', !!sections.experience,
      sections.experience ? 'Detected "' + sections.experience.heading + '"' : 'No "Work Experience" heading found.',
      2);
    addCheck('Education section', !!sections.education,
      sections.education ? 'Detected "' + sections.education.heading + '"' : 'No "Education" heading found.',
      1);
    addCheck('Skills section', !!sections.skills,
      sections.skills ? 'Detected "' + sections.skills.heading + '"' : 'No "Skills" heading found.',
      1);

    var metrics = countMatches(expText, /(\d+\s?%|\$\s?\d|₹\s?\d|€\s?\d|\b\d+([.,]\d+)?\s?(x|k|m|bn|million|billion|lakh|crore|cr)\b|\b\d{1,3}(,\d{3})+\b|\b\d{2,}(\+)?\b)/gi);
    addCheck('Quantified achievements', metrics >= 3,
      metrics >= 3 ? metrics + ' measurable results found' : (metrics ? 'Only ' + metrics + ' measurable result(s) — aim for 3+' : 'No numbers, %, or money amounts in experience.'),
      2, metrics >= 3 ? 'yes' : (metrics ? 'warn' : 'no'));

    var dateRanges = countMatches(resumeText, /\b(19|20)\d{2}\s*(-|–|to)\s*((19|20)\d{2}|present|current|now)\b/gi);
    addCheck('Dated employment history', dateRanges >= 2,
      dateRanges >= 2 ? dateRanges + ' date ranges found' : 'Fewer than 2 "2021 - 2024" style date ranges.', 2,
      dateRanges >= 2 ? 'yes' : 'warn');

    var verbs = 0;
    var seenVerbs = Object.create(null);
    var rt = words(resumeText);
    for (var v = 0; v < rt.length; v++) {
      if (ACTION_VERBS.has(rt[v]) && !seenVerbs[rt[v]]) { seenVerbs[rt[v]] = 1; verbs++; }
    }
    addCheck('Strong action verbs', verbs >= 8,
      verbs >= 8 ? verbs + ' distinct action verbs' : 'Only ' + verbs + ' action verbs — start bullets with built, led, reduced, delivered…',
      2, verbs >= 8 ? 'yes' : 'warn');

    structScore = Math.min(15, structScore);

    /* ---- format / parser safety (15) ---- */

    /* ---- format / parser safety (15) ---- */
    var format = [];
    var fmt = 15;

    function flag(level, title, detail, cost) {
      format.push({ level: level, title: title, detail: detail });
      fmt -= cost;
    }

    var wordCount = words(resumeText).length;
    var pageCount = meta.pages || null;

    for (var sf = 0; sf < shield.flags.length; sf++) {
      var sfFlag = shield.flags[sf];
      flag(sfFlag.level, sfFlag.title, sfFlag.detail, sfFlag.cost || 1);
    }
    if (copiedLines > 0) {
      flag('low', 'Job-description wording copied',
        copiedLines + ' resume line(s) closely match the posting. ATS keyword matching is simulated, but copied phrasing adds no proof to a human review.',
        1);
    }

    if (meta.scanned) {
      flag('high', 'Scanned / image-only PDF', 'Almost no selectable text was found. An ATS reads zero keywords from this file. Export a text-based PDF from Word/Google Docs instead of scanning.', 8);
    }
    if (meta.columns) {
      flag('high', 'Multi-column layout detected', 'Text runs in side-by-side columns. Parsers read left-to-right and will interleave your columns into garbled sentences. Use one column.', 3);
    }
    if (meta.tables && meta.tables > 0) {
      flag('high', 'Table detected', 'The document contains ' + meta.tables + ' table(s). Most ATS engines drop or scramble table content. Convert to plain paragraphs and hyphen bullets.', 3);
    }
    if (meta.images && meta.images > 2) {
      flag('med', meta.images + ' embedded images', 'Images carry no text for the parser. Keep at most a small logo/photo, or remove it entirely.', 1);
    }
    if (pageCount && pageCount > 2) {
      flag('med', pageCount + ' pages long', 'Recruiters and parsers prefer 1–2 pages. Trim older roles to responsibilities that match this job.', 2);
    }
    if (!pageCount && wordCount > 1100) {
      flag('med', wordCount + ' words', 'That is roughly 3+ pages. Trim to 350–900 words (1–2 pages).', 2);
    }
    if (wordCount && wordCount < 150) {
      flag('med', 'Very little text (' + wordCount + ' words)', 'A resume this thin rarely covers the job description. Aim for 350–900 words.', 2);
    }
    var oddBullets = countMatches(resumeText, /[\u25AA\u25CF\u25BA\u25C6\u2756\u27A2\u27B6\u27A4\u2739\u273F\u2740\u2741\u2742\u25E6\u25D8\u25D9]/g);
    if (oddBullets > 3) {
      flag('low', 'Unusual bullet characters', oddBullets + ' decorative bullets found. Use plain "-" or "•" bullets; exotic glyphs can turn into "?" or break the line.', 1);
    }
    var capsLines = String(resumeText).split(/\r?\n/).filter(function (l) {
      var t = l.trim();
      return t.length > 45 && t === t.toUpperCase() && /[A-Z]/.test(t);
    }).length;
    if (capsLines >= 3) {
      flag('low', 'Long all-caps blocks', capsLines + ' lines are entirely upper-case. Screeners read that as shouting and some parsers mis-detect it as a heading.', 1);
    }
    var pipeChars = countMatches(resumeText, /[|│¦]/g);
    if (pipeChars > 6) {
      flag('low', 'Pipe/box-drawing characters', pipeChars + ' found — a sign of columns or a table. They often break line reconstruction.', 1);
    }
    if (meta.kind === 'docx' && meta.notes && meta.notes.length) {
      flag('low', 'DOCX had unsupported elements', meta.notes.join(' '), 1);
    }

    // Keyword stuffing: ignore the skills block, where a dense term list is normal.
    var skillsText = sectionText(resumeText, sections, 'skills');
    var densityText = skillsText ? String(resumeText).replace(skillsText, ' ') : String(resumeText);
    var densityNorm = normalize(densityText);
    var density = wordCount ? (matched.reduce(function (acc, k) { return acc + countPhrase(densityNorm, k.term); }, 0) / wordCount) : 0;
    if (density > 0.12) {
      flag('low', 'Possible keyword stuffing', 'Keyword density is ' + Math.round(density * 100) + '% outside the skills list. Modern parsers rank natural sentences higher than keyword walls.', 1);
    }
    if (skillsText) {
      var skillsNorm = normalize(skillsText);
      var distinctSkills = 0;
      for (var sk = 0; sk < SKILL_REGISTRY.length; sk++) {
        if (countPhrase(skillsNorm, SKILL_REGISTRY[sk].nterm) > 0) distinctSkills++;
      }
      if (distinctSkills >= 35) {
        flag('low', 'Skills list is very long', distinctSkills + ' distinct skills found in the skills section. Keep 12–20 relevant terms and prove the important ones in experience bullets.', 1);
      }
    }
    fmt = Math.max(0, Math.min(15, fmt));
    var formatScore = Math.round(fmt / 15 * 10);
    if (!format.length) {
      format.push({ level: 'good', title: 'Clean, parser-friendly structure', detail: 'No layout red flags detected: readable text, single flow, standard headings.' });
    }

    /* ---- totals ---- */
    var meaningScore = Math.round(meaning.score);
    var total = Math.round(keywordScore + meaningScore + experienceScore + structScore + formatScore);
    total = Math.max(0, Math.min(100, total));
    var grade = total >= 90 ? 'A' : total >= 80 ? 'B+' : total >= 70 ? 'B' : total >= 60 ? 'C' : total >= 45 ? 'D' : 'F';
    var verdictTone = total >= 80 ? 'ok' : total >= 60 ? 'warn' : 'bad';
    var verdict = total >= 80
      ? 'Strong match — this resume should clear screening for this role.'
      : total >= 60
        ? 'Decent match. Fix the missing keywords and experience gaps below and you are in the shortlist range.'
        : 'Weak match. Fix the high-priority gaps below first, then re-run.';

    /* ---- suggestions (built after the report object; see buildSuggestions) ---- */

    // Parse confidence — how far the file itself can be trusted.
    var parseConfidence = 'high';
    var confidenceNote = '';
    if (meta.scanned) {
      parseConfidence = 'low';
      confidenceNote = 'Image-only PDF — an ATS may read little or no text, so this score is not trustworthy yet.';
    } else if (meta.columns) {
      parseConfidence = 'medium';
      confidenceNote = 'Two-column layout detected — parsers can interleave the columns.';
    } else if (meta.tables && meta.tables > 0) {
      parseConfidence = 'medium';
      confidenceNote = 'Tables detected — some content may be skipped by the parser.';
    } else if (hasResume && wordCount < 120) {
      parseConfidence = 'medium';
      confidenceNote = 'Short resume text — treat the score as approximate.';
    }

    // Fix simulator: if every missing term were added, keyword match hits 30/30.
    var projectedGain = (totalW > 0 && missing.length > 0) ? Math.max(0, 30 - Math.round(keywordScore)) : 0;
    var projectedTotal = Math.max(0, Math.min(100, total + projectedGain));

    var genericName = false;

    var rep = {
      total: total,
      grade: grade,
      verdict: verdict,
      verdictTone: verdictTone,
      confidence: { level: parseConfidence, note: confidenceNote },
      _meta: meta || {},
      subs: [
        { key: 'keywords', label: 'Keyword & skills match', value: Math.round(keywordScore), max: 30,
          why: km.totalTerms ? (matched.length + ' of ' + km.totalTerms + ' JD terms matched (' + Math.round(keywordCoverage * 100) + '% coverage)') : 'No keywords found in the job description' },
        { key: 'meaning', label: 'Requirement match', value: meaningScore, max: 20,
          why: meaning.units.length
            ? (Math.round(meaning.reqCov * 100) + '% of ' + meaning.units.length + ' requirement sentences covered · wording similarity ' + Math.round(meaning.simNorm * 100) + '%')
            : ('Wording similarity ' + Math.round(meaning.simNorm * 100) + '% (no requirement sentences found)') },
        { key: 'experience', label: 'Experience match', value: Math.round(experienceScore), max: 25,
          why: 'Years ' + Math.round(yearsScore / 12 * 100) + '% · seniority ' + (seniorityScore ? 'ok' : 'gap') + ' · domain ' + (deptScore ? 'ok' : 'gap') + ' · title ' + (titleScore ? 'ok' : 'gap') },
        { key: 'structure', label: 'Sections & contact', value: Math.round(structScore), max: 15,
          why: structure.filter(function (c) { return c.ok; }).length + ' of ' + structure.length + ' checks passed' },
        { key: 'format', label: 'Format safety', value: formatScore, max: 10,
          why: fmt >= 15 ? 'No parser warnings' : (15 - fmt) + ' formatting warning(s)' }
      ],
      keywords: {
        matched: matched,
        missing: missing,
        requiredMissing: requiredMissing,
        coreMissing: coreMissing,
        groups: jdKeywords.groups || [],
        requiredTotal: km.requiredTotal,
        requiredMatched: km.requiredMatched,
        niceTotal: km.niceTotal,
        niceMatched: km.niceMatched,
        coverage: keywordCoverage,
        similarity: meaning.docSim,
        projectedTotal: projectedTotal,
        projectedGain: projectedGain,
        totalTerms: km.totalTerms
      },
      meaning: meaning,
      experience: experience,
      structure: structure,
      format: format,
      shield: {
        invisible: shield.invisible,
        removedLines: shield.removed,
        copiedLines: copiedLines,
        labels: Object.keys(shield.labels)
      },
      suggestions: [],
      stats: {
        words: wordCount,
        pages: pageCount,
        chars: (String(resumeText).match(/\S/g) || []).length,
        metrics: metrics,
        dateRanges: dateRanges,
        verbs: verbs,
        email: email,
        phone: phone,
        linkedin: linkedin,
        jdWords: words(jdText).length,
        similarity: Math.round(meaning.docSim * 100),
        kind: meta.kind || 'text'
      },
      text: resumeText
    };
    rep.suggestions = buildSuggestions(rep, meta);
    return finalizeRep(rep);
  }

  function buildSuggestions(rep, meta) {
    meta = meta || {};
    var suggestions = [];
    var requiredMissing = rep.keywords.requiredMissing;
    var coreMissing = rep.keywords.coreMissing || [];
    var priorityMissing = coreMissing.slice().sort(function (a, b) { return b.weight - a.weight; });
    var coverage = rep.keywords.coverage;
    var stats = rep.stats;
    var sections = detectSections(rep.text);
    if (priorityMissing.length) {
      suggestions.push({
        level: 'high',
        title: 'Add ' + priorityMissing.length + ' missing core skill' + (priorityMissing.length > 1 ? 's' : ''),
        detail: priorityMissing.slice(0, 14).map(function (k) { return k.term; }).join(', ') + (priorityMissing.length > 14 ? '…' : '') + '. Put each in your Skills line and, ideally, inside a bullet that says what you did with it.'
      });
    } else if (requiredMissing.length) {
      suggestions.push({
        level: 'low',
        title: 'Strengthen soft-skill evidence',
        detail: 'The only unmatched required terms are general skills (' + requiredMissing.map(function (k) { return k.term; }).join(', ') + '). Add one concrete bullet showing them in action rather than listing them alone.'
      });
    }
    if (rep.meaning && rep.meaning.source === 'embeddings' && rep.meaning.reqCov < 0.6) {
      var missUnits = rep.meaning.units.filter(function (u) { return u.status === 'missing'; }).slice(0, 3);
      if (missUnits.length) {
        suggestions.push({
          level: 'high',
          title: 'Cover ' + missUnits.length + ' requirement sentence' + (missUnits.length > 1 ? 's' : '') + ' more directly',
          detail: 'These lines from the posting have no close match in your resume: "' + missUnits.map(function (u) { return u.text.slice(0, 110); }).join('" · "') + '". Add a bullet that shows the same work in your own words.'
        });
      }
    }
    if (coverage < 0.6 && rep.keywords.totalTerms > 0) {
      suggestions.push({ level: 'high', title: 'Keyword coverage is ' + Math.round(coverage * 100) + '%', detail: 'Mirror the job posting\'s own wording for the skills you genuinely have — parsers match terms, not synonyms.' });
    }
    if (stats.metrics < 3) {
      suggestions.push({ level: 'med', title: 'Add measurable outcomes', detail: 'Rewrite 3 bullets as "Did X using Y, which cut Z by 22%". Numbers survive both ATS scoring and human skim-reading.' });
    }
    if (!sections.experience) {
      suggestions.push({ level: 'high', title: 'Add a "Work Experience" heading', detail: 'Parsers segment the resume by standard headings. "Where I\'ve Been" reads as one long unknown block.' });
    }
    if (!sections.skills) {
      suggestions.push({ level: 'med', title: 'Add a "Skills" section', detail: 'A short skills block is the highest-signal area for keyword matching — 12–20 terms from the posting.' });
    }
    if (!stats.email || !stats.phone) {
      suggestions.push({ level: 'high', title: 'Fix contact details', detail: 'Email and phone must be plain text at the top of page 1 — never in a header/footer, text box, or image.' });
    }
    if (meta.columns || (meta.tables && meta.tables > 0)) {
      suggestions.push({ level: 'high', title: 'Rebuild the layout in a single column', detail: 'Tables, columns, and sidebars are the single biggest cause of garbled ATS parses. Check the "What the ATS sees" tab to confirm the text survives.' });
    }
    if (meta.scanned) {
      suggestions.push({ level: 'high', title: 'Export a real text PDF', detail: 'In Word: File → Save As → PDF (not "Print to PDF" from a scan). Then re-run this check.' });
    }
    if (!(rep.experience && rep.experience.titleMatch) && contentGaps(rep.keywords.matched, { length: rep.keywords.totalTerms })) {
      suggestions.push({ level: 'med', title: 'Use the job\'s exact job title', detail: 'Recruiters search by title. If the posting says "Accounts Executive", do not label yourself "Finance Ninja".' });
    }
    if (!suggestions.length) {
      suggestions.push({ level: 'good', title: 'Nothing blocking', detail: 'Formatting, sections, and keyword coverage all look healthy for this posting. Tailor two bullets per application to stay sharp.' });
    }
    var SUGGESTION_RANK = { high: 0, med: 1, low: 2, good: 3 };
    suggestions.sort(function (a, b) { return (SUGGESTION_RANK[a.level] || 0) - (SUGGESTION_RANK[b.level] || 0); });
    return suggestions;
  }

  function setSub(rep, key, value, why) {
    for (var i = 0; i < rep.subs.length; i++) {
      if (rep.subs[i].key === key) {
        rep.subs[i].value = Math.round(value);
        if (why) rep.subs[i].why = why;
        return;
      }
    }
  }

  function embedTexts(texts) {
    var ai = typeof global.ATS_AI !== 'undefined' ? global.ATS_AI : null;
    if (!ai) return Promise.reject(new Error('Semantic model not loaded'));
    if (typeof ai.embedBatch === 'function') return Promise.resolve(ai.embedBatch(texts));
    if (typeof ai.embed !== 'function') return Promise.reject(new Error('Semantic model not loaded'));
    var out = new Array(texts.length);
    var chain = Promise.resolve();
    texts.forEach(function (text, i) {
      chain = chain.then(function () { return ai.embed(text); }).then(function (vec) { out[i] = vec; });
    });
    return chain.then(function () { return out; });
  }

  function semanticsAvailable() {
    var ai = typeof global.ATS_AI !== 'undefined' ? global.ATS_AI : null;
    return !!(ai && (typeof ai.embed === 'function' || typeof ai.embedBatch === 'function'));
  }

  function rerankEvidencePairs(pairs) {
    var ai = typeof global.ATS_AI !== 'undefined' ? global.ATS_AI : null;
    if (!ai || typeof ai.rerankPairs !== 'function' || !pairs.length) return Promise.resolve(null);
    return Promise.resolve().then(function () { return ai.rerankPairs(pairs); }).then(function (scores) {
      if (!Array.isArray(scores) || scores.length !== pairs.length) return null;
      var out = [];
      for (var i = 0; i < scores.length; i++) {
        var v = scores[i] && typeof scores[i] === 'object' ? scores[i].score : scores[i];
        v = Number(v);
        if (!isFinite(v)) return null;
        out.push(v);
      }
      return out;
    }).catch(function () { return null; });
  }

  function candidateAnchorHits(unit, text) {
    if (!unit || !unit.anchors || !unit.anchors.length) return 0;
    var norm = normalize(text);
    var toks = stemAll(words(text));
    var hits = 0;
    for (var i = 0; i < unit.anchors.length; i++) {
      var a = unit.anchors[i];
      if (keywordHit({ term: a.term, aliases: a.aliases || [a.nterm || a.term] }, norm, toks)) hits++;
    }
    return hits;
  }

  function deepEvidencePlan(units, unitVecs, resVecs, resumeUnits, opts) {
    opts = opts || {};
    var maxPairs = opts.lite ? 10 : 20;
    var groups = [];
    var pairs = [];
    for (var u = 0; u < units.length; u++) {
      var scored = [];
      for (var r = 0; r < resVecs.length; r++) {
        scored.push({ index: r, sim: cosineSim(unitVecs[u], resVecs[r]), hits: candidateAnchorHits(units[u], resumeUnits[r]) });
      }
      scored.sort(function (a, b) {
        if (b.hits !== a.hits) return b.hits - a.hits;
        return b.sim - a.sim;
      });
      groups[u] = scored;
    }
    for (var f = 0; f < units.length && pairs.length < maxPairs; f++) {
      if (!groups[f].length) continue;
      pairs.push({ u: f, r: groups[f][0].index, query: units[f].text, passage: resumeUnits[groups[f][0].index] });
    }
    if (!opts.lite) {
      for (var s = 0; s < units.length && pairs.length < maxPairs; s++) {
        if (groups[s].length < 2) continue;
        pairs.push({ u: s, r: groups[s][1].index, query: units[s].text, passage: resumeUnits[groups[s][1].index] });
      }
    }
    return rerankEvidencePairs(pairs).then(function (scores) {
      return { groups: groups, pairs: pairs, scores: scores };
    });
  }

  // Embedding pass: KeyBERT-style keyphrases (MMR over MiniLM vectors) plus
  // requirement-sentence ↔ resume-sentence matching. Async and optional;
  // analyze() stays synchronous and fully offline.
  function analyzeDeep(jdText, resumeText, meta, opts) {
    meta = meta || {};
    opts = opts || {};
    jdText = shieldText(jdText).text;
    resumeText = shieldText(resumeText).text;
    var rep = opts.baseRep || analyze(jdText, resumeText, meta);
    if (!semanticsAvailable()) {
      rep.deep = { available: false, reason: 'Semantic model not loaded — open this page over http://localhost:8787 or online to enable it.' };
      return Promise.resolve(rep);
    }

    var jdKeywords = extractJdKeywordsCached(jdText);
    var groups = jdKeywords.groups || [];
    var sections = detectSections(resumeText);
    var resumeNorm = normalize(resumeText);
    var resumeTokens = stemAll(words(resumeText));
    var jobTitle = extractJobTitle(jdText);
    var phraseCtx = {
      companyNames: companyNameSet(jdText),
      titleTokens: words(jobTitle).filter(function (w) { return w.length > 3 && !STOP.has(w); }).map(stem)
    };
    var phraseLimit = opts.lite ? 8 : 12;
    var unitLimit = opts.lite ? 16 : 24;
    var resumeUnitLimit = opts.lite ? 24 : 40;

    var cands = keyphraseCandidates(requirementCorpus(jdText), 40)
      .filter(function (c) {
        return c.phrase.split(' ').length >= 2 && c.phrase.length >= 8 && isUsefulKeyphrase(c.phrase, phraseCtx);
      })
      .slice(0, phraseLimit);
    var units = rep.meaning.units.slice(0, unitLimit);
    var resumeUnits = extractResumeUnits(resumeText, resumeUnitLimit);

    var texts = [jdText]
      .concat(cands.map(function (c) { return c.phrase; }))
      .concat(units.map(function (u) { return u.text; }))
      .concat([resumeText])
      .concat(resumeUnits);
    var candStart = 1;
    var unitStart = candStart + cands.length;
    var resumeIdx = unitStart + units.length;
    var resUnitStart = resumeIdx + 1;

    return embedTexts(texts).then(function (vecs) {
      var jdVec = vecs[0];
      var phraseVecs = vecs.slice(candStart, unitStart);
      var unitVecs = vecs.slice(unitStart, resumeIdx);
      var resumeVec = vecs[resumeIdx];
      var resVecs = vecs.slice(resUnitStart);

      var topPhrases = [];
      if (phraseVecs.length) {
        var chosen = mmrSelect(phraseVecs, jdVec, Math.min(opts.lite ? 6 : 10, phraseVecs.length), 0.5);
        for (var i = 0; i < chosen.length; i++) {
          if (chosen[i].sim >= 0.15) topPhrases.push(cands[chosen[i].index].phrase);
        }
      }

      return deepEvidencePlan(units, unitVecs, resVecs, resumeUnits, opts).then(function (plan) {
        var details = [];
        var acc = 0;
        var weightSum = 0;
        for (var u = 0; u < units.length; u++) {
          var group = plan.groups[u] || [];
          var bestCandidate = group.length ? group[0] : null;
          var rerankScore = null;
          if (plan.scores && plan.scores.length) {
            var ranked = -Infinity;
            for (var pi = 0; pi < plan.pairs.length; pi++) {
              if (plan.pairs[pi].u !== u) continue;
              var score = plan.scores[pi];
              if (score > ranked) {
                ranked = score;
                rerankScore = score;
                bestCandidate = { index: plan.pairs[pi].r, sim: cosineSim(unitVecs[u], resVecs[plan.pairs[pi].r]) };
              }
            }
          }
          var bestSim = bestCandidate ? bestCandidate.sim : 0;
          var lexicalFloor = rep.meaning.units[u] ? rep.meaning.units[u].coverage : 0;
          var cov = effectiveUnitCoverage(units[u].text, Math.max(0, bestSim, lexicalFloor), {
            resumeText: resumeText, resumeNorm: resumeNorm, resumeTokens: resumeTokens,
            sections: sections, groups: groups, jdKeywords: jdKeywords
          });
          cov = anchorGatedCoverage({ terms: units[u].anchors || [], hasOr: units[u].hasOr }, cov, resumeNorm, resumeTokens);
          var status = cov >= 0.56 ? 'matched' : cov >= 0.40 ? 'partial' : 'missing';
          var unitWeight = units[u].weight || 1;
          acc += requirementCredit(status) * unitWeight;
          weightSum += unitWeight;
          details.push({
            text: units[u].text,
            status: status,
            coverage: cov,
            evidence: bestCandidate && bestCandidate.index >= 0 ? resumeUnits[bestCandidate.index].slice(0, 180) : '',
            importance: units[u].importance,
            kind: units[u].kind,
            minYears: units[u].minYears,
            degree: units[u].degree,
            anchors: units[u].anchors,
            hasOr: units[u].hasOr,
            weight: unitWeight,
            rerankScore: rerankScore
          });
        }
        var reqCov = weightSum ? acc / weightSum : 0;
        var docSim = cosineSim(jdVec, resumeVec);
        var simNorm = clamp01((docSim - 0.12) / 0.5);
        var meaningScore = Math.round(details.length ? 16 * reqCov + 4 * simNorm : 20 * simNorm);

        // Augment the lexical keyword ledger with the posting's own top phrases.
        var existing = Object.create(null);
        for (var e = 0; e < jdKeywords.length; e++) {
          existing[normalize(jdKeywords[e].term)] = 1;
          for (var ea = 0; ea < jdKeywords[e].aliases.length; ea++) existing[jdKeywords[e].aliases[ea]] = 1;
        }
        var augmented = jdKeywords.slice();
        augmented.groups = jdKeywords.groups || [];
        var added = [];
        for (var p = 0; p < topPhrases.length; p++) {
          var np = normalize(topPhrases[p]);
          if (!np || overlapsFound(np, existing)) continue;
          var inUnit = units.some(function (u) { return normalize(u.text).indexOf(np) !== -1; });
          var kw = { term: topPhrases[p], aliases: [np], cat: 'phrase', kind: 'phrase', req: inUnit ? 'required' : 'nice', weight: inUnit ? 1.2 : 0.8 };
          existing[np] = 1;
          augmented.push(kw);
          added.push(kw);
        }
        var km = matchKeywords(augmented, resumeNorm, resumeTokens);
        var coreMissing = km.requiredMissing.filter(function (k) { return k.kind !== 'general' && k.kind !== 'phrase'; });
        rep.keywords.matched = km.matched;
        rep.keywords.missing = km.missing;
        rep.keywords.requiredMissing = km.requiredMissing;
        rep.keywords.coreMissing = coreMissing;
        rep.keywords.requiredTotal = km.requiredTotal;
        rep.keywords.requiredMatched = km.requiredMatched;
        rep.keywords.niceTotal = km.niceTotal;
        rep.keywords.niceMatched = km.niceMatched;
        rep.keywords.coverage = km.coverage;
        rep.keywords.totalTerms = km.totalTerms;
        rep.meaning = {
          score: meaningScore,
          reqCov: reqCov,
          units: details,
          docSim: docSim,
          simNorm: simNorm,
          source: 'embeddings',
          keyphrases: topPhrases
        };
        setSub(rep, 'keywords', km.coverage * 30,
          km.matched.length + ' of ' + km.totalTerms + ' JD terms matched (' + Math.round(km.coverage * 100) + '% coverage, including semantic phrases)');
        setSub(rep, 'meaning', meaningScore,
          Math.round(reqCov * 100) + '% of ' + details.length + ' requirement sentences covered (semantic' + (plan.scores ? ' + cross-encoder' : '') + ') · wording similarity ' + Math.round(simNorm * 100) + '%');
        rep.suggestions = buildSuggestions(rep, meta);
        rep.deep = {
          available: true,
          model: plan.scores ? 'MiniLM-L6-v2 + ms-marco-MiniLM-L-6-v2' : 'MiniLM-L6-v2',
          rerank: !!plan.scores,
          phrases: topPhrases,
          addedKeywords: added.map(function (k) { return k.term; }),
          requirementUnits: details.length,
          resumeUnits: resumeUnits.length
        };
        return finalizeRep(rep);
      });
    }).catch(function (err) {
      rep.meaning.source = 'lexical';
      rep.deep = { available: false, reason: String(err && err.message || err) };
      rep.suggestions = buildSuggestions(rep, meta);
      return finalizeRep(rep);
    });
  }

  // Cheap semantic upgrade for bulk screening: one JD vector + one resume
  // vector updates the wording-similarity half of the meaning score.
  function applyDocSimilarity(rep, jdVec, resumeVec) {
    if (!rep || !rep.meaning || !jdVec || !resumeVec) return rep;
    if (rep.deep && rep.deep.available) return rep;
    var docSim = cosineSim(jdVec, resumeVec);
    var simNorm = clamp01((docSim - 0.12) / 0.5);
    rep.meaning.docSim = docSim;
    rep.meaning.simNorm = simNorm;
    rep.meaning.source = rep.meaning.source === 'embeddings' ? 'embeddings' : 'embeddings-doc';
    var score = rep.meaning.units.length ? 16 * rep.meaning.reqCov + 4 * simNorm : 20 * simNorm;
    rep.meaning.score = score;
    setSub(rep, 'meaning', Math.round(score),
      (rep.meaning.units.length ? Math.round(rep.meaning.reqCov * 100) + '% of ' + rep.meaning.units.length + ' requirement sentences covered · ' : '') + 'wording similarity ' + Math.round(simNorm * 100) + '%');
    rep.suggestions = buildSuggestions(rep, rep._meta || {});
    return finalizeRep(rep);
  }

  function computeShortlist(rep) {
    rep = rep || {};
    var kw = rep.keywords || {};
    var exp = rep.experience || {};
    var meaning = rep.meaning || {};
    var confidence = (rep.confidence && rep.confidence.level) || 'high';
    var missing = (kw.requiredMissing || []).filter(function (k) { return k.kind !== 'general'; });
    var requiredTotal = Number(kw.requiredTotal) || 0;
    var requiredMatched = Number(kw.requiredMatched) || 0;
    var niceTotal = Number(kw.niceTotal) || 0;
    var niceMatched = Number(kw.niceMatched) || 0;
    var coverage = Number(meaning.reqCov) || 0;
    var reasons = [];
    var gates = [];

    function reason(tone, text) { reasons.push({ tone: tone, text: text }); }
    function gate(key, label, status, detail) { gates.push({ key: key, label: label, status: status, detail: detail }); }

    var parseStatus = confidence === 'low' ? 'fail' : confidence === 'medium' ? 'warn' : 'pass';
    gate('parse', 'Parse quality', parseStatus,
      confidence === 'low' ? (rep.confidence.note || 'The file could not be read reliably.')
        : confidence === 'medium' ? (rep.confidence.note || 'Some layout ambiguity was detected.')
          : 'Resume text parsed cleanly.');
    if (parseStatus === 'fail') reason('bad', 'The file parsed with low confidence — verify the extracted text before trusting this result.');
    else if (parseStatus === 'warn') reason('warn', rep.confidence.note || 'The resume layout may affect parsing; check the extracted text.');

    var mustStatus = !requiredTotal ? 'warn' : requiredMatched === requiredTotal ? 'pass'
      : (missing.length > 2 || requiredMatched / requiredTotal < 0.8) ? 'fail' : 'warn';
    gate('must_have', 'Required terms', mustStatus,
      requiredTotal ? requiredMatched + ' of ' + requiredTotal + ' required terms have evidence.' : 'No required terms were detected in the posting.');
    if (missing.length) {
      var names = missing.slice(0, 6).map(function (k) { return k.term; }).join(', ');
      reason(mustStatus === 'fail' ? 'bad' : 'warn',
        missing.length + ' required term' + (missing.length > 1 ? 's have' : ' has') + ' no evidence: ' + names + (missing.length > 6 ? '…' : ''));
    } else if (requiredTotal && requiredMatched === requiredTotal) {
      reason('good', 'All ' + requiredTotal + ' required terms have evidence in the resume.');
    } else if (requiredTotal) {
      reason('warn', 'No core required term is missing; ' + (requiredTotal - requiredMatched) + ' general required term' + (requiredTotal - requiredMatched === 1 ? ' still lacks' : 's still lack') + ' evidence.');
    }

    var yearsFail = exp.requiredMin > 0 && exp.yearsOk === false;
    var yearsStatus = exp.requiredMin > 0 ? (yearsFail ? 'fail' : 'pass') : 'pass';
    gate('experience', 'Experience', yearsStatus,
      exp.requiredMin > 0 ? 'Posting asks for ' + exp.requiredMin + (exp.requiredMax > exp.requiredMin ? '–' + exp.requiredMax : '+') + ' years; resume shows ' + exp.foundYears + '.' : 'No years requirement was detected.');
    if (yearsFail) reason('bad', 'The resume shows ' + exp.foundYears + ' year(s) against ' + exp.requiredMin + '+ requested.');
    else if (exp.requiredMin > 0) reason('good', 'Experience requirement is met (' + exp.foundYears + ' year(s) shown).');

    var titleStatus = !exp.title || exp.titleMatch ? 'pass' : 'warn';
    gate('title', 'Job title', titleStatus, exp.title ? 'Target title: ' + exp.title + '.' : 'No clear target title was detected.');
    if (exp.title && !exp.titleMatch) reason('warn', 'The resume does not show the target title "' + exp.title + '".');

    var coverageFail = !!(meaning.units && meaning.units.length && coverage < 0.4);
    var coverageStatus = !meaning.units || !meaning.units.length ? 'pass' : coverage >= 0.6 ? 'pass' : coverage >= 0.4 ? 'warn' : 'fail';
    gate('coverage', 'Requirement coverage', coverageStatus,
      meaning.units && meaning.units.length ? Math.round(coverage * 100) + '% of ' + meaning.units.length + ' requirement sentences have evidence.' : 'No requirement sentences were detected.');
    if (coverageStatus === 'fail') reason('bad', 'Only ' + Math.round(coverage * 100) + '% of requirement sentences are covered.');
    else if (coverageStatus === 'warn') reason('warn', 'Requirement coverage is ' + Math.round(coverage * 100) + '% — review the partial matches.');
    else if (meaning.units && meaning.units.length) reason('good', Math.round(coverage * 100) + '% of requirement sentences are covered.');

    if (exp.title && exp.titleMatch) reason('good', 'Resume wording matches the target job title.');
    if (niceTotal && niceMatched) reason('good', niceMatched + ' of ' + niceTotal + ' nice-to-have terms also have evidence.');
    if (rep.stats && rep.stats.metrics >= 3) reason('good', rep.stats.metrics + ' quantified outcomes support the claims.');

    var tier = 'hold';
    var label = 'Do not shortlist yet';
    var tone = 'bad';
    var summary = 'Blocking gaps remain. Review the evidence before overriding this recommendation.';
    if (confidence === 'low') {
      tier = 'review';
      label = 'Manual review';
      tone = 'warn';
      summary = 'The file itself parsed poorly. Correct the extraction before making a screening decision.';
    } else if (rep.total >= 82 && !missing.length && !yearsFail && !coverageFail) {
      tier = 'shortlist';
      label = 'Shortlist';
      tone = 'ok';
      summary = 'Strong evidence for the must-have requirements. Review the quoted evidence before deciding.';
    } else if (rep.total >= 65 && missing.length <= 2 && !yearsFail) {
      tier = 'review';
      label = 'Review';
      tone = 'warn';
      summary = 'Some gaps or ambiguity remain. Compare the evidence before deciding.';
    }

    var evidence = [];
    var units = meaning.units || [];
    for (var i = 0; i < units.length && evidence.length < 3; i++) {
      if (units[i].status === 'matched' && units[i].evidence) {
        evidence.push({ requirement: units[i].text, quote: units[i].evidence });
      }
    }

    return {
      tier: tier,
      label: label,
      tone: tone,
      summary: summary,
      humanReview: true,
      mustHave: { matched: requiredMatched, total: requiredTotal },
      niceToHave: { matched: niceMatched, total: niceTotal },
      gates: gates,
      reasons: reasons,
      evidence: evidence
    };
  }

  function finalizeRep(rep) {
    var total = 0;
    for (var i = 0; i < rep.subs.length; i++) {
      var s = rep.subs[i];
      s.value = Math.max(0, Math.min(s.max, s.value));
      total += s.value;
    }
    rep.total = Math.max(0, Math.min(100, Math.round(total)));
    rep.grade = rep.total >= 90 ? 'A' : rep.total >= 80 ? 'B+' : rep.total >= 70 ? 'B' : rep.total >= 60 ? 'C' : rep.total >= 45 ? 'D' : 'F';
    rep.verdictTone = rep.total >= 80 ? 'ok' : rep.total >= 60 ? 'warn' : 'bad';
    rep.verdict = rep.total >= 80
      ? 'Strong match — this resume should clear screening for this role.'
      : rep.total >= 60
        ? 'Decent match. Fix the missing keywords and experience gaps below and you are in the shortlist range.'
        : 'Weak match. Fix the high-priority gaps below first, then re-run.';
    var kwSub = null;
    for (var k = 0; k < rep.subs.length; k++) if (rep.subs[k].key === 'keywords') { kwSub = rep.subs[k]; break; }
    var gain = (kwSub && rep.keywords.missing.length) ? Math.max(0, kwSub.max - Math.round(kwSub.value)) : 0;
    rep.keywords.projectedGain = gain;
    rep.keywords.projectedTotal = Math.max(0, Math.min(100, rep.total + gain));
    if (rep.keywords) rep.keywords.similarity = rep.meaning ? rep.meaning.docSim : rep.keywords.similarity;
    if (rep.stats && rep.meaning) rep.stats.similarity = Math.round(rep.meaning.docSim * 100);
    rep.shortlist = computeShortlist(rep);
    return rep;
  }

  // Best-effort candidate name from the first meaningful line of a resume.
  function guessResumeName(text) {
    var raw = String(text || '');
    // Prefer a named-entity (person) if compromise is loaded.
    if (global.nlp) {
      try {
        var head = raw.split(/\r?\n/).filter(Boolean).slice(0, 6).join('. ');
        var docs = global.nlp(head);
        var people = docs.people ? docs.people().out('array') : [];
        for (var p = 0; p < people.length; p++) {
          var nm = String(people[p] || '').replace(/\s+/g, ' ').trim();
          if (nm.length >= 3 && nm.length <= 42 && !/@|\d/.test(nm)) return nm;
        }
      } catch (e) { /* fall through to the heuristic */ }
    }
    var lines = raw.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).slice(0, 6);
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].replace(/[|,]+$/, '').trim();
      if (l.length < 3 || l.length > 42) continue;
      if (/@|\d{3,}|resume|curriculum|vitae|\bCV\b|summary|profile|objective/i.test(l)) continue;
      var w = l.split(/\s+/);
      if (w.length > 4 || !/^[A-Za-z][A-Za-z.' -]*$/.test(l)) continue;
      return l.replace(/\s+/g, ' ');
    }
    return 'Candidate';
  }

  // Does the resume reuse the posting's title-ish phrasing?
  function contentGaps(matched, all) {
    var hasTitle = matched.some(function (k) { return /manager|engineer|developer|analyst|executive|specialist|consultant|designer|accountant|officer/i.test(k.term); });
    return !hasTitle && all.length > 8;
  }

  /* ------------------------------------------------------------------
     6. Rendering
     ------------------------------------------------------------------ */

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function toneColor(tone) {
    return tone === 'ok' ? 'var(--ok)' : tone === 'warn' ? 'var(--warn)' : 'var(--bad)';
  }

  function ringHtml(total) {
    var r = 52, c = 2 * Math.PI * r;
    var tone = total >= 80 ? 'ok' : total >= 60 ? 'warn' : 'bad';
    var off = c * (1 - total / 100);
    return '<div class="ring">'
      + '<svg width="116" height="116" viewBox="0 0 120 120">'
      + '<circle class="ring-track" cx="60" cy="60" r="' + r + '" fill="none" stroke-width="9"/>'
      + '<circle class="ring-fill" cx="60" cy="60" r="' + r + '" fill="none" stroke-width="9" stroke="' + toneColor(tone) + '" '
      + 'stroke-dasharray="' + c.toFixed(1) + '" stroke-dashoffset="' + c.toFixed(1) + '" data-target="' + off.toFixed(1) + '"/>'
      + '</svg>'
      + '<div class="ring-text"><div><div class="ring-score">' + total + '</div><div class="ring-sub">/ 100</div></div></div>'
      + '</div>';
  }

  function chipList(list, cls, limit) {
    if (!list.length) return '<p class="muted small">None.</p>';
    var shown = limit ? list.slice(0, limit) : list;
    var html = shown.map(function (k) { return '<span class="chip ' + cls + '">' + esc(k.term || k) + '</span>'; }).join('');
    if (limit && list.length > limit) html += '<span class="chip">+' + (list.length - limit) + ' more</span>';
    return html;
  }

  function renderReport(rep, fileName) {
    var s = rep.stats;
    var html = '<p class="report-kicker">Local ATS analysis</p>';

    html += '<div class="score-head">'
      + ringHtml(rep.total)
      + '<div class="score-meta">'
      + '<span class="grade-chip" style="background:' + (rep.total >= 80 ? 'var(--ok-soft)' : rep.total >= 60 ? 'var(--warn-soft)' : 'var(--bad-soft)')
      + ';color:' + toneColor(rep.verdictTone) + '">Grade ' + esc(rep.grade) + '</span>'
      + '<h2>' + (rep.total >= 80 ? 'Strong match' : rep.total >= 60 ? 'Needs a pass' : 'High risk of rejection') + '</h2>'
      + '<p class="verdict">' + esc(rep.verdict) + '</p>'
      + (rep.confidence && rep.confidence.level && rep.confidence.level !== 'high'
          ? '<p class="conf-note ' + rep.confidence.level + '">' + esc(rep.confidence.note) + '</p>'
          : '<p class="conf-note high">Parsed cleanly — this score reflects the full resume text.</p>')
      + '<div class="subscores">'
      + rep.subs.map(function (sub) {
        var w = (sub.value / sub.max) * 100;
        var tone = w >= 75 ? 'var(--ok)' : w >= 45 ? 'var(--warn)' : 'var(--bad)';
        return '<div class="sub"><span class="sub-label">' + esc(sub.label) + '</span>'
          + '<span class="sub-track"><span class="sub-fill" style="width:' + w.toFixed(1) + '%;background:' + tone + '"></span></span>'
          + '<span class="sub-val">' + sub.value + ' / ' + sub.max + '</span>'
          + (sub.why ? '<span class="sub-why">' + esc(sub.why) + '</span>' : '') + '</div>';
      }).join('')
      + '</div></div></div>';

    if (rep.shortlist) {
      var sl = rep.shortlist;
      var slTone = sl.tone === 'ok' ? 'shortlist-ok' : sl.tone === 'warn' ? 'shortlist-warn' : 'shortlist-bad';
      html += '<div class="shortlist ' + slTone + '">'
        + '<div class="shortlist-head"><div><span class="shortlist-badge">' + esc(sl.label) + '</span>'
        + '<h4>Screening recommendation</h4></div><span class="shortlist-review">Human review required</span></div>'
        + '<p class="shortlist-summary">' + esc(sl.summary) + '</p>'
        + '<div class="shortlist-counts">'
        + '<span><b>' + sl.mustHave.matched + ' / ' + sl.mustHave.total + '</b> required terms with evidence</span>'
        + '<span><b>' + sl.niceToHave.matched + ' / ' + sl.niceToHave.total + '</b> nice-to-have terms with evidence</span>'
        + '<span><b>' + sl.evidence.length + '</b> quoted evidence item' + (sl.evidence.length === 1 ? '' : 's') + '</span>'
        + '</div>'
        + '<div class="shortlist-gates">'
        + sl.gates.map(function (g) {
          var gCls = g.status === 'pass' ? 'good' : g.status === 'warn' ? 'warn' : 'bad';
          var gLabel = g.status === 'pass' ? 'Pass' : g.status === 'warn' ? 'Review' : 'Gap';
          return '<span class="shortlist-gate ' + gCls + '" title="' + esc(g.detail) + '">' + esc(g.label) + ': ' + gLabel + '</span>';
        }).join('')
        + '</div>'
        + '<div class="shortlist-reasons">'
        + sl.reasons.slice(0, 6).map(function (r) {
          return '<div class="shortlist-reason ' + esc(r.tone) + '"><span class="dot"></span><span>' + esc(r.text) + '</span></div>';
        }).join('')
        + '</div>'
        + (sl.evidence.length ? '<div class="shortlist-evidence"><h5>Strongest evidence</h5>'
          + sl.evidence.map(function (e) {
            return '<div class="shortlist-evidence-row"><p>“' + esc(e.quote) + '”</p><span>Requirement: ' + esc(e.requirement) + '</span></div>';
          }).join('') + '</div>' : '')
        + '</div>';
    }

    html += '<div class="kpi">'
      + '<div><b>' + Math.round(rep.keywords.coverage * 100) + '%</b><span>Keyword coverage</span></div>'
      + '<div><b>' + rep.keywords.missing.length + '</b><span>Missing terms</span></div>'
      + '<div><b>' + s.words + '</b><span>Words</span></div>'
      + '<div><b>' + (s.pages ? s.pages : '—') + '</b><span>Pages</span></div>'
      + '<div><b>' + s.metrics + '</b><span>Quantified results</span></div>'
      + '<div><b>' + (s.similarity != null ? s.similarity + '%' : '—') + '</b><span>JD relevance</span></div>'
      + '</div>';

    // tabs
    var missCount = rep.keywords.missing.length;
    var warnCount = rep.format.filter(function (f) { return f.level !== 'good'; }).length;
    html += '<div class="tabs" role="tablist">'
      + '<button class="tab active" data-tab="keywords" role="tab">Keywords<span class="count">' + missCount + '</span></button>'
      + '<button class="tab" data-tab="experience" role="tab">Experience</button>'
      + '<button class="tab" data-tab="structure" role="tab">Sections<span class="count">' + rep.structure.filter(function (c) { return !c.ok; }).length + '</span></button>'
      + '<button class="tab" data-tab="format" role="tab">Format<span class="count">' + warnCount + '</span></button>'
      + '<button class="tab" data-tab="suggestions" role="tab">Fix list<span class="count">' + rep.suggestions.length + '</span></button>'
      + '<button class="tab" data-tab="parse" role="tab">What the ATS sees</button>'
      + '</div>';

    // keywords pane
    html += '<div class="tabpane" data-pane="keywords">';
    html += '<div class="block"><h4>Missing from your resume <span class="rule"></span>' + missCount + '</h4>'
      + '<p class="muted small" style="margin-bottom:8px">Terms the posting asks for that an ATS will not find in your file. Add the ones you actually have.</p>'
      + '<div class="chips">' + chipList(rep.keywords.missing, 'miss', 60) + '</div></div>';
    if (missCount > 0 && rep.keywords.projectedGain > 0) {
      var kwSub = null;
      for (var ks = 0; ks < rep.subs.length; ks++) if (rep.subs[ks].key === 'keywords') { kwSub = rep.subs[ks]; break; }
      var kwMax = kwSub ? kwSub.max : 30;
      html += '<div class="projection">Add the ' + missCount + ' missing term' + (missCount > 1 ? 's' : '')
        + ' you genuinely have and keyword match can rise from <b>' + (kwSub ? kwSub.value : '?') + '/' + kwMax + '</b> to <b>' + kwMax + '/' + kwMax + '</b>'
        + ' — lifting the overall score from <b>' + rep.total + '</b> to <b>' + rep.keywords.projectedTotal + '</b> (+' + rep.keywords.projectedGain + ').</div>';
    }
    if (rep.meaning && rep.meaning.units && rep.meaning.units.length) {
      var unitSrc = rep.meaning.source === 'embeddings' ? (rep.deep && rep.deep.rerank ? 'semantic similarity + cross-encoder' : 'semantic similarity') : 'word overlap';
      html += '<div class="block"><h4>Requirement coverage <span class="rule"></span>' + Math.round(rep.meaning.reqCov * 100) + '%</h4>'
        + '<p class="muted small" style="margin-bottom:8px">Each requirement sentence from the posting compared with your resume using ' + unitSrc + '.</p>'
        + '<div class="issues">';
      var shownUnits = rep.meaning.units.slice().sort(function (a, b) {
        var rank = { missing: 0, partial: 1, matched: 2 };
        return rank[a.status] - rank[b.status];
      }).slice(0, 8);
      for (var su = 0; su < shownUnits.length; su++) {
        var unit = shownUnits[su];
        var uCls = unit.status === 'matched' ? 'good' : unit.status === 'partial' ? 'med' : 'high';
        var uLabel = unit.status === 'matched' ? 'Covered' : unit.status === 'partial' ? 'Partial' : 'Missing';
        html += '<div class="issue ' + uCls + '"><span class="dot"></span><div><h5>' + uLabel
          + (unit.coverage != null ? ' · ' + Math.round(unit.coverage * 100) + '%' : '') + '</h5><p>' + esc(unit.text)
          + (unit.evidence ? '<br><span class="muted small">Closest resume line: ' + esc(unit.evidence) + '</span>' : '') + '</p></div></div>';
      }
      html += '</div></div>';
    }
    if (rep.meaning && rep.meaning.keyphrases && rep.meaning.keyphrases.length) {
      html += '<div class="block"><h4>Job-posting phrases <span class="rule"></span></h4>'
        + '<p class="muted small" style="margin-bottom:8px">Recurring phrases pulled from the posting itself. Work the ones you genuinely do into your bullets.</p>'
        + '<div class="chips">' + rep.meaning.keyphrases.map(function (p) { return '<span class="chip soft">' + esc(p) + '</span>'; }).join('') + '</div></div>';
    }
    html += '<div class="block"><h4>Matched <span class="rule"></span>' + rep.keywords.matched.length + '</h4>'
      + '<div class="chips">' + chipList(rep.keywords.matched, 'hit', 60) + '</div></div>';
    var coreGaps = rep.keywords.coreMissing || [];
    if (coreGaps.length) {
      html += '<div class="block"><h4>Priority gaps — core skills <span class="rule"></span></h4>'
        + '<div class="chips">' + chipList(coreGaps, 'soft', 40) + '</div></div>';
    }
    html += '</div>';

    // experience pane
    var exp = rep.experience;
    html += '<div class="tabpane" data-pane="experience" hidden><div class="block"><h4>Experience match vs job description <span class="rule"></span></h4>'
      + '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px">'
      + '<div class="issue ' + (exp.yearsOk ? 'good' : 'high') + '"><span class="dot"></span><div><h5>Years of experience</h5><p>'
      + 'JD asks: ' + (exp.requiredMin ? exp.requiredMin + (exp.requiredMax > exp.requiredMin ? '–' + exp.requiredMax : '+') + ' years' : 'not specified')
      + ' · Resume shows: ' + exp.foundYears + ' year(s).</p></div></div>'
      + '<div class="issue ' + (exp.levelOk ? 'good' : 'high') + '"><span class="dot"></span><div><h5>Seniority level</h5><p>'
      + 'JD: ' + esc(exp.jdLevel) + ' · Resume: ' + esc(exp.resumeLevel) + '.</p></div></div>'
      + '<div class="issue ' + (exp.domainMatch ? 'good' : 'high') + '"><span class="dot"></span><div><h5>Department / domain</h5><p>'
      + 'JD: ' + esc(exp.jdDomains.join(', ') || 'not specified') + ' · Resume: ' + esc(exp.resumeDomains.join(', ') || 'not detected') + '.</p></div></div>'
      + '<div class="issue ' + (exp.titleMatch ? 'good' : 'high') + '"><span class="dot"></span><div><h5>Job title alignment</h5><p>'
      + 'JD title: "' + esc(exp.title) + '" · Match: ' + (exp.titleMatch ? 'yes' : 'no') + '.</p></div></div>'
      + '</div>'
      + '<div class="block"><h4>Missing core keywords <span class="rule"></span>' + coreGaps.length + '</h4>'
      + '<p class="muted small" style="margin-bottom:8px">Required terms the posting asks for that are missing from your resume.</p>'
      + '<div class="chips">' + (coreGaps.length ? chipList(coreGaps, 'soft', 40) : '<span class="muted small">None — all core required terms found.</span>') + '</div></div>'
      + '</div></div>';

    // structure pane
    html += '<div class="tabpane" data-pane="structure" hidden><div class="checks">';
    html += rep.structure.map(function (c) {
      var mark = c.level === 'yes' ? '\u2713' : c.level === 'warn' ? '!' : '\u2715';
      var cls = c.level === 'yes' ? 'yes' : c.level === 'warn' ? 'warn' : 'no';
      return '<div class="check"><span class="mark ' + cls + '">' + mark + '</span><span>' + esc(c.label)
        + '<span class="why">' + esc(c.why) + '</span></span></div>';
    }).join('');
    html += '</div></div>';

    // format pane
    html += '<div class="tabpane" data-pane="format" hidden><div class="issues">';
    html += rep.format.map(function (f) {
      var cls = f.level === 'good' ? 'good' : f.level === 'high' ? 'high' : f.level === 'med' ? 'med' : 'low';
      return '<div class="issue ' + cls + '"><span class="dot"></span><div><h5>' + esc(f.title) + '</h5><p>' + esc(f.detail) + '</p></div></div>';
    }).join('');
    html += '</div></div>';

    // suggestions pane
    html += '<div class="tabpane" data-pane="suggestions" hidden><div class="issues">';
    html += rep.suggestions.map(function (f) {
      var cls = f.level === 'good' ? 'good' : f.level === 'high' ? 'high' : f.level === 'med' ? 'med' : 'low';
      return '<div class="issue ' + cls + '"><span class="dot"></span><div><h5>' + esc(f.title) + '</h5><p>' + esc(f.detail) + '</p></div></div>';
    }).join('');
    html += '</div></div>';

    // parse preview
    html += '<div class="tabpane" data-pane="parse" hidden>'
      + '<p class="muted small" style="margin-bottom:8px">This is exactly the text an ATS extracts from your file. If the order looks scrambled or content is missing here, the complaint is real — fix the file, not the wording.</p>'
      + '<div class="parse-preview">' + esc(rep.text) + '</div></div>';

    // outcome email for a single resume
    var candName = guessResumeName(rep.text);
    var candEmail = rep.stats.email || '';
    html += '<div class="block" style="margin-top:18px">'
      + '<h4>Email this candidate <span class="rule"></span></h4>'
      + '<p class="muted small" style="margin-bottom:8px">Uses the same saved templates and Brevo sender as bulk mode. The candidate email is read from the resume — you can correct it here.</p>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">'
      + '<label class="note" style="flex:1 1 220px">Candidate email<input class="inp" id="singleTo" type="email" value="' + esc(candEmail) + '" placeholder="candidate@example.com"></label>'
      + '<label class="note">Outcome<select class="inp" id="singleDecision" style="width:auto"><option value="select">Selected</option><option value="reject">Rejected</option></select></label>'
      + '<button class="ghost" id="btnSingleSend" type="button"' + (candEmail ? '' : '') + '>Send outcome email</button>'
      + '</div></div>';

    html += '<div class="report-actions">'
      + '<button class="ghost" id="btnCopy" type="button">Copy summary</button>'
      + '<button class="ghost" id="btnDownload" type="button">Download report (.txt)</button>'
      + '<button class="ghost" id="btnPrint" type="button">Print / save as PDF</button>'
      + '</div>';

    return html;
  }

  /* ------------------------------------------------------------------
     7. UI wiring
     ------------------------------------------------------------------ */

  // Shared with bulk.js
  global.ATS_ENGINE = {
    analyze: analyze,
    analyzeDeep: analyzeDeep,
    applyDocSimilarity: applyDocSimilarity,
    renderReport: renderReport,
    extractFile: extractFile,
    extractJdKeywords: extractJdKeywords,
    detectSections: detectSections,
    words: words,
    normalize: normalize,
    esc: esc
  };

  if (typeof document === 'undefined') {
    global.__ATS__ = {
      analyze: analyze,
      analyzeDeep: analyzeDeep,
      applyDocSimilarity: applyDocSimilarity,
      extractJdKeywords: extractJdKeywords,
      detectOrGroups: detectOrGroups,
      keywordSpans: keywordSpans,
      keyphraseCandidates: keyphraseCandidates,
      extractRequirementUnits: extractRequirementUnits,
      extractJdRequirements: extractJdRequirements,
      extractResumeUnits: extractResumeUnits,
      buildMeaning: buildMeaning,
      matchKeywords: matchKeywords,
      cosineSim: cosineSim,
      mmrSelect: mmrSelect,
      normalize: normalize,
      detectSections: detectSections,
      words: words,
      stem: stem,
      hasPhrase: hasPhrase,
      synonymsOf: synonymsOf,
      textSimilarity: textSimilarity,
      cleanExtractedText: cleanExtractedText,
      columnSplitX: columnSplitX,
      itemsToText: itemsToText,
      parseMonthYear: parseMonthYear,
      unionYears: unionYears,
      CERTIFICATIONS: CERTIFICATIONS,
      ALL_SKILLS: ALL_SKILLS,
      SKILL_REGISTRY: SKILL_REGISTRY
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = global.__ATS__;
    return;
  }

  var $ = function (sel) { return document.querySelector(sel); };
  var state = { file: null, extraction: null, report: null, fileName: '', aiBusy: false, aiSeq: 0, aiRequest: null };

  var elJd = $('#jd'), elResumeText = $('#resumeText'), elDrop = $('#drop'), elFileInput = $('#file');
  var elFileInfo = $('#fileInfo'), elFileName = $('#fileName'), elFileMeta = $('#fileMeta');
  var elAnalyze = $('#btnAnalyze'), elHint = $('#hint'), elResults = $('#results');
  var elDeep = $('#deepAnalysis');
  var elReport = $('#report'), elEmpty = $('#emptyState'), elJdCount = $('#jdCount');
  var elProgress = $('#progress'), elProgressBar = $('#progressBar');
  var elExternalAi = $('#externalAi'), elAiPanel = $('#aiPanel'), elAiConsent = $('#aiConsent');
  var elAiBtn = $('#btnAiReview'), elAiGateHint = $('#aiGateHint'), elAiStatus = $('#aiStatus');
  var elAiJdPreview = $('#aiJdPreview'), elAiResumePreview = $('#aiResumePreview'), elAiRedactionSummary = $('#aiRedactionSummary');
  var elAiReview = $('#aiReview'), elPrivacyPill = $('#privacyPill');
  var AI_REQUEST_TIMEOUT_MS = 65000;

  function wordCount(s) { return (String(s).match(/\S+/g) || []).length; }

  function refreshGate() {
    var jdOk = wordCount(elJd.value) >= 12;
    var resOk = !!state.extraction || wordCount(elResumeText.value) >= 40;
    elAnalyze.disabled = !(jdOk && resOk);
    if (!jdOk && !resOk) elHint.textContent = 'Add a job description (a dozen words at least) and a resume to start.';
    else if (!jdOk) elHint.textContent = 'Paste the job description — keywords come from it.';
    else if (!resOk) elHint.textContent = 'Add a resume file, or paste the resume text.';
    else elHint.textContent = 'Ready when you are.';
  }

  function currentInputs() {
    return {
      jdText: elJd.value,
      resumeText: state.extraction ? state.extraction.text : elResumeText.value
    };
  }

  function inputsReadyForAi(jdText, resumeText) {
    return wordCount(jdText) >= 12 && wordCount(resumeText) >= 40;
  }

  function pluralCount(n, singular, plural) {
    return n + ' ' + (n === 1 ? singular : (plural || singular + 's'));
  }

  function formatRedactionCounts(counts) {
    counts = counts || {};
    var labels = [['email', 'email', 'emails'], ['phone', 'phone number', 'phone numbers'], ['url', 'URL', 'URLs'], ['handle', 'handle', 'handles'], ['name', 'name', 'names']];
    var parts = [];
    for (var i = 0; i < labels.length; i++) {
      var n = counts[labels[i][0]] || 0;
      if (n > 0) parts.push(pluralCount(n, labels[i][1], labels[i][2]));
    }
    if (!parts.length) return 'No contact details, links, handles, or top resume name were detected automatically — review both previews before sending.';
    return 'Automatically replaced: ' + parts.join(' · ') + '.';
  }

  function setAiStatus(text, tone) {
    if (!elAiStatus) return;
    if (!text) {
      elAiStatus.hidden = true;
      elAiStatus.textContent = '';
      elAiStatus.className = 'note ai-status';
      return;
    }
    elAiStatus.hidden = false;
    elAiStatus.textContent = text;
    elAiStatus.className = 'note ai-status ' + (tone || '');
  }

  function updatePrivacyPill() {
    if (!elPrivacyPill) return;
    var active = !!(elExternalAi && elExternalAi.checked);
    elPrivacyPill.textContent = active ? 'External AI opt-in · redacted preview' : 'Local by default · no upload';
    elPrivacyPill.classList.toggle('warn', active);
    elPrivacyPill.classList.toggle('ok', !active);
  }

  function clearAiReview() {
    if (!elAiReview) return;
    elAiReview.hidden = true;
    elAiReview.innerHTML = '';
    if (elReport.hidden) elEmpty.hidden = false;
  }

  function cancelAiRequest() {
    if (state.aiRequest) {
      try { state.aiRequest.controller.abort(); } catch (e) {}
      state.aiRequest = null;
    }
    state.aiBusy = false;
  }

  function buildRedactedInputs() {
    var privacy = global.ATS_PRIVACY;
    var src = currentInputs();
    if (!privacy || !inputsReadyForAi(src.jdText, src.resumeText)) return null;
    return privacy.redactBundle(src.jdText, src.resumeText);
  }

  function updateAiPreview() {
    if (!elAiPanel || elAiPanel.hidden) return buildRedactedInputs();
    var bundle = buildRedactedInputs();
    if (!bundle) {
      elAiJdPreview.value = '';
      elAiResumePreview.value = '';
      elAiRedactionSummary.textContent = 'Add a job description and resume to build the redacted preview.';
      return null;
    }
    elAiJdPreview.value = bundle.jobDescription;
    elAiResumePreview.value = bundle.resumeText;
    elAiRedactionSummary.textContent = formatRedactionCounts(bundle.counts);
    return bundle;
  }

  function refreshExternalGate() {
    if (!elExternalAi || !elAiPanel) return;
    var active = elExternalAi.checked;
    elAiPanel.hidden = !active;
    if (!active) {
      if (elAiBtn) elAiBtn.disabled = true;
      updatePrivacyPill();
      return;
    }
    updateAiPreview();
    var src = currentInputs();
    var readyInputs = inputsReadyForAi(src.jdText, src.resumeText);
    var canSend = false;
    var hint = '';
    if (location.protocol === 'file:') {
      hint = 'AI screening works from a hosted URL or http://127.0.0.1:8787 — not from a file:// page.';
    } else if (!global.ATS_PRIVACY) {
      hint = 'Privacy redaction script failed to load, so external AI screening is disabled.';
    } else if (!readyInputs) {
      hint = 'Add a job description and resume to build the redacted preview.';
    } else if (!elAiConsent.checked) {
      hint = 'Review the preview above, then tick the consent box to enable the button.';
    } else if (state.aiBusy) {
      hint = 'Sending only the redacted preview to the configured external AI endpoint…';
    } else {
      hint = 'Ready. Only the redacted preview above will be sent.';
      canSend = true;
    }
    if (elAiGateHint) elAiGateHint.textContent = hint;
    if (elAiBtn) {
      elAiBtn.disabled = !(canSend && !state.aiBusy);
      elAiBtn.textContent = state.aiBusy ? 'Getting AI score & decision…' : 'Get AI score & decision';
    }
    updatePrivacyPill();
  }

  function resetAiForInputChange() {
    cancelAiRequest();
    if (elAiConsent) elAiConsent.checked = false;
    setAiStatus('', '');
    clearAiReview();
    refreshExternalGate();
  }

  function aiBulletList(items, emptyText) {
    if (!items || !items.length) return '<p class="muted small">' + esc(emptyText) + '</p>';
    return '<ul class="ai-bullets">' + items.map(function (item) { return '<li>' + esc(item) + '</li>'; }).join('') + '</ul>';
  }

  function renderAiReview(data) {
    var r = (data && data.review) || {};
    var matched = Array.isArray(r.matched_requirements) ? r.matched_requirements : [];
    var missing = Array.isArray(r.missing_requirements) ? r.missing_requirements : [];
    var strengths = Array.isArray(r.strengths) ? r.strengths : [];
    var concerns = Array.isArray(r.concerns) ? r.concerns : [];
    var edits = Array.isArray(r.suggested_edits) ? r.suggested_edits : [];
    var score = (typeof r.score === 'number' && isFinite(r.score)) ? Math.max(0, Math.min(100, Math.round(r.score))) : null;
    var decision = r.decision === 'select' ? 'select' : r.decision === 'reject' ? 'reject' : '';
    var hasDecision = score !== null || decision;
    var meta = [];
    if (data && data.model) meta.push('Model: ' + data.model);
    if (data && data.routedVia) meta.push('Routed via: ' + data.routedVia);
    var html = '<div class="ai-review" data-ai-review="1" data-ai-decision="' + esc(decision) + '">'
      + '<div class="ai-review-head"><div><span class="ai-badge">AI screening result</span><h3>' + (hasDecision ? 'AI match score &amp; decision' : 'AI screening') + '</h3></div>'
      + '<span class="muted tiny">' + esc(meta.join(' · ') || 'AI-generated result') + '</span></div>';
    if (hasDecision) {
      html += '<div class="ai-decision ' + (decision || 'neutral') + '">';
      if (score !== null) {
        html += '<div class="ai-score-box"><span class="ai-score-label">AI score</span>'
          + '<span class="ai-score-num">' + score + '</span><span class="ai-score-den">/ 100</span></div>';
      }
      if (decision) {
        html += '<div class="ai-verdict-box"><span class="ai-verdict-badge">' + (decision === 'select' ? 'SELECT' : 'REJECT') + '</span>'
          + '<span class="ai-verdict-text">' + (decision === 'select'
            ? 'AI recommends selecting this candidate for the role.'
            : 'AI recommends rejecting this candidate for the role.') + '</span></div>';
      }
      html += '</div>';
    }
    if (r.summary) html += '<p class="ai-review-summary">' + esc(r.summary) + '</p>';

    html += '<div class="ai-review-grid"><div class="ai-col"><h4>Matched requirements <span class="rule"></span>' + matched.length + '</h4>';
    if (matched.length) {
      html += matched.map(function (m) {
        return '<div class="ai-item match"><h5>' + esc(m.requirement || 'Matched requirement') + '</h5>'
          + (m.evidence ? '<p>' + esc(m.evidence) + '</p>' : '') + '</div>';
      }).join('');
    } else {
      html += '<p class="muted small">No matched requirements returned.</p>';
    }
    html += '</div><div class="ai-col"><h4>Missing requirements <span class="rule"></span>' + missing.length + '</h4>';
    if (missing.length) {
      html += missing.map(function (m) {
        return '<div class="ai-item gap"><h5>' + esc(m.requirement || 'Missing requirement') + '</h5>'
          + (m.why ? '<p>' + esc(m.why) + '</p>' : '') + '</div>';
      }).join('');
    } else {
      html += '<p class="muted small">No missing requirements returned.</p>';
    }
    html += '</div></div>';

    html += '<div class="ai-review-grid" style="margin-top:12px"><div class="ai-col"><h4>Strengths <span class="rule"></span></h4>'
      + aiBulletList(strengths, 'No strengths returned.') + '</div>'
      + '<div class="ai-col"><h4>Concerns <span class="rule"></span></h4>'
      + aiBulletList(concerns, 'No concerns returned.') + '</div></div>';

    html += '<div class="ai-col" style="margin-top:12px"><h4>Suggested edits <span class="rule"></span>' + edits.length + '</h4>';
    if (edits.length) {
      html += '<div class="issues">' + edits.map(function (e) {
        return '<div class="issue low"><span class="dot"></span><div><h5>' + esc(e.issue || 'Suggested edit') + '</h5>'
          + (e.suggestion ? '<p>' + esc(e.suggestion) + '</p>' : '') + '</div></div>';
      }).join('') + '</div>';
    } else {
      html += '<p class="muted small">No suggested edits returned.</p>';
    }
    html += '</div>';
    html += '<p class="ai-review-foot">AI-generated scoring and recommendations can be wrong — verify every claim and quoted evidence before making a hiring decision. Only the redacted preview was sent. The local ATS analysis below is shown for reference.</p></div>';
    return html;
  }

  function requestExternalAiReview() {
    if (state.aiBusy) return;
    if (!elExternalAi || !elExternalAi.checked || !elAiConsent.checked) return;
    if (location.protocol === 'file:' || !global.ATS_PRIVACY) { refreshExternalGate(); return; }
    var bundle = updateAiPreview();
    if (!bundle) { refreshExternalGate(); return; }
    clearAiReview();
    setAiStatus('Sending the redacted preview to the configured external AI endpoint…', 'pending');
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var id = ++state.aiSeq;
    state.aiRequest = { id: id, controller: controller };
    state.aiBusy = true;
    refreshExternalGate();
    var timeoutId = setTimeout(function () { if (controller) controller.abort(); }, AI_REQUEST_TIMEOUT_MS);
    function isCurrent() { return !!(state.aiRequest && state.aiRequest.id === id); }

    fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobDescription: bundle.jobDescription,
        resumeText: bundle.resumeText,
        consent: true
      }),
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (body) {
        if (!res.ok) {
          var err = new Error((body && body.error) || ('AI screening failed (HTTP ' + res.status + ').'));
          err.code = body && body.code;
          throw err;
        }
        if (!body || !body.review) throw new Error('AI screening returned an unexpected response.');
        return body;
      });
    }).then(function (data) {
      if (!isCurrent()) return;
      elAiReview.innerHTML = renderAiReview(data);
      elAiReview.hidden = false;
      elEmpty.hidden = true;
      var review = (data && data.review) || {};
      var decision = review.decision === 'select' ? 'select' : review.decision === 'reject' ? 'reject' : '';
      var score = (typeof review.score === 'number' && isFinite(review.score)) ? Math.round(review.score) : null;
      var decisionSelect = elReport ? elReport.querySelector('#singleDecision') : null;
      if (decisionSelect && decision) decisionSelect.value = decision;
      var bits = [];
      if (score !== null) bits.push('AI score ' + score + '/100');
      if (decision) bits.push('decision: ' + (decision === 'select' ? 'Select' : 'Reject'));
      setAiStatus(bits.length ? 'AI screening result received — ' + bits.join(' · ') + '.' : 'AI screening result received.', 'ok');
    }).catch(function (err) {
      if (!isCurrent()) return;
      if (err && err.name === 'AbortError') {
        setAiStatus('AI screening timed out or was cancelled. Check the configured external AI endpoint and try again.', 'error');
      } else {
        setAiStatus((err && err.message) || 'AI screening failed.', 'error');
      }
    }).then(function () {
      clearTimeout(timeoutId);
      if (isCurrent()) {
        state.aiBusy = false;
        state.aiRequest = null;
        refreshExternalGate();
      }
    });
  }

  function setBusy(busy, p) {
    if (!elProgress) return;
    elProgress.hidden = !busy;
    if (busy) elProgressBar.style.width = Math.round((p || 0) * 100) + '%';
    else elProgressBar.style.width = '0%';
  }

  function handleFile(file) {
    state.file = file;
    state.extraction = null;
    state.fileName = file.name;
    elFileName.textContent = file.name;
    elFileMeta.textContent = (file.size / 1024).toFixed(0) + ' KB · reading…';
    elFileInfo.hidden = false;
    setBusy(true, 0.05);
    elHint.textContent = 'Reading ' + file.name + '…';
    resetAiForInputChange();

    extractFile(file, function (p) { setBusy(true, p); })
      .then(function (res) {
        state.extraction = res;
        var meta = res.meta;
        var bits = [meta.kind.toUpperCase()];
        if (meta.pages) bits.push(meta.pages + (meta.pages > 1 ? ' pages' : ' page'));
        bits.push(wordCount(res.text) + ' words extracted');
        if (meta.scanned) bits.push('looks scanned');
        elFileMeta.textContent = bits.join(' · ');
        if (meta.scanned || wordCount(res.text) < 30) {
          elFileMeta.textContent += ' — almost no text could be read.';
        }
        refreshGate();
        resetAiForInputChange();
      })
      .catch(function (err) {
        state.extraction = null;
        elFileMeta.textContent = 'Could not read this file.';
        elHint.textContent = err.message || String(err);
        refreshGate();
        resetAiForInputChange();
      })
      .then(function () { setBusy(false); });
  }

  elDrop.addEventListener('click', function () { elFileInput.click(); });
  elDrop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); elFileInput.click(); } });
  elFileInput.addEventListener('change', function () { if (elFileInput.files && elFileInput.files[0]) handleFile(elFileInput.files[0]); });

  ['dragenter', 'dragover'].forEach(function (ev) {
    elDrop.addEventListener(ev, function (e) { e.preventDefault(); elDrop.classList.add('dragover'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    elDrop.addEventListener(ev, function (e) { e.preventDefault(); elDrop.classList.remove('dragover'); });
  });
  elDrop.addEventListener('drop', function (e) {
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleFile(f);
  });
  document.addEventListener('dragover', function (e) { e.preventDefault(); });
  document.addEventListener('drop', function (e) { e.preventDefault(); });

  // Paste anywhere on the page = load the file
  window.addEventListener('paste', function (e) {
    var t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) return;
    var items = e.clipboardData && e.clipboardData.files;
    if (items && items[0]) { e.preventDefault(); handleFile(items[0]); }
  });

  $('#btnClearFile').addEventListener('click', function () {
    state.file = null; state.extraction = null; state.fileName = '';
    elFileInfo.hidden = true; elFileInput.value = '';
    refreshGate();
    resetAiForInputChange();
  });

  elJd.addEventListener('input', function () {
    elJdCount.textContent = wordCount(elJd.value) + ' words';
    refreshGate();
    resetAiForInputChange();
  });
  elResumeText.addEventListener('input', function () {
    state.extraction = null;
    refreshGate();
    resetAiForInputChange();
  });

  if (elExternalAi) {
    elExternalAi.addEventListener('change', function () {
      elAiConsent.checked = false;
      cancelAiRequest();
      setAiStatus('', '');
      clearAiReview();
      if (!elExternalAi.checked) {
        elAiJdPreview.value = '';
        elAiResumePreview.value = '';
        elAiRedactionSummary.textContent = '—';
      }
      refreshExternalGate();
    });
    elAiConsent.addEventListener('change', refreshExternalGate);
    elAiBtn.addEventListener('click', requestExternalAiReview);
  }

  elAnalyze.addEventListener('click', function () {
    var jdText = elJd.value;
    var resumeText = state.extraction ? state.extraction.text : elResumeText.value;
    var meta = state.extraction ? state.extraction.meta : { kind: 'text' };
    if (!wordCount(resumeText)) { elHint.textContent = 'The resume has no readable text.'; return; }

    var rep = analyze(jdText, resumeText, meta);
    rep.fileName = state.fileName;
    state.report = rep;

    function paint(r) {
      elEmpty.hidden = true;
      elReport.hidden = false;
      elReport.innerHTML = renderReport(r);
      wireReport(r);
      requestAnimationFrame(function () {
        var ring = elReport.querySelector('.ring-fill');
        if (ring) ring.style.strokeDashoffset = ring.getAttribute('data-target');
      });
    }

    paint(rep);

    if (elDeep && elDeep.checked) {
      elHint.textContent = 'Running deep semantic analysis locally — first run loads the MiniLM and cross-encoder models.';
      analyzeDeep(jdText, resumeText, meta, { baseRep: rep }).then(function (deepRep) {
        deepRep.fileName = state.fileName;
        state.report = deepRep;
        paint(deepRep);
        elHint.textContent = deepRep.deep && deepRep.deep.available
          ? 'Deep semantic analysis complete (' + deepRep.deep.model + ').'
          : ((deepRep.deep && deepRep.deep.reason) || 'Semantic model unavailable — showing the offline score.');
      }).catch(function (err) {
        elHint.textContent = (err && err.message) ? err.message : 'Deep analysis failed — showing the offline score.';
        state.report = rep;
        paint(rep);
      });
    }

    if (window.innerWidth < 980) elResults.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  function switchTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.classList.toggle('active', t.getAttribute('data-tab') === name);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.tabpane'), function (p) {
      p.hidden = p.getAttribute('data-pane') !== name;
    });
  }

  function wireReport(rep) {
    Array.prototype.forEach.call(elReport.querySelectorAll('.tab'), function (t) {
      t.addEventListener('click', function () { switchTab(t.getAttribute('data-tab')); });
    });

    var btnCopy = elReport.querySelector('#btnCopy');
    if (btnCopy) btnCopy.addEventListener('click', function () { copyText(reportText(rep)); btnCopy.textContent = 'Copied'; });

    var btnDl = elReport.querySelector('#btnDownload');
    if (btnDl) btnDl.addEventListener('click', function () { downloadText('ats-report.txt', reportText(rep)); });

    var btnPrint = elReport.querySelector('#btnPrint');
    if (btnPrint) btnPrint.addEventListener('click', function () { window.print(); });

    var btnSingle = elReport.querySelector('#btnSingleSend');
    if (btnSingle) btnSingle.addEventListener('click', function () {
      var B = global.ATS_BULK;
      if (!B || !B.sendSingle) { elHint.textContent = 'bulk.js is missing — cannot send email.'; return; }
      var to = elReport.querySelector('#singleTo').value.trim();
      var decision = elReport.querySelector('#singleDecision').value;
      var name = guessResumeName(rep.text);
      btnSingle.disabled = true;
      var old = btnSingle.textContent;
      btnSingle.textContent = 'Sending…';
      B.sendSingle(decision, to, name, elJd.value).catch(function (err) {
        elHint.textContent = (err && err.message) ? err.message : 'Could not send email.';
      }).then(function () {
        btnSingle.disabled = false;
        btnSingle.textContent = old;
      });
    });
  }

  function reportText(rep) {
    var L = [];
    L.push('ATS RESUME CHECK');
    L.push(new Date().toLocaleString());
    if (rep.fileName) L.push('File: ' + rep.fileName);
    L.push('');
    L.push('SCORE: ' + rep.total + '/100  (grade ' + rep.grade + ')');
    L.push(rep.verdict);
    if (rep.shortlist) {
      L.push('RECOMMENDATION: ' + rep.shortlist.label + ' — ' + rep.shortlist.summary);
      L.push('  Must-have evidence: ' + rep.shortlist.mustHave.matched + '/' + rep.shortlist.mustHave.total
        + ' · Nice-to-have: ' + rep.shortlist.niceToHave.matched + '/' + rep.shortlist.niceToHave.total);
      rep.shortlist.reasons.slice(0, 5).forEach(function (r) { L.push('  - ' + r.text); });
    }
    L.push('');
    rep.subs.forEach(function (s) { L.push('  ' + s.label + ': ' + s.value + '/' + s.max); });
    L.push('');
    L.push('STATS: ' + rep.stats.words + ' words · ' + (rep.stats.pages || '?') + ' pages · ' + Math.round(rep.keywords.coverage * 100) + '% keyword coverage');
    L.push('');
    L.push('MISSING KEYWORDS (' + rep.keywords.missing.length + '):');
    L.push('  ' + rep.keywords.missing.map(function (k) { return k.term; }).join(', '));
    L.push('');
    L.push('MATCHED (' + rep.keywords.matched.length + '):');
    L.push('  ' + rep.keywords.matched.map(function (k) { return k.term; }).join(', '));
    L.push('');
    L.push('SECTIONS & CONTENT:');
    rep.structure.forEach(function (c) {
      L.push('  [' + (c.ok ? 'x' : (c.level === 'warn' ? '~' : ' ')) + '] ' + c.label + ' — ' + c.why);
    });
    L.push('');
    L.push('FORMAT / PARSER WARNINGS:');
    rep.format.forEach(function (f) { L.push('  - ' + f.title + ': ' + f.detail); });
    L.push('');
    L.push('FIX LIST:');
    rep.suggestions.forEach(function (f, i) { L.push('  ' + (i + 1) + '. ' + f.title + ' — ' + f.detail); });
    L.push('');
    L.push('Generated by ATS Resume Checker.');
    return L.join('\n');
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () { legacyCopy(text); });
    } else legacyCopy(text);
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }

  function downloadText(name, text) {
    var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  // (Load-sample button removed per user request.)

  $('#btnReset').addEventListener('click', function () {
    // One Reset button in the top-right: it clears whichever page is showing.
    if (!$('#view-bulk').hidden && global.ATS_BULK && global.ATS_BULK.reset) { global.ATS_BULK.reset(); return; }
    if (elExternalAi) elExternalAi.checked = false;
    if (elAiConsent) elAiConsent.checked = false;
    cancelAiRequest();
    setAiStatus('', '');
    clearAiReview();
    if (elAiJdPreview) {
      elAiJdPreview.value = '';
      elAiResumePreview.value = '';
      elAiRedactionSummary.textContent = '—';
    }
    elJd.value = ''; elResumeText.value = '';
    elJdCount.textContent = '0 words';
    $('#btnClearFile').click();
    state.report = null;
    elReport.hidden = true; elEmpty.hidden = false;
    elFileInfo.hidden = true;
    refreshGate();
    refreshExternalGate();
  });

  // ---- top-level view switch (single / bulk) ----
  function showView(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.vtab'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === name);
    });
    $('#view-single').hidden = name !== 'single';
    $('#view-bulk').hidden = name !== 'bulk';
    if (name === 'bulk' && global.ATS_BULK && global.ATS_BULK.onShow) global.ATS_BULK.onShow();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  Array.prototype.forEach.call(document.querySelectorAll('.vtab'), function (b) {
    b.addEventListener('click', function () { showView(b.getAttribute('data-view')); });
  });
  global.ATS_SHOW_VIEW = showView;

  /* ---------- best-effort: stop the LOCAL mail server when the page closes ----------
     On a hosted URL (Vercel) there is no local server to stop, so do nothing. */
  window.addEventListener('beforeunload', function () {
    if (window.location.protocol !== 'file:') return;
    try {
      navigator.sendBeacon('http://127.0.0.1:8787/api/stop');
    } catch (e) {
      try { fetch('http://127.0.0.1:8787/api/stop', { method: 'POST', keepalive: true }); } catch (e2) { /* ignore */ }
    }
  });

  refreshGate();
  refreshExternalGate();

})(typeof window !== 'undefined' ? window : globalThis);

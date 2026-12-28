(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ATS_PRIVACY = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
  var URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
  var DOMAIN_RE = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|edu|gov|io|dev|ai|app|me|co|in|us|uk|ca|au|de|fr|sg|ae|nl|info|biz|site|xyz|tech|online|portfolio|link|page)\b(?:\/[^\s<>"'`]*)?/gi;
  var HANDLE_RE = /(^|[^A-Za-z0-9_.])@[A-Za-z0-9_][A-Za-z0-9_.-]{1,30}\b/g;
  var PHONE_RE = /(?<![A-Za-z0-9@])(?:\+?\d{1,3}[ \t().-]*)?(?:\(\d{1,4}\)[ \t.-]*)?\d{2,5}(?:[ \t().-]+\d{2,5}){1,4}(?![A-Za-z0-9])/g;
  var NAME_STOP_RE = /\b(?:resume|curriculum\s+vitae|vitae|summary|profile|objective|contact|references|experience|education|skills|projects|certifications|awards)\b/i;
  var TITLE_RE = /\b(?:engineer|developer|manager|analyst|consultant|specialist|designer|architect|scientist|accountant|officer|director|lead|head|administrator|coordinator|associate|assistant|executive|technician|supervisor|representative|intern|recruiter|writer|editor|marketer|strategist|advisor|owner|founder|president|vice\s+president|vp|cto|ceo|cfo|coo)\b/i;
  var COMPANY_RE = /\b(?:inc|llc|ltd|corp|corporation|company|technologies|solutions|systems|labs|consulting|group|services)\b/i;

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function trimUrlPunctuation(value) {
    var match = /[.,;:!?)\]}]+$/.exec(value);
    if (!match) return { url: value, tail: '' };
    return { url: value.slice(0, -match[0].length), tail: match[0] };
  }

  function looksLikePhone(candidate) {
    var digits = String(candidate || '').replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) return false;
    var trimmed = String(candidate || '').trim();
    if (/^(?:19|20)\d{2}(?:\s*[-–—]\s*(?:19|20)\d{2})+$/.test(trimmed)) return false;
    var yearRuns = trimmed.match(/(?:19|20)\d{2}/g) || [];
    if (yearRuns.length >= 2 && trimmed.indexOf('+') === -1 && trimmed.indexOf('(') === -1) return false;
    return true;
  }

  function cleanNameSegment(segment) {
    return String(segment || '')
      .replace(/^[\s\-–—•·|,]+|[\s\-–—•·|,]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isLikelyName(segment) {
    if (!segment || segment.length < 3 || segment.length > 50) return false;
    if (/[0-9@\/\\:<>{}()[\]|]/.test(segment)) return false;
    if (NAME_STOP_RE.test(segment) || TITLE_RE.test(segment) || COMPANY_RE.test(segment)) return false;
    var words = segment.split(/\s+/);
    if (words.length < 2 || words.length > 5) return false;
    for (var i = 0; i < words.length; i++) {
      if (!/^[A-Za-z][A-Za-z.'’\-]*$/.test(words[i])) return false;
    }
    var capitalized = words.filter(function (w) { return /^[A-Z]/.test(w); }).length;
    return capitalized >= 2;
  }

  function detectResumeName(text) {
    var lines = String(text || '').split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean).slice(0, 10);
    for (var i = 0; i < lines.length; i++) {
      var parts = lines[i].split(/\s*[|•·,\t]\s*|\s{2,}|\s+[-–—]\s+/);
      for (var j = 0; j < parts.length && j < 3; j++) {
        var segment = cleanNameSegment(parts[j]);
        if (isLikelyName(segment)) return segment;
      }
    }
    return '';
  }

  function redactName(text, name) {
    var tokens = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length < 2) return { text: String(text || ''), count: 0 };
    var re = new RegExp('(?<![A-Za-z])' + tokens.map(escapeRegExp).join('\\s+') + '(?![A-Za-z])', 'gi');
    var count = 0;
    var out = String(text || '').replace(re, function () { count++; return '[NAME]'; });
    return { text: out, count: count };
  }

  function redactContacts(text) {
    var counts = { email: 0, phone: 0, url: 0, handle: 0 };
    var out = String(text || '');

    out = out.replace(EMAIL_RE, function () { counts.email++; return '[EMAIL]'; });

    out = out.replace(URL_RE, function (match) {
      var parts = trimUrlPunctuation(match);
      if (!parts.url) return match;
      counts.url++;
      return '[URL]' + parts.tail;
    });

    out = out.replace(DOMAIN_RE, function (match) {
      var parts = trimUrlPunctuation(match);
      if (!parts.url) return match;
      if (/^(?:asp|vb|ado|f)\.net(?:\/|$)/i.test(parts.url)) return match;
      counts.url++;
      return '[URL]' + parts.tail;
    });

    out = out.replace(HANDLE_RE, function (match, prefix) {
      counts.handle++;
      return prefix + '[HANDLE]';
    });

    out = out.replace(PHONE_RE, function (match) {
      if (!looksLikePhone(match)) return match;
      counts.phone++;
      return '[PHONE]';
    });

    return { text: out, counts: counts };
  }

  function redactJobDescription(text) {
    var result = redactContacts(text);
    result.counts.name = 0;
    return result;
  }

  function redactResume(text, opts) {
    opts = opts || {};
    var name = opts.name ? String(opts.name) : detectResumeName(text);
    var result = redactContacts(text);
    var named = redactName(result.text, name);
    result.text = named.text;
    result.counts.name = named.count;
    return result;
  }

  function redactBundle(jobDescription, resumeText, opts) {
    var jd = redactJobDescription(jobDescription);
    var resume = redactResume(resumeText, opts);
    return {
      jobDescription: jd.text,
      resumeText: resume.text,
      jobDescriptionCounts: jd.counts,
      resumeCounts: resume.counts,
      counts: {
        email: jd.counts.email + resume.counts.email,
        phone: jd.counts.phone + resume.counts.phone,
        url: jd.counts.url + resume.counts.url,
        handle: jd.counts.handle + resume.counts.handle,
        name: jd.counts.name + resume.counts.name
      }
    };
  }

  return {
    redactJobDescription: redactJobDescription,
    redactResume: redactResume,
    redactBundle: redactBundle,
    redactName: redactName,
    detectResumeName: detectResumeName,
    looksLikePhone: looksLikePhone
  };
});

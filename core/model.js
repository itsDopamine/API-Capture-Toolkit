(function (root) {
  'use strict';

  const api = root.APICap || (root.APICap = {});
  const MAX_BODY_CHARS = 200 * 1024;

  function uid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'r' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function truncateText(text, max) {
    if (text == null) return '';
    const limit = max || MAX_BODY_CHARS;
    const s = String(text);
    return s.length > limit ? s.slice(0, limit) + '\n…（已截断）' : s;
  }

  function normalizeResourceType(type, mime) {
    const t = String(type || '').toLowerCase();
    if (t === 'xhr' || t === 'fetch') return t;
    if (['script', 'stylesheet', 'image', 'font', 'media', 'document'].includes(t)) return t;
    const m = String(mime || '').toLowerCase();
    if (m.includes('json') || m.includes('xml')) return 'xhr';
    if (m.includes('javascript')) return 'script';
    if (m.includes('css')) return 'stylesheet';
    if (m.includes('html')) return 'document';
    if (m.includes('image')) return 'image';
    if (m.includes('font')) return 'font';
    if (m.includes('audio') || m.includes('video')) return 'media';
    return 'other';
  }

  function normalizeHeaders(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const h of list) {
      if (!h || h.name == null) continue;
      out.push({ name: String(h.name), value: h.value == null ? '' : String(h.value) });
    }
    return out;
  }

  function bodyFromPostData(postData) {
    if (!postData) return { kind: 'none' };
    if (Array.isArray(postData.params) && postData.params.length) {
      return {
        kind: 'form',
        entries: postData.params.map((p) => ({
          key: String(p.name == null ? p.key : p.name),
          value: String(p.value == null ? '' : p.value),
        })),
      };
    }
    if (postData.text != null && postData.text !== '') {
      return { kind: 'raw', text: String(postData.text) };
    }
    return { kind: 'none' };
  }

  // HAR 条目（chrome.devtools.network.onRequestFinished）-> 统一记录
  function normalizeHAR(entry, options) {
    const o = options || {};
    const req = entry.request || {};
    const res = entry.response || {};
    const mime = (res.content && res.content.mimeType) || '';
    const startedAt = Date.parse(entry.startedDateTime) || Date.now();
    const status = res.status != null ? res.status : null;
    const content = o.bodyContent != null
      ? o.bodyContent
      : (res.content && res.content.text) || '';
    return {
      id: uid(),
      source: 'extension',
      method: String(req.method || 'GET').toUpperCase(),
      url: String(req.url || ''),
      resourceType: normalizeResourceType(entry._resourceType, mime),
      requestHeaders: normalizeHeaders(req.headers),
      requestBody: bodyFromPostData(req.postData),
      status,
      statusText: res.statusText || '',
      responseHeaders: normalizeHeaders(res.headers),
      responseBody: truncateText(content),
      startedAt,
      duration: typeof entry.time === 'number' ? entry.time : null,
      error: entry.error || null,
      metaOnly: false,
      duplicateCount: 1,
      lastSeenAt: startedAt,
      lastStatus: status,
      encoding: o.encoding || null,
    };
  }

  // 油猴/ScriptCat 抓取结果 -> 统一记录
  function normalizeUserscript(raw, options) {
    const o = options || {};
    const startedAt = raw.startedAt || Date.now();
    return {
      id: raw.id || uid(),
      source: 'userscript',
      method: String(raw.method || 'GET').toUpperCase(),
      url: String(raw.url || ''),
      resourceType: normalizeResourceType(raw.resourceType, raw.mime),
      requestHeaders: normalizeHeaders(raw.requestHeaders),
      requestBody: raw.requestBody || { kind: 'none' },
      status: raw.status != null ? raw.status : null,
      statusText: raw.statusText || '',
      responseHeaders: normalizeHeaders(raw.responseHeaders),
      responseBody: truncateText(raw.responseBody),
      startedAt,
      duration: raw.duration != null ? raw.duration : null,
      error: raw.error || null,
      metaOnly: !!raw.metaOnly,
      duplicateCount: 1,
      lastSeenAt: startedAt,
      lastStatus: raw.status != null ? raw.status : null,
      encoding: o.encoding || null,
    };
  }

  const MULTI_SUFFIXES = new Set([
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
    'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
    'co.jp', 'ne.jp', 'or.jp', 'co.kr', 'com.au', 'net.au',
    'org.au', 'co.nz', 'com.br', 'com.tw', 'org.tw', 'com.hk', 'com.sg',
  ]);

  function mainDomain(host) {
    const h = String(host || '').toLowerCase();
    if (!h) return '';
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return h;
    const parts = h.split('.').filter(Boolean);
    if (parts.length <= 2) return h;
    const last2 = parts.slice(-2).join('.');
    return parts.slice(-(MULTI_SUFFIXES.has(last2) ? 3 : 2)).join('.');
  }

  function extractDomains(records, opts) {
    const byMain = !!(opts && opts.main);
    const domains = new Set();
    for (const r of records || []) {
      try {
        const host = new URL(r.url).hostname;
        const value = byMain ? mainDomain(host) : host;
        if (value) domains.add(value);
      } catch (e) { /* 非法 URL 忽略 */ }
    }
    return [...domains].sort();
  }

  function filterRecords(records, opts) {
    const o = opts || {};
    const domains = o.domains instanceof Set
      ? o.domains
      : new Set(o.domains || []);
    const kw = String(o.urlContains || '').toLowerCase().trim();
    const includeStatic = !!o.includeStatic;
    return (records || []).filter((r) => {
      if (!includeStatic && r.resourceType !== 'xhr' && r.resourceType !== 'fetch') return false;
      if (domains.size) {
        let host = '';
        try { host = new URL(r.url).hostname; } catch (e) { /* 非法 URL */ }
        const key = o.domainMode === 'main' ? mainDomain(host) : host;
        if (!domains.has(key)) return false;
      }
      if (kw && String(r.url).toLowerCase().indexOf(kw) === -1) return false;
      return true;
    });
  }

  function summarize(records) {
    let total = 0;
    for (const r of records || []) total += r.duplicateCount || 1;
    return { unique: (records || []).length, merged: total - (records || []).length, total };
  }

  api.model = {
    uid, truncateText, normalizeResourceType, normalizeHeaders, bodyFromPostData,
    normalizeHAR, normalizeUserscript, mainDomain, extractDomains, filterRecords, summarize,
    MAX_BODY_CHARS,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);

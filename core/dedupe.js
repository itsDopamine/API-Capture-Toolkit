(function (root) {
  'use strict';

  const api = root.APICap || (root.APICap = {});
  const converters = api.converters;

  const DEFAULT_IGNORE_PARAMS = new Set([
    '_', '_t', '_ts', 'timestamp', 'nonce', 'cachebust', 'cache_bust',
  ]);
  const VOLATILE_HEADERS = new Set([
    'x-request-id', 'request-id', 'x-correlation-id',
    'traceparent', 'tracestate', 'x-trace-id', 'x-b3-traceid', 'x-b3-spanid',
    'x-csrf-token', 'x-xsrf-token', 'x-nonce', 'x-timestamp',
  ]);

  function ignoreSet(value) {
    const out = new Set(DEFAULT_IGNORE_PARAMS);
    const items = Array.isArray(value)
      ? value
      : typeof value === 'string' ? value.split(/[,\s]+/) : [];
    for (const item of items) {
      const key = String(item || '').trim().toLowerCase();
      if (key) out.add(key);
    }
    return out;
  }

  function stableStringify(value) {
    if (value === null || typeof value !== 'object') {
      const s = JSON.stringify(value);
      return s === undefined ? 'null' : s;
    }
    if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
    const keys = Object.keys(value).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
  }

  function normalizeUrl(urlStr, ignored) {
    const s = String(urlStr || '').trim();
    try {
      const u = new URL(s);
      const ignore = ignored || ignoreSet();
      const pairs = [];
      u.searchParams.forEach((v, k) => {
        if (!ignore.has(k.toLowerCase())) pairs.push([k, v]);
      });
      pairs.sort((a, b) => {
        if (a[0] === b[0]) return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
        return a[0] < b[0] ? -1 : 1;
      });
      const query = pairs.length
        ? '?' + pairs.map((p) => encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1])).join('&')
        : '';
      return u.protocol + '//' + u.host + u.pathname + query;
    } catch (e) {
      return s;
    }
  }

  function normalizeBody(body) {
    if (!body) return '';
    if (body.kind === 'raw') {
      const text = String(body.text || '').trim();
      if (!text) return '';
      try {
        return 'json:' + stableStringify(JSON.parse(text));
      } catch (e) {
        return 'raw:' + text;
      }
    }
    if (body.kind === 'form') {
      const entries = (body.entries || [])
        .map((e) => [String(e.key), String(e.value)])
        .sort((a, b) => {
          if (a[0] === b[0]) return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
          return a[0] < b[0] ? -1 : 1;
        });
      return 'form:' + JSON.stringify(entries);
    }
    return '';
  }

  function normalizeHeaders(headers) {
    const picked = converters.pickHeaders(headers || [], { stripSecrets: true });
    return picked
      .filter((h) => !VOLATILE_HEADERS.has(String(h.key).toLowerCase()))
      .map((h) => [String(h.key).toLowerCase(), String(h.value).trim()])
      .sort((a, b) => {
        if (a[0] === b[0]) return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
        return a[0] < b[0] ? -1 : 1;
      });
  }

  // 判定「完全相同请求」的指纹：方法 + 规范化 URL + payload + 语义头
  function fingerprint(record, opts) {
    const o = opts || {};
    const headers = (record && (record.requestHeaders || record.headers)) || [];
    const body = (record && (record.requestBody || record.body)) || null;
    return JSON.stringify([
      String((record && record.method) || 'GET').toUpperCase(),
      normalizeUrl(record && record.url, ignoreSet(o.ignoreParams)),
      normalizeBody(body),
      normalizeHeaders(headers),
    ]);
  }

  api.dedupe = {
    fingerprint, normalizeUrl, normalizeBody, normalizeHeaders,
    stableStringify, ignoreSet, DEFAULT_IGNORE_PARAMS, VOLATILE_HEADERS,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);

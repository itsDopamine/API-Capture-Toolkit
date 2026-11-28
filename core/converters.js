(function (root) {
  'use strict';

  const api = root.APICap || (root.APICap = {});

  // 逐跳头/由工具自动重算的头,导出与去重时剔除
  const HOP_HEADERS = new Set([
    'host', 'connection', 'content-length', 'keep-alive',
    'proxy-connection', 'transfer-encoding', 'upgrade',
  ]);
  const SECRET_HEADERS = new Set([
    'cookie', 'set-cookie', 'authorization', 'proxy-authorization',
  ]);
  const BODYLESS_METHODS = new Set(['GET', 'HEAD']);

  function getHeaders(record) {
    if (!record) return [];
    const primary = record.requestHeaders;
    const legacy = record.headers;
    if (Array.isArray(primary) && primary.length) return primary;
    if (Array.isArray(legacy) && legacy.length) return legacy;
    return primary || legacy || [];
  }
  function getBody(record) {
    return record && (record.requestBody || record.body) || null;
  }
  function getStatus(record) {
    if (!record) return null;
    return record.status != null ? record.status : record.statusCode;
  }
  function getTime(record) {
    if (!record) return null;
    return record.startedAt != null ? record.startedAt : record.timeStamp;
  }
  function shouldStripSecrets(opts) {
    const o = opts || {};
    return !(o.includeSecrets === true || o.stripSecrets === false);
  }

  function pickHeaders(headers, opts) {
    const o = opts || {};
    const stripSecrets = o.stripSecrets !== undefined ? !!o.stripSecrets : true;
    const forCurl = !!o.forCurl;
    const dropContentType = !!o.dropContentType;
    const out = [];
    for (const h of headers || []) {
      const name = String(h.name);
      const lower = name.toLowerCase();
      if (lower.startsWith(':')) continue;
      if (HOP_HEADERS.has(lower)) continue;
      if (stripSecrets && SECRET_HEADERS.has(lower)) continue;
      if (forCurl && lower === 'accept-encoding') continue;
      if (dropContentType && lower === 'content-type') continue;
      out.push({ key: name, value: h.value == null ? '' : String(h.value) });
    }
    return out;
  }

  function headerValue(headers, name) {
    const lower = name.toLowerCase();
    const hit = (headers || []).find((h) => String(h.name).toLowerCase() === lower);
    return hit ? String(hit.value) : '';
  }

  function isMultipart(record) {
    return headerValue(getHeaders(record), 'content-type')
      .toLowerCase()
      .includes('multipart/form-data');
  }

  function resolveUrl(urlStr, opts) {
    const raw = String(urlStr || '');
    const base = opts && opts.base;
    if (!base) return raw;
    try { return new URL(raw, base).href; } catch (e) { return raw; }
  }

  function urlLabel(urlStr) {
    const raw = String(urlStr || '');
    try {
      const u = new URL(raw);
      const tail = u.pathname && u.pathname !== '/' ? u.pathname : u.pathname || '/';
      return u.hostname + tail;
    } catch (e) {
      return raw || '/';
    }
  }

  function buildUrlObject(urlStr, opts) {
    const raw = resolveUrl(urlStr, opts);
    let u;
    try {
      u = new URL(raw);
    } catch (e) {
      return { raw };
    }
    const obj = {
      raw,
      protocol: u.protocol.replace(':', ''),
      host: u.hostname.split('.'),
      path: u.pathname.split('/').filter(Boolean),
    };
    if (u.port) obj.port = u.port;
    const query = [];
    for (const [key, value] of u.searchParams.entries()) query.push({ key, value });
    if (query.length) obj.query = query;
    return obj;
  }

  function detectRawLanguage(contentType, text) {
    const ct = (contentType || '').toLowerCase();
    if (ct.includes('json')) return 'json';
    if (ct.includes('xml')) return 'xml';
    if (ct.includes('html')) return 'html';
    if (ct.includes('javascript')) return 'javascript';
    try {
      JSON.parse(text);
      return 'json';
    } catch (e) {
      return 'text';
    }
  }

  function buildPostmanBody(record) {
    const body = getBody(record);
    if (!body) return undefined;
    if (body.kind === 'form') {
      if (isMultipart(record)) {
        return {
          mode: 'formdata',
          formdata: body.entries.map((e) => ({ key: e.key, value: e.value, type: 'text' })),
        };
      }
      return {
        mode: 'urlencoded',
        urlencoded: body.entries.map((e) => ({ key: e.key, value: e.value })),
      };
    }
    if (body.kind === 'raw') {
      const language = detectRawLanguage(
        headerValue(getHeaders(record), 'content-type'),
        body.text
      );
      return { mode: 'raw', raw: body.text, options: { raw: { language } } };
    }
    return undefined;
  }

  function itemName(record, resolvedUrl) {
    let label = resolvedUrl || '/';
    try {
      const u = new URL(resolvedUrl);
      label = u.pathname && u.pathname !== '/' ? u.pathname : u.hostname + '/';
    } catch (e) { /* 相对路径直接使用原值 */ }
    return `${record.method} ${label}`;
  }

  function buildPostmanResponse(record, opts, request) {
    const body = record.responseBody;
    if (body == null || body === '') return undefined;
    const status = getStatus(record);
    const responseHeaders = record.responseHeaders || [];
    return {
      name: status != null ? `Captured ${status}` : 'Captured response',
      originalRequest: Object.assign({ method: record.method }, request),
      status: record.statusText || '',
      code: status == null ? 200 : status,
      _postman_previewlanguage: detectRawLanguage(
        headerValue(responseHeaders, 'content-type'), String(body)
      ),
      header: pickHeaders(responseHeaders, { stripSecrets: shouldStripSecrets(opts) }),
      cookie: [],
      body: String(body),
    };
  }

  function toPostmanItem(record, opts) {
    const options = opts || {};
    const header = pickHeaders(getHeaders(record), { stripSecrets: shouldStripSecrets(options) });
    const resolved = resolveUrl(record.url, options);
    const request = {
      method: record.method,
      header,
      url: buildUrlObject(record.url, options),
    };
    if (!BODYLESS_METHODS.has(String(record.method).toUpperCase())) {
      const body = buildPostmanBody(record);
      if (body) request.body = body;
    }
    const meta = [];
    if (getTime(record)) meta.push(`抓取时间: ${new Date(getTime(record)).toISOString()}`);
    if (getStatus(record) != null) meta.push(`原始状态码: ${getStatus(record)}`);
    if (record.error) meta.push(`原始错误: ${record.error}`);
    if ((record.duplicateCount || 1) > 1) meta.push(`重复次数: ${record.duplicateCount}`);
    if (meta.length) request.description = meta.join(' | ');
    const item = { name: itemName(record, resolved), request };
    const response = buildPostmanResponse(record, options, request);
    if (response) item.response = [response];
    return item;
  }

  function toPostmanCollection(records, opts) {
    const options = opts || {};
    return {
      info: {
        name: options.name || `API Capture ${new Date().toISOString()}`,
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: (records || []).map((r) => toPostmanItem(r, options)),
    };
  }

  const CURL_FORMATS = {
    bash: {
      exe: 'curl',
      cont: '\\',
      quote: (s) => `'${String(s).replace(/'/g, `'\\''`)}'`,
    },
    cmd: {
      exe: 'curl',
      cont: '^',
      quote: (s) => `"${String(s).replace(/"/g, '\\"')}"`,
    },
    powershell: {
      exe: 'curl.exe',
      cont: '`',
      quote: (s) => `'${String(s).replace(/'/g, `''`)}'`,
    },
  };

  function buildCurlBodyArgs(record, quote) {
    const body = getBody(record);
    if (!body || BODYLESS_METHODS.has(String(record.method).toUpperCase())) return [];
    if (body.kind === 'raw') return [`--data-raw ${quote(body.text)}`];
    if (body.kind === 'form') {
      if (isMultipart(record)) {
        return body.entries.map((e) => `--form ${quote(`${e.key}=${e.value}`)}`);
      }
      const qs = body.entries
        .map((e) => `${encodeURIComponent(e.key)}=${encodeURIComponent(e.value)}`)
        .join('&');
      return [`--data-raw ${quote(qs)}`];
    }
    return [];
  }

  function toCurl(record, opts) {
    const options = opts || {};
    const fmt = CURL_FORMATS[options.format] || CURL_FORMATS.bash;
    const multipartForm = isMultipart(record);
    const headers = pickHeaders(getHeaders(record), {
      stripSecrets: shouldStripSecrets(options),
      forCurl: true,
      dropContentType: multipartForm,
    });
    const parts = [`${fmt.exe} -X ${record.method} ${fmt.quote(record.url)}`, '--compressed'];
    for (const h of headers) parts.push(`-H ${fmt.quote(`${h.key}: ${h.value}`)}`);
    parts.push(...buildCurlBodyArgs(record, fmt.quote));
    return parts.join(` ${fmt.cont}\n  `);
  }

  function toCurlAll(records, opts) {
    return (records || []).map((r) => toCurl(r, opts)).join('\n\n');
  }

  api.converters = {
    pickHeaders, headerValue, isMultipart, buildUrlObject,
    toPostmanCollection, toPostmanItem, toCurl, toCurlAll,
    HOP_HEADERS, SECRET_HEADERS, BODYLESS_METHODS, CURL_FORMATS,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);

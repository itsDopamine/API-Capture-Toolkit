(function (root) {
  'use strict';

  const api = root.APICap || (root.APICap = {});
  const converters = api.converters;

  function includesSecrets(opts) {
    const o = opts || {};
    return o.includeSecrets === true || o.stripSecrets === false;
  }

  function headerPairs(headers, keepSecrets) {
    return converters.pickHeaders(headers || [], { stripSecrets: !keepSecrets })
      .map((h) => ({ name: h.key, value: h.value }));
  }

  function bodyToHar(record) {
    const body = record.requestBody || record.body;
    if (!body || body.kind === 'none') return undefined;
    const mime = converters.headerValue(record.requestHeaders || record.headers || [], 'content-type')
      || 'application/octet-stream';
    if (body.kind === 'form') {
      return {
        mimeType: 'application/x-www-form-urlencoded',
        params: body.entries.map((e) => ({
          name: e.key, value: e.value, fileName: null, contentType: null,
        })),
      };
    }
    return { mimeType: mime, text: String(body.text || '') };
  }

  function toHarCollection(records, opts) {
    const keepSecrets = includesSecrets(opts);
    return {
      log: {
        version: '1.2',
        creator: { name: 'API Capture Toolkit', version: '0.1.0' },
        entries: (records || []).map((r) => ({
          startedDateTime: new Date(r.startedAt || Date.now()).toISOString(),
          time: r.duration || 0,
          _resourceType: r.resourceType || 'other',
          request: {
            method: r.method,
            url: r.url,
            httpVersion: 'HTTP/1.1',
            headers: headerPairs(r.requestHeaders || r.headers, keepSecrets),
            queryString: [],
            postData: bodyToHar(r),
            headersSize: -1,
            bodySize: -1,
          },
          response: {
            status: r.status == null ? 0 : r.status,
            statusText: r.statusText || '',
            httpVersion: 'HTTP/1.1',
            headers: headerPairs(r.responseHeaders || [], keepSecrets),
            content: {
              size: (r.responseBody || '').length,
              mimeType: '',
              text: r.responseBody || '',
            },
            headersSize: -1,
            bodySize: -1,
          },
          cache: {},
          timings: { send: 0, wait: r.duration || 0, receive: 0 },
          apicap: {
            source: r.source || '',
            duplicateCount: r.duplicateCount || 1,
            lastSeenAt: r.lastSeenAt || null,
          },
        })),
      },
    };
  }

  function makeFilename(ext, date) {
    const d = date || new Date();
    const p = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
      `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    return `apicap-${stamp}.${ext}`;
  }

  const formats = {
    postman: {
      id: 'postman',
      label: 'Postman v2.1',
      ext: 'json',
      mime: 'application/json',
      convert(records, opts) {
        const options = Object.assign({}, opts, {
          name: (opts && opts.name) || `API Capture ${new Date().toLocaleString('zh-CN')}`,
        });
        const groups = options.groupByEndpoint === false
          ? (records || []).map((r) => [r])
          : converters.groupByEndpoint(records, options);
        const items = groups.map((group) => {
          const item = converters.toPostmanItem(group[0], options);
          const operation = converters.extractOperation(group[0], options);
          const params = converters.analyzeParams(group, options);
          item.apicap = { operation, sampleCount: group.length, params };
          const notes = [];
          if (group.length > 1) notes.push(`同一接口合并 ${group.length} 次抓取`);
          if (params.length) notes.push('参数: ' + converters.describeParams(params));
          if (notes.length) {
            item.request.description = item.request.description
              ? item.request.description + ' | ' + notes.join(' | ')
              : notes.join(' | ');
          }
          const examples = [];
          for (const record of group) {
            const example = converters.buildPostmanResponse(
              record,
              options,
              converters.toPostmanItem(record, options).request
            );
            if (example) examples.push(example);
          }
          if (examples.length) item.response = examples;
          return item;
        });
        return JSON.stringify({
          info: {
            name: options.name,
            schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
          },
          item: items,
        }, null, 2);
      },
    },
    har: {
      id: 'har',
      label: 'HAR 1.2',
      ext: 'har',
      mime: 'application/json',
      convert(records, opts) {
        return JSON.stringify(toHarCollection(records, opts), null, 2);
      },
    },
    raw: {
      id: 'raw',
      label: '原始记录 JSON',
      ext: 'json',
      mime: 'application/json',
      convert(records, opts) {
        const keepSecrets = includesSecrets(opts);
        const list = (records || []).map((r) => Object.assign({}, r, {
          requestHeaders: headerPairs(r.requestHeaders || r.headers, keepSecrets),
        }));
        return JSON.stringify(list, null, 2);
      },
    },
    curl: {
      id: 'curl',
      label: 'cURL 命令',
      ext: 'txt',
      mime: 'text/plain',
      convert(records, opts) {
        const o = opts || {};
        return converters.toCurlAll(records, {
          format: o.curlFormat || 'bash',
          includeSecrets: o.includeSecrets === true,
          stripSecrets: o.stripSecrets,
        });
      },
    },
  };

  function exportSnapshot(records, opts) {
    const o = opts || {};
    const format = formats[o.format] || formats.postman;
    return {
      format: format.id,
      filename: makeFilename(format.ext),
      mime: format.mime,
      text: format.convert(records, o),
    };
  }

  api.formats = { formats, exportSnapshot, toHarCollection, makeFilename };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);

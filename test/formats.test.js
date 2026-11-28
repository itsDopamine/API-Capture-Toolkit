'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('../core/converters.js');
const api = require('../core/formats.js');
const { formats, exportSnapshot, makeFilename } = api.formats;

const records = [{
  id: '1', source: 'extension', method: 'POST', url: 'https://a.com/api?id=1',
  resourceType: 'xhr', startedAt: 1700000000000, duration: 12, status: 200, statusText: 'OK',
  requestHeaders: [{ name: 'Cookie', value: 'sid=abc' }, { name: 'Content-Type', value: 'application/json' }],
  requestBody: { kind: 'raw', text: '{"a":1}' },
  responseHeaders: [{ name: 'Set-Cookie', value: 'x=1' }],
  responseBody: '{"ok":true}', duplicateCount: 2,
}];

test('默认导出 Postman v2.1 且脱敏', () => {
  const out = exportSnapshot(records);
  assert.equal(out.format, 'postman');
  assert.match(out.filename, /^apicap-\d{8}-\d{6}\.json$/);
  const doc = JSON.parse(out.text);
  assert.equal(doc.info.schema, 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
  assert.deepEqual(doc.item[0].request.header.map((h) => h.key), ['Content-Type']);
  assert.match(doc.item[0].request.description, /重复次数: 2/);
  const kept = JSON.parse(formats.postman.convert(records, { includeSecrets: true }));
  assert.ok(kept.item[0].request.header.some((h) => h.key === 'Cookie'));
});

test('HAR 格式包含响应体并默认脱敏', () => {
  const doc = JSON.parse(formats.har.convert(records));
  assert.equal(doc.log.version, '1.2');
  assert.equal(doc.log.entries[0].response.content.text, '{"ok":true}');
  assert.equal(doc.log.entries[0].apicap.duplicateCount, 2);
  assert.ok(!doc.log.entries[0].request.headers.some((h) => h.name === 'Cookie'));
});

test('raw 与 curl 格式可用', () => {
  const raw = JSON.parse(formats.raw.convert(records));
  assert.equal(raw.length, 1);
  assert.equal(raw[0].method, 'POST');
  const curl = formats.curl.convert(records, { curlFormat: 'bash' });
  assert.ok(curl.includes(`curl -X POST 'https://a.com/api?id=1'`));
  assert.ok(curl.includes('--data-raw'));
});

test('未知格式回退到 postman;文件名戳可指定', () => {
  const out = exportSnapshot(records, { format: 'unknown' });
  assert.equal(out.format, 'postman');
  assert.equal(makeFilename('txt', new Date(2024, 0, 2, 3, 4, 5)), 'apicap-20240102-030405.txt');
});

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

test('同方法同路径不同 payload 合并为一个接口', () => {
  const makeRecord = (payload, response) => Object.assign({}, records[0], {
    id: payload,
    url: 'https://a.com/api/directory/request',
    requestBody: { kind: 'raw', text: payload },
    responseBody: response,
  });
  const variants = [
    makeRecord('{"a":1}', '{"ok":1}'),
    makeRecord('{"a":1,"b":2}', '{"ok":2}'),
  ];
  const doc = JSON.parse(formats.postman.convert(variants));
  assert.equal(doc.item.length, 1);
  assert.equal(doc.item[0].name, 'POST /api/directory/request');
  assert.equal(doc.item[0].response.length, 2);
  assert.deepEqual(doc.item[0].response.map((r) => r.body), ['{"ok":1}', '{"ok":2}']);
  assert.match(doc.item[0].request.description, /同一接口合并 2 次抓取/);
  const split = JSON.parse(formats.postman.convert(variants, { groupByEndpoint: false }));
  assert.equal(split.item.length, 2);
});

test('同路径不同 action 合并为一个接口并标注操作取值', () => {
  const make = (action, extra) => Object.assign({}, records[0], {
    url: 'https://a.com/api/directory/request?' + action + '&c=web',
    requestBody: { kind: 'raw', text: JSON.stringify(Object.assign({ action, version: '1.0' }, extra)) },
    responseBody: '{"ok":true}',
  });
  const doc = JSON.parse(formats.postman.convert([
    make('getDirList', { returnDetails: true }),
    Object.assign({}, make('getDirList', { returnDetails: true }), { id: 'dup' }),
    make('addDir', { dirName: 'x' }),
    Object.assign({}, make('addDir', { dirName: 'y' }), { id: 'dup2' }),
  ]));
  assert.equal(doc.item.length, 1);
  assert.equal(doc.item[0].name, 'POST /api/directory/request');
  assert.equal(doc.item[0].apicap.sampleCount, 4);
  const params = doc.item[0].apicap.params;
  const roles = Object.fromEntries(params.map((p) => [p.name, p.role]));
  assert.equal(roles.action, 'discriminator');
  assert.deepEqual(params.find((p) => p.name === 'action').values.sort(), ['addDir', 'getDirList']);
  assert.equal(roles.version, 'fixed');
  assert.equal(roles.dirName, 'optional');
});

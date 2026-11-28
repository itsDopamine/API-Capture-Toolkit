'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { converters } = require('../core/converters.js');
const { toPostmanCollection, toCurl, toCurlAll } = converters;

const base = {
  id: '1',
  resourceType: 'xhr',
  timeStamp: 1724900000000,
  startedAt: 1724900000000,
  statusCode: 200,
  status: 200,
  error: null,
};

function rec(overrides) {
  return { headers: [], body: null, ...base, ...overrides };
}

test('GET 请求:query 拆分,无 body,剔除伪头与逐跳头', () => {
  const r = rec({
    method: 'GET',
    url: 'https://api.example.com/v1/users?page=2&tag=a&tag=b',
    headers: [
      { name: 'Accept', value: 'application/json' },
      { name: 'Content-Length', value: '0' },
      { name: ':authority', value: 'api.example.com' },
    ],
  });
  const c = toPostmanCollection([r], { name: 't' });
  assert.equal(c.info.schema, 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
  const item = c.item[0];
  assert.equal(item.name, 'GET /v1/users');
  assert.deepEqual(item.request.url.host, ['api', 'example', 'com']);
  assert.deepEqual(item.request.url.query, [
    { key: 'page', value: '2' },
    { key: 'tag', value: 'a' },
    { key: 'tag', value: 'b' },
  ]);
  assert.equal(item.request.body, undefined);
  assert.deepEqual(item.request.header.map((h) => h.key), ['Accept']);
});

test('POST JSON:raw 体识别为 json,保留 content-type', () => {
  const r = rec({
    method: 'POST',
    url: 'https://api.example.com/login',
    headers: [{ name: 'Content-Type', value: 'application/json' }],
    body: { kind: 'raw', text: '{"user":"a","pwd":"b"}' },
  });
  const item = toPostmanCollection([r]).item[0];
  assert.equal(item.request.body.mode, 'raw');
  assert.equal(item.request.body.options.raw.language, 'json');
  assert.ok(item.request.header.some((h) => h.key === 'Content-Type'));
});

test('POST 表单:urlencoded 与 multipart 模式', () => {
  const form = { kind: 'form', entries: [{ key: 'a', value: '1' }] };
  const urlencoded = rec({
    method: 'POST', url: 'https://a.com/form',
    headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }], body: form,
  });
  assert.equal(toPostmanCollection([urlencoded]).item[0].request.body.mode, 'urlencoded');
  const multipart = rec({
    method: 'POST', url: 'https://a.com/upload',
    headers: [{ name: 'Content-Type', value: 'multipart/form-data; boundary=----x' }], body: form,
  });
  assert.equal(toPostmanCollection([multipart]).item[0].request.body.mode, 'formdata');
});

test('默认去掉 Cookie/Authorization;includeSecrets 可保留', () => {
  const r = rec({
    method: 'DELETE', url: 'https://api.example.com/item/1',
    headers: [
      { name: 'Cookie', value: 'sid=abc' },
      { name: 'Authorization', value: 'Bearer t' },
      { name: 'X-Req', value: '1' },
    ],
  });
  assert.deepEqual(toPostmanCollection([r]).item[0].request.header.map((h) => h.key), ['X-Req']);
  const kept = toPostmanCollection([r], { includeSecrets: true }).item[0].request.header.map((h) => h.key);
  assert.deepEqual(kept.sort(), ['Authorization', 'Cookie', 'X-Req']);
});

test('cURL bash:单引号转义、--compressed、剔除 accept-encoding', () => {
  const r = rec({
    method: 'POST', url: 'https://api.example.com/note',
    headers: [
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Accept-Encoding', value: 'gzip, br' },
    ],
    body: { kind: 'raw', text: `{"t":"it's"}` },
  });
  const cmd = toCurl(r);
  assert.ok(cmd.startsWith(`curl -X POST 'https://api.example.com/note'`));
  assert.ok(cmd.includes('--compressed'));
  assert.ok(!cmd.toLowerCase().includes('accept-encoding'));
  assert.ok(cmd.includes(`--data-raw '{"t":"it'\\''s"}'`));
});

test('cURL multipart 用 --form 且不带原 content-type', () => {
  const r = rec({
    method: 'POST', url: 'https://a.com/upload',
    headers: [{ name: 'Content-Type', value: 'multipart/form-data; boundary=----x' }],
    body: { kind: 'form', entries: [{ key: 'f', value: 'v' }] },
  });
  const cmd = toCurl(r);
  assert.ok(cmd.includes(`--form 'f=v'`));
  assert.ok(!cmd.includes('multipart/form-data'));
});

test('cURL cmd / powershell 转义与续行;DELETE 无 body', () => {
  const r = rec({
    method: 'POST', url: 'https://a.com/note',
    headers: [{ name: 'Content-Type', value: 'application/json' }],
    body: { kind: 'raw', text: `{"t":"it's"}` },
  });
  const cmd = toCurl(r, { format: 'cmd' });
  assert.ok(cmd.startsWith('curl -X POST "https://a.com/note"'));
  assert.ok(cmd.includes(' ^\n'));
  const ps = toCurl(r, { format: 'powershell' });
  assert.ok(ps.startsWith(`curl.exe -X POST 'https://a.com/note'`));
  assert.ok(ps.includes(`--data-raw '{"t":"it''s"}'`));
  const del = rec({ method: 'DELETE', url: 'https://a.com/x/1' });
  assert.ok(!toCurl(del).includes('--data-raw'));
  assert.equal(toCurlAll([del, rec({ method: 'GET', url: 'https://a.com/y' })]).split('\n\n').length, 2);
});

test('description 记录状态码、抓取时间与重复次数', () => {
  const r = rec({ method: 'GET', url: 'https://a.com/', status: 404, statusCode: 404, duplicateCount: 3 });
  const desc = toPostmanCollection([r]).item[0].request.description;
  assert.match(desc, /原始状态码: 404/);
  assert.match(desc, /抓取时间: 2024-08-29/);
  assert.match(desc, /重复次数: 3/);
});

test('相对 URL 导出为可读路径名，并可指定 base 解析', () => {
  const r = rec({ method: 'POST', url: '/api/subscription/equity/gainEquity' });
  const item = toPostmanCollection([r], { base: 'https://a.com/home' }).item[0];
  assert.equal(item.name, 'POST /api/subscription/equity/gainEquity');
  assert.equal(item.request.url.host.join('.'), 'a.com');
  const root = rec({ method: 'POST', url: 'https://gm.mmstat.com/' });
  assert.equal(toPostmanCollection([root]).item[0].name, 'POST gm.mmstat.com/');
});

test('Postman 导出附带响应示例，响应头默认脱敏', () => {
  const r = rec({
    method: 'POST',
    url: 'https://a.com/api',
    status: 200,
    statusText: 'OK',
    responseHeaders: [
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Set-Cookie', value: 'sid=1' },
    ],
    responseBody: '{"ok":true,"data":{"id":1}}',
  });
  const item = toPostmanCollection([r]).item[0];
  assert.equal(item.response.length, 1);
  assert.equal(item.response[0].code, 200);
  assert.equal(item.response[0].body, '{"ok":true,"data":{"id":1}}');
  assert.equal(item.response[0]._postman_previewlanguage, 'json');
  assert.ok(!item.response[0].header.some((h) => h.key.toLowerCase() === 'set-cookie'));
});

test('操作标识、路径模板与参数可选性分析', () => {
  const r1 = rec({
    method: 'POST',
    url: 'https://a.com/api/directory/request?getDirList&c=web',
    requestBody: { kind: 'raw', text: '{"action":"getDirList","version":"1.0","dirId":1}' },
  });
  const r2 = rec({
    method: 'POST',
    url: 'https://a.com/api/directory/request?addDir&c=web',
    requestBody: { kind: 'raw', text: '{"action":"addDir","version":"1.0","dirName":"x"}' },
  });
  assert.equal(converters.extractOperation(r1), 'getDirList');
  assert.equal(converters.extractOperation(r2), 'addDir');
  assert.equal(converters.endpointKey(r1), converters.endpointKey(r2));
  assert.equal(
    converters.pathTemplate('/api/users/123/orders/550e8400-e29b-41d4-a716-446655440000'),
    '/api/users/{id}/orders/{id}'
  );
  const params = converters.analyzeParams([r1, r2]);
  const byName = Object.fromEntries(params.map((p) => [p.name, p]));
  assert.equal(byName.action.role, 'discriminator');
  assert.equal(byName.version.role, 'fixed');
  assert.equal(byName.dirId.role, 'optional');
  assert.equal(byName.dirId.required, false);
  assert.equal(byName.dirId.present, 1);
  assert.equal(byName.c.in, 'query');
  assert.equal(byName.c.role, 'fixed');
});

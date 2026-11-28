'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { model } = require('../core/model.js');

const harEntry = {
  _resourceType: 'xhr',
  startedDateTime: '2024-08-29T12:00:00.000Z',
  time: 12.5,
  request: {
    method: 'post',
    url: 'https://api.example.com/v1/x?id=1',
    headers: [{ name: 'Content-Type', value: 'application/json' }],
    postData: { mimeType: 'application/json', text: '{"a":1}' },
  },
  response: {
    status: 201,
    statusText: 'Created',
    headers: [{ name: 'X-Out', value: '1' }],
    content: { mimeType: 'application/json', text: '{"ok":true}' },
  },
};

test('normalizeHAR 映射 HAR 字段并读取 getContent 响应体', () => {
  const r = model.normalizeHAR(harEntry, { bodyContent: '{"from":"getContent"}' });
  assert.equal(r.source, 'extension');
  assert.equal(r.method, 'POST');
  assert.equal(r.resourceType, 'xhr');
  assert.equal(r.status, 201);
  assert.equal(r.requestBody.kind, 'raw');
  assert.equal(r.requestBody.text, '{"a":1}');
  assert.equal(r.responseBody, '{"from":"getContent"}');
  assert.equal(r.duration, 12.5);
  assert.equal(r.duplicateCount, 1);
});

test('normalizeHAR 根据 MIME 兜底判定资源类型', () => {
  const entry = JSON.parse(JSON.stringify(harEntry));
  delete entry._resourceType;
  entry.response.content.mimeType = 'image/png';
  assert.equal(model.normalizeHAR(entry).resourceType, 'image');
  entry.response.content.mimeType = 'application/json';
  assert.equal(model.normalizeHAR(entry).resourceType, 'xhr');
});

test('normalizeUserscript 映射脚本抓取记录', () => {
  const r = model.normalizeUserscript({
    method: 'post', url: 'https://b.com/api', resourceType: 'fetch',
    requestHeaders: [{ name: 'X-T', value: '1' }],
    requestBody: { kind: 'form', entries: [{ key: 'a', value: '1' }] },
    status: 200, responseBody: 'ok', startedAt: 1700000000000, duration: 8,
  });
  assert.equal(r.source, 'userscript');
  assert.equal(r.resourceType, 'fetch');
  assert.equal(r.requestBody.entries[0].key, 'a');
  assert.equal(r.responseBody, 'ok');
  assert.equal(r.lastSeenAt, 1700000000000);
});

test('extractDomains 去重排序;filterRecords 默认仅 fetch/XHR', () => {
  const records = [
    model.normalizeHAR(harEntry),
    model.normalizeUserscript({ method: 'GET', url: 'https://cdn.b.com/a.js', resourceType: 'script' }),
    model.normalizeUserscript({ method: 'GET', url: 'https://api.example.com/v1/y', resourceType: 'fetch' }),
  ];
  assert.deepEqual(model.extractDomains(records), ['api.example.com', 'cdn.b.com']);
  assert.equal(model.filterRecords(records).length, 2);
  assert.equal(model.filterRecords(records, { includeStatic: true }).length, 3);
  assert.equal(model.filterRecords(records, { domains: new Set(['cdn.b.com']), includeStatic: true }).length, 1);
  assert.equal(model.filterRecords(records, { urlContains: '/V1/' }).length, 2);
});

test('mainDomain 与域名模式筛选', () => {
  assert.equal(model.mainDomain('g.aplus.aliyun.com'), 'aliyun.com');
  assert.equal(model.mainDomain('img.alicdn.com'), 'alicdn.com');
  assert.equal(model.mainDomain('www.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(model.mainDomain('127.0.0.1'), '127.0.0.1');
  const records = [
    model.normalizeUserscript({ method: 'GET', url: 'https://g.aplus.aliyun.com/a', resourceType: 'fetch' }),
    model.normalizeUserscript({ method: 'GET', url: 'https://img.alicdn.com/b.png', resourceType: 'fetch' }),
    model.normalizeUserscript({ method: 'GET', url: 'https://x.log.aliyuncs.com/c', resourceType: 'fetch' }),
  ];
  assert.deepEqual(model.extractDomains(records, { main: true }), ['alicdn.com', 'aliyun.com', 'aliyuncs.com']);
  assert.equal(model.filterRecords(records, {
    domains: new Set(['aliyun.com']), domainMode: 'main',
  }).length, 1);
  assert.equal(model.filterRecords(records, {
    domains: new Set(['g.aplus.aliyun.com']), domainMode: 'host',
  }).length, 1);
});

test('summarize 统计唯一数、合并数与总请求数', () => {
  const records = [
    { duplicateCount: 1 }, { duplicateCount: 3 }, { duplicateCount: 2 },
  ];
  assert.deepEqual(model.summarize(records), { unique: 3, merged: 3, total: 6 });
});

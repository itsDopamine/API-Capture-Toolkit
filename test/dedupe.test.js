'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('../core/converters.js');
require('../core/model.js');
require('../core/dedupe.js');
const api = require('../core/store.js');
const { dedupe, store: storeMod } = api;

function rec(overrides) {
  return Object.assign({
    method: 'POST',
    url: 'https://api.example.com/v1/x?b=2&a=1',
    resourceType: 'xhr',
    requestHeaders: [
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Cookie', value: 'sid=' + Math.random() },
      { name: 'X-Request-Id', value: 'req-' + Math.random() },
    ],
    requestBody: { kind: 'raw', text: '{"b":2,"a":1}' },
    status: 200,
    startedAt: 1700000000000,
  }, overrides || {});
}

test('stableStringify / normalizeUrl / normalizeBody 稳定归一化', () => {
  assert.equal(
    dedupe.stableStringify({ b: 1, a: { d: 2, c: 3 } }),
    dedupe.stableStringify({ a: { c: 3, d: 2 }, b: 1 })
  );
  assert.equal(
    dedupe.normalizeUrl('https://a.com/p?b=2&_t=123&a=1'),
    'https://a.com/p?a=1&b=2'
  );
  assert.equal(
    dedupe.normalizeBody({ kind: 'raw', text: '{"b":2,"a":1}' }),
    dedupe.normalizeBody({ kind: 'raw', text: '{"a":1,"b":2}' })
  );
  assert.notEqual(
    dedupe.normalizeBody({ kind: 'raw', text: '{"a":2}' }),
    dedupe.normalizeBody({ kind: 'raw', text: '{"a":1}' })
  );
});

test('fingerprint 忽略敏感头/易变头,区分方法、payload 与语义头', () => {
  const a = rec();
  const b = rec();
  assert.equal(dedupe.fingerprint(a), dedupe.fingerprint(b));
  assert.notEqual(dedupe.fingerprint(a), dedupe.fingerprint(rec({ method: 'GET' })));
  assert.notEqual(dedupe.fingerprint(a), dedupe.fingerprint(rec({
    requestBody: { kind: 'raw', text: '{"a":99}' },
  })));
  assert.notEqual(dedupe.fingerprint(a), dedupe.fingerprint(rec({
    requestHeaders: [{ name: 'Content-Type', value: 'text/plain' }],
  })));
});

test('store 合并完全相同请求并累计次数、最近状态', () => {
  const st = storeMod.createStore();
  assert.equal(st.add(rec()).added, true);
  const second = st.add(rec({ status: 500, startedAt: 1700000009000 }));
  assert.equal(second.duplicate, true);
  assert.equal(st.getRecords().length, 1);
  assert.equal(st.getRecords()[0].duplicateCount, 2);
  assert.equal(st.getRecords()[0].lastStatus, 500);
  assert.equal(st.getRecords()[0].lastSeenAt, 1700000009000);
  assert.deepEqual(st.stats(), { unique: 1, merged: 1, total: 2 });
  assert.equal(st.add(rec({ requestBody: { kind: 'raw', text: '{"a":9}' } })).added, true);
  assert.equal(st.getRecords().length, 2);
});

test('关闭去重后逐条保留;不同 store 实例互不影响', () => {
  const st = storeMod.createStore();
  st.setSetting('dedupe', false);
  st.add(rec());
  st.add(rec());
  assert.equal(st.getRecords().length, 2);
  const other = storeMod.createStore();
  other.add(rec());
  other.add(rec());
  assert.equal(other.getRecords().length, 1);
});

test('环形缓冲淘汰最旧记录并同步移除指纹;setRecords 重建索引', () => {
  const st = storeMod.createStore({ max: 2 });
  st.add(rec({ url: 'https://a.com/1' }));
  st.add(rec({ url: 'https://a.com/2' }));
  st.add(rec({ url: 'https://a.com/3' }));
  assert.equal(st.getRecords().length, 2);
  assert.ok(!st.getRecords().some((r) => r.url.endsWith('/1')));
  st.setRecords([rec({ url: 'https://a.com/9' })]);
  assert.equal(st.add(rec({ url: 'https://a.com/9' })).duplicate, true);
});

(function (root) {
  'use strict';

  const api = root.APICap || (root.APICap = {});
  const dedupe = api.dedupe;
  const model = api.model;

  const DEFAULT_SETTINGS = {
    dedupe: true,
    ignoreParams: '',
    domainMode: 'main',
    groupByEndpoint: true,
    includeStatic: false,
    includeSecrets: false,
    format: 'postman',
    curlFormat: 'bash',
    domains: [],
  };

  function createStore(options) {
    const o = options || {};
    const max = o.max || 1000;
    const settings = Object.assign({}, DEFAULT_SETTINGS, o.settings || {});
    const records = [];
    const index = new Map();
    const fpById = new Map();
    const listeners = new Set();

    function emit(info) {
      for (const fn of listeners) {
        try { fn(info || {}); } catch (e) { /* 单个订阅者异常不影响存储 */ }
      }
    }

    function rebuildIndex() {
      index.clear();
      fpById.clear();
      if (settings.dedupe === false) return;
      for (const rec of records) {
        const fp = dedupe.fingerprint(rec, { ignoreParams: settings.ignoreParams });
        index.set(fp, rec);
        fpById.set(rec.id, fp);
      }
    }

    function add(record) {
      if (!record || !record.url) return { added: false, duplicate: false, record: null };
      const now = Date.now();
      if (!record.id) record.id = model.uid();
      if (record.startedAt == null) record.startedAt = now;
      record.duplicateCount = record.duplicateCount || 1;
      record.lastSeenAt = record.lastSeenAt || record.startedAt;
      if (record.lastStatus == null) {
        record.lastStatus = record.status != null ? record.status : null;
      }

      if (settings.dedupe !== false) {
        const fp = dedupe.fingerprint(record, { ignoreParams: settings.ignoreParams });
        const prev = index.get(fp);
        if (prev) {
          prev.duplicateCount = (prev.duplicateCount || 1) + 1;
          prev.lastSeenAt = record.startedAt;
          if (record.status != null) prev.lastStatus = record.status;
          emit({ reason: 'duplicate', record: prev });
          return { added: false, duplicate: true, record: prev };
        }
        index.set(fp, record);
        fpById.set(record.id, fp);
      }

      records.push(record);
      if (records.length > max) {
        const removed = records.shift();
        if (removed) {
          const fp = fpById.get(removed.id);
          if (fp) index.delete(fp);
          fpById.delete(removed.id);
        }
      }
      emit({ reason: 'add', record });
      return { added: true, duplicate: false, record };
    }

    function setRecords(list) {
      records.length = 0;
      for (const r of list || []) records.push(r);
      rebuildIndex();
      emit({ reason: 'reset' });
    }

    function clear() {
      records.length = 0;
      index.clear();
      fpById.clear();
      emit({ reason: 'clear' });
    }

    function getRecords() { return records; }

    function getSettings() { return settings; }

    function setSetting(key, value) {
      settings[key] = value;
      if (key === 'dedupe' || key === 'ignoreParams') rebuildIndex();
      emit({ reason: 'settings', key, value });
    }

    function stats() {
      let total = 0;
      for (const r of records) total += r.duplicateCount || 1;
      return { unique: records.length, merged: total - records.length, total };
    }

    function subscribe(fn) {
      listeners.add(fn);
      return function unsubscribe() { listeners.delete(fn); };
    }

    return {
      records, add, setRecords, clear, getRecords, getSettings, setSetting,
      stats, subscribe, rebuildIndex,
    };
  }

  api.store = { createStore, DEFAULT_SETTINGS };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);

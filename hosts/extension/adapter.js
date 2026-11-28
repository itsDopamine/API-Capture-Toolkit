(function () {
  'use strict';

  const api = window.APICap;
  if (!api) return;
  const model = api.model;
  const storeMod = api.store;
  const ui = api.ui;

  const tabId = chrome.devtools.inspectedWindow.tabId;
  const KEY = 'apicap.tab.' + tabId;
  let store = null;
  let capturing = true;
  let persistTimer = null;

  function schedulePersist() {
    if (!store) return;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      if (!store) return;
      try {
        chrome.storage.local.set({
          [KEY]: { records: store.getRecords(), settings: store.getSettings() },
        }).catch(() => { /* 超出配额时忽略 */ });
      } catch (e) { /* 存储不可用时忽略 */ }
    }, 800);
  }

  async function init() {
    let saved = {};
    try {
      const data = await chrome.storage.local.get(KEY);
      saved = data[KEY] || {};
    } catch (e) { /* 首次加载或存储不可用 */ }

    store = storeMod.createStore({
      max: 1000,
      settings: Object.assign({}, storeMod.DEFAULT_SETTINGS, saved.settings || {}),
    });
    store.subscribe(schedulePersist);
    if (Array.isArray(saved.records)) store.setRecords(saved.records);

    ui.mountUI({
      root: document.getElementById('app') || document.body,
      store,
      platform: {
        name: 'extension',
        capabilities: { captureToggle: true },
        isCapturing: () => capturing,
        toggleCapture: () => { capturing = !capturing; },
      },
    });
  }

  chrome.devtools.network.onRequestFinished.addListener((entry) => {
    if (!store || !capturing) return;
    let finished = false;
    const finish = (content, encoding) => {
      if (finished) return;
      finished = true;
      try {
        const record = model.normalizeHAR(entry, { bodyContent: content, encoding });
        store.add(record);
      } catch (e) {
        console.warn('[API Capture] 无法归一化请求', e);
      }
    };
    try {
      entry.getContent((content, encoding) => finish(content, encoding));
    } catch (e) {
      finish('');
    }
    // getContent 偶尔不回调，兜底写入无响应体的记录。
    setTimeout(() => finish(''), 2000);
  });

  init();
})();

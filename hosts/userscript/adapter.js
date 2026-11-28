(function () {
  'use strict';

  const api = (typeof APICap !== 'undefined' && APICap) || globalThis.APICap;
  if (!api) return;
  const model = api.model;
  const storeMod = api.store;
  const ui = api.ui;
  const page = (typeof unsafeWindow !== 'undefined' && unsafeWindow) || window;

  // 只注入顶层页面：iframe 不各建一个面板；油猴/ScriptCat 重复安装也只保留一个实例。
  if (page !== page.top) return;
  if (page.__APICAP_SCRIPT_ACTIVE__) return;
  page.__APICAP_SCRIPT_ACTIVE__ = true;

  function gmGet(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const value = GM_getValue('apicap.' + key, undefined);
        return value === undefined ? fallback : value;
      }
    } catch (e) { /* 回退到 localStorage */ }
    try {
      const raw = localStorage.getItem('apicap.' + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e2) {
      return fallback;
    }
  }

  function gmSet(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue('apicap.' + key, value);
        return;
      }
    } catch (e) { /* 回退到 localStorage */ }
    try { localStorage.setItem('apicap.' + key, JSON.stringify(value)); } catch (e2) { /* 忽略 */ }
  }

  function gmClipboard(text) {
    try {
      if (typeof GM_setClipboard === 'function') {
        GM_setClipboard(text);
        return Promise.resolve();
      }
    } catch (e) { /* 回退到 navigator.clipboard */ }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return Promise.reject(new Error('剪贴板不可用'));
  }

  function toHeaderArray(source) {
    if (!source) return [];
    if (Array.isArray(source)) {
      return source
        .map((h) => Array.isArray(h)
          ? { name: String(h[0]), value: String(h[1] == null ? '' : h[1]) }
          : { name: String(h.name == null ? h.key : h.name), value: String(h.value == null ? '' : h.value) })
        .filter((h) => !!h.name);
    }
    if (typeof source.forEach === 'function') {
      const out = [];
      source.forEach((value, key) => out.push({ name: String(key), value: String(value) }));
      return out;
    }
    if (typeof source === 'object') {
      return Object.keys(source).map((k) => ({ name: k, value: String(source[k]) }));
    }
    return [];
  }

  function bodyToCapture(body) {
    if (body == null) return { kind: 'none' };
    if (typeof body === 'string') return { kind: 'raw', text: body };
    if (typeof body.forEach === 'function' && typeof body.entries === 'function') {
      const entries = [];
      body.forEach((value, key) => entries.push({ key: String(key), value: String(value) }));
      return { kind: 'form', entries };
    }
    return { kind: 'raw', text: String(body) };
  }

  function parseHeaderString(text) {
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx > 0) out.push({ name: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() });
    }
    return out;
  }

  function absoluteUrl(raw) {
    try {
      return new URL(String(raw || ''), page.location.href).href;
    } catch (e) {
      return String(raw || '');
    }
  }

  const store = storeMod.createStore({
    max: 1000,
    settings: Object.assign({}, storeMod.DEFAULT_SETTINGS, gmGet('settings', null) || {}),
  });
  let capturing = gmGet('capturing', true) !== false;
  let settingsTimer = null;

  store.subscribe((info) => {
    if (info.reason !== 'settings') return;
    clearTimeout(settingsTimer);
    settingsTimer = setTimeout(() => gmSet('settings', store.getSettings()), 300);
  });

  function pushRecord(raw) {
    if (!capturing || !raw || !raw.url) return;
    store.add(model.normalizeUserscript(raw));
  }

  // ---------- fetch ----------
  const originalFetch = page.fetch;
  if (typeof originalFetch === 'function') {
    page.fetch = function (input, init) {
      const meta = {
        method: 'GET', url: '', requestHeaders: [], requestBody: { kind: 'none' },
        resourceType: 'fetch', startedAt: Date.now(),
      };
      if (typeof input === 'string' || input instanceof page.URL) {
        meta.url = absoluteUrl(input);
      } else if (input && input.url) {
        meta.url = absoluteUrl(input.url);
        meta.method = String(input.method || 'GET');
        meta.requestHeaders = toHeaderArray(input.headers);
      }
      if (init) {
        if (init.method) meta.method = String(init.method);
        if (init.headers) meta.requestHeaders = meta.requestHeaders.concat(toHeaderArray(init.headers));
        if (Object.prototype.hasOwnProperty.call(init, 'body')) {
          meta.requestBody = bodyToCapture(init.body);
        }
      }

      let promise;
      try {
        promise = originalFetch.apply(this, arguments);
      } catch (err) {
        pushRecord(Object.assign({}, meta, { error: String(err), duration: 0 }));
        throw err;
      }
      return promise.then(
        (response) => {
          const finished = () => Date.now() - meta.startedAt;
          const base = {
            status: response.status, statusText: response.statusText,
            responseHeaders: toHeaderArray(response.headers), duration: finished(),
          };
          try {
            response.clone().text().then(
              (text) => pushRecord(Object.assign({}, meta, base, { responseBody: text })),
              () => pushRecord(Object.assign({}, meta, base))
            );
          } catch (e) {
            pushRecord(Object.assign({}, meta, base));
          }
          return response;
        },
        (err) => {
          pushRecord(Object.assign({}, meta, {
            error: String(err), duration: Date.now() - meta.startedAt,
          }));
          throw err;
        }
      );
    };
  }

  // ---------- XMLHttpRequest ----------
  const NativeXHR = page.XMLHttpRequest;
  if (NativeXHR) {
    function PatchedXHR() {
      const xhr = new NativeXHR();
      let method = 'GET';
      let url = '';
      let headers = [];
      let body = { kind: 'none' };
      let startedAt = 0;

      const origOpen = xhr.open;
      xhr.open = function (m, u) {
        method = String(m || 'GET').toUpperCase();
        url = absoluteUrl(u || '');
        startedAt = Date.now();
        return origOpen.apply(this, arguments);
      };
      const origSet = xhr.setRequestHeader;
      xhr.setRequestHeader = function (name, value) {
        headers.push({ name: String(name), value: String(value) });
        return origSet.apply(this, arguments);
      };
      const origSend = xhr.send;
      xhr.send = function (payload) {
        body = bodyToCapture(payload);
        const started = startedAt || Date.now();
        this.addEventListener('loadend', function () {
          let responseText = '';
          try {
            responseText = this.responseType === '' || this.responseType === 'text'
              ? this.responseText : String(this.response || '');
          } catch (e) { /* 某些 responseType 不可读 */ }
          pushRecord({
            method, url,
            requestHeaders: headers.slice(),
            requestBody: body,
            resourceType: 'xhr',
            status: this.status,
            statusText: this.statusText,
            responseHeaders: parseHeaderString(this.getAllResponseHeaders()),
            responseBody: responseText,
            startedAt: started,
            duration: Date.now() - started,
          });
        }, { once: true });
        return origSend.apply(this, arguments);
      };
      return xhr;
    }
    PatchedXHR.prototype = NativeXHR.prototype;
    try { Object.setPrototypeOf(PatchedXHR, NativeXHR); } catch (e) { /* 忽略 */ }
    page.XMLHttpRequest = PatchedXHR;
  }

  // ---------- sendBeacon ----------
  try {
    const originalBeacon = page.navigator.sendBeacon;
    if (typeof originalBeacon === 'function') {
      page.navigator.sendBeacon = function (url, data) {
        pushRecord({
          method: 'POST', url: absoluteUrl(url), requestHeaders: [],
          requestBody: bodyToCapture(data), resourceType: 'xhr',
          startedAt: Date.now(), duration: 0,
        });
        return originalBeacon.apply(this, arguments);
      };
    }
  } catch (e) { /* 页面禁用覆写时忽略 */ }

  // ---------- 静态资源元信息 ----------
  function fromResourceEntry(entry) {
    const initiator = String(entry.initiatorType || '').toLowerCase();
    if (initiator === 'fetch' || initiator === 'xmlhttprequest' || initiator === 'beacon') return;
    const typeMap = { img: 'image', link: 'stylesheet', css: 'stylesheet', script: 'script' };
    pushRecord({
      method: 'GET',
      url: entry.name,
      requestHeaders: [],
      requestBody: { kind: 'none' },
      resourceType: typeMap[initiator] || 'other',
      status: 0,
      responseBody: '',
      startedAt: (page.performance && page.performance.timeOrigin || 0) + entry.startTime,
      duration: entry.duration,
      metaOnly: true,
    });
  }
  try {
    if (typeof page.PerformanceObserver === 'function') {
      const observer = new page.PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.entryType === 'resource') fromResourceEntry(entry);
        }
      });
      observer.observe({ type: 'resource', buffered: true });
    } else if (page.performance && page.performance.getEntriesByType) {
      page.performance.getEntriesByType('resource').forEach(fromResourceEntry);
    }
  } catch (e) { /* 不支持 PerformanceObserver 时忽略 */ }

  // ---------- 悬浮球 / 展开面板 ----------
  const HOST_ID = 'apicap-userscript-host';
  const oldHost = document.getElementById(HOST_ID);
  if (oldHost) oldHost.remove();
  const host = document.createElement('div');
  host.id = HOST_ID;
  const savedPos = gmGet('position', null) || {};
  let windowPos = { left: savedPos.left, top: savedPos.top };
  const savedSize = gmGet('size', null) || {};
  let panelWidth = Math.max(520, Number(savedSize.width) || 760);
  let panelHeight = Math.max(360, Number(savedSize.height) || 520);
  let expanded = gmGet('expanded', false) === true; // 默认只显示悬浮球
  Object.assign(host.style, {
    position: 'fixed',
    left: (savedPos.left != null ? savedPos.left : Math.max(8, window.innerWidth - 64)) + 'px',
    top: (savedPos.top != null ? savedPos.top : Math.max(8, Math.round(window.innerHeight * 0.25))) + 'px',
    width: expanded ? panelWidth + 'px' : '46px',
    height: expanded ? panelHeight + 'px' : '46px',
    maxWidth: 'calc(100vw - 16px)',
    maxHeight: 'calc(100vh - 16px)',
    zIndex: '2147483647',
    borderRadius: expanded ? '8px' : '50%',
    overflow: 'hidden',
    boxShadow: '0 10px 40px rgba(0,0,0,0.45)',
  });
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = (typeof __APICAP_CSS__ !== 'undefined' && __APICAP_CSS__)
    || (globalThis.__APICAP_CSS__ || '');
  const ball = document.createElement('div');
  ball.textContent = 'API';
  ball.title = '点击展开 API Capture 面板';
  ball.style.cssText = [
    'width:46px', 'height:46px', 'border-radius:50%', 'display:flex',
    'align-items:center', 'justify-content:center', 'cursor:pointer',
    'user-select:none', 'background:#5c6bc0', 'color:#fff',
    'font:700 12px/1 sans-serif', 'letter-spacing:0.5px',
  ].join(';');
  const shell = document.createElement('div');
  shell.style.cssText = 'display:flex;flex-direction:column;height:100%;background:#1f1f1f';
  const handle = document.createElement('div');
  handle.title = '拖动移动面板';
  handle.style.cssText = [
    'flex:0 0 auto', 'padding:6px 10px', 'cursor:move', 'user-select:none',
    'background:#181818', 'color:#cfcfcf', 'font:12px/1.4 sans-serif',
    'border-bottom:1px solid #3d3d3d', 'display:flex', 'align-items:center',
  ].join(';');
  const handleLabel = document.createElement('span');
  handleLabel.textContent = 'API Capture · 拖动移动';
  const collapseBtn = document.createElement('button');
  collapseBtn.textContent = '−';
  collapseBtn.title = '收起为悬浮球';
  collapseBtn.style.cssText = [
    'margin-left:auto', 'border:0', 'background:transparent', 'color:#aaa',
    'font:16px/1 sans-serif', 'cursor:pointer', 'padding:0 4px',
  ].join(';');
  handle.append(handleLabel, collapseBtn);
  const mount = document.createElement('div');
  mount.style.cssText = 'flex:1 1 auto;min-height:0';
  shell.append(handle, mount);
  const resizeHandle = document.createElement('div');
  resizeHandle.title = '拖动右下角调整面板大小';
  resizeHandle.style.cssText = [
    'position:absolute', 'right:0', 'bottom:0', 'width:18px', 'height:18px',
    'cursor:nwse-resize', 'z-index:10',
  ].join(';');
  const grip = document.createElement('div');
  grip.style.cssText = [
    'position:absolute', 'right:3px', 'bottom:3px', 'width:10px', 'height:10px',
    'border-right:2px solid #888', 'border-bottom:2px solid #888',
    'pointer-events:none',
  ].join(';');
  resizeHandle.appendChild(grip);
  shadow.append(style, ball, shell, resizeHandle);
  (document.body || document.documentElement).appendChild(host);

  function applyState() {
    if (expanded) {
      panelWidth = Math.min(panelWidth, Math.max(320, window.innerWidth - 16));
      panelHeight = Math.min(panelHeight, Math.max(240, window.innerHeight - 16));
      const desiredLeft = windowPos.left != null
        ? windowPos.left : (parseInt(host.style.left, 10) || 0);
      const desiredTop = windowPos.top != null
        ? windowPos.top : (parseInt(host.style.top, 10) || 0);
      const left = Math.max(0, Math.min(
        desiredLeft, Math.max(0, window.innerWidth - panelWidth)
      ));
      const top = Math.max(0, Math.min(
        desiredTop, Math.max(0, window.innerHeight - panelHeight)
      ));
      windowPos = { left, top };
      host.style.left = left + 'px';
      host.style.top = top + 'px';
      host.style.width = panelWidth + 'px';
      host.style.height = panelHeight + 'px';
      host.style.borderRadius = '8px';
      ball.style.display = 'none';
      shell.style.display = 'flex';
      resizeHandle.style.display = 'block';
    } else {
      host.style.left = Math.max(8, window.innerWidth - 64) + 'px';
      host.style.top = Math.max(8, Math.round(window.innerHeight * 0.25)) + 'px';
      host.style.width = '46px';
      host.style.height = '46px';
      host.style.borderRadius = '50%';
      shell.style.display = 'none';
      ball.style.display = 'flex';
      resizeHandle.style.display = 'none';
    }
  }

  function setExpanded(next) {
    expanded = next;
    applyState();
    gmSet('expanded', expanded);
  }

  let dragging = false;
  let moved = false;
  let dragTarget = null;
  let startX = 0;
  let startY = 0;
  let baseX = 0;
  let baseY = 0;

  function beginDrag(e, target) {
    dragging = true;
    moved = false;
    dragTarget = target;
    startX = e.clientX;
    startY = e.clientY;
    baseX = parseInt(host.style.left, 10) || 0;
    baseY = parseInt(host.style.top, 10) || 0;
    try { target.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    document.addEventListener('pointermove', moveDrag);
    document.addEventListener('pointerup', finishDrag);
    document.addEventListener('pointercancel', cancelDrag);
    e.preventDefault();
  }
  function moveDrag(e) {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
    host.style.left = Math.max(0, Math.min(
      Math.max(0, window.innerWidth - host.offsetWidth), baseX + dx
    )) + 'px';
    host.style.top = Math.max(0, Math.min(
      Math.max(0, window.innerHeight - host.offsetHeight), baseY + dy
    )) + 'px';
  }
  function removeDragListeners() {
    document.removeEventListener('pointermove', moveDrag);
    document.removeEventListener('pointerup', finishDrag);
    document.removeEventListener('pointercancel', cancelDrag);
  }
  function finishDrag() {
    if (!dragging) return;
    dragging = false;
    dragTarget = null;
    removeDragListeners();
    windowPos = {
      left: parseInt(host.style.left, 10) || 0,
      top: parseInt(host.style.top, 10) || 0,
    };
    gmSet('position', windowPos);
  }
  function cancelDrag() {
    dragging = false;
    dragTarget = null;
    removeDragListeners();
  }
  ball.addEventListener('click', () => setExpanded(true));
  handle.addEventListener('pointerdown', (e) => {
    if (e.target === collapseBtn) return;
    beginDrag(e, handle);
  });
  collapseBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setExpanded(false);
  });

  let resizing = false;
  let resizeX = 0;
  let resizeY = 0;
  let resizeW = 0;
  let resizeH = 0;
  resizeHandle.addEventListener('pointerdown', (e) => {
    if (!expanded) return;
    e.stopPropagation();
    resizing = true;
    resizeX = e.clientX;
    resizeY = e.clientY;
    resizeW = panelWidth;
    resizeH = panelHeight;
    try { resizeHandle.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
  });
  resizeHandle.addEventListener('pointermove', (e) => {
    if (!resizing) return;
    panelWidth = Math.max(420, Math.min(
      window.innerWidth - 16, resizeW + e.clientX - resizeX
    ));
    panelHeight = Math.max(300, Math.min(
      window.innerHeight - 16, resizeH + e.clientY - resizeY
    ));
    host.style.width = panelWidth + 'px';
    host.style.height = panelHeight + 'px';
  });
  const endResize = () => {
    if (!resizing) return;
    resizing = false;
    gmSet('size', { width: panelWidth, height: panelHeight });
  };
  resizeHandle.addEventListener('pointerup', endResize);
  resizeHandle.addEventListener('pointercancel', endResize);

  applyState();

  ui.mountUI({
    root: mount,
    store,
    platform: {
      name: 'userscript',
      capabilities: { captureToggle: true },
      isCapturing: () => capturing,
      toggleCapture: () => {
        capturing = !capturing;
        gmSet('capturing', capturing);
      },
      clipboard: gmClipboard,
    },
  });
})();

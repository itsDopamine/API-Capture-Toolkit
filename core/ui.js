(function (root) {
  'use strict';

  const api = root.APICap || (root.APICap = {});
  const model = api.model;
  const formats = api.formats;
  const converters = api.converters;

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    attrs = attrs || {};
    for (const key of Object.keys(attrs)) {
      const value = attrs[key];
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'checked') node.checked = !!value;
      else if (key === 'disabled') node.disabled = !!value;
      else if (key in node && key !== 'list') node[key] = value;
      else node.setAttribute(key, value);
    }
    if (children) {
      const list = Array.isArray(children) ? children : [children];
      for (const child of list) {
        if (child == null) continue;
        node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
      }
    }
    return node;
  }

  function defaultDownload(text, filename, mime) {
    const blob = new Blob([text], { type: mime || 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function defaultClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    const ta = el('textarea', { value: text });
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* 忽略 */ }
    ta.remove();
    return Promise.resolve();
  }

  function formatText(text) {
    let s = text == null ? '' : String(text);
    if (!s) return '（空）';
    try { s = JSON.stringify(JSON.parse(s), null, 2); } catch (e) { /* 非 JSON 原样显示 */ }
    return model.truncateText(s, 50000);
  }

  function headersText(list) {
    if (!list || !list.length) return '（无）';
    return list.map((h) => h.name + ': ' + h.value).join('\n');
  }

  function bodyText(body) {
    if (!body || body.kind === 'none') return '（无）';
    if (body.kind === 'form') {
      return (body.entries || []).map((e) => e.key + '=' + e.value).join('\n') || '（空）';
    }
    return body.text || '';
  }

  function timeText(ts) {
    if (!ts) return '-';
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function methodClass(method) {
    const key = String(method || '').toLowerCase();
    return ['get', 'post', 'put', 'delete', 'patch', 'head', 'options'].includes(key)
      ? 'apicap-m-' + key : 'apicap-m-other';
  }

  function statusClass(status) {
    if (status == null) return '';
    if (status >= 500) return 'apicap-s-error';
    if (status >= 400) return 'apicap-s-warn';
    return 'apicap-s-ok';
  }

  function mountUI(options) {
    const opts = options || {};
    const host = opts.root || document.body;
    const store = opts.store;
    const pf = opts.platform || {};
    const download = typeof pf.download === 'function' ? pf.download : defaultDownload;
    const clipboard = typeof pf.clipboard === 'function' ? pf.clipboard : defaultClipboard;
    const canToggle = typeof pf.toggleCapture === 'function';

    const deselected = new Set();
    const selectedDomains = new Set();
    let activeId = null;
    let activeTab = 'general';
    let domainMenuOpen = false;
    let domainSignature = '';
    let toastTimer = null;
    let raf = null;

    const container = el('div', { class: 'apicap-root' });

    // ---- 工具栏 ----
    const toolbar = el('div', { class: 'apicap-toolbar' });
    const row1 = el('div', { class: 'apicap-row' });
    const statusDot = el('span', { class: 'apicap-dot' });
    const statusText = el('span', { class: 'apicap-status', text: '监听中' });
    const captureBtn = canToggle
      ? el('button', { class: 'apicap-btn apicap-btn-primary', type: 'button', text: '暂停监听' })
      : null;
    row1.append(statusDot, statusText);
    if (captureBtn) row1.appendChild(captureBtn);
    row1.appendChild(el('span', { class: 'apicap-spacer' }));

    const domainButton = el('button', {
      class: 'apicap-btn', type: 'button', text: '域名: 全部',
    });
    const domainMenu = el('div', { class: 'apicap-domain-menu apicap-hidden' });
    const domainTools = el('div', { class: 'apicap-domain-tools' });
    const modeMainBtn = el('button', { class: 'apicap-mode-btn', type: 'button', text: '主域名' });
    const modeHostBtn = el('button', { class: 'apicap-mode-btn', type: 'button', text: '完整域名' });
    const domainAllBtn = el('button', { class: 'apicap-link', type: 'button', text: '全选' });
    const domainNoneBtn = el('button', { class: 'apicap-link', type: 'button', text: '清空' });
    const domainList = el('div', { class: 'apicap-domain-list' });
    domainTools.append(modeMainBtn, modeHostBtn, el('span', { class: 'apicap-spacer' }), domainAllBtn, domainNoneBtn);
    domainMenu.append(domainTools, domainList);
    const domainWrap = el('div', { class: 'apicap-domain-wrap' }, [domainButton, domainMenu]);
    row1.appendChild(domainWrap);

    const urlInput = el('input', {
      class: 'apicap-input', type: 'text', placeholder: 'URL 关键字', title: '按 URL 关键字过滤',
    });
    row1.appendChild(urlInput);

    const staticCb = el('input', { type: 'checkbox', id: 'apicap-static' });
    const secretsCb = el('input', { type: 'checkbox', id: 'apicap-secrets' });
    const dedupeCb = el('input', { type: 'checkbox', id: 'apicap-dedupe' });
    row1.append(
      el('label', { class: 'apicap-check', for: 'apicap-static' }, [staticCb, '含静态资源']),
      el('label', { class: 'apicap-check', for: 'apicap-secrets' }, [secretsCb, '携带 Cookie/Auth']),
      el('label', { class: 'apicap-check', for: 'apicap-dedupe' }, [dedupeCb, '去重'])
    );

    const row2 = el('div', { class: 'apicap-row' });
    const groupCb = el('input', { type: 'checkbox', id: 'apicap-group' });
    row2.appendChild(el('label', { class: 'apicap-check', for: 'apicap-group' }, [groupCb, '按接口合并']));
    const formatSelect = el('select', { class: 'apicap-select', title: '导出格式' });
    for (const key of Object.keys(formats.formats)) {
      formatSelect.appendChild(el('option', { value: key, text: formats.formats[key].label }));
    }
    const exportBtn = el('button', {
      class: 'apicap-btn apicap-btn-primary', type: 'button', text: '导出',
    });
    const curlSelect = el('select', { class: 'apicap-select apicap-select-sm', title: 'cURL 终端格式' });
    for (const [value, label] of [['bash', 'bash'], ['cmd', 'cmd'], ['powershell', 'PowerShell']]) {
      curlSelect.appendChild(el('option', { value, text: label }));
    }
    const copyCurlBtn = el('button', { class: 'apicap-btn', type: 'button', text: '复制 cURL' });
    const clearBtn = el('button', { class: 'apicap-btn apicap-btn-danger', type: 'button', text: '清空' });
    const statsSpan = el('span', { class: 'apicap-stats' });
    row2.append(formatSelect, exportBtn, curlSelect, copyCurlBtn, el('span', { class: 'apicap-spacer' }), statsSpan, clearBtn);
    toolbar.append(row1, row2);

    // ---- 表格 ----
    const allCb = el('input', { type: 'checkbox', class: 'apicap-all-check', title: '全选当前视图' });
    const thead = el('thead', {}, el('tr', {}, [
      el('th', { class: 'apicap-col-check' }, allCb),
      el('th', { class: 'apicap-col-method', text: '方法' }),
      el('th', { text: 'URL' }),
      el('th', { class: 'apicap-col-status', text: '状态' }),
      el('th', { class: 'apicap-col-time', text: '时间' }),
      el('th', { class: 'apicap-col-dup', text: '重复' }),
    ]));
    const tbody = el('tbody');
    const table = el('table', { class: 'apicap-table' }, [thead, tbody]);
    const tableWrap = el('div', { class: 'apicap-table-wrap' }, table);

    // ---- 详情侧栏 ----
    const detailTitle = el('strong', { class: 'apicap-detail-title', text: '请求详情' });
    const copyOneBtn = el('button', { class: 'apicap-btn apicap-btn-sm', type: 'button', text: '复制 cURL' });
    const copyJsonBtn = el('button', { class: 'apicap-btn apicap-btn-sm', type: 'button', text: '复制 JSON' });
    const closeBtn = el('button', { class: 'apicap-close', type: 'button', text: '×' });
    const detailsHead = el('div', { class: 'apicap-details-head' },
      [detailTitle, el('span', { class: 'apicap-spacer' }), copyOneBtn, copyJsonBtn, closeBtn]);

    const tabsBar = el('div', { class: 'apicap-tabs' });
    const tabDefs = [
      ['general', '概览'], ['reqHeaders', '请求头'], ['payload', 'Payload'],
      ['resHeaders', '响应头'], ['response', '响应体'],
    ];
    const tabButtons = {};
    const tabPanels = {};
    for (const [key, label] of tabDefs) {
      const btn = el('button', {
        class: 'apicap-tab' + (key === activeTab ? ' active' : ''),
        type: 'button', text: label,
      });
      tabButtons[key] = btn;
      tabsBar.appendChild(btn);
      const pre = el('pre', { class: 'apicap-code' });
      const panel = el('div', {
        class: 'apicap-tab-panel' + (key === activeTab ? '' : ' apicap-hidden'),
      }, pre);
      tabPanels[key] = pre;
      btn.addEventListener('click', () => {
        activeTab = key;
        for (const k of Object.keys(tabButtons)) {
          tabButtons[k].classList.toggle('active', k === key);
          tabPanels[k].parentNode.classList.toggle('apicap-hidden', k !== key);
        }
      });
    }

    const details = el('div', { class: 'apicap-details apicap-hidden' }, [
      detailsHead, tabsBar, ...tabDefs.map(([key]) => tabPanels[key].parentNode),
    ]);

    const toast = el('div', { class: 'apicap-toast' });
    container.append(toolbar, tableWrap, details, toast);
    host.appendChild(container);

    function showToast(message) {
      toast.textContent = message;
      toast.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toast.classList.remove('show'), 1800);
    }

    function visibleRecords() {
      return model.filterRecords(store.getRecords(), {
        domains: new Set(selectedDomains),
        domainMode: store.getSettings().domainMode || 'main',
        urlContains: urlInput.value,
        includeStatic: staticCb.checked,
      });
    }

    function selectedRecords() {
      return visibleRecords().filter((r) => !deselected.has(r.id));
    }

    function persistSettings(patch) {
      for (const key of Object.keys(patch)) store.setSetting(key, patch[key]);
    }

    function currentDomains() {
      return model.extractDomains(store.getRecords(), {
        main: (store.getSettings().domainMode || 'main') === 'main',
      });
    }

    function renderDomainMenu(domains) {
      const signature = domains.join('\u0000') + '|' + [...selectedDomains].sort().join('\u0000');
      if (signature === domainSignature) return;
      domainSignature = signature;
      domainList.innerHTML = '';
      if (!domains.length) {
        domainList.appendChild(el('div', { class: 'apicap-empty-hint', text: '暂无域名' }));
        return;
      }
      for (const domain of domains) {
        const cb = el('input', {
          type: 'checkbox',
          checked: selectedDomains.size === 0 || selectedDomains.has(domain),
        });
        cb.dataset.domain = domain;
        const label = el('label', { class: 'apicap-domain-item' }, [cb, domain]);
        domainList.appendChild(label);
      }
    }

    function syncDomainSelection() {
      const all = currentDomains();
      if (!all.length) {
        selectedDomains.clear();
        return;
      }
      if (selectedDomains.size === all.length) selectedDomains.clear();
      domainSignature = '';
    }

    function showDetails(record) {
      detailTitle.textContent = record.method + ' ' + record.url;
      detailTitle.title = record.url;
      const count = record.duplicateCount || 1;
      tabPanels.general.textContent = [
        'URL: ' + record.url,
        '方法: ' + record.method,
        '类型: ' + (record.resourceType || 'other') + (record.metaOnly ? '（仅元信息）' : ''),
        '状态: ' + (record.lastStatus == null ? '-' : record.lastStatus) + ' ' + (record.statusText || ''),
        '首次抓取: ' + (record.startedAt ? new Date(record.startedAt).toLocaleString('zh-CN') : '-'),
        '最近抓取: ' + (record.lastSeenAt ? new Date(record.lastSeenAt).toLocaleString('zh-CN') : '-'),
        '重复次数: ' + count,
        '耗时: ' + (record.duration == null ? '-' : record.duration + ' ms'),
        record.error ? '错误: ' + record.error : '',
      ].filter(Boolean).join('\n');
      tabPanels.reqHeaders.textContent = headersText(record.requestHeaders);
      tabPanels.payload.textContent = formatText(bodyText(record.requestBody));
      tabPanels.resHeaders.textContent = headersText(record.responseHeaders);
      tabPanels.response.textContent = formatText(record.responseBody);
    }

    function render() {
      const records = store.getRecords();
      const settings = store.getSettings();
      const visible = visibleRecords();
      const capturing = typeof pf.isCapturing === 'function' ? pf.isCapturing() : true;
      statusText.textContent = capturing ? '监听中' : '已暂停';
      statusDot.classList.toggle('paused', !capturing);
      if (captureBtn) captureBtn.textContent = capturing ? '暂停监听' : '开始监听';

      formatSelect.value = settings.format || 'postman';
      curlSelect.value = settings.curlFormat || 'bash';
      secretsCb.checked = !!settings.includeSecrets;
      dedupeCb.checked = settings.dedupe !== false;
      groupCb.checked = settings.groupByEndpoint !== false;
      staticCb.checked = !!settings.includeStatic;

      const mode = store.getSettings().domainMode || 'main';
      modeMainBtn.classList.toggle('active', mode === 'main');
      modeHostBtn.classList.toggle('active', mode !== 'main');
      const domains = currentDomains();
      syncDomainSelection();
      renderDomainMenu(domains);
      domainButton.textContent = (mode === 'main' ? '主域名: ' : '域名: ')
        + (selectedDomains.size ? `${selectedDomains.size} 个` : '全部');
      domainMenu.classList.toggle('apicap-hidden', !domainMenuOpen);

      const frag = document.createDocumentFragment();
      for (const r of visible) {
        const tr = el('tr', { class: r.id === activeId ? 'active' : '' });
        tr.dataset.id = r.id;
        const cb = el('input', { type: 'checkbox', checked: !deselected.has(r.id) });
        cb.className = 'apicap-row-check';
        cb.dataset.id = r.id;
        const status = r.lastStatus == null ? r.status : r.lastStatus;
        const dup = r.duplicateCount || 1;
        tr.append(
          el('td', { class: 'apicap-col-check' }, cb),
          el('td', { class: 'apicap-col-method' }, el('span', {
            class: 'apicap-method ' + methodClass(r.method), text: r.method,
          })),
          el('td', {}, el('span', { class: 'apicap-url', text: r.url, title: r.url })),
          el('td', { class: 'apicap-col-status ' + statusClass(status) },
            el('span', { text: status == null ? '…' : String(status) })),
          el('td', { class: 'apicap-col-time', text: timeText(r.startedAt) }),
          el('td', { class: 'apicap-col-dup' },
            dup > 1 ? el('span', { class: 'apicap-dup', text: '×' + dup }) : '')
        );
        frag.appendChild(tr);
      }
      tbody.innerHTML = '';
      tbody.appendChild(frag);

      const selCount = visible.filter((r) => !deselected.has(r.id)).length;
      allCb.checked = visible.length > 0 && selCount === visible.length;
      allCb.indeterminate = selCount > 0 && selCount < visible.length;
      const stats = store.stats();
      statsSpan.textContent = `唯一 ${stats.unique} / 合并 ${stats.merged} / 共 ${stats.total} 次 · 显示 ${visible.length}`;

      const active = records.find((r) => r.id === activeId);
      details.classList.toggle('apicap-hidden', !active);
      if (active) showDetails(active);
    }

    function scheduleRender() {
      if (raf) return;
      const run = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout;
      raf = run(() => { raf = null; render(); });
    }

    // ---- 事件 ----
    if (captureBtn) captureBtn.addEventListener('click', () => {
      pf.toggleCapture();
      render();
    });

    domainButton.addEventListener('click', () => {
      domainMenuOpen = !domainMenuOpen;
      render();
    });
    function setDomainMode(mode) {
      if ((store.getSettings().domainMode || 'main') === mode) return;
      selectedDomains.clear();
      persistSettings({ domainMode: mode, domains: [] });
      render();
    }
    modeMainBtn.addEventListener('click', () => setDomainMode('main'));
    modeHostBtn.addEventListener('click', () => setDomainMode('host'));
    document.addEventListener('click', (e) => {
      if (!domainMenuOpen) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
      if (path.indexOf(domainWrap) === -1) {
        domainMenuOpen = false;
        render();
      }
    });
    domainAllBtn.addEventListener('click', () => {
      selectedDomains.clear();
      persistSettings({ domains: [] });
      render();
    });
    domainNoneBtn.addEventListener('click', () => {
      selectedDomains.clear();
      for (const d of currentDomains()) selectedDomains.add(d);
      persistSettings({ domains: [...selectedDomains] });
      render();
    });
    domainList.addEventListener('change', (e) => {
      const cb = e.target;
      if (!cb || !cb.dataset.domain) return;
      const domain = cb.dataset.domain;
      if (selectedDomains.size === 0) {
        for (const d of currentDomains()) selectedDomains.add(d);
      }
      if (cb.checked) selectedDomains.add(domain);
      else selectedDomains.delete(domain);
      syncDomainSelection();
      persistSettings({ domains: [...selectedDomains] });
      render();
    });

    urlInput.addEventListener('input', scheduleRender);
    staticCb.addEventListener('change', () => {
      persistSettings({ includeStatic: staticCb.checked });
      scheduleRender();
    });
    secretsCb.addEventListener('change', () => {
      persistSettings({ includeSecrets: secretsCb.checked });
      scheduleRender();
    });
    dedupeCb.addEventListener('change', () => {
      persistSettings({ dedupe: dedupeCb.checked });
      scheduleRender();
    });
    groupCb.addEventListener('change', () => persistSettings({ groupByEndpoint: groupCb.checked }));
    formatSelect.addEventListener('change', () => persistSettings({ format: formatSelect.value }));
    curlSelect.addEventListener('change', () => persistSettings({ curlFormat: curlSelect.value }));

    allCb.addEventListener('change', () => {
      const visible = visibleRecords();
      for (const r of visible) {
        if (allCb.checked) deselected.delete(r.id);
        else deselected.add(r.id);
      }
      render();
    });
    tbody.addEventListener('change', (e) => {
      const cb = e.target;
      if (!cb || !cb.classList.contains('apicap-row-check')) return;
      if (cb.checked) deselected.delete(cb.dataset.id);
      else deselected.add(cb.dataset.id);
      render();
    });
    tbody.addEventListener('click', (e) => {
      if (e.target.closest('input')) return;
      const tr = e.target.closest('tr');
      if (!tr) return;
      activeId = tr.dataset.id;
      render();
    });

    exportBtn.addEventListener('click', () => {
      const selected = selectedRecords();
      if (!selected.length) return showToast('没有选中的请求');
      const out = formats.exportSnapshot(selected, {
        format: formatSelect.value,
        includeSecrets: secretsCb.checked,
        curlFormat: curlSelect.value,
        groupByEndpoint: groupCb.checked,
        base: window.location.href,
        name: 'API Capture',
      });
      download(out.text, out.filename, out.mime);
      showToast(`已导出 ${selected.length} 条 · ${formats.formats[out.format].label}`);
    });

    function copyCurlFor(list) {
      if (!list.length) return showToast('没有选中的请求');
      const text = converters.toCurlAll(list, {
        format: curlSelect.value,
        includeSecrets: secretsCb.checked,
      });
      Promise.resolve(clipboard(text)).then(
        () => showToast(`已复制 ${list.length} 条 cURL`),
        () => showToast('复制失败，请检查剪贴板权限')
      );
    }
    copyCurlBtn.addEventListener('click', () => copyCurlFor(selectedRecords()));
    copyOneBtn.addEventListener('click', () => {
      const active = store.getRecords().find((r) => r.id === activeId);
      if (active) copyCurlFor([active]);
    });
    copyJsonBtn.addEventListener('click', () => {
      const active = store.getRecords().find((r) => r.id === activeId);
      if (!active) return;
      Promise.resolve(clipboard(JSON.stringify(active, null, 2))).then(
        () => showToast('已复制原始 JSON'),
        () => showToast('复制失败，请检查剪贴板权限')
      );
    });
    closeBtn.addEventListener('click', () => {
      activeId = null;
      render();
    });
    clearBtn.addEventListener('click', () => {
      if (!store.getRecords().length) return;
      if (!window.confirm('清空全部抓取记录？')) return;
      deselected.clear();
      selectedDomains.clear();
      activeId = null;
      domainSignature = '';
      store.clear();
      render();
    });

    store.subscribe(scheduleRender);
    render();
    return { render, container };
  }

  api.ui = { mountUI };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);

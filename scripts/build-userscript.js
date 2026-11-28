'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const coreFiles = [
  'core/converters.js',
  'core/model.js',
  'core/dedupe.js',
  'core/store.js',
  'core/formats.js',
  'core/ui.js',
];

function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}

const header = [
  '// ==UserScript==',
  '// @name         API Capture Toolkit - 抓取并导出 Postman JSON',
  '// @namespace    https://local/api-capture-toolkit',
  '// @version      0.1.1',
  '// @description  抓取 fetch/XHR，默认导出 Postman v2.1 JSON；支持域名多选、去重、脱敏与可拖拽悬浮面板。',
  '// @match        *://*/*',
  '// @noframes',
  '// @grant        GM_getValue',
  '// @grant        GM_setValue',
  '// @grant        GM_setClipboard',
  '// @grant        unsafeWindow',
  '// @run-at       document-start',
  '// ==/UserScript==',
].join('\n');

const css = read('core/ui.css');
const sources = coreFiles.map(read);
const adapter = read('hosts/userscript/adapter.js');
const bundle = [
  header,
  '(function () {',
  "'use strict';",
  'globalThis.__APICAP_CSS__ = ' + JSON.stringify(css) + ';',
  ...sources,
  adapter,
  '})();',
  '',
].join('\n');

if (/\brequire\s*\(/.test(bundle)) {
  throw new Error('用户脚本包中不应出现 require() 调用');
}

const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });
const output = path.join(distDir, 'api-capture.user.js');
fs.writeFileSync(output, bundle, 'utf8');
console.log('已生成 ' + path.relative(root, output) + ' (' + bundle.length + ' 字节)');

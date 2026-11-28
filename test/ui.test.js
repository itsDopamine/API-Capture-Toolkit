'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = {};
    this.classList = {
      toggle() {}, add() {}, remove() {}, contains() { return false; },
    };
    this.value = '';
    this.checked = false;
    this.textContent = '';
    this.title = '';
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...children) {
    for (const child of children) this.appendChild(child);
  }
  addEventListener() {}
  setAttribute(name, value) { this[name] = value; }
  remove() {}
  closest() { return null; }
}

global.document = {
  body: new FakeElement('body'),
  createElement: (tag) => new FakeElement(tag),
  createTextNode: (text) => ({ nodeType: 3, textContent: text }),
  createDocumentFragment: () => new FakeElement('fragment'),
  addEventListener() {},
};
global.window = { confirm: () => true };
global.navigator = {};
global.requestAnimationFrame = (fn) => fn();

require('../core/converters.js');
require('../core/model.js');
require('../core/dedupe.js');
require('../core/store.js');
require('../core/formats.js');
const api = require('../core/ui.js');

test('mountUI 把面板挂到传入的宿主节点', () => {
  const host = new FakeElement('div');
  const store = api.store.createStore();
  store.add({
    method: 'GET', url: 'https://a.com/api', resourceType: 'xhr',
    requestHeaders: [], requestBody: { kind: 'none' }, status: 200,
    startedAt: 1700000000000,
  });
  const mounted = api.ui.mountUI({ root: host, store, platform: {} });
  assert.equal(host.children.length, 1);
  assert.equal(mounted.container.className, 'apicap-root');
  assert.equal(host.children[0], mounted.container);
  assert.equal(typeof mounted.render, 'function');
});

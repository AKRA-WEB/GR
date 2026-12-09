'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto: crypto } = require('node:crypto');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const versionJson = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8'));
const dateDisplaySource = fs.readFileSync(path.join(root, 'js', 'bm-date-display.js'), 'utf8');
const uxSource = fs.readFileSync(path.join(root, 'js', 'gr-receiving-ux.js'), 'utf8');
const clientSource = fs.readFileSync(path.join(root, 'js', 'supabase-gr-client.js'), 'utf8');
const dashboardSource = fs.readFileSync(path.join(root, 'js', 'gr-dashboard-v2.js'), 'utf8');
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).filter(s => s.trim());

function makePoItem(overrides = {}) {
  return {
    id: overrides.uid || '10000000-0000-4000-8000-000000000001',
    uid: overrides.uid || '10000000-0000-4000-8000-000000000001',
    rowNumber: overrides.rowNumber || 1,
    refPrUid: 'BILL-ORDERED-01',
    poId: '20000000-0000-4000-8000-000000000001',
    poNumber: 'PO-20261209-01',
    vendor: 'บริษัท ตัวอย่าง จำกัด',
    poDate: '09/12/2026',
    warehouse: 'W1',
    sku: 'SKU-001',
    product: 'แป้งสาลี',
    quantity: 50,
    poQty: 50,
    unit: 'ลัง',
    status: 'Pending GR',
    displayStatus: 'Pending GR',
    receivingEventId: '',
    grQty: '',
    locIn: '',
    exp: '',
    noExpiry: false,
    lotCode: '',
    oldStock: '',
    oldStockByWarehouse: null,
    ata: '',
    receiverName: '',
    remark: '',
    ...overrides
  };
}

function createDomRuntime(session, pendingPOs = []) {
  const nodes = new Map();
  const storage = new Map();
  const spokenTexts = [];
  let rows = [];
  let doc;

  function parseTagAttributes(attrStr) {
    const attrs = new Map();
    const dataset = {};
    for (const match of attrStr.matchAll(/([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*"([^"]*)"/g)) {
      const name = match[1];
      const val = match[2];
      attrs.set(name, val);
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        dataset[key] = val;
      }
    }
    return { attrs, dataset };
  }

  function makeElement(id = '', tag = 'div') {
    let markup = '';
    let fields = [];
    let classes = new Set(id === 'receiving-list-view' ? [] : ['hidden']);
    const attrs = new Map();
    const listeners = {};
    let datasetObj = {};

    const node = {
      id,
      tagName: tag.toUpperCase(),
      get _fields() { return fields; },
      get dataset() { return datasetObj; },
      set dataset(next) { datasetObj = next || {}; },
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      innerText: '',
      textContent: '',
      children: [],
      style: {},
      parentElement: null,
      get ownerDocument() { return doc; },
      set ownerDocument(_) {},
      get firstChild() { return this.children[0] || null; },
      append(...items) { items.forEach(item => this.appendChild(item)); },
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: n => classes.has(n),
        toggle: (n, force) => {
          const next = force ?? !classes.has(n);
          if (next) classes.add(n); else classes.delete(n);
          return next;
        }
      },
      set className(v) {
        classes = new Set(String(v || '').split(/\s+/).filter(Boolean));
      },
      get className() { return [...classes].join(' '); },
      set innerHTML(v) {
        markup = String(v || '');
        fields = [];
        this.children = [];
        if (id === 'r-items-container') {
          const starts = [...markup.matchAll(/<div\b[^>]*class="[^"]*\bpo-item-row\b[^"]*"[^>]*>/g)];
          rows = starts.map((m, idx) => {
            const parsed = parseTagAttributes(m[0]);
            const row = makeElement('', 'div');
            row.className = parsed.attrs.get('class') || 'po-item-row';
            row.dataset = parsed.dataset;
            for (const [k, val] of parsed.attrs.entries()) row.setAttribute(k, val);
            row.innerHTML = markup.slice(m.index + m[0].length, starts[idx + 1]?.index ?? markup.length);
            row.parentElement = this;
            return row;
          });
          this.children = rows;
          return;
        }
        for (const m of markup.matchAll(/<(input|select|button|div|span|textarea|fieldset|p)\b([^>]*)>/g)) {
          const attrStr = m[2];
          const parsed = parseTagAttributes(attrStr);
          const fieldId = parsed.attrs.get('id') || '';
          const field = makeElement(fieldId, m[1]);
          field.className = parsed.attrs.get('class') || '';
          field.value = parsed.attrs.get('value') || '';
          field.checked = /\bchecked\b/.test(attrStr);
          field.disabled = /\bdisabled\b/.test(attrStr);
          field.dataset = parsed.dataset;
          for (const [k, val] of parsed.attrs.entries()) field.setAttribute(k, val);
          if (m[1] === 'select') {
            const closeIdx = markup.indexOf('</select>', m.index);
            const content = closeIdx > -1 ? markup.slice(m.index + m[0].length, closeIdx) : '';
            const opts = [...content.matchAll(/<option value="([^"]*)"([^>]*)>/g)];
            field.value = (opts.find(o => /\bselected\b/.test(o[2])) || opts[0])?.[1] || '';
          }
          if (m[1] === 'div' || m[1] === 'span' || m[1] === 'p' || m[1] === 'button') {
            const tokenRe = new RegExp(`<${m[1]}\\b[^>]*>|</${m[1]}>`, 'gi');
            tokenRe.lastIndex = m.index + m[0].length;
            let depth = 1;
            let tok;
            while ((tok = tokenRe.exec(markup)) !== null) {
              if (tok[0].startsWith('</')) depth--;
              else depth++;
              if (depth === 0) {
                field.textContent = markup.slice(m.index + m[0].length, tok.index).replace(/<[^>]+>/g, '');
                break;
              }
            }
          }
          field.parentElement = this;
          fields.push(field);
          if (fieldId) nodes.set(fieldId, field);
        }
      },
      get innerHTML() { return markup; },
      appendChild(child) {
        if (child.parentElement && child.parentElement !== this) {
          child.parentElement.children = child.parentElement.children.filter(c => c !== child);
        }
        child.parentElement = this;
        if (!this.children.includes(child)) this.children.push(child);
        return child;
      },
      insertAdjacentElement(_pos, child) {
        return (this.parentElement || this).appendChild(child);
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter(c => c !== this);
        }
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const selectors = sel.split(',').map(s => s.trim()).filter(Boolean);
        const pool = [];
        const walk = list => {
          for (const item of list) {
            pool.push(item);
            if (item._fields?.length) walk(item._fields);
            if (item.children?.length) walk(item.children);
          }
        };
        if (id === 'r-items-container') walk(rows);
        else walk([...fields, ...this.children]);
        const unique = [...new Set(pool)];
        return unique.filter(el => selectors.some(s => {
          if (s.includes(':not(')) {
            const base = s.split(':not(')[0].trim();
            if (base.startsWith('.')) return el.classList.contains(base.slice(1));
          }
          if (s.startsWith('#')) return el.id === s.slice(1);
          if (s.startsWith('.')) return el.classList.contains(s.slice(1));
          if (s.startsWith('[') && s.endsWith(']')) return el.hasAttribute?.(s.slice(1, -1));
          return el.tagName === s.toUpperCase();
        }));
      },
      closest(sel) {
        if (sel === 'form') return nodes.get('form-receiving') || this.parentElement;
        return this.parentElement;
      },
      contains(target) { return this === target || this.children.some(c => c.contains?.(target)); },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      focus() {},
      scrollIntoView() {}
    };
    return node;
  }

  const getEl = id => {
    if (!nodes.has(id)) nodes.set(id, makeElement(id));
    return nodes.get(id);
  };

  const formEl = getEl('form-receiving');
  const itemsContainer = getEl('r-items-container');
  const summaryEl = getEl('gr-receiving-summary');
  formEl.appendChild(itemsContainer);
  formEl.appendChild(summaryEl);
  formEl.appendChild(getEl('r-ata'));
  formEl.appendChild(getEl('r-receiver'));
  formEl.appendChild(getEl('r-remark'));

  const listView = getEl('receiving-list-view');
  listView.classList.remove('hidden');
  const detailView = getEl('receiving-detail-view');
  detailView.classList.add('hidden');

  doc = {
    visibilityState: 'visible',
    activeElement: null,
    hasFocus: () => true,
    body: makeElement('body', 'body'),
    head: makeElement('head', 'head'),
    getElementById(id) {
      if (id === 'lift-fee-container') return null;
      return getEl(id);
    },
    createElement(tag) {
      const el = makeElement('', tag);
      el.ownerDocument = doc;
      return el;
    },
    querySelector(sel) {
      if (sel === '#gr-receiving-summary') return summaryEl;
      return formEl.querySelector(sel) || null;
    },
    querySelectorAll(sel) {
      if (sel === 'main > section') return [listView, detailView, getEl('delivery-plan-view'), getEl('vendor-leadtime-view')];
      if (sel === '.po-item-row') return rows;
      if (sel === '.extra-item-row') return [];
      if (sel === '.po-item-row input') return rows.flatMap(r => r.querySelectorAll('input'));
      if (sel === '.po-item-row select, .po-item-row .po-split-btn') return rows.flatMap(r => r.querySelectorAll('select, .po-split-btn'));
      if (sel === '.po-no-expiry, .ex-no-expiry') return rows.flatMap(r => r.querySelectorAll('.po-no-expiry'));
      return [];
    },
    addEventListener() {}
  };

  const win = {
    appSession: session,
    currentUser: session?.name || 'Staff',
    location: { search: '', hostname: 'akra-web.github.io', pathname: '/GR/', href: 'https://akra-web.github.io/GR/' },
    addEventListener() {},
    scrollTo() {},
    matchMedia: () => ({ matches: true }),
    speechSynthesis: {
      cancel() {},
      getVoices: () => [{ lang: 'th-TH' }],
      speak(utterance) { spokenTexts.push(utterance.text); }
    }
  };

  class FakeUtterance {
    constructor(text) {
      this.text = text;
      this.lang = '';
      this.rate = 1;
      this.voice = null;
    }
  }

  const context = vm.createContext({
    crypto,
    console: { log() {}, warn() {}, error() {} },
    Date,
    window: win,
    self: win,
    document: doc,
    SpeechSynthesisUtterance: FakeUtterance,
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
      get length() { return storage.size; },
      key: i => [...storage.keys()][i]
    },
    navigator: { onLine: true },
    URL,
    URLSearchParams,
    AbortController,
    TypeError,
    Error,
    Promise,
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    setInterval() {},
    lucide: { createIcons() {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ version: versionJson.version }) })
  });

  vm.runInContext(dateDisplaySource, context);
  vm.runInContext(clientSource, context);
  vm.runInContext(uxSource, context);
  for (const script of scripts) vm.runInContext(script, context);
  vm.runInContext(dashboardSource, context);
  vm.runInContext('AppVersionGuard.blockIfStale = async () => false; checkAppVersion = async () => true;', context);
  context.showNotification = () => {};
  context.loadGRProductsBackground = () => {};
  context.loadGRDeliveryPlanningBackground = () => {};
  context.initExpiryInputPreview = () => {};
  context.syncNoExpiryControl = () => {};

  context.appData = { grSchemaVersion: 2, pendingPOs: structuredClone(pendingPOs), products: [] };
  context.groupPendingPOs();
  context.renderPOListForReceiving();

  return {
    context,
    getEl,
    rows: () => rows,
    spokenTexts,
    openFirstBill() {
      context.openReceivingDetail(0);
    }
  };
}

test('inline scripts compile cleanly and CURRENT_VERSION matches version.json (20261209.02)', () => {
  assert.ok(scripts.length > 0, 'index.html must include inline scripts');
  scripts.forEach((code, idx) => {
    assert.doesNotThrow(() => new vm.Script(code, { filename: `inline-script-${idx + 1}.js` }));
  });
  const currentVersionMatch = html.match(/const\s+CURRENT_VERSION\s*=\s*["']([^"']+)["']/);
  assert.ok(currentVersionMatch, 'CURRENT_VERSION must exist in index.html');
  assert.equal(currentVersionMatch[1], '20261209.02');
  assert.equal(versionJson.version, '20261209.02');
  assert.equal(currentVersionMatch[1], versionJson.version);
});

for (const staffCase of [
  { label: 'AKRA staff with receiveGR', session: { id: '101', name: 'Staff AKRA', roles: ['AKRA'], perms: { 'app-gr': ['receiveGR'] }, token: 'tok' } },
  { label: 'WAREHOUSE staff with receiveGR', session: { id: '102', name: 'Staff WH', roles: ['WAREHOUSE'], perms: { 'app-gr': ['receiveGR'] }, token: 'tok' } }
]) {
  for (const payloadCase of [
    { label: 'server omitted ordered qty (null)', itemOverrides: { quantity: null, poQty: null } },
    { label: 'defensive client hiding when quantity: 50 present', itemOverrides: { quantity: 50, poQty: 50 } }
  ]) {
    test(`regular staff (${staffCase.label}, ${payloadCase.label}) never sees ordered quantity`, () => {
      const rt = createDomRuntime(staffCase.session, [makePoItem(payloadCase.itemOverrides)]);
      assert.equal(rt.context.canViewOrderedQuantity(), false);

      const cardItems = rt.getEl('po-list-container').querySelectorAll('.gr-bill-card__item').map(el => el.textContent.trim());
      assert.equal(cardItems.length, 1);
      assert.match(cardItems[0], /แป้งสาลี/);
      assert.match(cardItems[0], /\(ลัง\)/);
      assert.doesNotMatch(cardItems[0], /\b50\b|\(0 ลัง\)|\(50 ลัง\)/);

      rt.openFirstBill();
      const itemsHtml = rt.getEl('r-items-container').innerHTML;
      assert.equal(rt.getEl('r-items-container').querySelectorAll('.po-ordered-qty').length, 0);
      assert.doesNotMatch(itemsHtml, /สั่งมา:/);

      const row = rt.rows()[0];
      assert.ok(row, 'receiving form must render .po-item-row');
      assert.equal(row.hasAttribute('data-ordered'), false);
      assert.equal(row.dataset.ordered, undefined);

      const audioBtn = row.querySelector('.gr-item-audio');
      assert.equal(audioBtn.dataset.text, 'แป้งสาลี');
      assert.doesNotMatch(audioBtn.dataset.text, /50|จำนวน/);

      row.querySelector('.po-qty').value = '12';
      rt.context.window.GrReceivingUX.refreshSummary(rt.getEl('form-receiving'));
      const summary = row.querySelector('.gr-destination-summary').textContent;
      assert.match(summary, /รับ 12/);
      assert.match(summary, /รวมรับครั้งนี้ 12 ลัง/);
      assert.doesNotMatch(summary, /สั่ง|ยังเหลือ|รับเกิน|รับครบ|50/);

      rt.context.readAllPOItems();
      assert.equal(rt.spokenTexts.length, 1);
      assert.match(rt.spokenTexts[0], /รายการที่ 1\. แป้งสาลี\./);
      assert.doesNotMatch(rt.spokenTexts[0], /จำนวน|50/);
    });
  }
}

test('regular staff bill card omits empty parentheses when unit is missing', () => {
  const session = { id: '103', name: 'Staff', roles: ['AKRA'], perms: { 'app-gr': ['receiveGR'] }, token: 'tok' };
  const rt = createDomRuntime(session, [makePoItem({ quantity: 50, poQty: 50, unit: '' })]);
  const cardItems = rt.getEl('po-list-container').querySelectorAll('.gr-bill-card__item').map(el => el.textContent.trim());
  assert.equal(cardItems.length, 1);
  assert.match(cardItems[0], /แป้งสาลี/);
  assert.doesNotMatch(cardItems[0], /\(\)|\b50\b/);
});

for (const privilegedCase of [
  { label: 'ADMIN', session: { id: '201', name: 'Admin User', roles: ['ADMIN'], perms: { 'app-gr': ['receiveGR', 'approveGR'] }, token: 'tok' } },
  { label: 'SUPERVISOR', session: { id: '202', name: 'Supervisor User', roles: ['SUPERVISOR'], perms: { 'app-gr': ['receiveGR', 'approveGR'] }, token: 'tok' } }
]) {
  test(`privileged role (${privilegedCase.label}) sees ordered quantity, difference summary, and speech readout`, () => {
    const rt = createDomRuntime(privilegedCase.session, [makePoItem({ quantity: 50, poQty: 50, unit: 'ลัง' })]);
    assert.equal(rt.context.canViewOrderedQuantity(), true);

    const cardItems = rt.getEl('po-list-container').querySelectorAll('.gr-bill-card__item').map(el => el.textContent.trim());
    assert.equal(cardItems.length, 1);
    assert.match(cardItems[0], /\(50 ลัง\)/);

    rt.openFirstBill();
    const badges = rt.getEl('r-items-container').querySelectorAll('.po-ordered-qty');
    assert.equal(badges.length, 1);
    assert.match(badges[0].textContent, /สั่งมา:\s*50\s*ลัง/);

    const row = rt.rows()[0];
    assert.equal(row.getAttribute('data-ordered'), '50');
    assert.equal(row.dataset.ordered, '50');

    const audioBtn = row.querySelector('.gr-item-audio');
    assert.equal(audioBtn.dataset.text, 'แป้งสาลี จำนวน 50 ลัง');

    row.querySelector('.po-qty').value = '12';
    rt.context.window.GrReceivingUX.refreshSummary(rt.getEl('form-receiving'));
    const summary = row.querySelector('.gr-destination-summary').textContent;
    assert.match(summary, /สั่ง 50 ลัง · ยังเหลือ 38 ลัง/);

    rt.context.readAllPOItems();
    assert.equal(rt.spokenTexts.length, 1);
    assert.match(rt.spokenTexts[0], /รายการที่ 1\. แป้งสาลี จำนวน 50 ลัง\./);
  });
}

test('ADMIN defensive null check omits ordered quantity when quantity and poQty are null', () => {
  const adminSession = { id: '201', name: 'Admin User', roles: ['ADMIN'], perms: { 'app-gr': ['receiveGR', 'approveGR'] }, token: 'tok' };
  const rt = createDomRuntime(adminSession, [makePoItem({ quantity: null, poQty: null, unit: 'ลัง' })]);
  assert.equal(rt.context.canViewOrderedQuantity(), true);

  const cardItems = rt.getEl('po-list-container').querySelectorAll('.gr-bill-card__item').map(el => el.textContent.trim());
  assert.equal(cardItems.length, 1);
  assert.match(cardItems[0], /\(ลัง\)/);
  assert.doesNotMatch(cardItems[0], /\(0 ลัง\)/);

  rt.openFirstBill();
  const itemsHtml = rt.getEl('r-items-container').innerHTML;
  assert.equal(rt.getEl('r-items-container').querySelectorAll('.po-ordered-qty').length, 0);
  assert.doesNotMatch(itemsHtml, /สั่งมา:\s*0/);
  assert.equal(rt.rows()[0].hasAttribute('data-ordered'), false);
  assert.equal(rt.rows()[0].querySelector('.gr-item-audio').dataset.text, 'แป้งสาลี');

  rt.rows()[0].querySelector('.po-qty').value = '12';
  rt.context.window.GrReceivingUX.refreshSummary(rt.getEl('form-receiving'));
  const summary = rt.rows()[0].querySelector('.gr-destination-summary').textContent;
  assert.match(summary, /รับ 12/);
  assert.doesNotMatch(summary, /สั่ง|ยังเหลือ|รับเกิน|รับครบ/);

  rt.context.readAllPOItems();
  assert.equal(rt.spokenTexts.length, 1);
  assert.match(rt.spokenTexts[0], /รายการที่ 1\. แป้งสาลี\./);
  assert.doesNotMatch(rt.spokenTexts[0], /จำนวน|0/);
});

test('missing session fails closed and poQty fallback applies only to privileged roles', () => {
  const noSession = createDomRuntime(null, [makePoItem({ quantity: null, poQty: 50, unit: 'ลัง' })]);
  assert.equal(noSession.context.canViewOrderedQuantity(), false);
  assert.equal(noSession.context.resolveOrderedQuantity({ quantity: 50, poQty: 50 }), null);

  const staffPoQty = createDomRuntime(
    { id: '104', name: 'Staff', roles: ['AKRA'], perms: { 'app-gr': ['receiveGR'] }, token: 'tok' },
    [makePoItem({ quantity: null, poQty: 50, unit: 'ลัง' })]
  );
  const staffCard = staffPoQty.getEl('po-list-container').querySelectorAll('.gr-bill-card__item')[0].textContent.trim();
  assert.match(staffCard, /\(ลัง\)/);
  assert.doesNotMatch(staffCard, /\b50\b/);

  const supervisorPoQty = createDomRuntime(
    { id: '203', name: 'Supervisor', roles: ['SUPERVISOR'], perms: { 'app-gr': ['receiveGR', 'approveGR'] }, token: 'tok' },
    [makePoItem({ quantity: null, poQty: 50, unit: 'ลัง' })]
  );
  const supervisorCard = supervisorPoQty.getEl('po-list-container').querySelectorAll('.gr-bill-card__item')[0].textContent.trim();
  assert.match(supervisorCard, /\(50 ลัง\)/);
});

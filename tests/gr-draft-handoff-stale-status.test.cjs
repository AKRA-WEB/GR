'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto: crypto } = require('node:crypto');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const uxSource = fs.readFileSync(path.join(root, 'js', 'gr-receiving-ux.js'), 'utf8');
const clientSource = fs.readFileSync(path.join(root, 'js', 'supabase-gr-client.js'), 'utf8');
const dashboardSource = fs.readFileSync(path.join(root, 'js', 'gr-dashboard-v2.js'), 'utf8');
const inlineSource = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).join('\n');
const UX = require('../js/gr-receiving-ux.js');

const ITEM_UID = 'c98ad26a-b355-4ae6-a7a1-0d40418c1063';
const ITEM_UID_2 = 'd1111111-2222-4333-8444-555555555555';
const EVENT_DRAFT = 'f8f40609-1111-4222-8333-444444444444';

function makePoItem(overrides = {}) {
  return {
    id: overrides.uid || ITEM_UID,
    uid: overrides.uid || ITEM_UID,
    rowNumber: overrides.rowNumber || 1,
    refPrUid: 'BILL-587597',
    poId: '12727fd2-6df0-487d-be18-6d6669a1c470',
    poNumber: 'PO-DIR-587597',
    vendor: 'Vendor A',
    poDate: '07/12/2026',
    warehouse: 'W3',
    sku: 'FL01031603',
    product: 'แป้งสาลี',
    quantity: 400,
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

function createRuntime(options = {}) {
  const nodes = new Map();
  const storage = new Map();
  const notices = [];
  const docListeners = {};
  const winListeners = {};
  let rows = [];
  let serverPendingPOs = structuredClone(options.serverPendingPOs || []);
  let failActiveRead = false;
  let readCalls = 0;
  let bulkCalls = [];
  let bulkHandler = options.bulkHandler || (async () => ({ ok: true, status: 200, payload: { success: true } }));
  let canApprove = options.canApprove !== undefined ? options.canApprove : true;
  let currentTime = options.initialNow || 1_700_000_000_000;

  let doc;
  function makeElement(id = '', tag = 'div') {
    let markup = '';
    let fields = [];
    const classes = new Set(id === 'receiving-list-view' ? [] : ['hidden']);
    const attrs = new Map();
    const listeners = {};
    const node = {
      id,
      tagName: tag.toUpperCase(),
      dataset: {},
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
        classes.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach(n => classes.add(n));
      },
      get className() { return [...classes].join(' '); },
      set innerHTML(v) {
        markup = String(v || '');
        fields = [];
        this.children = [];
        if (id === 'r-items-container') {
          const starts = [...markup.matchAll(/<div\b[^>]*class="[^"]*\bpo-item-row\b[^"]*"[^>]*>/g)];
          rows = starts.map((m, idx) => {
            const row = makeElement('', 'div');
            row.className = 'po-item-row';
            row.dataset = {
              uid: m[0].match(/data-uid="([^"]*)"/)?.[1] || '',
              rownum: m[0].match(/data-rownum="([^"]*)"/)?.[1] || ''
            };
            row.innerHTML = markup.slice(m.index + m[0].length, starts[idx + 1]?.index ?? markup.length);
            return row;
          });
          this.children = rows;
          return;
        }
        for (const m of markup.matchAll(/<(input|select|button|div|span|textarea)\b([^>]*)>/g)) {
          const attrStr = m[2];
          const fieldId = attrStr.match(/\bid="([^"]*)"/)?.[1] || '';
          const field = makeElement(fieldId, m[1]);
          field.className = attrStr.match(/\bclass="([^"]*)"/)?.[1] || '';
          field.value = attrStr.match(/\bvalue="([^"]*)"/)?.[1] || '';
          field.checked = /\bchecked\b/.test(attrStr);
          field.disabled = /\bdisabled\b/.test(attrStr);
          if (m[1] === 'select') {
            const closeIdx = markup.indexOf('</select>', m.index);
            const content = closeIdx > -1 ? markup.slice(m.index + m[0].length, closeIdx) : '';
            const opts = [...content.matchAll(/<option value="([^"]*)"([^>]*)>/g)];
            field.value = (opts.find(o => /\bselected\b/.test(o[2])) || opts[0])?.[1] || '';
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
        child.parentElement = this.parentElement || this;
        if (this.parentElement) this.parentElement.children.push(child);
        else this.children.push(child);
        return child;
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter(c => c !== this);
        }
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const selectors = sel.split(',').map(s => s.trim());
        const pool = [];
        const walk = list => {
          for (const item of list) {
            pool.push(item);
            if (item.children?.length) walk(item.children);
          }
        };
        if (id === 'r-items-container') walk(rows);
        else walk([...fields, ...this.children]);
        const unique = [...new Set(pool)];
        return unique.filter(el => selectors.some(s => {
          if (s.startsWith('#')) return el.id === s.slice(1);
          if (s.startsWith('.')) return el.classList.contains(s.slice(1));
          if (s.startsWith('[') && s.endsWith(']')) return el.hasAttribute?.(s.slice(1, -1)) || Boolean(el.dataset?.[s.slice(6, -1)]);
          return el.tagName === s.toUpperCase();
        }));
      },
      closest() { return this.parentElement; },
      contains(target) { return this === target || this.children.some(c => c.contains?.(target)); },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      click() { (listeners.click || []).forEach(fn => fn({ preventDefault() {} })); if (typeof this.onclick === 'function') this.onclick({ preventDefault() {} }); },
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
  const dataLoader = getEl('data-loader');
  dataLoader.classList.add('hidden');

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
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); }
  };

  const userSession = {
    id: '260034',
    name: 'Staff Two',
    identityId: '20000000-0000-4000-8000-000000000002',
    sessionVersion: 1,
    authorizationRevision: 'rev-1',
    roles: canApprove ? ['ADMIN'] : ['WAREHOUSE'],
    perms: { 'app-gr': canApprove ? ['receiveGR', 'approveGR'] : ['receiveGR'] },
    token: 'staff-2-token'
  };

  const fakeDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [currentTime])); }
    static now() { return currentTime; }
  };

  const win = {
    appSession: userSession,
    currentUser: userSession.name,
    location: { search: '', hostname: 'akra-web.github.io', pathname: '/GR/', href: 'https://akra-web.github.io/GR/' },
    addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); },
    scrollTo() {},
    matchMedia: () => ({ matches: true })
  };

  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body || '{}');
    if (body.action === 'getInitialData') {
      readCalls++;
      if (failActiveRead) {
        return { ok: false, status: 500, json: async () => ({ success: false, reason: 'internal_error', message: 'read failed' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, grSchemaVersion: 2, pendingPOs: structuredClone(serverPendingPOs), products: [] })
      };
    }
    if (body.action === 'bulkReceivePO') {
      bulkCalls.push(structuredClone(body.data));
      const res = await bulkHandler(body.data, bulkCalls.length);
      return { ok: res.ok, status: res.status, json: async () => res.payload };
    }
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  };

  const context = vm.createContext({
    crypto,
    console: { log() {}, warn() {}, error() {} },
    Date: fakeDate,
    window: win,
    self: win,
    document: doc,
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
    fetch: fetchImpl
  });

  vm.runInContext(clientSource, context);
  vm.runInContext(uxSource, context);
  vm.runInContext(inlineSource, context);
  vm.runInContext(dashboardSource, context);
  vm.runInContext('AppVersionGuard.blockIfStale = async () => false; checkAppVersion = async () => true;', context);
  context.showNotification = (message, type) => notices.push({ message, type });
  context.loadGRProductsBackground = () => {};
  context.loadGRDeliveryPlanningBackground = () => {};
  context.initExpiryInputPreview = () => {};
  context.syncNoExpiryControl = () => {};

  const initialPendingPOs = structuredClone(options.initialPendingPOs || []);
  context.appData = { grSchemaVersion: 2, pendingPOs: initialPendingPOs, products: [] };
  context.setCache('CACHE_GR_ACTIVE_DATA_V4', context.appData);
  context.groupPendingPOs();
  context.renderPOListForReceiving();

  return {
    context,
    getEl,
    storage,
    notices,
    rows: () => rows,
    readCalls: () => readCalls,
    bulkCalls: () => bulkCalls,
    setServerPendingPOs: next => { serverPendingPOs = structuredClone(next); },
    setFailActiveRead: next => { failActiveRead = next; },
    setBulkHandler: fn => { bulkHandler = fn; },
    advanceTime: ms => { currentTime += ms; },
    emitDoc: (type, ev = {}) => (docListeners[type] || []).forEach(fn => fn(ev)),
    emitWin: (type, ev = {}) => (winListeners[type] || []).forEach(fn => fn(ev)),
    setVisibility: state => { doc.visibilityState = state; }
  };
}

test('pure helper resolveFreshReceivingGroup handles exact, transitioned, split, and missing outcomes', () => {
  assert.equal(typeof UX.resolveFreshReceivingGroup, 'function', 'GrReceivingUX.resolveFreshReceivingGroup must be exported');

  const pendingCard = {
    refPrUid: 'BILL-587597', poNumber: 'PO-DIR-587597', vendor: 'Vendor A', poDate: '07/12/2026', warehouse: 'W3',
    status: 'Pending GR', receivingEventId: null,
    items: [makePoItem({ uid: ITEM_UID, status: 'Pending GR' })]
  };
  const freshExact = { ...pendingCard, items: [makePoItem({ uid: ITEM_UID, status: 'Pending GR' })] };
  assert.equal(UX.resolveFreshReceivingGroup(pendingCard, [freshExact]).outcome, 'exact');

  const freshDraft = {
    ...pendingCard, status: 'Draft GR', receivingEventId: EVENT_DRAFT,
    items: [makePoItem({ uid: ITEM_UID, status: 'Draft GR', receivingEventId: EVENT_DRAFT, receiverName: 'เอี้ยง' })]
  };
  const transitioned = UX.resolveFreshReceivingGroup(pendingCard, [freshDraft]);
  assert.equal(transitioned.outcome, 'transitioned');
  assert.equal(transitioned.fromStatus, 'Pending GR');
  assert.equal(transitioned.toStatus, 'Draft GR');
  assert.equal(transitioned.group, freshDraft);

  const twoItemPending = {
    ...pendingCard,
    items: [makePoItem({ uid: ITEM_UID, status: 'Pending GR' }), makePoItem({ uid: ITEM_UID_2, rowNumber: 2, status: 'Pending GR' })]
  };
  const splitGroups = [
    { ...pendingCard, status: 'Draft GR', receivingEventId: EVENT_DRAFT, items: [makePoItem({ uid: ITEM_UID, status: 'Draft GR', receivingEventId: EVENT_DRAFT })] },
    { ...pendingCard, status: 'Pending GR', receivingEventId: null, items: [makePoItem({ uid: ITEM_UID_2, rowNumber: 2, status: 'Pending GR' })] }
  ];
  const split = UX.resolveFreshReceivingGroup(twoItemPending, splitGroups);
  assert.equal(split.outcome, 'split');
  assert.equal(split.groups.length, 2);

  assert.equal(UX.resolveFreshReceivingGroup(pendingCard, []).outcome, 'missing');
  const completedOnly = [{ ...pendingCard, status: 'GR Completed', items: [makePoItem({ uid: ITEM_UID, status: 'GR Completed' })] }];
  assert.equal(UX.resolveFreshReceivingGroup(pendingCard, completedOnly).outcome, 'missing');
});

test('pure helper parseReceivingConflictError parses structured and legacy conflict payloads into friendly Thai', () => {
  assert.equal(typeof UX.parseReceivingConflictError, 'function', 'GrReceivingUX.parseReceivingConflictError must be exported');

  const structured = UX.parseReceivingConflictError({
    status: 409,
    errorCode: 'stale_item_status',
    conflictReason: 'stale_item_status',
    conflictItemId: ITEM_UID,
    message: 'สถานะรายการสินค้าในบิลนี้ถูกอัปเดตโดยผู้ใช้อื่นแล้ว กรุณารีเฟรชเพื่อดูข้อมูลล่าสุดก่อนบันทึก'
  });
  assert.equal(structured.isStaleConflict, true);
  assert.equal(structured.code, 'stale_item_status');
  assert.equal(structured.itemId, ITEM_UID);
  assert.doesNotMatch(structured.userMessage, /stale_item_status|c98ad26a/);

  const legacyRaw = UX.parseReceivingConflictError({
    status: 409,
    message: `stale_item_status:${ITEM_UID}`
  });
  assert.equal(legacyRaw.isStaleConflict, true);
  assert.equal(legacyRaw.code, 'stale_item_status');
  assert.equal(legacyRaw.itemId, ITEM_UID);
  assert.doesNotMatch(legacyRaw.userMessage, /stale_item_status|c98ad26a/);
  assert.match(legacyRaw.userMessage, /สถานะ/);

  const completed = UX.parseReceivingConflictError({
    status: 409,
    message: `completed_item_requires_recall:${ITEM_UID}`
  });
  assert.equal(completed.isStaleConflict, true);
  assert.equal(completed.code, 'completed_item_requires_recall');
  assert.equal(completed.itemId, ITEM_UID);
  assert.doesNotMatch(completed.userMessage, /completed_item_requires_recall|c98ad26a/);

  const missingStatus = UX.parseReceivingConflictError({
    status: 400,
    errorCode: 'expected_status_required',
    conflictItemId: ITEM_UID,
    message: `expected_status_required:${ITEM_UID}`
  });
  assert.equal(missingStatus.isStaleConflict, true);
  assert.equal(missingStatus.code, 'expected_status_required');
  assert.doesNotMatch(missingStatus.userMessage, /expected_status_required|c98ad26a/);

  const unrelated = UX.parseReceivingConflictError({ status: 500, message: 'database down' });
  assert.equal(unrelated.isStaleConflict, false);
});

test('Staff #1 saves Draft GR while Staff #2 holds stale Pending GR -> card tap refreshes and submits expectedStatus Draft GR', async () => {
  const stalePending = [makePoItem({ uid: ITEM_UID, status: 'Pending GR' })];
  const freshDraft = [makePoItem({
    uid: ITEM_UID,
    status: 'Draft GR',
    displayStatus: 'Draft GR',
    receivingEventId: EVENT_DRAFT,
    grQty: '',
    locIn: 'W3-1F',
    ata: '08/12/2026',
    receiverName: 'เอี้ยง',
    remark: 'พักบิลไว้ก่อน'
  })];

  const rt = createRuntime({ initialPendingPOs: stalePending, serverPendingPOs: freshDraft });
  const target = {};
  await rt.context.activateGRBillCard({ type: 'click', target, currentTarget: target }, 0);

  assert.equal(rt.readCalls(), 1, 'opening a bill card must fetch fresh active data');
  assert.equal(rt.context.currentActiveGroup.status, 'Draft GR', 'modal must open the fresh Draft GR group');
  assert.equal(rt.getEl('r-remark').value, 'พักบิลไว้ก่อน');

  rt.rows()[0].querySelector('.po-qty').value = '488';
  rt.rows()[0].querySelector('.po-loc-floor').value = '1';
  rt.rows()[0].querySelector('.po-old-stock').value = '0';
  rt.rows()[0].querySelector('.po-no-expiry').checked = true;
  rt.getEl('r-remark').value = 'ถ่ายรถ300ลัง';

  await rt.context.submitReceiving({ preventDefault() {} }, 'Pending Review');
  assert.equal(rt.bulkCalls().length, 1);
  assert.equal(rt.bulkCalls()[0].items[0].expectedStatus, 'Draft GR', 'submit must carry fresh expectedStatus Draft GR');
});

test('HTTP 409 stale_item_status renders friendly Thai, clears cache & requestId, preserves form, and supports inline reload', async () => {
  for (const mode of ['legacy-raw', 'structured']) {
    const initialPending = [makePoItem({ uid: ITEM_UID, status: 'Pending GR' })];
    const laterDraft = [makePoItem({
      uid: ITEM_UID,
      status: 'Draft GR',
      displayStatus: 'Draft GR',
      receivingEventId: EVENT_DRAFT,
      grQty: '100',
      locIn: 'W3-1F',
      ata: '08/12/2026',
      receiverName: 'เอี้ยง',
      remark: 'พักบิลล่าสุด'
    })];

    let attempt = 0;
    const rt = createRuntime({
      initialPendingPOs: initialPending,
      serverPendingPOs: initialPending,
      bulkHandler: async () => {
        attempt++;
        if (attempt === 1) {
          rt.setServerPendingPOs(laterDraft);
          if (mode === 'legacy-raw') {
            return { ok: false, status: 409, payload: { success: false, message: `stale_item_status:${ITEM_UID}` } };
          }
          return {
            ok: false,
            status: 409,
            payload: {
              success: false,
              error: 'Conflict',
              conflictReason: 'stale_item_status',
              errorCode: 'stale_item_status',
              conflictItemId: ITEM_UID,
              message: 'สถานะรายการสินค้าในบิลนี้ถูกอัปเดตโดยผู้ใช้อื่นแล้ว กรุณารีเฟรชเพื่อดูข้อมูลล่าสุดก่อนบันทึก'
            }
          };
        }
        return { ok: true, status: 200, payload: { success: true } };
      }
    });

    rt.context.openReceivingDetail(0);
    rt.rows()[0].querySelector('.po-qty').value = '488';
    rt.rows()[0].querySelector('.po-loc-floor').value = '1';
    rt.rows()[0].querySelector('.po-old-stock').value = '0';
    rt.rows()[0].querySelector('.po-no-expiry').checked = true;
    rt.getEl('r-remark').value = 'ถ่ายรถ300ลัง';

    await rt.context.submitReceiving({ preventDefault() {} }, 'Pending Review');
    await new Promise(resolve => setImmediate(resolve));

    const firstRequestId = rt.bulkCalls()[0].requestId;
    assert.ok(firstRequestId, 'first submit has a requestId');

    const errorBanner = rt.getEl('form-receiving').querySelector('.gr-server-error');
    assert.ok(errorBanner, `mode=${mode}: .gr-server-error must be rendered`);
    const bannerText = errorBanner.textContent || errorBanner.children.map(c => c.textContent).join(' ');
    assert.doesNotMatch(bannerText, /stale_item_status|c98ad26a/, `mode=${mode}: must never expose raw stale_item_status or UUID`);
    assert.match(bannerText, /สถานะ/, `mode=${mode}: must show clear Thai conflict guidance`);

    assert.equal(rt.context.getCache('CACHE_GR_ACTIVE_DATA_V4', 60_000), null, `mode=${mode}: must clear CACHE_GR_ACTIVE_DATA_V4 on 409`);
    assert.equal(rt.getEl('r-remark').value, 'ถ่ายรถ300ลัง', `mode=${mode}: typed remark must stay preserved before clicking reload`);
    assert.equal(rt.rows()[0].querySelector('.po-qty').value, '488', `mode=${mode}: typed qty must stay preserved before clicking reload`);

    const reloadBtn = errorBanner.querySelector('button');
    assert.ok(reloadBtn, `mode=${mode}: must render inline reload button`);
    assert.match(reloadBtn.textContent, /โหลดข้อมูลล่าสุดของบิลนี้/);

    await reloadBtn.click();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(rt.context.currentActiveGroup.status, 'Draft GR', `mode=${mode}: reload button must open latest Draft GR bill`);
    assert.equal(rt.getEl('r-remark').value, 'พักบิลล่าสุด');

    rt.rows()[0].querySelector('.po-qty').value = '488';
    rt.rows()[0].querySelector('.po-loc-floor').value = '1';
    rt.rows()[0].querySelector('.po-old-stock').value = '0';
    rt.rows()[0].querySelector('.po-no-expiry').checked = true;
    await rt.context.submitReceiving({ preventDefault() {} }, 'Pending Review');

    assert.equal(rt.bulkCalls().length, 2);
    assert.equal(rt.bulkCalls()[1].items[0].expectedStatus, 'Draft GR');
    assert.notEqual(rt.bulkCalls()[1].requestId, firstRequestId, `mode=${mode}: retry after conflict must generate a new requestId`);
  }
});

test('stale direct PO warehouse preserves unsaved input until the operator reloads the moved bill', async () => {
  for (const target of ['Draft GR', 'Pending Review', 'GR Completed']) {
    const initial = makePoItem({ refPrUid: 'DIRECT', warehouse: 'W3' });
    const rt = createRuntime({
      initialPendingPOs: [initial], serverPendingPOs: [{ ...initial, warehouse: 'W5' }],
      bulkHandler: async () => ({ ok: false, status: 409, payload: { success: false, reason: 'po_warehouse_stale' } })
    });
    rt.context.openReceivingDetail(0);
    rt.rows()[0].querySelector('.po-qty').value = '42';
    rt.rows()[0].querySelector('.po-loc-floor').value = '1';
    rt.rows()[0].querySelector('.po-old-stock').value = '0';
    rt.rows()[0].querySelector('.po-no-expiry').checked = true;
    rt.getEl('r-remark').value = 'เก็บข้อมูลที่กรอกไว้';
    await rt.context.submitReceiving({ preventDefault() {} }, target);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(rt.bulkCalls()[0].groupInfo.warehouse, 'W3', target);
    assert.equal(rt.getEl('r-remark').value, 'เก็บข้อมูลที่กรอกไว้');
    assert.equal(rt.rows()[0].querySelector('.po-qty').value, '42');
    const banner = rt.getEl('form-receiving').querySelector('.gr-server-error');
    assert.match(banner.textContent || banner.children.map(c => c.textContent).join(' '), /คลังในใบ PO เปลี่ยนแล้ว/);
    await banner.querySelector('button').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(rt.context.currentActiveGroup?.warehouse, 'W5');
  }
});

test('openReceivingDetailFresh handles split, completed/missing, Pending Review without approveGR, and read failure safely', async () => {
  const twoPending = [
    makePoItem({ uid: ITEM_UID, rowNumber: 1, status: 'Pending GR' }),
    makePoItem({ uid: ITEM_UID_2, rowNumber: 2, status: 'Pending GR' })
  ];
  const splitServer = [
    makePoItem({ uid: ITEM_UID, rowNumber: 1, status: 'Draft GR', receivingEventId: EVENT_DRAFT }),
    makePoItem({ uid: ITEM_UID_2, rowNumber: 2, status: 'Pending GR' })
  ];
  let rt = createRuntime({ initialPendingPOs: twoPending, serverPendingPOs: splitServer });
  await rt.context.openReceivingDetail(0, { refresh: true });
  assert.equal(rt.getEl('receiving-detail-view').classList.contains('hidden'), true, 'split bill must stay on refreshed list');
  assert.equal(rt.context.groupedPOs.length, 2, 'list must refresh to show split cards');
  assert.match(rt.notices.at(-1).message, /แบ่งสถานะ|เลือก/);

  rt = createRuntime({ initialPendingPOs: [makePoItem({ uid: ITEM_UID, status: 'Draft GR', receivingEventId: EVENT_DRAFT })], serverPendingPOs: [] });
  await rt.context.openReceivingDetail(0, { refresh: true });
  assert.equal(rt.getEl('receiving-detail-view').classList.contains('hidden'), true, 'completed/missing bill must stay on list');
  assert.match(rt.notices.at(-1).message, /เสร็จสมบูรณ์|ไม่อยู่ในรายการ/);

  rt = createRuntime({
    canApprove: false,
    initialPendingPOs: [makePoItem({ uid: ITEM_UID, status: 'Draft GR', receivingEventId: EVENT_DRAFT })],
    serverPendingPOs: [makePoItem({ uid: ITEM_UID, status: 'Pending Review', receivingEventId: EVENT_DRAFT })]
  });
  await rt.context.openReceivingDetail(0, { refresh: true });
  assert.equal(rt.getEl('receiving-detail-view').classList.contains('hidden'), true, 'non-approver must stay on list when transitioned to Pending Review');
  assert.match(rt.notices.at(-1).message, /รอตรวจสอบ/);

  rt = createRuntime({ initialPendingPOs: [makePoItem({ uid: ITEM_UID, status: 'Pending GR' })] });
  rt.setFailActiveRead(true);
  await rt.context.openReceivingDetail(0, { refresh: true });
  assert.equal(rt.getEl('receiving-detail-view').classList.contains('hidden'), true, 'read failure must not open stale bill for editing');
  assert.match(rt.notices.at(-1).message, /ตรวจสอบสถานะล่าสุด|ไม่สำเร็จ/);
});

test('resume auto-refresh triggers on visibilitychange/pageshow with >=5s throttle and skips when modal is open', async () => {
  const initialPending = [makePoItem({ uid: ITEM_UID, status: 'Pending GR' })];
  const updatedDraft = [makePoItem({ uid: ITEM_UID, status: 'Draft GR', receivingEventId: EVENT_DRAFT })];
  const rt = createRuntime({ initialPendingPOs: initialPending, serverPendingPOs: updatedDraft });
  rt.context.AuthGuard.bindEvents();

  rt.advanceTime(6000);
  rt.setVisibility('visible');
  rt.emitDoc('visibilitychange');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rt.readCalls(), 1, 'visibilitychange after >=5s must refresh active list');
  assert.equal(rt.context.groupedPOs[0].status, 'Draft GR');

  rt.advanceTime(2000);
  rt.emitDoc('visibilitychange');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rt.readCalls(), 1, 'visibilitychange within 5s throttle must be skipped');

  rt.advanceTime(6000);
  rt.emitWin('pageshow', { persisted: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rt.readCalls(), 2, 'persisted pageshow after >=5s must refresh active list');

  rt.advanceTime(6000);
  rt.getEl('receiving-list-view').classList.add('hidden');
  rt.getEl('receiving-detail-view').classList.remove('hidden');
  rt.emitDoc('visibilitychange');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rt.readCalls(), 2, 'resume refresh must skip while receiving detail modal is open');

  rt.advanceTime(6000);
  rt.getEl('receiving-detail-view').classList.add('hidden');
  rt.getEl('receiving-list-view').classList.remove('hidden');
  rt.getEl('r-status-filter').value = 'GR Completed';
  rt.context.appData.grCompleted = [makePoItem({ uid: ITEM_UID_2, status: 'GR Completed' })];
  rt.emitDoc('visibilitychange');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rt.readCalls(), 2, 'resume refresh must skip on GR Completed tab so completed items are not wiped');
  assert.equal(rt.context.appData.grCompleted.length, 1);
});

test('calendar uses fresh open and delayed 409 reload re-fetches fresh server state', async () => {
  const opened = [];
  const calendar = { window: {}, esc: String, receivingStatusLabel: String, deliveryPlanReason: () => '',
    openReceivingDetail: (index, options) => opened.push([index, options?.refresh]) };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'js/gr-delivery-calendar.js'), 'utf8'), calendar);
  const target = { innerHTML: '', querySelector: () => null };
  calendar.window.GrDeliveryCalendar.render(target, [{ index: 14, items: [{}], status: 'Pending GR' }]);
  const click = dataset => target.onclick({ target: { closest: () => ({ dataset }) } });
  click({ calTab: 'undated' });
  assert.match(target.innerHTML, /data-cal-open="14"/);
  click({ calOpen: '14' });
  assert.deepEqual(opened, [[14, true]]);

  const initialPending = [makePoItem({ uid: ITEM_UID, status: 'Pending GR' })];
  const draftState = [makePoItem({ uid: ITEM_UID, status: 'Draft GR', receivingEventId: EVENT_DRAFT, receiverName: 'เอี้ยง' })];
  const reviewState = [makePoItem({ uid: ITEM_UID, status: 'Pending Review', receivingEventId: EVENT_DRAFT, receiverName: 'เอี้ยง' })];

  const rt = createRuntime({
    canApprove: false,
    initialPendingPOs: initialPending,
    serverPendingPOs: draftState,
    bulkHandler: async () => ({
      ok: false,
      status: 409,
      payload: { success: false, errorCode: 'stale_item_status', conflictReason: 'stale_item_status', conflictItemId: ITEM_UID, message: 'สถานะรายการสินค้าในบิลนี้ถูกอัปเดตโดยผู้ใช้อื่นแล้ว' }
    })
  });

  rt.context.openReceivingDetail(0);
  rt.rows()[0].querySelector('.po-qty').value = '10';
  rt.rows()[0].querySelector('.po-loc-floor').value = '1';
  rt.rows()[0].querySelector('.po-old-stock').value = '0';
  rt.rows()[0].querySelector('.po-no-expiry').checked = true;

  await rt.context.submitReceiving({ preventDefault() {} }, 'Pending Review');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rt.readCalls(), 1, 'background refresh ran on 409');

  rt.setServerPendingPOs(reviewState);
  rt.advanceTime(6000);

  const errorBanner = rt.getEl('form-receiving').querySelector('.gr-server-error');
  const reloadBtn = errorBanner?.querySelector('button');
  assert.ok(reloadBtn, 'inline reload button exists');
  await reloadBtn.click();
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(rt.readCalls(), 2, 'delayed click >=5s after 409 refresh must fetch latest server state again');
  assert.equal(rt.getEl('receiving-detail-view').classList.contains('hidden'), true, 'non-approver must return to list when bill transitioned to Pending Review');
  assert.match(rt.notices.at(-1).message, /รอตรวจสอบ/);
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const vm = require('node:vm');

const read = file => readFileSync(path.join(__dirname, '..', file), 'utf8');
const inline = [...read('index.html').matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]).join('\n');
const po = randomUUID();

function rows(state = 'pending', { poId = po, count = 4, warehouse = 'W1', status = 'Pending GR', ...fields } = {}) {
    return Array.from({ length: count }, (_, i) => ({
        uid: randomUUID(), poId, refPrUid: poId, poNumber: `PO ${poId.slice(-4)}`, vendor: 'ผู้ขายทดสอบ',
        poDate: '15/12/2026', product: `สินค้า #${i + 1}`, unit: 'ลัง', status, warehouse,
        spacePreparation: { poId, sourceRevision: 'a'.repeat(64), revision: 1, state,
            actorName: state === 'pending' ? null : '<ผู้รับ>', markedAt: state === 'pending' ? null : '2026-12-15T02:30:00Z',
            canEdit: true, canMove: true, movable: true, itemCount: count, ...fields }
    }));
}

function element() {
    const handlers = {};
    const classes = new Set();
    return {
        value: '', innerHTML: '', hidden: false, open: false, dataset: {},
        classList: { add: name => classes.add(name), remove: name => classes.delete(name),
            toggle: (name, on) => on ? classes.add(name) : classes.delete(name), contains: name => classes.has(name) },
        addEventListener: (name, fn) => { handlers[name] = fn; },
        dispatch: (name, dataset, extra = {}) => handlers[name]({ target: { closest: () => ({ dataset }) }, preventDefault() {}, ...extra }),
        querySelector: () => null, querySelectorAll: () => [], insertAdjacentHTML(_, value) { this.innerHTML += value; },
        focus() {}, showModal() { this.open = true; }, close() { this.open = false; }
    };
}

function fixture(desktop = true) {
    const nodes = new Map();
    function id(name) {
        if (!nodes.has(name)) nodes.set(name, element());
        return nodes.get(name);
    }
    const owner = { identityId: randomUUID(), sessionVersion: 1, authorizationRevision: '1', token: 'fixture',
        perms: { 'app-gr': ['receiveGR'] }, roles: [] };
    const media = { matches: desktop, addEventListener() {} };
    const window = { appSession: owner, matchMedia: () => media, location: { search: '', hostname: 'example.test' }, addEventListener() {} };
    const calls = [];
    const notices = [];
    const f = { calls, notices, window, id, list: id('po-list-container'), dialog: id('gr-prep-dialog'),
        filters: id('gr-prep-filters'), chips: id('wh-chips'), data: [], status: 200, readStatus: 200 };
    const ctx = f.ctx = vm.createContext({
        window, self: window, console: { error() {}, log() {}, warn() {} }, crypto: { randomUUID }, navigator: { onLine: true }, AbortController, URLSearchParams, setTimeout, clearTimeout,
        document: { getElementById: id, addEventListener() {}, querySelectorAll: () => [], body: element() },
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, lucide: { createIcons() {} },
        fetch: async (url, { body }) => {
            const request = JSON.parse(body);
            calls.push({ url, ...request });
            const isRead = request.action === 'getInitialData';
            const status = isRead ? f.readStatus : f.status;
            if (!isRead && f.delay) await f.delay;
            if (!status) throw new TypeError('offline');
            return { ok: status === 200, status, json: async () => status === 200
                ? isRead ? { success: true, pendingPOs: f.data } : { success: true, poId: request.data.poId }
                : { success: false, reason: status === 409 ? 'space_stale' : 'permission_denied' } };
        }
    });
    vm.runInContext(read('js/supabase-gr-client.js'), ctx);
    vm.runInContext(inline, ctx);
    vm.runInContext('AppVersionGuard.blockIfStale = async () => false;', ctx);
    vm.runInContext(read('js/gr-space-preparation.js'), ctx);
    ctx.loadGRDeliveryPlanningBackground = () => {};
    ctx.showNotification = (...args) => notices.push(args);
    f.render = pendingPOs => ctx.applyFreshActiveReceivingData({ success: true, pendingPOs }, { writeCache: false });
    f.click = (action, grPo = po) => f.list.dispatch('click', { grAction: action, grPo });
    f.answer = dialog => f.dialog.dispatch('click', { dialog });
    f.filter = grPrep => f.filters.dispatch('click', { grPrep });
    return f;
}

test('mobile filter stays in sync with desktop buttons and resets with the list', () => {
    const f = fixture(false);
    f.render([...rows('prepared'), ...rows('pending', { poId: randomUUID() })]);
    f.filters.dispatch('change', {}, { target: { value: 'ready' } });
    assert.match(f.filters.innerHTML, /value="ready" selected>พร้อมรับเข้า \(1\)/);
    assert.match(f.filters.innerHTML, /data-gr-prep="ready" aria-pressed="true"/);
    assert.equal(f.ctx.getFilteredReceivingGroups().length, 1);
    f.filter('pending');
    assert.match(f.filters.innerHTML, /value="pending" selected>/);
    f.ctx.clearReceivingFilters();
    assert.match(f.filters.innerHTML, /value="" selected>ทั้งหมด \(2\)/);
    assert.equal(f.ctx.getFilteredReceivingGroups().length, 2);
});

test('one card per order, combined counts, day, overdue and full product search', () => {
    const f = fixture();
    const incoming = rows().map(row => ({ ...row, plannedDate: '15/12/2026', daysUntil: 0, displayStatus: 'Overdue' }));
    const other = (state, options) => rows(state, { count: 1, poId: randomUUID(), ...options });
    f.render([...incoming, ...other('prepared'), ...other('not_needed', { warehouse: 'W2' }),
        ...other('pending', { status: 'Draft GR' }), ...other('prepared', { status: 'Pending Review' })]);
    assert.deepEqual([...f.filters.innerHTML.matchAll(/<span>(\d+)<\/span>/g)].map(m => +m[1]), [5, 1, 1, 2, 1, 1]);
    assert.equal(f.list.innerHTML.match(/data-gr-state=/g).length, 3);
    f.filter('late');
    assert.deepEqual(Array.from(f.ctx.getFilteredReceivingGroups(), group => group.items[0].poId), [po]);
    f.filter('ready');
    assert.deepEqual(Array.from(f.ctx.getFilteredReceivingGroups(), group => group.items[0].spacePreparation.state).sort(), ['not_needed', 'prepared']);
    f.ctx.setWarehouseFilter('W2');
    assert.equal(f.ctx.getFilteredReceivingGroups().length, 1);
    f.ctx.setWarehouseFilter('');
    f.filter('not_needed');
    f.ctx.setWarehouseFilter('W1');
    assert.match(f.list.innerHTML, /ไม่พบบิล/);
    assert.match(f.chips.innerHTML, />W2<span[^>]+>1<\/span>/);
    assert.match(f.filters.innerHTML, /ไม่ต้องจัด <span>0<\/span>/);
    f.ctx.clearReceivingFilters();
    f.id('r-search-input').value = '#4';
    f.id('r-status-filter').value = 'Overdue';
    f.ctx.deliveryPlanFilter = 'day';
    f.ctx.deliveryPlanDayOffset = 0;
    f.filter('pending');
    assert.match(f.list.innerHTML, new RegExp(po));
    assert.match(f.filters.innerHTML, /รอจัดพื้นที่ <span>1<\/span>/);
    f.ctx.deliveryPlanDayOffset = 1;
    f.ctx.renderPOListForReceiving();
    assert.match(f.list.innerHTML, /ไม่พบบิล/);
    assert.equal(f.calls.length, 0);
});

test('split POs count one pending remainder even with Draft and Review cards. A failed status read keeps recovery available', async () => {
    const f = fixture();
    const remainder = rows('prepared', { movable: false, canMove: false });
    const received = ['Draft GR', 'Pending Review'].map(status => ({
        ...rows('pending', { count: 1, status })[0], receivingEventId: randomUUID(), spacePreparation: undefined
    }));
    f.render([...received, ...remainder]);
    assert.equal(f.ctx.getFilteredReceivingGroups().length, 3, 'all retains the separate open receipt groups');
    assert.match(f.filters.innerHTML, /จัดพื้นที่แล้ว <span>1<\/span>/);
    f.filter('prepared');
    const visible = f.ctx.getFilteredReceivingGroups();
    assert.equal(visible.length, 1);
    assert.equal(visible[0].status, 'Pending GR');
    assert.equal(visible[0].items.length, 4);
    assert.doesNotMatch(f.list.innerHTML, /data-gr-action="move"/);
    f.render([...received, ...remainder.map(row => ({ ...row, spacePreparation: null }))]);
    assert.equal(f.id('gr-prep-retry').hidden, false);
    assert.match(f.filters.innerHTML, /รอจัดพื้นที่ <span>0<\/span>/);
    f.filter('ready');
    assert.equal(f.ctx.getFilteredReceivingGroups().length, 0, 'unverified preparation never counts as ready');
    f.filter('');
    assert.match(f.list.innerHTML, /ไม่มีข้อมูลการเตรียมพื้นที่/);
    f.render([...received, ...remainder]);
    f.filter('prepared');
    f.id('r-status-filter').value = 'Draft GR';
    await f.ctx.handleStatusFilterChange();
    assert.equal(f.ctx.getFilteredReceivingGroups().length, 1);
    assert.equal(f.ctx.getFilteredReceivingGroups()[0].status, 'Draft GR');
    assert.equal(f.filters.hidden, true);
});

test('unsupported, cached, mixed, incomplete and unknown data never count as pending or enable writing', () => {
    const f = fixture();
    f.render(rows().map(({ spacePreparation, ...row }) => row));
    assert.equal(f.filters.hidden, true);
    for (const corrupt of [
        data => { data[0].spacePreparation = null; },
        data => { data[3].spacePreparation.sourceRevision = '0'.repeat(64); },
        data => { data[1].poId = randomUUID(); },
        data => { data[3].uid = data[1].uid; },
        data => data.pop()
    ]) {
        const data = rows();
        corrupt(data);
        f.render(data);
        assert.doesNotMatch(f.list.innerHTML, /data-gr-action|data-gr-state/);
        assert.match(f.filters.innerHTML, /รอจัดพื้นที่ <span>0<\/span>/);
    }
    f.render(rows('prepared', { canEdit: false, canMove: false }));
    assert.match(f.list.innerHTML, /&lt;ผู้รับ&gt; · [^<]+09:30/);
    assert.doesNotMatch(f.list.innerHTML, /data-gr-action/);
    f.ctx.appData = structuredClone(f.ctx.appData);
    f.ctx.groupPendingPOs();
    f.ctx.renderPOListForReceiving();
    assert.doesNotMatch(f.list.innerHTML, /data-gr-state|ผู้รับ/);
    assert.equal(f.filters.hidden, true);
});

test('mark, correct and clear send narrow one-shot GR writes and render only canonical results', async () => {
    const f = fixture(false);
    f.render(rows());
    assert.doesNotMatch(f.list.innerHTML, /draggable="true"|data-gr-action="move"/);
    f.filter('pending');
    f.data = rows('prepared', { revision: 2 });
    const one = f.click('prepared');
    await f.click('not_needed');
    assert.doesNotMatch(f.list.innerHTML, /data-gr-state="prepared"/);
    await one;
    assert.equal(f.calls.length, 2);
    const write = f.calls[0];
    assert.match(write.url, /\/gr-api$/);
    assert.equal(write.action, 'setGrSpacePreparation');
    assert.deepEqual(write.data, { state: 'prepared', sourceRevision: 'a'.repeat(64), expectedRevision: 1, poId: po, requestId: write.data.requestId });
    assert.match(write.data.requestId, /^[0-9a-f-]{36}$/);
    assert.equal(f.calls[1].data.bypassCache, true);
    assert.match(f.list.innerHTML, /ไม่พบบิล/);
    f.filter('');
    assert.match(f.list.innerHTML, /data-gr-state="prepared"/);
    for (const [state, revision] of [['not_needed', 3], ['pending', 4]]) {
        f.click('edit');
        assert.equal(f.dialog.open, true);
        f.data = rows(state, { revision });
        await f.answer(state);
        assert.match(f.list.innerHTML, new RegExp(`data-gr-state="${state}"`));
        assert.equal(f.calls.at(-2).data.expectedRevision, revision - 1);
    }
});

test('partial, external and same-warehouse drags never move. Cancel and keyboard confirmation bind a full PO', async () => {
    const f = fixture();
    f.render(rows('prepared', { movable: false, canMove: false }));
    assert.doesNotMatch(f.list.innerHTML, /draggable="true"|data-gr-action="move"/);
    assert.match(f.list.innerHTML, /data-gr-action="edit"/);
    f.render(rows('prepared'));
    const drag = () => f.list.dispatch('dragstart', {}, { dataTransfer: { setData() {} },
        target: { closest: selector => selector === '[data-gr-po]' ? { dataset: { grPo: po } } : null } });
    const drop = grWh => f.chips.dispatch('drop', { grWh });
    drop('W2');
    assert.equal(f.dialog.open, false);
    for (const wh of ['W1', '', 'A1']) {
        drag();
        drop(wh);
        assert.equal(f.dialog.open, false);
    }
    drag();
    drop('C2');
    assert.equal(f.dialog.open, true);
    assert.match(f.dialog.innerHTML, /4 รายการ.*C2/);
    assert.match(f.dialog.innerHTML, /ยังไม่ได้จัด/);
    f.answer('cancel');
    await f.answer('move');
    assert.equal(f.calls.length, 0);
    f.click('move');
    assert.match(f.dialog.innerHTML, /เลือกคลังปลายทาง/);
    f.dialog.querySelector = () => ({ value: 'W5', focus() {} });
    f.answer('next');
    assert.match(f.dialog.innerHTML, /ยืนยันย้ายคลังในใบ PO/);
    f.data = rows('pending', { warehouse: 'W5', revision: 2 });
    await f.answer('move');
    assert.match(f.calls[0].url, /\/po-api$/);
    assert.equal(f.calls[0].action, 'movePoWarehouse');
    assert.deepEqual(f.calls[0].data, { poId: po, fromWarehouse: 'W1', toWarehouse: 'W5',
        sourceRevision: 'a'.repeat(64), expectedRevision: 1, requestId: f.calls[0].data.requestId });
    assert.match(f.list.innerHTML, />W5<\/span>/);
    assert.match(f.list.innerHTML, /data-gr-state="pending"/);
    assert.equal(f.notices.at(-1)[1], 'success');
});

test('denial, conflict, lost response and failed refresh never show false success or replay a write', async () => {
    for (const status of [403, 409, 0, 200]) {
        const f = fixture();
        f.render(rows());
        f.status = status;
        if (status === 200) f.readStatus = 500;
        f.data = rows('not_needed', { canEdit: false, revision: 2 });
        await f.click('prepared');
        assert.deepEqual(f.calls.map(call => call.action), ['setGrSpacePreparation', 'getInitialData']);
        assert.notEqual(f.notices.at(-1)[1], 'success');
        if (status === 200) {
            assert.equal(f.id('gr-prep-retry').hidden, false);
            assert.doesNotMatch(f.list.innerHTML, /data-gr-action|data-gr-state/);
        } else assert.match(f.list.innerHTML, /data-gr-state="not_needed"/);
    }
});

test('a successful HTTP acknowledgement alone cannot turn an unavailable status into a confirmed answer', async () => {
    const f = fixture();
    f.render(rows());
    f.data = rows().map(row => ({ ...row, spacePreparation: null }));
    await f.click('prepared');
    assert.equal(f.notices.at(-1)[1], 'warning');
    assert.equal(f.id('gr-prep-retry').hidden, false);
    assert.doesNotMatch(f.list.innerHTML, /data-gr-state|data-gr-action/);
});

test('changing identity or canonical read while editing invalidates the previous scope', async () => {
    const f = fixture();
    f.render(rows('prepared'));
    f.click('edit');
    f.render(rows());
    assert.equal(f.dialog.open, false);
    await f.answer('not_needed');
    assert.equal(f.calls.length, 0);
    let finish;
    f.delay = new Promise(resolve => { finish = resolve; });
    const save = f.click('prepared');
    await new Promise(setImmediate);
    f.window.appSession = { ...f.window.appSession, identityId: randomUUID() };
    finish();
    await save;
    assert.equal(f.calls.length, 1);
    assert.equal(f.notices.length, 0);
    assert.equal(f.window.GrSpacePreparation.isCurrentOwner(), false);
});

test('a stale PO warehouse is a correctable receiving conflict with reload guidance', () => {
    const { parseReceivingConflictError } = require('../js/gr-receiving-ux.js');
    const conflict = parseReceivingConflictError({ status: 409, reason: 'po_warehouse_stale', message: 'raw failure' });
    assert.equal(conflict.isStaleConflict, true);
    assert.match(conflict.userMessage, /คลังในใบ PO เปลี่ยนแล้ว.*โหลดข้อมูลล่าสุด/);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = new vm.Script(fs.readFileSync(path.join(__dirname, '../js/gr-delivery-calendar.js'), 'utf8'));

function bill(index, plannedDate, planSource = 'confirmed', props = {}) {
    return { index, plannedDate, planSource, items: [{}], poNumber: `PO-${index}`, warehouse: 'W1',
        vendor: `ผู้ขาย ${index}`, status: 'Pending GR', ...props };
}

function fixture(groups) {
    const window = { appSession: {} };
    const f = { opened: [], filters: [] };
    const container = { querySelector(selector) { return { focus() { f.focused = selector; } }; } };
    const DateStub = class extends Date { static now() { return Date.parse('2026-12-14T17:00:00Z'); } };
    code.runInNewContext({
        window, Date: DateStub, esc: value => String(value).replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
        receivingStatusLabel: () => 'รอรับ', deliveryPlanReason: group => group.reason || 'ข้อมูลไม่พอ',
        displayGRDate: value => value,
        openReceivingDetail: (index, options) => f.opened.push([index, options.refresh]),
        setDeliveryPlanDayFilter: offset => f.filters.push(offset)
    });
    f.render = data => window.GrDeliveryCalendar.render(container, data);
    f.click = dataset => container.onclick({ target: { closest: () => ({ dataset }) } });
    f.key = (calDate, key) => container.onkeydown({ target: { dataset: { calDate } }, key, preventDefault() {} });
    f.html = () => container.innerHTML;
    f.detail = () => f.html().split('<section class="gr-cal-detail"')[1];
    f.render(groups);
    return f;
}

test('Bangkok month, three distinct sources, supplier history, escaped labels and canonical fresh opening', () => {
    const partial = { confirmedItemCount: 3, totalItemCount: 7, vendor: '<ผู้ขาย>' };
    const f = fixture([
        bill(16, '15/12/2026', 'partial', partial),
        bill(16, '16/12/2026', 'partial', partial),
        bill(92, '2026-12-15', 'estimated_p75', { vendorLeadConfidence: 'limited', vendorLeadSampleCount: 8 }),
        bill(34, '2026-12-14T17:30:00Z')
    ]);
    assert.match(f.html(), /ธันวาคม 2569/);
    assert.equal(f.html().match(/data-cal-date=/g).length, 31);
    assert.match(f.html(), /data-cal-date="2026-12-15"[^>]*aria-current="date"/);
    assert.match(f.detail(), /ยืนยัน 3\/7 รายการ/);
    assert.match(f.detail(), /คาดการณ์ · ประวัติ 8 บิล · ข้อมูลน้อย/);
    assert.match(f.detail(), /data-source="confirmed"/);
    assert.match(f.detail(), /&lt;ผู้ขาย&gt;/);
    assert.doesNotMatch(f.html(), /<ผู้ขาย>/);
    f.click({ calDate: '2026-12-16' });
    assert.match(f.detail(), /1 บิล/);
    f.click({ calOpen: '16' });
    assert.deepEqual(f.opened, [[16, true]]);
    f.click({ calFilter: '' });
    assert.deepEqual(f.filters, [1]);
    f.click({ calOpen: '0' });
    assert.equal(f.opened.length, 1);
});

test('a past forecast is orange in the grid and drill-down without changing its date or confirmed neighbors', () => {
    const f = fixture([bill(10, '14/12/2026', 'estimated_p75', { followUp: true, daysUntil: -1, vendorLeadSampleCount: 8 }),
        bill(11, '14/12/2026', 'confirmed', { daysUntil: -1 }), bill(12, '15/12/2026', 'estimated_p75', { daysUntil: 0 })]);
    assert.match(f.html(), /เลยวันคาดการณ์ · รอติดตาม 1/);
    assert.match(f.detail(), /data-source="estimated_p75"/);
    f.click({ calDate: '2026-12-14' });
    assert.match(f.detail(), /data-source="followup"/);
    assert.match(f.detail(), /เลยวันคาดการณ์ · รอติดตาม · ประวัติ 8 บิล/);
    assert.match(f.detail(), /data-source="confirmed"/);
    f.click({ calOpen: '10' });
    assert.deepEqual(f.opened, [[10, true]]);
    f.click({ calFilter: '' });
    assert.deepEqual(f.filters, [-1]);
});

test('P50 stays on its first-arrival date through P75 and only an explicit follow-up changes its state', () => {
    const estimate = {
        prepareDate: '13/12/2026', followUpDate: '15/12/2026', daysUntil: -1,
        followUpDaysUntil: 0, followUp: false, vendorLeadSampleCount: 19, vendorLeadConfidence: 'limited'
    };
    const f = fixture([bill(41, '14/12/2026', 'estimated_p50', estimate)]);
    assert.match(f.html(), /data-source="estimated_p50"/);
    assert.doesNotMatch(f.html(), /data-source="followup"/);
    assert.doesNotMatch(f.detail(), /PO-41/);
    f.click({ calDate: '2026-12-14' });
    assert.match(f.detail(), /คาดการณ์รับครั้งแรก \(P50\)/);
    assert.match(f.detail(), /ประวัติ 19 บิล · ข้อมูลน้อย/);
    assert.match(f.detail(), /เตรียมพื้นที่ .*13\/12\/2026/);
    assert.match(f.detail(), /ติดตามหากเลย .*15\/12\/2026.*P75/);
    f.click({ calFilter: '' });
    assert.deepEqual(f.filters, [-1]);
    f.render([bill(41, '14/12/2026', 'estimated_p50', {
        ...estimate, followUpDate: '14/12/2026', followUpDaysUntil: -1, followUp: true,
        vendorLeadSampleCount: 20, vendorLeadConfidence: 'high'
    })]);
    assert.match(f.detail(), /data-source="followup"/);
    assert.match(f.detail(), /รอติดตาม/);
    assert.match(f.detail(), /P50/);
    assert.match(f.detail(), /ประวัติ 20 บิล/);
    assert.doesNotMatch(f.detail(), /ข้อมูลน้อย|ติดตามหากเลย/);
    assert.match(f.detail(), /14\/12\/2026.*P75/);
    f.click({ calOpen: '41' });
    assert.deepEqual(f.opened, [[41, true]]);
});

test('confirmed preparation, limited samples and legacy P75 cannot be mislabelled as a new estimate', () => {
    const f = fixture([bill(1, '15/12/2026', 'confirmed', {
        prepareDate: '14/12/2026', followUpDate: '18/12/2026', followUp: true
    })]);
    assert.match(f.detail(), /data-source="confirmed"/);
    assert.match(f.detail(), /เตรียมพื้นที่ .*14\/12\/2026/);
    assert.doesNotMatch(f.detail(), /ติดตาม|P50|P75/);
    f.render([bill(2, '15/12/2026', 'estimated_p75', { vendorLeadSampleCount: 20 })]);
    assert.match(f.detail(), /data-source="estimated_p75"/);
    assert.doesNotMatch(f.detail(), /P50|ติดตามหากเลย|ข้อมูลน้อย/);
    f.render([bill(3, '15/12/2026', 'estimated_p50', {
        prepareDate: '<script>', followUpDate: '31/02/2026', vendorLeadSampleCount: 3
    })]);
    assert.match(f.detail(), /ประวัติ 3 บิล · ข้อมูลน้อย/);
    assert.doesNotMatch(f.detail(), /เตรียมพื้นที่|ติดตามหากเลย|<script>|31\/02\/2026/);
});

test('navigation preserves selected day and focus across years, leap months, keyboard and Today', () => {
    const f = fixture([bill(4, '16/12/2569', 'confirmed', { daysUntil: 1 })]);
    f.click({ calNav: 'next' });
    assert.match(f.html(), /มกราคม 2570/);
    assert.equal(f.focused, '[data-cal-nav="next"]');
    f.key('2027-01-01', 'ArrowLeft');
    assert.equal(f.focused, '[data-cal-date="2026-12-31"]');
    f.key('2028-03-01', 'ArrowLeft');
    assert.match(f.html(), /กุมภาพันธ์ 2571/);
    assert.equal(f.html().match(/data-cal-date=/g).length, 29);
    f.click({ calNav: 'prev' });
    assert.match(f.html(), /มกราคม 2571/);
    f.click({ calNav: 'today' });
    assert.match(f.html(), /data-cal-date="2026-12-15"[^>]*aria-pressed="true"/);
    f.key('2026-12-15', 'ArrowRight');
    assert.match(f.detail(), /PO-4/);
});

test('empty calendar remains usable, invalid and undated bills have reasons and paginate separately', () => {
    const f = fixture([bill(10, '31/02/2026', 'confirmed', { reason: '<ไม่มีวัน>' }),
        ...Array.from({ length: 6 }, (_, i) => bill(i + 30, '', 'no_data'))]);
    assert.equal(f.html().match(/data-cal-date=/g).length, 31);
    assert.match(f.html(), /ยังไม่ระบุวัน · 7/);
    assert.doesNotMatch(f.detail(), /data-cal-open/);
    f.click({ calTab: 'undated' });
    assert.match(f.detail(), /&lt;ไม่มีวัน&gt;/);
    assert.equal(f.detail().match(/data-cal-open=/g).length, 5);
    f.click({ calPage: 'next' });
    assert.equal(f.detail().match(/data-cal-open=/g).length, 2);
    f.click({ calOpen: '35' });
    assert.deepEqual(f.opened, [[35, true]]);
    f.render([]);
    f.click({ calTab: 'month' });
    assert.equal(f.html().match(/data-cal-date=/g).length, 31);
    assert.doesNotMatch(f.detail(), /data-cal-filter/);
});

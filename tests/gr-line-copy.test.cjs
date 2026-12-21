const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../js/gr-line-copy.js'), 'utf8');
function fixture() {
    const field = { value: '', focus() {}, select() {}, setSelectionRange(a, b) { this.range = [a, b]; } };
    const dialog = { querySelector: () => field, showModal() { this.open = true; }, close() { this.open = false; this.onclose(); } };
    const button = { isConnected: true, closest() { return null; }, setAttribute() {} };
    const writes = [], notices = [];
    const context = {
        window: {}, navigator: { clipboard: { writeText: async text => writes.push(text) } },
        document: { getElementById: id => id === 'gr-copy-dialog' ? dialog : {}, execCommand: () => false },
        captureGRHistoryOwner: () => () => true,
        showNotification: (...args) => notices.push(args)
    };
    vm.runInNewContext(script, context);
    return { ...context.window.GrLineCopy, button, field, dialog, context, writes, notices };
}

const item = { product: 'ข้าว <A> & B', grQty: 4.5, quantity: 99, unit: 'ถุง', exp: '15/03/2027',
    locIn: 'W3-1F-A (3 ถุง) | C2-1F-B (1.5 ถุง)' };
const gift = { product: 'กล่อง', grQty: 2, unit: 'ใบ', locIn: 'W3-2F', noExpiry: true, lotCode: 'B77' };
const receipt = {
    status: 'GR Completed', vendor: 'ร้านทดสอบ', warehouse: 'W1', billRemark: 'PO only',
    items: [{ ...item, ata: '21/12/2026', receiverName: 'ผู้รับ', remark: 'ครบแล้ว' },
        { product: 'ไม่รับ', grQty: 0, locIn: 'W5-A' }],
    extraItems: [gift]
};
const expected = [
    '✅ อนุมัติรับเข้าคลังเรียบร้อย  GR Completed',
    '📅 วันที่รับ: 21/12/2026 · 👤 ผู้รับลงสินค้า: ผู้รับ', '',
    '🏢 ผู้ขาย: ร้านทดสอบ', '🏠 คลังสินค้า: W3, C2', '',
    '📋 รายการตรวจรับเข้าคลัง (2 รายการ):',
    '1. ข้าว <A> & B  4.5 ถุง', '📍 [W3-1F-A (3 ถุง) | C2-1F-B (1.5 ถุง)]  ⏳ หมดอายุ: 15/03/2027',
    '2. กล่อง (ของแถม/นอกบิล)  2 ใบ', '📍 [W3-2F]  ไม่มีวันหมดอายุ · Lot: B77',
    '', '📝 หมายเหตุ: ครบแล้ว', '', '🤖 ระบบตรวจรับสินค้าเข้าคลัง AKRA Goods Receipt (GR)'
].join('\n');

test('history and dashboard produce the same LINE Flex text using receipt data only', () => {
    const { message } = fixture();
    assert.equal(message(receipt), expected);
    assert.equal(message({ status: 'GR Completed', vendor: receipt.vendor, receiver: 'ผู้รับ', ataDate: '2026-12-21',
        remark: 'ครบแล้ว', items: [{ ...gift, isExtra: true }, { ...item, exp: '', expDate: '2027-03-15' }] }), expected);
    assert.doesNotMatch(message({ ...receipt, remark: null }), /📝 หมายเหตุ|ครบแล้ว/);
});

test('matches Flex limit and derives warehouses across every received line', () => {
    const { message } = fixture();
    const items = Array.from({ length: 31 }, (_, i) => ({ product: 'ตัวอย่าง ' + i, grQty: 1, locIn: i === 30 ? 'C1-1F' : '' }));
    const result = message({ ...receipt, items, extraItems: [] });
    assert.match(result, /🏠 คลังสินค้า: C1/);
    assert.match(result, /30\. ตัวอย่าง 29  1 ชิ้น\n📦 และรายการอื่นๆ อีก 1 รายการ \(ตรวจสอบได้ในระบบ GR\)/);
    assert.doesNotMatch(result, /ตัวอย่าง 30|📝 หมายเหตุ/);
});

test('hides copy on drafts, pending work and empty receipts, clears prior handler', () => {
    const { bind, button } = fixture();
    bind(button, receipt);
    assert.equal(button.hidden, false);
    for (const bill of [...['Draft GR', 'Pending Review', 'Pending GR'].map(status => ({ ...receipt, status })),
        { status: 'GR Completed', items: [{ grQty: -1 }, { grQty: 0 }, { grQty: '' }] }]) {
        bind(button, bill);
        assert.equal(button.hidden, true);
        assert.equal(button.onclick, null);
    }
});

test('one click copies only the chosen receipt, rejects changed sessions', async () => {
    const { bind, button, writes } = fixture();
    let owner = true, stopped = 0;
    bind(button, receipt, () => owner);
    const click = () => button.onclick({ stopPropagation() { stopped++; } });
    await click();
    owner = false;
    await click();
    assert.deepEqual(writes, [expected]);
    assert.equal(stopped, 2);
});

test('failed copy leaves selected text without claiming success and clears on close', async () => {
    const { bind, button, field, dialog, context, notices, close } = fixture();
    context.navigator.clipboard = undefined;
    bind(button, receipt);
    await button.onclick({ stopPropagation() {} });
    assert.equal(dialog.open, true);
    assert.equal(field.value, expected);
    assert.deepEqual(field.range, [0, expected.length]);
    assert.deepEqual(notices, []);
    close();
    assert.equal(field.value, '');
    assert.equal(dialog.open, false);
});

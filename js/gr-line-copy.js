(function GrLineCopy(){
    'use strict';

    // Plain-text equivalent of gr-api's buildGrCompletedFlex, including its 30-line limit.
    const date = value => String(value || '').replace(/^(\d{4})-(\d{2})-(\d{2}).*$/, '$3/$2/$1');
    const received = item => Number.isFinite(Number(item.grQty)) && Number(item.grQty) > 0;
    const extra = item => item.isExtra || item.is_extra;

    function message(bill) {
        if (bill?.status !== 'GR Completed') return '';
        const rows = bill.items || [];
        const first = rows[0] || {};
        // History groups carry extras separately. Approved reports include them in items.
        const items = [
            ...rows.filter(item => !extra(item)),
            ...rows.filter(extra),
            ...(bill.extraItems || []).map(item => ({ ...item, isExtra: true }))
        ].filter(received);
        if (!items.length) return '';

        const warehouses = new Set();
        for (const item of items) {
            for (const loc of String(item.locIn || '').split('|')) {
                const code = loc.split('-')[0].trim();
                if (/^(W[1-5]|C[12])$/.test(code)) warehouses.add(code);
            }
        }
        const ata = date(bill.ataDate || first.ata || bill.grDate || first.grDate) || '-';
        const receiver = String(bill.receiver || first.receiverName || '-').trim();
        const lines = [
            '✅ อนุมัติรับเข้าคลังเรียบร้อย  GR Completed',
            `📅 วันที่รับ: ${ata} · 👤 ผู้รับลงสินค้า: ${receiver}`,
            '',
            `🏢 ผู้ขาย: ${String(bill.vendor || '-').trim()}`,
            `🏠 คลังสินค้า: ${[...warehouses].join(', ') || bill.warehouse || '-'}`,
            '',
            `📋 รายการตรวจรับเข้าคลัง (${items.length} รายการ):`
        ];
        for (const [index, item] of items.slice(0, 30).entries()) {
            const name = String(item.product || item.productName || `สินค้า #${index + 1}`).trim();
            lines.push(`${index + 1}. ${name}${extra(item) ? ' (ของแถม/นอกบิล)' : ''}  ${item.grQty} ${item.unit || 'ชิ้น'}`);
            const location = String(item.locIn || '').trim();
            const expiry = date(item.exp || item.expRaw || item.expDate);
            const detail = item.noExpiry
                ? `ไม่มีวันหมดอายุ${item.lotCode ? ` · Lot: ${item.lotCode}` : ''}`
                : expiry ? `⏳ หมดอายุ: ${expiry}` : '';
            if (location || detail) lines.push([location && `📍 [${location}]`, detail].filter(Boolean).join('  '));
        }
        if (items.length > 30) lines.push(`📦 และรายการอื่นๆ อีก ${items.length - 30} รายการ (ตรวจสอบได้ในระบบ GR)`);
        const remark = Object.hasOwn(bill, 'remark') ? bill.remark : first.remark;
        if (remark) lines.push('', `📝 หมายเหตุ: ${remark}`);
        lines.push('', '🤖 ระบบตรวจรับสินค้าเข้าคลัง AKRA Goods Receipt (GR)');
        return lines.join('\n');
    }

    const dialog = document.getElementById('gr-copy-dialog');
    const field = dialog.querySelector('textarea');
    function selectText() {
        field.focus();
        field.select();
        field.setSelectionRange(0, field.value.length);
        field.scrollTop = 0;
    }
    document.getElementById('gr-copy-select').onclick = selectText;
    dialog.onclose = () => { field.value = ''; };
    function close() {
        if (dialog.open) dialog.close();
        field.value = '';
    }

    function bind(button, bill, ownsSession) {
        button.hidden = bill?.status !== 'GR Completed' ||
            !((bill.items || []).some(received) || (bill.extraItems || []).some(received));
        button.onclick = null;
        if (button.hidden) return;
        ownsSession ??= captureGRHistoryOwner();
        button.textContent = 'คัดลอกข้อความ LINE';
        button.setAttribute('aria-label', `คัดลอกข้อความ LINE ${bill.items?.[0]?.grNumber || bill.grNumber || bill.poNumber || bill.vendor || ''}`.trim());
        button.onclick = async function copy(event) {
            event.stopPropagation();
            if (!ownsSession()) return showNotification('เซสชันเปลี่ยนแล้ว กรุณาเปิดบิลใหม่', 'warning');
            const text = message(bill);
            if (!text) return showNotification('ไม่พบรายการรับสินค้าในบิลนี้', 'warning');
            try {
                await navigator.clipboard.writeText(text);
            } catch {
                // Embedded browsers may deny clipboard access. Leave selectable text on failure.
                if (!ownsSession() || !button.isConnected || button.onclick !== copy || button.closest('.hidden')) return;
                field.value = text;
                if (!dialog.open) dialog.showModal();
                selectText();
                try {
                    if (!document.execCommand('copy')) return;
                } catch { return; }
                close();
            }
            if (ownsSession()) showNotification('คัดลอกแล้ว วางใน LINE ได้เลย');
        };
    }

    function bindList(container, groups) {
        const ownsSession = captureGRHistoryOwner();
        container.querySelectorAll('[data-gr-copy-index]').forEach(button => {
            bind(button, groups[button.dataset.grCopyIndex], ownsSession);
        });
    }

    window.GrLineCopy = { bind, bindList, close, message };
})();

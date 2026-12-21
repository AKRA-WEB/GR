(function () {
    'use strict';

    const filters = document.getElementById('gr-prep-filters');
    const list = document.getElementById('po-list-container');
    const chips = document.getElementById('wh-chips');
    const dialog = document.getElementById('gr-prep-dialog');
    const retry = document.getElementById('gr-prep-retry');
    const desktop = window.matchMedia('(min-width: 761px) and (any-pointer: fine)');
    const labels = { '': 'ทั้งหมด', late: 'เลยกำหนด', pending: 'รอจัดพื้นที่', ready: 'พร้อมรับเข้า', prepared: 'จัดพื้นที่แล้ว', not_needed: 'ไม่ต้องจัด' };
    const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
    const date = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const cards = new Map();
    let current = null;
    let filter = '';
    let dragging = null;
    let editing = null;
    let confirmedDestination = null;
    let failedRefresh = false;

    // Only a fresh signed response can supply a decision or enable an action. The
    // fast cached list is still safe for browsing while its refresh is pending.
    function accept(data) {
        if (!isGRSessionOwnerCurrent(current)) filter = '';
        current = null;
        failedRefresh = false;
        const counts = new Map();
        for (const row of data.pendingPOs) {
            if (row.status === 'Pending GR') counts.set(row.poId, (counts.get(row.poId) || 0) + 1);
        }
        if (!data.pendingPOs.some(row => 'spacePreparation' in row)) {
            filter = '';
            return;
        }
        try {
            current = { data, counts, owner: window.appSession, token: getSessionToken(),
                scope: grSessionCacheScope(), stamp: window.AkraModule?.sessionStamp?.() };
        } catch (_) {
            // Token access can be suspended during a Main permission refresh.
            failedRefresh = true;
        }
    }

    function isCurrentOwner() {
        return current?.data === appData && isGRSessionOwnerCurrent(current);
    }

    function invalidate() {
        if (!current) return;
        current.data = null;
        failedRefresh = true;
        if (dialog.open) dialog.close();
        if (window.appSession) renderPOListForReceiving();
    }

    function status(group) {
        if (group.status !== 'Pending GR' || !isCurrentOwner()
            || grReconcilingBillKeys.get(poBillGroupKey(group)) === current.scope) return null;
        const space = group.items[0]?.spacePreparation;
        if (!space || !uuid.test(space.poId) || !/^[a-f0-9]{64}$/i.test(space.sourceRevision)
            || space.itemCount !== group.items.length || space.itemCount !== current.counts.get(space.poId)
            || !Number.isSafeInteger(space.revision) || space.revision < 0
            || !['pending', 'prepared', 'not_needed'].includes(space.state)
            || (space.state !== 'pending' && (!space.actorName || !Number.isFinite(Date.parse(space.markedAt))))) return null;
        const ids = new Set();
        for (const row of group.items) {
            const decision = row.spacePreparation;
            if (!decision || row.status !== 'Pending GR' || row.poId !== space.poId || row.warehouse !== group.warehouse
                || (row.receivingEventId || '') !== (group.receivingEventId || '')
                || !uuid.test(row.uid) || ids.has(row.uid)
                || ['poId', 'itemCount', 'sourceRevision', 'revision', 'state', 'canEdit', 'canMove', 'movable', 'actorName', 'markedAt']
                    .some(key => decision[key] !== space[key])) return null;
            ids.add(row.uid);
        }
        return space;
    }

    function beginRender(groups) {
        cards.clear();
        clearDrag();
        const visible = !['Draft GR', 'Pending Review', 'GR Completed'].includes(document.getElementById('r-status-filter').value);
        filters.hidden = !visible || !isCurrentOwner();
        retry.hidden = !visible || !failedRefresh;
        if (filters.hidden) return;
        const counts = { '': groups.length, late: 0, pending: 0, prepared: 0, not_needed: 0 };
        for (const group of groups) {
            if (isLateReceivingBill(group)) counts.late++;
            const space = status(group);
            if (space) counts[space.state]++;
            else if (group.status === 'Pending GR') retry.hidden = false;
        }
        counts.ready = counts.prepared + counts.not_needed;
        const keys = Object.keys(labels);
        const options = keys.map(key => `<option value="${key}"${key === filter ? ' selected' : ''}>${labels[key]} (${counts[key]})</option>`).join('');
        filters.innerHTML = `<select class="gr-control-field input-field" aria-label="กำหนดรับและการจัดพื้นที่">${options}</select>`
            + keys.map(key => `<button type="button" data-gr-prep="${key}" aria-pressed="${key === filter}">${labels[key]} <span>${counts[key]}</span></button>`).join('');
    }

    function card(group) {
        if (group.status !== 'Pending GR' || !isCurrentOwner()) return null;
        const space = status(group);
        if (!space) return { row: '<div class="gr-prep-row gr-prep-muted">ไม่มีข้อมูลการเตรียมพื้นที่</div>' };
        const canMove = desktop.matches && space.movable === true && space.canMove === true && GR_WAREHOUSES.includes(group.warehouse);
        const canEdit = space.canEdit === true && canReceiveGR();
        cards.set(space.poId, { group, space, canEdit, canMove, snapshot: current });
        const move = canMove ? '<button type="button" data-gr-action="move">ย้ายคลัง</button>'
            : desktop.matches && space.movable === false ? '<span class="gr-prep-muted">รับบางส่วนแล้ว · ย้ายไม่ได้</span>' : '';
        let content;
        if (space.state === 'pending') {
            content = canEdit ? `<button type="button" data-gr-action="prepared"><span aria-hidden="true">✓</span>จัดพื้นที่แล้ว</button>
                <button type="button" data-gr-action="not_needed">ไม่ต้องจัด</button>` : 'ยังไม่ได้จัด';
        } else {
            const answer = space.state === 'prepared' ? labels.prepared : 'ไม่ต้องจัดพื้นที่';
            content = `<div class="gr-prep-answer"><span aria-hidden="true">✓</span>
                <div><strong>${answer}</strong><small>${esc(space.actorName)} · ${date.format(new Date(space.markedAt))} น.</small></div></div>
                ${canEdit ? '<button type="button" data-gr-action="edit">แก้ไข</button>' : ''}`;
        }
        return {
            attributes: `data-gr-po="${space.poId}" draggable="${canMove}"`,
            move,
            row: `<section class="gr-prep-row" data-gr-state="${space.state}" aria-label="การเตรียมพื้นที่">${content}</section>`
        };
    }

    function finishRender() {
        const movable = Array.from(cards.values()).some(value => value.canMove);
        chips.classList.toggle('gr-move-targets', movable);
        if (movable) chips.insertAdjacentHTML('beforeend', '<span class="gr-move-tip">ลากการ์ดมาวางที่ปุ่มคลังเพื่อย้ายคลังในใบ PO</span>');
        if (dialog.open && !valid(editing)) dialog.close();
    }

    function valid(entry) {
        return entry && entry.snapshot === current && isCurrentOwner()
            && cards.get(entry.space.poId)?.space === entry.space && status(entry.group) === entry.space;
    }

    function focusCard(poId) {
        const target = list.querySelector(`[data-gr-po="${poId}"] [data-gr-action]:not([data-gr-action="move"])`)
            || list.querySelector(`[data-gr-po="${poId}"] [role="button"]`)
            || (!retry.hidden && retry.querySelector('button'))
            || (!filters.hidden && activeFilterControl())
            || chips.querySelector('[aria-pressed="true"]');
        target?.focus();
    }

    function activeFilterControl() {
        const select = filters.querySelector('select');
        return select?.offsetWidth ? select : filters.querySelector('[aria-pressed="true"]');
    }

    function selectFilter(key) {
        if (!isCurrentOwner() || receivingMutationInFlight || !Object.hasOwn(labels, key)) return;
        filter = key;
        renderPOListForReceiving();
        activeFilterControl()?.focus();
    }

    filters.addEventListener('change', event => selectFilter(event.target.value));
    filters.addEventListener('click', event => {
        const button = event.target.closest('[data-gr-prep]');
        if (button) selectFilter(button.dataset.grPrep);
    });

    function openDialog(entry, title, content, action = '') {
        editing = entry;
        confirmedDestination = null;
        dialog.innerHTML = `<h2 id="gr-prep-title">${title}</h2>
            <p>${esc(entry.group.vendor)}${entry.group.poNumber ? ' · เลขที่ ' + esc(entry.group.poNumber) : ''}</p>
            ${content}<div class="gr-prep-dialog-actions">
            <button type="button" data-dialog="cancel" autofocus>ยกเลิก</button>${action}</div>`;
        if (!dialog.open) dialog.showModal();
        else dialog.querySelector('[autofocus]').focus();
    }

    function confirmMove(entry, to) {
        if (!valid(entry) || !entry.canMove || !desktop.matches || !GR_WAREHOUSES.includes(to) || to === entry.group.warehouse) return;
        openDialog(entry, 'ยืนยันย้ายคลังในใบ PO',
            `<div class="gr-move-route">${getWarehouseBadge(entry.group.warehouse)} → ${getWarehouseBadge(to)}</div>
            <p>ย้ายสินค้าทั้ง ${entry.space.itemCount} รายการในบิลนี้ไปคลัง ${to} ทั้งใน GR และใบ PO ต้นทาง</p>
            ${entry.space.state === 'pending' ? '' : '<p class="gr-move-warning">ต้องตรวจพื้นที่ที่คลังใหม่ สถานะจะกลับเป็น “ยังไม่ได้จัด”</p>'}
            <small>การย้ายคลังในใบ PO ไม่มีการโอนสต็อก</small>`,
            '<button type="button" data-dialog="move">ยืนยันย้ายคลัง</button>');
        confirmedDestination = to;
    }

    function fromCard(target) {
        return cards.get(target.closest('[data-gr-po]')?.dataset.grPo);
    }

    list.addEventListener('click', event => {
        const action = event.target.closest('[data-gr-action]')?.dataset.grAction;
        if (!action) return;
        if (action === 'prepared') event.preventDefault();
        const entry = fromCard(event.target);
        if (!valid(entry) || receivingMutationInFlight) return;
        if (action === 'move' && entry.canMove && desktop.matches) {
            const options = GR_WAREHOUSES.filter(w => w !== entry.group.warehouse).map(w => `<option>${w}</option>`).join('');
            openDialog(entry, 'เลือกคลังปลายทาง', `<p>คลังตาม PO ${getWarehouseBadge(entry.group.warehouse)}</p>
                <label for="gr-destination">ย้ายไปคลัง</label><select id="gr-destination">${options}</select>`,
                '<button type="button" data-dialog="next">ถัดไป</button>');
        } else if (action === 'edit' && entry.canEdit) {
            const next = entry.space.state === 'prepared' ? 'not_needed' : 'prepared';
            openDialog(entry, 'แก้ไขสถานะพื้นที่', `<button type="button" data-dialog="${next}">${next === 'prepared' ? labels.prepared : 'รับทราบ · ไม่ต้องจัด'}</button>
                <button type="button" data-dialog="pending">ยกเลิกการยืนยัน</button>`);
        } else if (action === 'prepared' || action === 'not_needed') {
            return save(entry, action);
        }
    });

    dialog.addEventListener('click', event => {
        const button = event.target.closest('[data-dialog]');
        if (!dialog.open || !button) return;
        const action = button.dataset.dialog;
        const entry = editing;
        if (action === 'next') return confirmMove(entry, dialog.querySelector('select').value);
        dialog.close();
        if (action !== 'cancel') return save(entry, action, confirmedDestination);
    });

    function clearDrag() {
        dragging = null;
        chips.classList.remove('gr-dragging');
        chips.querySelector('.gr-source')?.classList.remove('gr-source');
        chips.querySelector('.gr-drop-active')?.classList.remove('gr-drop-active');
    }

    list.addEventListener('dragstart', event => {
        const entry = fromCard(event.target);
        if (!desktop.matches || !valid(entry) || !entry.canMove || receivingMutationInFlight
            || event.target.closest('button, label, input, [role="button"]')) return event.preventDefault();
        dragging = entry;
        chips.classList.add('gr-dragging');
        chips.querySelector(`[data-gr-wh="${entry.group.warehouse}"]`)?.classList.add('gr-source');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', 'GR');
    });
    list.addEventListener('dragend', clearDrag);

    function destination(event) {
        const button = event.target.closest('[data-gr-wh]');
        const warehouse = button?.dataset.grWh;
        if (!valid(dragging) || !desktop.matches || !GR_WAREHOUSES.includes(warehouse) || warehouse === dragging.group.warehouse) return null;
        return button;
    }

    chips.addEventListener('dragover', event => {
        const button = destination(event);
        if (!button) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        button.classList.add('gr-drop-active');
    });
    chips.addEventListener('dragleave', event => event.target.closest('[data-gr-wh]')?.classList.remove('gr-drop-active'));
    chips.addEventListener('drop', event => {
        const button = destination(event);
        const entry = dragging;
        clearDrag();
        if (!button) return;
        event.preventDefault();
        confirmMove(entry, button.dataset.grWh);
    });
    desktop.addEventListener('change', () => {
        if (dialog.open) dialog.close();
        if (current) renderPOListForReceiving();
    });

    async function save(entry, action, to) {
        if (receivingMutationInFlight || grOpenDetailInFlight || !valid(entry)) return;
        const move = action === 'move';
        const { group, space, snapshot } = entry;
        if (move) {
            if (!desktop.matches || !entry.canMove || !GR_WAREHOUSES.includes(to) || to === group.warehouse) return;
        } else if (!entry.canEdit || !['pending', 'prepared', 'not_needed'].includes(action) || action === space.state) return;
        const payload = { poId: space.poId, sourceRevision: space.sourceRevision, expectedRevision: space.revision,
            requestId: crypto.randomUUID(), ...(move ? { fromWarehouse: group.warehouse, toWarehouse: to } : { state: action }) };
        receivingMutationInFlight = true;
        grActiveDataRequestGeneration++;
        list.inert = true;
        showDataLoading(move ? 'กำลังย้ายคลังในใบ PO...' : 'กำลังบันทึกสถานะพื้นที่...');
        try {
            const result = await apiCall(move ? 'movePoWarehouse' : 'setGrSpacePreparation', payload).catch(() => null);
            if (!isGRSessionOwnerCurrent(snapshot)) return;
            // A timeout may conceal a commit. Read once, never replay or reverse
            // the mutation, and prevent another write against an uncertain list.
            clearReceivingCaches();
            const fresh = await openReceivingInBackground({ bypassCache: true });
            if (!isGRSessionOwnerCurrent(snapshot)) return;
            if (!fresh) {
                invalidate();
                showNotification('ยังยืนยันผลไม่ได้ กรุณาโหลดข้อมูลล่าสุดก่อนทำรายการอีกครั้ง', 'warning');
            } else if (result?.success === true && result.poId === space.poId) {
                const latest = groupedPOs.find(g => g.status === 'Pending GR' && g.items[0]?.poId === space.poId);
                if (!latest || latest.warehouse !== (move ? to : group.warehouse)
                    || status(latest)?.state !== (move ? 'pending' : action)) {
                    showNotification('ข้อมูลบิลเปลี่ยนไปหรือยังโหลดสถานะไม่ได้ กรุณาตรวจสอบข้อมูลล่าสุด', 'warning');
                    return;
                }
                const suffix = cards.has(space.poId) ? '' : ' · ตรวจตัวกรองเพื่อดูบิล';
                showNotification((move ? `ย้ายคลังในใบ PO จาก ${group.warehouse} ไป ${to} แล้ว` : 'บันทึกสถานะพื้นที่แล้ว') + suffix, 'success');
            } else if (result?.status === 403) {
                showNotification('ไม่มีสิทธิ์ทำรายการนี้', 'error');
            } else if (result?.status === 409) {
                showNotification('ข้อมูลบิลเปลี่ยนแล้ว กรุณาตรวจสอบข้อมูลล่าสุดก่อนทำรายการอีกครั้ง', 'warning');
            } else {
                showNotification('ยังยืนยันผลไม่ได้ กรุณาตรวจสอบข้อมูลล่าสุดก่อนทำรายการอีกครั้ง', 'warning');
            }
        } finally {
            list.inert = false;
            receivingMutationInFlight = false;
            if (!window.appSession || window.appSession === snapshot.owner) hideDataLoading();
            if (isGRSessionOwnerCurrent(snapshot)) focusCard(space.poId);
        }
    }

    window.GrSpacePreparation = {
        accept, invalidate, isCurrentOwner, beginRender, card, finishRender,
        get filter() { return isCurrentOwner() ? filter : ''; },
        resetFilter() { filter = ''; },
        matches(group) {
            if (filter === 'late') return isLateReceivingBill(group);
            const state = status(group)?.state;
            return filter === 'ready' ? state === 'prepared' || state === 'not_needed' : state === filter;
        }
    };
})();

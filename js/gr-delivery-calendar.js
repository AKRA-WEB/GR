(function () {
    'use strict';

    const pageSize = 5;
    const dayMs = 86400000;
    const weekdays = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
    const sources = {
        confirmed: ['✓', 'ยืนยันแล้ว'],
        partial: ['◐', 'ยืนยันบางรายการ'],
        estimated_p50: ['≈', 'คาดการณ์รับครั้งแรก (P50)'],
        estimated_p75: ['≈', 'คาดการณ์จากประวัติผู้ขาย'],
        followup: ['!', 'เลยวันคาดการณ์ · รอติดตาม']
    };
    const thai = options => new Intl.DateTimeFormat('th-TH-u-ca-buddhist', { timeZone: 'UTC', month: 'long', year: 'numeric', ...options });
    const monthLabel = thai({});
    const dateLabel = thai({ day: 'numeric', weekday: 'long' });
    const iso = date => date.toISOString().slice(0, 10);
    // Calendar calculations use UTC midnight after resolving the Bangkok civil date.
    const bangkok = ms => iso(new Date(ms + 7 * 3600000));
    const dayDate = day => new Date(day + 'T00:00:00Z');
    const isForecast = group => group.planSource === 'estimated_p50' || group.planSource === 'estimated_p75';
    let view;

    function dayKey(value) {
        const raw = String(value || '').trim();
        const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
        if (local) {
            const year = Number(local[3]);
            value = `${year >= 2400 ? year - 543 : year}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}`;
        } else if (/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(raw) && Number.isFinite(Date.parse(raw))) {
            return bangkok(Date.parse(raw));
        } else value = raw;
        if (!/^\d{4}-\d\d-\d\d$/.test(value)) return '';
        const date = dayDate(value);
        return Number.isFinite(+date) && iso(date) === value ? value : '';
    }

    function badge(source, label, vendor = '') {
        const [symbol] = sources[source];
        return `<span class="gr-cal-badge" data-source="${source}"><b aria-hidden="true">${symbol}</b>${esc(label)}${vendor ? `<span class="gr-cal-vendor">${esc(vendor)}</span>` : ''}</span>`;
    }

    function monthGrid(selected, today, days) {
        const first = dayDate(selected.slice(0, 7) + '-01');
        const length = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
        let cells = weekdays.map(name => `<span class="gr-cal-weekday">${name}</span>`).join('');
        for (let i = 0; i < first.getUTCDay(); i++) cells += '<span aria-hidden="true"></span>';
        for (let d = 1; d <= length; d++) {
            const date = new Date(+first + (d - 1) * dayMs);
            const key = iso(date);
            const bills = days.get(key) || [];
            const description = [dateLabel.format(date), `${bills.length} บิล`];
            let badges = '';
            for (const source of Object.keys(sources)) {
                const subset = bills.filter(group => group.displaySource === source);
                if (!subset.length) continue;
                description.push(`${sources[source][1]} ${subset.length}`);
                badges += badge(source, subset.length, subset[0].vendor);
            }
            cells += `<button type="button" class="gr-cal-day" data-cal-date="${key}" aria-label="${esc(description.join(' · '))}"
                aria-pressed="${key === selected}" tabindex="${key === selected ? 0 : -1}" ${key === today ? 'aria-current="date"' : ''}>
                <span class="gr-cal-number">${d}</span>${badges}</button>`;
        }
        return `<div class="gr-cal-toolbar">
            <h3 class="gr-cal-month" aria-live="polite">${monthLabel.format(first)}</h3>
            <div class="gr-cal-nav"><button type="button" data-cal-nav="prev" aria-label="เดือนก่อนหน้า">‹</button>
            <button type="button" data-cal-nav="today">วันนี้</button>
            <button type="button" data-cal-nav="next" aria-label="เดือนถัดไป">›</button></div></div>
            <div class="gr-cal-grid" role="group" aria-label="วันที่สินค้าเข้า">${cells}</div>`;
    }

    function schedule(group) {
        const prepare = dayKey(group.prepareDate);
        const cutoff = group.planSource === 'estimated_p50' && dayKey(group.followUpDate);
        if (!prepare && !cutoff) return '';
        return `<span class="gr-cal-timing">
            ${prepare ? `<span class="gr-cal-prepare">เตรียมพื้นที่ <time datetime="${prepare}">${esc(displayGRDate(group.prepareDate))}</time></span>` : ''}
            ${cutoff ? `<span class="gr-cal-followup">${group.followUp ? 'เลยวันที่' : 'ติดตามหากเลย'} <time datetime="${cutoff}">${esc(displayGRDate(group.followUpDate))}</time> (P75)</span>` : ''}
        </span>`;
    }

    function details(bills, undated, selected, page) {
        const title = undated ? 'ยังไม่ระบุวันเข้า' : dateLabel.format(dayDate(selected));
        const pages = Math.ceil(bills.length / pageSize);
        const rows = bills.slice(page * pageSize, (page + 1) * pageSize).map(group => {
            let label = sources[group.displaySource]?.[1];
            if (group.planSource === 'partial') label = `ยืนยัน ${group.confirmedItemCount || 0}/${group.totalItemCount || group.items.length} รายการ`;
            if (isForecast(group)) {
                const count = Number(group.vendorLeadSampleCount);
                if (group.planSource === 'estimated_p50') {
                    label = (group.followUp ? 'รอติดตาม · ' : '') + sources.estimated_p50[1];
                } else if (!group.followUp && count) label = 'คาดการณ์';
                if (Number.isSafeInteger(count) && count > 0) {
                    label += ` · ประวัติ ${count} บิล` + (count < 20 ? ' · ข้อมูลน้อย' : '');
                }
            }
            const note = undated ? `<span class="gr-cal-reason">${esc(deliveryPlanReason(group))}</span>` : badge(group.displaySource, label);
            return `<button type="button" class="gr-cal-order" data-cal-open="${esc(group.index)}">
                <span><strong>${esc(group.vendor || 'ไม่ระบุผู้ขาย')}</strong>
                <span class="gr-cal-meta">${esc(group.poNumber || '-')} · ${esc(group.warehouse || '-')} · ${group.items.length} รายการ · ${esc(receivingStatusLabel(group.status))}</span>
                ${undated ? '' : schedule(group)}</span>
                ${note}<span class="gr-cal-link">เปิดบิล ›</span></button>`;
        }).join('');
        const pagination = pages > 1 ? `<div class="gr-cal-nav">
            <button type="button" data-cal-page="prev" ${page === 0 ? 'disabled' : ''}>ก่อนหน้า</button>
            <span>หน้า ${page + 1} / ${pages}</span>
            <button type="button" data-cal-page="next" ${page + 1 === pages ? 'disabled' : ''}>ถัดไป</button></div>` : '';
        return `<section class="gr-cal-detail" aria-labelledby="gr-cal-selected">
            <div class="gr-cal-toolbar"><h3 id="gr-cal-selected" aria-live="polite">${title} · ${bills.length} บิล</h3>
            ${!undated && bills.length ? '<button type="button" data-cal-filter>ดูในงานรับสินค้า</button>' : ''}</div>
            ${rows || `<p class="gr-cal-empty">${undated ? 'ไม่มีบิลที่รอระบุวันเข้า' : 'ไม่มีแผนสินค้าเข้าในวันที่เลือก'}</p>`}${pagination}</section>`;
    }

    function render(container, groups) {
        const days = new Map();
        const undated = [];
        let today = bangkok(Date.now());
        for (const group of groups) {
            const key = Object.hasOwn(sources, group.planSource) && dayKey(group.plannedDate);
            if (!key) { undated.push(group); continue; }
            if (!days.has(key)) days.set(key, []);
            // Passing the median alone never triggers tracking. The list supplies
            // the P75 decision, and a confirmed supplier date takes precedence.
            const displaySource = isForecast(group) && group.followUp ? 'followup' : group.planSource;
            days.get(key).push({ ...group, displaySource });
        }
        if (!view || view.owner !== window.appSession) {
            view = { owner: window.appSession, selected: today, tab: 'month', page: 0 };
        }

        function draw(focus) {
            const noDate = view.tab === 'undated';
            const bills = noDate ? undated : days.get(view.selected) || [];
            view.page = Math.max(0, Math.min(view.page, Math.ceil(bills.length / pageSize) - 1));
            container.innerHTML = `<div class="gr-cal-tabs" role="group" aria-label="มุมมองแผนสินค้าเข้า">
                <button type="button" data-cal-tab="month" aria-pressed="${!noDate}">ปฏิทินรายเดือน</button>
                <button type="button" data-cal-tab="undated" aria-pressed="${noDate}">ยังไม่ระบุวัน · ${undated.length}</button></div>
                <div class="${noDate ? 'gr-cal-unplanned' : 'gr-cal-month-layout'}">
                    ${noDate ? '' : `<div class="gr-cal-dates">${monthGrid(view.selected, today, days)}</div>`}
                    ${details(bills, noDate, view.selected, view.page)}
                </div>`;
            if (focus) container.querySelector(focus)?.focus();
        }

        function select(key, focus) {
            view.selected = key;
            view.page = 0;
            draw(focus || `[data-cal-date="${key}"]`);
        }

        container.onclick = event => {
            const button = event.target.closest('button');
            if (!button || container.isConnected === false || view.owner !== window.appSession) return;
            const { calTab, calNav, calDate, calOpen, calFilter, calPage } = button.dataset;
            if (calOpen !== undefined) {
                const group = groups.find(g => g.index === Number(calOpen));
                if (group) return openReceivingDetail(group.index, { refresh: true });
            } else if (calFilter !== undefined) {
                const offset = days.get(view.selected)?.[0]?.daysUntil;
                const calculated = (dayDate(view.selected) - dayDate(today)) / dayMs;
                setDeliveryPlanDayFilter(offset == null || offset === '' || !Number.isInteger(Number(offset)) ? calculated : Number(offset));
            } else if (calTab) {
                view.tab = calTab;
                select(view.selected, `[data-cal-tab="${calTab}"]`);
            } else if (calNav) {
                today = bangkok(Date.now());
                const target = dayDate(view.selected);
                target.setUTCMonth(target.getUTCMonth() + (calNav === 'next' ? 1 : -1), 1);
                select(calNav === 'today' ? today : iso(target), `[data-cal-nav="${calNav}"]`);
            } else if (calDate) select(calDate);
            else if (calPage) {
                view.page += calPage === 'next' ? 1 : -1;
                const pages = Math.ceil((view.tab === 'undated' ? undated : days.get(view.selected)).length / pageSize);
                draw(`[data-cal-page="${view.page === 0 ? 'next' : view.page + 1 === pages ? 'prev' : calPage}"]`);
            }
        };
        container.onkeydown = event => {
            const key = event.target.dataset.calDate;
            if (!key || view.owner !== window.appSession || event.altKey || event.ctrlKey || event.metaKey) return;
            const date = dayDate(key);
            const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -date.getUTCDay(), End: 6 - date.getUTCDay() }[event.key];
            if (!Number.isInteger(delta)) return;
            event.preventDefault();
            select(iso(new Date(+date + delta * dayMs)));
        };
        draw();
    }

    window.GrDeliveryCalendar = { render };
})();

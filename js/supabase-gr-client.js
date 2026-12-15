/**
 * ============================================================================
 * AKRA GR (GOODS RECEIPT) SUPABASE API CLIENT
 * Supabase is the canonical GR store. PO warehouse moves use the PO Edge
 * Function with the same signed Main session and mutation safeguards.
 * ============================================================================
 */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.AkraSupabaseGR = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {

    const API_URL = 'https://hgxrrskztbpejirrdpbq.supabase.co/functions/v1/gr-api';
    const READ_ACTIONS = new Set(['bootstrap', 'getInitialData', 'getProducts', 'getDeliveryPlanning', 'getProductReceiptHistory', 'getVendorLeadtimeInsights', 'getVendorReceiptHistory', 'getGrDashboardAnalytics']);

    function delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    async function request(action, data, token) {
        const bridge = typeof window !== 'undefined' && window.AkraModule?.embedded ? window.AkraModule : null;
        if (bridge) token = bridge.getToken();
        const session = typeof window !== 'undefined' ? window.appSession : undefined;
        const operation = async () => {
            const result = await transportRequest(action, data, token).catch(error => {
                let current = typeof window === 'undefined' || window.appSession === session;
                try { if (bridge && bridge.getToken() !== token) current = false; } catch (_) { current = false; }
                if (!current) throw Object.assign(new Error('session_changed'), { reason: 'session_changed', cause: error });
                throw error;
            });
            let current = typeof window === 'undefined' || window.appSession === session;
            try { if (bridge && bridge.getToken() !== token) current = false; } catch (_) { current = false; }
            if (!current) {
                const error = new Error('บัญชีหรือเซสชันเปลี่ยนแล้ว กรุณาตรวจสอบผลรายการจาก BUYMORETH ก่อนทำซ้ำ');
                error.reason = 'session_changed';
                throw error;
            }
            if (bridge && !READ_ACTIONS.has(action) && result && result.success !== false && result.status !== 'error') {
                bridge.markSaved?.();
            }
            return result;
        };
        return bridge && !READ_ACTIONS.has(action) ? bridge.runMutation(operation) : operation();
    }

    async function transportRequest(action, data, token) {
        if (!token) throw Object.assign(new Error('กรุณาเข้าสู่ระบบใหม่'), { reason: 'no_token', status: 401 });
        const isRead = READ_ACTIONS.has(action);
        const attempts = isRead ? 2 : 1;
        let lastError = null;

        for (let attempt = 1; attempt <= attempts; attempt++) {
            const controller = new AbortController();
            let timedOut = false;
            const timeoutId = setTimeout(() => { timedOut = true; controller.abort(); }, isRead ? 25000 : 35000);
            try {
                const endpoint = action === 'movePoWarehouse' ? API_URL.replace(/gr-api$/, 'po-api') : API_URL;
                const response = await fetch(endpoint, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action, data: data || {}, token }),
                    signal: controller.signal
                });
                const payload = await response.json().catch(() => ({}));
                if (!response.ok) {
                    const error = new Error(payload.message || payload.reason || `GR API HTTP ${response.status}`);
                    error.reason = payload.reason || '';
                    error.errorCode = payload.errorCode || '';
                    error.conflictReason = payload.conflictReason || '';
                    error.conflictItemId = payload.conflictItemId || null;
                    error.status = response.status;
                    throw error;
                }
                return payload;
            } catch (error) {
                if (timedOut && error.name === 'AbortError') error.reason = 'request_timeout';
                lastError = error;
                if (attempt < attempts && (error.reason === 'request_timeout' || error instanceof TypeError)) {
                    await delay(250 * attempt);
                    continue;
                }
                throw error;
            } finally {
                clearTimeout(timeoutId);
            }
        }
        throw lastError || new Error('GR API unavailable');
    }

    return {
        request,
        getInitialData: (data, token) => request('getInitialData', data, token),
        bulkReceivePO: (data, token) => request('bulkReceivePO', data, token),
        recallGR: (data, token) => request('recallGR', data, token),
        getProductReceiptHistory: (data, token) => request('getProductReceiptHistory', data, token),
        getVendorLeadtimeInsights: (data, token) => request('getVendorLeadtimeInsights', data, token),
        getVendorReceiptHistory: (data, token) => request('getVendorReceiptHistory', data, token),
        getGrDashboardAnalytics: (data, token) => request('getGrDashboardAnalytics', data, token),
        API_URL
    };
}));

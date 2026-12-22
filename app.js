// EZY Pawnshop 2006 Web PWA - Application Logic

// ==================== 1. DATABASE & STATE INITIALIZATION ====================
const DEFAULT_CUSTOMERS = [];
const DEFAULT_USERS = [];
const DEFAULT_TICKETS = [];
const DEFAULT_PAYMENTS = [];

// HTML Escaping utility to prevent Stored/DOM Cross-Site Scripting (XSS)
function escapeHtml(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Authenticated fetch wrapper — automatically attaches Bearer Token and CSRF header
async function authFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (typeof state !== 'undefined' && state.authToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${state.authToken}`);
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'EZY-PawnShop');
  }
  return fetch(url, { ...options, headers });
}

const DEFAULT_CONFIG = {
  shop_name: 'โรงรับจำนำ อีซี่ Pawnshop 2006',
  bank_name: 'ธนาคารกสิกรไทย',
  bank_logo: 'Logobank-kb.jpg',
  bank_color: '#178e3d',
  bank_acc: '026-8-91256-0',
  bank_acc_name: 'บจ. อีซี่ โรงรับจำนำ 2006',
  system_id: 3,
  line_oa_id: '',
  line_webhook_url: (typeof window !== 'undefined' && window.location && window.location.origin ? window.location.origin : 'https://ezy-pawnshop2006.rainbow-ocean.site') + '/api/line-webhook',
  line_forward_webhook_url: 'https://expsoon.rainbow-ocean.site/line/webhook'
};

const DEFAULT_SYNC_HISTORY = [
  { timestamp: '2026-07-20 15:30:22', status: 'สำเร็จ', count: '4 รายการ' }
];

const DEFAULT_BACKUP_HISTORY = [
  { timestamp: '2026-07-21 16:15:00', filename: 'PawnShop_2569-07-21.zip', status: 'สำเร็จ (Cloudflare R2)' }
];

const DEFAULT_POSITIONS = ['ผู้จัดการ', 'ผู้ช่วยผู้จัดการ', 'พนักงานต้อนรับ', 'พนักงานการเงิน'];

const DEFAULT_HOLIDAYS = [
  { h_date: '2026/01/01' },
  { h_date: '2026/04/13' },
  { h_date: '2026/04/14' },
  { h_date: '2026/04/15' },
  { h_date: '2026/05/01' },
  { h_date: '2026/07/28' }
];

// Normalizes database keys to prevent case-insensitivity issues from MySQL sync
function normalizeKeys(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map(normalizeKeys);
  }
  
  const keyMapping = {
    'systemid': 'SystemID',
    'budyear': 'BudYear',
    'bookno': 'BookNo',
    'docno': 'DocNo',
    'asstotal': 'Asstotal',
    'id': 'Id',
    'custcode': 'CustCode',
    'cust_code': 'CustCode',
    'model': 'Model',
    'billstat': 'BillStat',
    'monthint': 'MonthInt',
    'appdate': 'AppDate',
    'expdate': 'ExpDate',
    'name': 'Name',
    'tel': 'Tel',
    'position': 'Position',
    'userid': 'UserID',
    'password': 'Password',
    'billdate': 'BillDate',
    'billno': 'BillNo',
    'billtype': 'BillType',
    'slip': 'Slip',
    'totalint': 'Totalint',
    'monthtotal': 'MonthTotal'
  };
  
  const normalized = {};
  for (const k in obj) {
    const lowerKey = k.toLowerCase();
    const targetKey = keyMapping[lowerKey] || k;
    normalized[targetKey] = obj[k];
  }
  return normalized;
}

// Helper for safely writing to LocalStorage (handles QuotaExceededError when storing images/large objects)
function safeSetLocalStorage(key, data) {
  const strData = typeof data === 'string' ? data : JSON.stringify(data);
  try {
    localStorage.setItem(key, strData);
  } catch (err) {
    console.warn(`[LocalStorage] setItem failed for "${key}" (Quota exceeded?), attempting quota cleanup:`, err);
    if (key === 'pawn_payments' && Array.isArray(data)) {
      // Strip heavy base64 slip images from local storage to prevent QuotaExceededError
      const cleaned = data.map(p => {
        if (p && (p.Slip || p.slip) && String(p.Slip || p.slip).length > 200) {
          const pClean = { ...p };
          delete pClean.Slip;
          delete pClean.slip;
          return pClean;
        }
        return p;
      });
      try {
        localStorage.setItem(key, JSON.stringify(cleaned));
        console.log('[LocalStorage] Successfully saved pawn_payments after stripping heavy slip images.');
        return;
      } catch (err2) {
        console.error('[LocalStorage] Still failed to save pawn_payments after stripping slips:', err2);
      }
    }
    // General fallback: clear pawn_sync_history or old cached data if still failing
    try {
      localStorage.removeItem('pawn_sync_history');
      localStorage.removeItem('pawn_backup_history');
      localStorage.setItem(key, strData);
    } catch (err3) {
      console.error('[LocalStorage] Critical quota error, could not save item:', key, err3);
    }
  }
}

// Load or Initialize database tables in LocalStorage (ไม่เก็บข้อมูลความลับหรือรายชื่อลูกค้าทั้งหมดก่อนล็อกอิน)
function initDB() {
  localStorage.removeItem('pawn_users');
  const storedConfig = localStorage.getItem('pawn_config');
  if (!storedConfig) {
    safeSetLocalStorage('pawn_config', DEFAULT_CONFIG);
  } else {
    try {
      const parsed = JSON.parse(storedConfig);
      if (parsed.system_id === undefined) {
        parsed.system_id = 3;
        safeSetLocalStorage('pawn_config', parsed);
      }
    } catch (e) {
      safeSetLocalStorage('pawn_config', DEFAULT_CONFIG);
    }
  }
  if (!localStorage.getItem('pawn_sync_history')) {
    safeSetLocalStorage('pawn_sync_history', DEFAULT_SYNC_HISTORY);
  }
  if (!localStorage.getItem('pawn_backup_history')) {
    safeSetLocalStorage('pawn_backup_history', DEFAULT_BACKUP_HISTORY);
  }
  if (!localStorage.getItem('pawn_positions')) {
    safeSetLocalStorage('pawn_positions', DEFAULT_POSITIONS);
  }
  if (!localStorage.getItem('pawn_holidays')) {
    safeSetLocalStorage('pawn_holidays', DEFAULT_HOLIDAYS);
  }
}

initDB();

// Global App States
let db = {
  customers: [],
  users: [],
  tickets: [],
  payments: [],
  config: JSON.parse(localStorage.getItem('pawn_config')) || DEFAULT_CONFIG,
  sync: JSON.parse(localStorage.getItem('pawn_sync_history')) || DEFAULT_SYNC_HISTORY,
  backup: JSON.parse(localStorage.getItem('pawn_backup_history')) || DEFAULT_BACKUP_HISTORY,
  positions: JSON.parse(localStorage.getItem('pawn_positions')) || DEFAULT_POSITIONS,
  holidays: JSON.parse(localStorage.getItem('pawn_holidays')) || DEFAULT_HOLIDAYS
};

// ==================== FETCH CLOUD DATA (ADMIN AUTHENTICATED ONLY) ====================
// ดึงข้อมูลทั้งหมดเฉพาะเมื่อล็อกอินเป็นผู้ดูแลระบบที่มี Token เท่านั้น
// หากยังไม่ล็อกอิน จะดึงเฉพาะข้อมูลตั้งค่าบัญชีร้าน (/api/config)
async function refreshCloudData(forceRender = true) {
  if (typeof state === 'undefined' || state.userRole !== 'admin' || !state.authToken) {
    await loadLiveBankConfig();
    return false;
  }

  let cloudData = null;
  try {
    const res = await authFetch('/api/sync?t=' + Date.now());
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      cloudData = await res.json();
    }
  } catch (e) {}

  if (cloudData) {
    // 1. Tickets
    if (Array.isArray(cloudData.tickets)) {
      db.tickets = normalizeKeys(cloudData.tickets);
    }
    
    // 2. Customers
    if (Array.isArray(cloudData.customers)) {
      const customers = normalizeKeys(cloudData.customers);
      customers.forEach(c => {
        if (c.Name) c.Name = String(c.Name).replace(/\s+/g, ' ').trim();
      });
      db.customers = customers;
    }
    
    // 3. Payments
    if (Array.isArray(cloudData.payments)) {
      db.payments = normalizeKeys(cloudData.payments);
    }
    
    // 4. Config
    if (cloudData.config && typeof cloudData.config === 'object') {
      db.config = { ...db.config, ...cloudData.config };
      safeSetLocalStorage('pawn_config', db.config);
      applyBankSettingsToUI();
    } else {
      loadLiveBankConfig();
    }
    
    const tCount = Array.isArray(db.tickets) ? db.tickets.length : 0;
    const cCount = Array.isArray(db.customers) ? db.customers.length : 0;
    const pCount = Array.isArray(db.payments) ? db.payments.length : 0;
    console.log(`[Cloud Sync] ซิงค์ข้อมูลล่าสุดสำเร็จ: ${tCount} ตั๋ว, ${cCount} ลูกค้า, ${pCount} การชำระ`);
    
    if (forceRender && state.userRole === 'admin') {
      const activeAdmin = document.querySelector('.admin-viewport .admin-screen.active');
      if (activeAdmin) {
        if (activeAdmin.id === 'scr-reconcile') renderAdminReconcile();
        else if (activeAdmin.id === 'scr-dash' || activeAdmin.id === 'scr-dashboard') renderAdminDashboard();
        else if (activeAdmin.id === 'scr-report') renderAdminReport();
      }
    }
    return true;
  }
  return false;
}

let _cloudDataReady = null;

// Global padding utility
function pad(num) {
  return String(num).padStart(2, '0');
}

// Global interest calculation helper to match active customer mode calculation
function getSafeInterest(t) {
  if (!t) return 0;
  if (typeof calculateActiveInterest === 'function') {
    const calc = calculateActiveInterest(t);
    if (calc && typeof calc.interestAmount === 'number' && !isNaN(calc.interestAmount)) {
      return calc.interestAmount;
    }
  }
  let val = Number(t.Totalint);
  if (isNaN(val) || val === 0) {
    const monthlyInt = Number(t.MonthInt) || (Number(t.Asstotal) * 0.015);
    val = monthlyInt * (Number(t.MonthTotal) || 1);
  }
  return isNaN(val) ? 0 : val;
}

// Ensure shop_name and bank_color config properties exist
if (db.config) {
  let updated = false;
  if (!db.config.shop_name) {
    db.config.shop_name = 'โรงรับจำนำ อีซี่ Pawnshop 2006';
    updated = true;
  }
  if (!db.config.bank_color) {
    db.config.bank_color = '#178e3d';
    updated = true;
  }
  if (updated) {
    localStorage.setItem('pawn_config', JSON.stringify(db.config));
  }
}

function saveDBTable(table) {
  safeSetLocalStorage('pawn_' + table, db[table]);
  // ยกเลิกการ auto-sync ขึ้น Cloudflare อัตโนมัติ เพื่อป้องกันการดันข้อมูล local เก่ากลับไปทับ Cloud
}

async function syncCurrentStateToCloud(table = null) {
  // ยกเลิกกลไกการส่งข้อมูลใน Browser ขึ้น Cloudflare อัตโนมัติ
  return;
}

async function loadLiveBankConfig() {
  let cfg = null;
  // 1. Try /api/config
  try {
    const res = await fetch('/api/config?t=' + Date.now());
    if (res.ok) {
      const data = await res.json();
      if (data && data.config && Object.keys(data.config).length > 0) {
        cfg = data.config;
      }
    }
  } catch(e) {}

  // 2. Try /pawn_config.json
  if (!cfg) {
    try {
      const res2 = await fetch('/pawn_config.json?t=' + Date.now());
      if (res2.ok) {
        cfg = await res2.json();
      }
    } catch(e) {}
  }

  if (cfg && typeof cfg === 'object') {
    db.config = { ...db.config, ...cfg };
    localStorage.setItem('pawn_config', JSON.stringify(db.config));
    applyBankSettingsToUI();
  }
}

let state = {
  currentUser: null,
  userRole: null, // 'customer' or 'admin'
  authToken: '',
  pendingOtpToken: '',
  pendingRole: null,
  pendingUser: null,
  otpCode: '',
  selectedTickets: [], // List of doc numbers for payment
  selectedSlipBase64: '',
  selectedPaymentDateTime: '',
  adminChart: null,
  uploadedSyncCustFile: null,
  uploadedSyncTicketFile: null,
  uploadedBackupFile: null
};

// Register Service Worker for Web Push Notifications
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('Service Worker registration failed:', err);
    });
  });
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function getPushRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  let reg = await navigator.serviceWorker.getRegistration('/sw.js');
  if (!reg) {
    reg = await navigator.serviceWorker.register('/sw.js');
  }
  await navigator.serviceWorker.ready;
  return reg;
}

function updatePushButtonsUI(isSubscribed) {
  const btns = [document.getElementById('btn-cust-push'), document.getElementById('btn-admin-push')];
  btns.forEach((btn) => {
    if (!btn) return;
    const isCust = btn.id === 'btn-cust-push';
    const icon = btn.querySelector('i');
    const label = btn.querySelector('.push-btn-label');
    if (isSubscribed) {
      btn.style.backgroundColor = '#16a34a';
      btn.style.borderColor = '#16a34a';
      btn.style.color = '#ffffff';
      if (icon) icon.className = 'fa-solid fa-bell';
      if (label) label.innerText = isCust ? 'แจ้งเตือนเปิดอยู่' : 'เปิดแจ้งเตือนแล้ว';
    } else {
      btn.style.backgroundColor = '';
      btn.style.borderColor = '';
      btn.style.color = '';
      if (icon) icon.className = 'fa-regular fa-bell';
      if (label) label.innerText = isCust ? 'เปิดแจ้งเตือน' : 'เปิดการแจ้งเตือน';
    }
  });
}

async function syncPushSubscriptionForCurrentUser() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    updatePushButtonsUI(false);
    return;
  }
  try {
    const reg = await getPushRegistration();
    if (!reg) {
      updatePushButtonsUI(false);
      return;
    }
    const existing = await reg.pushManager.getSubscription();
    const isSub = Boolean(existing && Notification.permission === 'granted');
    updatePushButtonsUI(isSub);

    // ถ้าผู้ใช้เปิดการแจ้งเตือนไว้แล้ว ให้ซิงค์ผูกอุปกรณ์กับบัญชีที่ล็อกอินอยู่ปัจจุบัน
    if (isSub && state.authToken) {
      await authFetch('/api/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: existing.toJSON() })
      }).catch(() => {});
    }
  } catch (err) {
    updatePushButtonsUI(false);
  }
}

async function toggleWebPush() {
  if (!state.authToken) {
    alert('กรุณาเข้าสู่ระบบก่อนเปิดการแจ้งเตือน');
    return;
  }

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    if (isIOS && !isStandalone) {
      alert('สำหรับ iPhone/iPad กรุณากดปุ่มแชร์ (Share) แล้วเลือก "เพิ่มไปยังหน้าจอโฮม" (Add to Home Screen) จากนั้นเปิดแอปจากหน้าจอโฮมเพื่อกดเปิดการแจ้งเตือนครับ');
    } else {
      alert('เบราว์เซอร์นี้ยังไม่รองรับการแจ้งเตือน (หากเปิดจากในแอป LINE กรุณากด ⋮ แล้วเลือก "เปิดในเบราว์เซอร์อื่น" เช่น Chrome หรือ Safari)');
    }
    return;
  }

  try {
    const reg = await getPushRegistration();
    if (!reg) {
      alert('ไม่สามารถลงทะเบียน Service Worker ได้ กรุณาลองรีเฟรชหน้าเว็บใหม่');
      return;
    }

    const existing = await reg.pushManager.getSubscription();
    if (existing && Notification.permission === 'granted') {
      if (!confirm('ระบบเปิดการแจ้งเตือนบนเครื่องนี้อยู่แล้ว ต้องการปิดการแจ้งเตือนหรือไม่?')) {
        return;
      }
      const endpoint = existing.endpoint;
      await existing.unsubscribe();
      await authFetch('/api/push', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint })
      }).catch(() => {});
      updatePushButtonsUI(false);
      alert('ปิดการแจ้งเตือนเรียบร้อยแล้ว');
      return;
    }

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      alert('ไม่ได้รับสิทธิ์การแจ้งเตือน กรุณาอนุญาตการแจ้งเตือนในการตั้งค่าเบราว์เซอร์แล้วลองใหม่อีกครั้ง');
      updatePushButtonsUI(false);
      return;
    }

    const keyRes = await fetch('/api/push');
    const keyData = await keyRes.json();
    if (!keyRes.ok || !keyData.success || !keyData.publicKey) {
      throw new Error(keyData.error || 'ไม่สามารถดึงกุญแจการแจ้งเตือนจากเซิร์ฟเวอร์ได้');
    }

    const subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyData.publicKey)
    });

    const saveRes = await authFetch('/api/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: subscription.toJSON() })
    });
    const saveData = await saveRes.json();
    if (!saveRes.ok || !saveData.success) {
      throw new Error(saveData.error || 'บันทึกข้อมูลการแจ้งเตือนไม่สำเร็จ');
    }

    updatePushButtonsUI(true);
    alert('เปิดรับการแจ้งเตือนเรียบร้อยแล้ว');
  } catch (err) {
    console.error('toggleWebPush error:', err);
    alert('ไม่สามารถเปิดการแจ้งเตือนได้: ' + (err.message || err));
  }
}

// ==================== IN-APP NOTIFICATIONS & APP ICON BADGE ====================
let _notifyItems = [];
let _notifyPollTimer = null;

function updateAppAndNavBadges(unreadCount) {
  const count = Math.max(0, Number(unreadCount) || 0);
  const badgeText = count > 99 ? '99+' : String(count);

  const custBadge = document.getElementById('cust-notify-badge');
  const adminBadge = document.getElementById('admin-notify-badge');
  [custBadge, adminBadge].forEach((el) => {
    if (!el) return;
    if (count > 0) {
      el.innerText = badgeText;
      el.classList.remove('hidden');
      el.style.display = 'inline-flex';
    } else {
      el.innerText = '0';
      el.classList.add('hidden');
      el.style.display = 'none';
    }
  });

  // แสดงตัวเลขวงกลมสีแดงบนไอคอนแอป (PWA App Badge)
  try {
    if (count > 0 && typeof navigator.setAppBadge === 'function') {
      navigator.setAppBadge(count).catch(() => {});
    } else if (count === 0 && typeof navigator.clearAppBadge === 'function') {
      navigator.clearAppBadge().catch(() => {});
    }
  } catch (e) {}
}

function formatNotifyTime(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts));
  if (isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  const buddhistYear = d.getFullYear() + 543;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${buddhistYear} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderNotificationsUI() {
  const isAdmin = state.userRole === 'admin';
  const countEl = document.getElementById(isAdmin ? 'admin-notify-count' : 'cust-notify-count');
  const listEl = document.getElementById(isAdmin ? 'admin-notify-list' : 'cust-notify-list');

  if (countEl) {
    countEl.innerText = String(_notifyItems.length);
  }
  if (!listEl) return;

  if (!_notifyItems || _notifyItems.length === 0) {
    listEl.innerHTML = `
      <div style="text-align: center; padding: 36px 16px; color: var(--text-light); background: #fff; border-radius: var(--radius-sm);">
        <i class="fa-regular fa-bell-slash" style="font-size: 28px; margin-bottom: 8px; display: block; opacity: 0.5;"></i>
        ไม่มีรายการแจ้งเตือน
      </div>
    `;
    return;
  }

  listEl.innerHTML = _notifyItems.map((n) => {
    const isUnread = Number(n.is_read || 0) === 0;
    const dotHtml = isUnread
      ? `<span title="ยังไม่อ่าน" style="width: 10px; height: 10px; min-width: 10px; border-radius: 50%; background-color: #dc2626; display: inline-block; margin-top: 5px;"></span>`
      : `<span title="อ่านแล้ว" style="width: 10px; height: 10px; min-width: 10px; border-radius: 50%; background-color: transparent; display: inline-block; margin-top: 5px;"></span>`;
    const bgStyle = isUnread ? 'background: #fff5f5; border-color: #fecaca;' : 'background: #ffffff; border-color: #e5e7eb;';
    const statusBadge = isUnread
      ? `<span style="font-size: 11px; font-weight: 700; color: #dc2626;">ยังไม่อ่าน</span>`
      : `<span style="font-size: 11px; color: #9ca3af;">อ่านแล้ว</span>`;

    return `
      <div onclick="markNotificationRead('${escapeHtml(n.id)}')" style="cursor: pointer; display: flex; align-items: flex-start; gap: 10px; padding: 12px 14px; border-radius: 10px; border: 1px solid; ${bgStyle} transition: background 0.15s;">
        ${dotHtml}
        <div style="flex: 1; min-width: 0;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 3px;">
            <strong style="font-size: 14px; color: var(--text-dark);">${escapeHtml(n.title || 'แจ้งเตือน')}</strong>
            ${statusBadge}
          </div>
          <div style="font-size: 13px; color: var(--text-medium); line-height: 1.45;">${escapeHtml(n.body || '')}</div>
          <div style="font-size: 11px; color: var(--text-light); margin-top: 6px;">
            <i class="fa-regular fa-clock"></i> ${escapeHtml(formatNotifyTime(n.created_at))}
          </div>
        </div>
      </div>
    `;
  }).join('');
}

async function loadNotifications() {
  if (!state.authToken) return;
  try {
    const res = await authFetch('/api/notifications?t=' + Date.now());
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.success) {
      _notifyItems = Array.isArray(data.notifications) ? data.notifications : [];
      const unread = Number(data.unread_count || 0);
      updateAppAndNavBadges(unread);
      renderNotificationsUI();
    }
  } catch (e) {}
}

async function markNotificationRead(id) {
  if (!id || !state.authToken) return;
  const target = _notifyItems.find(n => n.id === id);
  if (target && Number(target.is_read || 0) === 0) {
    target.is_read = 1;
    const unread = _notifyItems.filter(n => Number(n.is_read || 0) === 0).length;
    updateAppAndNavBadges(unread);
    renderNotificationsUI();
    try {
      await authFetch('/api/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'read_one', id })
      });
    } catch (e) {}
  }
}

async function markAllNotificationsRead() {
  if (!state.authToken) return;
  try {
    const res = await authFetch('/api/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'read_all' })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      _notifyItems = [];
      updateAppAndNavBadges(0);
      renderNotificationsUI();
      alert('อ่านทั้งหมด สำเร็จ');
    } else {
      alert((data && data.error) || 'ไม่สามารถทำรายการได้ กรุณาลองใหม่อีกครั้ง');
    }
  } catch (err) {
    alert('เกิดข้อผิดพลาดในการเชื่อมต่อ: ' + (err.message || err));
  }
}

function startNotificationPolling() {
  stopNotificationPolling();
  loadNotifications();
  _notifyPollTimer = setInterval(loadNotifications, 25000);
}

function stopNotificationPolling() {
  if (_notifyPollTimer) {
    clearInterval(_notifyPollTimer);
    _notifyPollTimer = null;
  }
}

// Clock logic for Admin Screen
setInterval(() => {
  const clockEl = document.getElementById('admin-live-time');
  if (clockEl) {
    const now = new Date();
    clockEl.innerText = now.toTimeString().split(' ')[0];
  }
}, 1000);

// Helper function to format date as DD/MM/YYYY in Thai Buddhist Era (พ.ศ.)
function formatThaiDate(dateInput) {
  if (!dateInput) return '-';
  
  let cleanInput = dateInput;
  if (typeof dateInput === 'string') {
    cleanInput = dateInput.replace(/-/g, '/').split(' ')[0]; // Extract only the date part
  }
  
  const date = new Date(cleanInput);
  if (isNaN(date.getTime())) return dateInput; // Fallback
  
  const pad = (num) => String(num).padStart(2, '0');
  const day = pad(date.getDate());
  const month = pad(date.getMonth() + 1);
  
  let year = date.getFullYear();
  if (year < 2400) {
    year += 543; // Convert AD to BE
  }
  
  return `${day}/${month}/${year}`;
}

// Helper function to format ID Card display
function formatIdCard(id) {
  // If the input contains letters, do not format it as an ID card
  if (/[a-zA-Z]/.test(id)) {
    return id;
  }
  // Removes all non-digits and formats as 1-2345-67890-12-3
  let digits = id.replace(/\D/g, '');
  if (digits.length <= 1) return digits;
  if (digits.length <= 5) return `${digits[0]}-${digits.substring(1)}`;
  if (digits.length <= 10) return `${digits[0]}-${digits.substring(1, 5)}-${digits.substring(5)}`;
  if (digits.length <= 12) return `${digits[0]}-${digits.substring(1, 5)}-${digits.substring(5, 10)}-${digits.substring(10)}`;
  return `${digits[0]}-${digits.substring(1, 5)}-${digits.substring(5, 10)}-${digits.substring(10, 12)}-${digits[12]}`;
}

// Event listener for ID Card input auto-formatting & dynamic inputmode
const loginIdInput = document.getElementById('login-id');
if (loginIdInput) {
  loginIdInput.addEventListener('input', (e) => {
    let cursorPosition = e.target.selectionStart;
    let originalLength = e.target.value.length;
    e.target.value = formatIdCard(e.target.value);
    let diff = e.target.value.length - originalLength;
    e.target.setSelectionRange(cursorPosition + diff, cursorPosition + diff);

    // If letters are typed, switch inputmode to text, else keep numeric keypad
    if (/[a-zA-Z]/.test(e.target.value)) {
      e.target.inputMode = 'text';
    } else {
      e.target.inputMode = 'numeric';
    }
  });
}

const loginContactInput = document.getElementById('login-contact');
if (loginContactInput) {
  loginContactInput.addEventListener('input', (e) => {
    if (/[a-zA-Z]/.test(e.target.value)) {
      e.target.inputMode = 'text';
    }
  });
}

// ==================== 2. LOGIN AND OTP LOGIC ====================
async function handleLogin() {
  const inputId = document.getElementById('login-id').value.trim();
  const inputContact = document.getElementById('login-contact').value.trim();
  const errorEl = document.getElementById('login-error-msg');
  const loginBtn = document.querySelector('#login-form button[type="submit"]');
  const originalBtnText = loginBtn ? loginBtn.innerHTML : '';
  
  errorEl.classList.add('hidden');

  if (loginBtn) {
    loginBtn.disabled = true;
    loginBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังตรวจสอบข้อมูล...';
  }

  // 1. First check if Admin / Staff via Cloudflare D1 /api/users
  const plainId = inputId.replace(/-/g, ''); // UserID normalized
  try {
    const userRes = await authFetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', user_id: plainId, password: inputContact })
    });
    if (userRes.ok) {
      const userData = await userRes.json();
      // กรณี Admin ล็อกอินสำเร็จ เซิร์ฟเวอร์ออก authToken ทันทีโดยไม่ต้องผ่าน OTP
      if (userData && userData.success && userData.token && !userData.otp_required) {
        state.authToken = userData.token;
        state.userRole = 'admin';
        state.currentUser = normalizeKeys(userData.user || {});
        if (state.currentUser.Level === undefined && state.currentUser.level === undefined) {
          state.currentUser.Level = 3;
          state.currentUser.level = 3;
        } else {
          state.currentUser.Level = Number(state.currentUser.Level || state.currentUser.level || 1);
          state.currentUser.level = state.currentUser.Level;
        }
        if (loginBtn) {
          loginBtn.disabled = false;
          loginBtn.innerHTML = originalBtnText;
        }
        document.getElementById('login-view').classList.add('hidden');
        await enterAdminPortal();
        return;
      }
      if (userData && userData.success && userData.otp_required && userData.otp_token) {
        state.pendingOtpToken = userData.otp_token;
        state.pendingRole = 'admin';
        state.pendingUser = userData.user || null;
        if (loginBtn) {
          loginBtn.disabled = false;
          loginBtn.innerHTML = originalBtnText;
        }
        triggerOtpFlow(userData.otp_preview, '', false);
        return;
      }
    }
  } catch (adminErr) {
    console.warn('[Admin Login] /api/users cloud check error:', adminErr.message || adminErr);
  }

  // 2. Customer Login via /api/login (บังคับตรวจทั้งเลขบัตรประชาชนและเบอร์โทรศัพท์บน Server)
  const plainInputId = inputId.replace(/[^0-9a-zA-Z]/g, '');
  const plainInputContact = inputContact.replace(/[^0-9]/g, '');

  if (!plainInputId || !plainInputContact || plainInputContact.length < 9) {
    if (loginBtn) {
      loginBtn.disabled = false;
      loginBtn.innerHTML = originalBtnText;
    }
    errorEl.innerText = '* กรุณาระบุเลขบัตรประชาชน และเบอร์โทรศัพท์มือถือให้ถูกต้องครบถ้วน';
    errorEl.classList.remove('hidden');
    return;
  }

  try {
    const res = await authFetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', id: plainInputId, contact: plainInputContact })
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && data.otp_required && data.otp_token) {
        state.pendingOtpToken = data.otp_token;
        state.pendingRole = 'customer';
        state.pendingUser = null;
        if (loginBtn) {
          loginBtn.disabled = false;
          loginBtn.innerHTML = originalBtnText;
        }
        triggerOtpFlow(data.otp_preview, data.line_oa_id || db.config.line_oa_id || '', Boolean(data.line_required));
        return;
      }
    }
  } catch (err) {
    if (loginBtn) { loginBtn.disabled = false; loginBtn.innerHTML = originalBtnText; }
    errorEl.innerText = '⚠️ เครือข่าย Network ขัดข้อง กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ต แล้วลองใหม่อีกครั้ง';
    errorEl.classList.remove('hidden');
    console.warn('[Login] Cloud API error:', err && err.message ? err.message : String(err));
    return;
  }

  if (loginBtn) {
    loginBtn.disabled = false;
    loginBtn.innerHTML = originalBtnText;
  }

  // 3. Not found, show spec warning message
  errorEl.innerText = '* ไม่พบข้อมูลลูกค้าในระบบ กรุณาติดต่อโรงรับจำนำฯ ใน วัน - เวลาทำการ  จ.-ศ. 09.00 – 15.00 น.';
  errorEl.classList.remove('hidden');
}

function stopOtpPolling() {
  if (state.otpPollTimer) {
    clearInterval(state.otpPollTimer);
    state.otpPollTimer = null;
  }
}

function copyOtpCode() {
  const code = state.otpCode || document.getElementById('mock-otp-code').innerText.trim();
  if (!code || code === 'XXXXXX') return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(code).then(() => {
      alert(`คัดลอกรหัส OTP: ${code} เรียบร้อยแล้ว`);
    }).catch(() => {});
  }
}

async function pollCustomerLineOtp() {
  if (!state.pendingOtpToken || state.pendingRole !== 'customer') {
    stopOtpPolling();
    return;
  }
  try {
    const res = await authFetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'check_otp',
        otp_token: state.pendingOtpToken
      })
    });
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.expired) {
      stopOtpPolling();
      const statusEl = document.getElementById('otp-line-status-text');
      if (statusEl) {
        statusEl.innerHTML = '<span style="color: var(--primary-red); font-weight: 600;">❌ รหัส OTP หมดอายุแล้ว กรุณากดยกเลิกแล้วเข้าสู่ระบบใหม่</span>';
      }
      return;
    }
    if (data && data.success && data.verified && data.token) {
      stopOtpPolling();
      const statusEl = document.getElementById('otp-line-status-text');
      if (statusEl) {
        statusEl.innerHTML = '<span style="color: #15803d; font-weight: 700;"><i class="fa-solid fa-circle-check"></i> ยืนยันรหัส OTP ผ่าน LINE สำเร็จ! กำลังเข้าสู่ระบบ...</span>';
      }
      state.authToken = data.token;
      state.userRole = 'customer';
      state.pendingOtpToken = '';
      state.pendingRole = null;
      state.otpCode = '';

      document.getElementById('otp-modal').classList.remove('active');
      document.getElementById('login-view').classList.add('hidden');

      state.currentUser = normalizeKeys(data.customer);
      db.tickets = normalizeKeys(data.tickets || []);
      db.customers = [state.currentUser];
      enterCustomerPortal();
    }
  } catch (e) {}
}

function triggerOtpFlow(otpPreviewCode, lineOaId = '', lineRequired = false) {
  stopOtpPolling();
  state.otpCode = String(otpPreviewCode || '');
  state.lineRequired = Boolean(lineRequired);
  
  // แสดงรหัส OTP 6 หลักเพื่อให้ลูกค้ากดส่งยืนยันในแอป LINE
  const mockOtpEl = document.getElementById('mock-otp-code');
  if (mockOtpEl) {
    mockOtpEl.innerText = state.otpCode || 'XXXXXX';
  }

  // ตั้งค่าปุ่มเปิดแอป LINE พร้อมเติมข้อความรหัส OTP อัตโนมัติ
  let cleanOaId = String(lineOaId || db.config.line_oa_id || '').trim();
  if (cleanOaId && !cleanOaId.startsWith('@')) {
    cleanOaId = '@' + cleanOaId;
  }
  const oaDisplayEl = document.getElementById('otp-line-oa-display');
  const lineBtnEl = document.getElementById('btn-open-line-otp');
  const statusEl = document.getElementById('otp-line-status-text');

  if (oaDisplayEl) {
    oaDisplayEl.innerText = cleanOaId
      ? `ส่งรหัสนี้ไปที่ LINE Official: ${cleanOaId}`
      : 'กดปุ่มด้านล่างเพื่อส่งรหัส OTP 6 หลักนี้ในแชท LINE Official ของร้าน';
  }

  if (lineBtnEl) {
    if (state.otpCode) {
      lineBtnEl.href = cleanOaId
        ? `https://line.me/R/oaMessage/${encodeURIComponent(cleanOaId)}/?${encodeURIComponent(state.otpCode)}`
        : `https://line.me/R/msg/text/?${encodeURIComponent(state.otpCode)}`;
    } else {
      lineBtnEl.href = cleanOaId
        ? `https://line.me/R/ti/p/${encodeURIComponent(cleanOaId)}`
        : `https://line.me/`;
    }
    lineBtnEl.style.display = 'flex';
  }

  if (statusEl) {
    statusEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin" style="color: #06C755;"></i><span>รอข้อความตอบกลับ (Reply) จาก LINE... เมื่อส่งแล้วระบบจะเข้าสู่หน้าหลักอัตโนมัติ</span>';
  }
  
  const modal = document.getElementById('otp-modal');
  modal.classList.add('active');

  // เริ่มต้นตรวจสอบสถานะการยืนยัน OTP จาก LINE Webhook อัตโนมัติทุก 2 วินาที
  if (state.pendingRole === 'customer') {
    state.otpPollTimer = setInterval(pollCustomerLineOtp, 2000);
  }
}

function moveOtpFocus(input, index) {
  if (input.value.length >= 1 && index < 6) {
    document.getElementById(`otp-${index + 1}`).focus();
  }
}

function closeOtpModal() {
  stopOtpPolling();
  document.getElementById('otp-modal').classList.remove('active');
  state.currentUser = null;
  state.userRole = null;
  state.pendingOtpToken = '';
  state.pendingRole = null;
  state.pendingUser = null;
  state.otpCode = '';
}

async function verifyOtp() {
  let enteredOtp = '';
  for (let i = 1; i <= 6; i++) {
    enteredOtp += document.getElementById(`otp-${i}`).value.trim();
  }

  if (enteredOtp.length !== 6 || !state.pendingOtpToken || !state.pendingRole) {
    alert('กรุณากรอกรหัส OTP 6 หลักให้ครบถ้วน');
    return;
  }

  const endpoint = state.pendingRole === 'admin' ? '/api/users' : '/api/login';
  try {
    const res = await authFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'verify_otp',
        otp_token: state.pendingOtpToken,
        otp: enteredOtp
      })
    });
    const data = await res.json();

    if (res.ok && data && data.success && data.token) {
      stopOtpPolling();
      state.authToken = data.token;
      state.userRole = state.pendingRole;
      state.pendingOtpToken = '';
      state.pendingRole = null;
      state.otpCode = '';

      document.getElementById('otp-modal').classList.remove('active');
      document.getElementById('login-view').classList.add('hidden');

      if (state.userRole === 'customer') {
        state.currentUser = normalizeKeys(data.customer);
        db.tickets = normalizeKeys(data.tickets || []);
        db.customers = [state.currentUser];
        enterCustomerPortal();
      } else if (state.userRole === 'admin') {
        state.currentUser = normalizeKeys(data.user || state.pendingUser);
        if (state.currentUser.Level === undefined && state.currentUser.level === undefined) {
          state.currentUser.Level = 3;
          state.currentUser.level = 3;
        } else {
          state.currentUser.Level = Number(state.currentUser.Level || state.currentUser.level || 1);
          state.currentUser.level = state.currentUser.Level;
        }
        state.pendingUser = null;
        await enterAdminPortal();
      }
      return;
    } else {
      alert((data && data.error) || 'รหัส OTP ไม่ถูกต้อง กรุณากรอกใหม่อีกครั้ง');
    }
  } catch (err) {
    alert('ไม่สามารถตรวจสอบรหัส OTP กับเซิร์ฟเวอร์ได้ กรุณาลองใหม่อีกครั้ง');
  }
}

function logout() {
  stopOtpPolling();
  stopNotificationPolling();
  _notifyItems = [];
  updateAppAndNavBadges(0);
  state.currentUser = null;
  state.userRole = null;
  state.authToken = '';
  state.pendingOtpToken = '';
  state.pendingRole = null;
  state.pendingUser = null;
  state.otpCode = '';
  state.selectedTickets = [];
  state.selectedSlipBase64 = '';
  state.selectedPaymentDateTime = '';
  db.customers = [];
  db.tickets = [];
  db.payments = [];
  db.users = [];
  localStorage.removeItem('pawn_customers');
  localStorage.removeItem('pawn_tickets');
  localStorage.removeItem('pawn_payments');
  localStorage.removeItem('pawn_users');
  
  document.body.classList.remove('admin-mode');
  document.getElementById('client-portal').classList.add('hidden');
  document.getElementById('admin-portal').classList.add('hidden');
  document.getElementById('login-view').classList.remove('hidden');
  document.getElementById('login-id').value = '';
  document.getElementById('login-contact').value = '';
  document.getElementById('login-error-msg').classList.add('hidden');
}

// ==================== 3. CUSTOMER PORTAL LOGIC ====================
function enterCustomerPortal() {
  if (!state.authToken || state.userRole !== 'customer' || !state.currentUser) {
    logout();
    return;
  }
  document.getElementById('client-portal').classList.remove('hidden');
  
  // Set Profile info
  document.getElementById('cust-name').innerText = state.currentUser.Name || '-';
  
  // Mask ID Card card for display (e.g. 1-2345-XXXXX-XX-X)
  let rawId = state.currentUser.Id || '';
  let maskedId = rawId;
  if (rawId && rawId.length >= 13) {
    maskedId = `${rawId[0]}-${rawId.substring(1,5)}-XXXXX-XX-${rawId[rawId.length-1]}`;
  }
  document.getElementById('cust-id').innerText = maskedId;
  document.getElementById('cust-tel').innerText = state.currentUser.Tel || '-';
  
  // Load defaults
  switchCustomerTab('home', document.querySelector('.bottom-nav .nav-item'));
  syncPushSubscriptionForCurrentUser();
  startNotificationPolling();
}

function switchCustomerTab(tabName, navItem) {
  // Update Nav selection classes
  document.querySelectorAll('.bottom-nav .nav-item').forEach(item => {
    item.classList.remove('active');
  });
  navItem.classList.add('active');
  
  // Switch Screens
  document.querySelectorAll('#client-portal .tab-screen').forEach(screen => {
    screen.classList.remove('active');
  });
  
  const targetScreen = document.getElementById(`tab-${tabName}`);
  targetScreen.classList.add('active');
  
  // Trigger specific tab renders
  if (tabName === 'home') {
    renderCustomerHome();
  } else if (tabName === 'tickets') {
    renderCustomerTickets();
  } else if (tabName === 'pay') {
    renderCustomerPayInterest();
    applyBankSettingsToUI();
  } else if (tabName === 'notify') {
    loadNotifications();
  }
}

// Helper for date additions matching VB6 DateAdd("m")
function dateAddMonths(date, months) {
  let res = new Date(date);
  if (isNaN(res.getTime()) || isNaN(months)) {
    return res;
  }
  const expectedMonth = (res.getMonth() + months) % 12;
  res.setMonth(res.getMonth() + months);
  let limit = 0;
  while (res.getMonth() !== expectedMonth && res.getMonth() !== (expectedMonth + 12) % 12 && limit < 40) {
    res.setDate(res.getDate() - 1);
    limit++;
  }
  return res;
}

// Holiday check matching VB6 ChkHD
function chkHD(dateTmp, sMode = "DEC") {
  let cIntTmp = 0;
  let currDate = new Date(dateTmp);
  if (isNaN(currDate.getTime())) {
    return 0;
  }
  currDate.setHours(0,0,0,0);
  
  let limit = 0;
  while (limit < 100) {
    const day = currDate.getDay(); // 0 = Sunday, 6 = Saturday
    const isWeekend = (day === 0 || day === 6);
    
    const pad = (n) => String(n).padStart(2, '0');
    const dateStr = `${currDate.getFullYear()}/${pad(currDate.getMonth()+1)}/${pad(currDate.getDate())}`;
    
    const holidays = db.holidays || [];
    const isHoliday = holidays.some(h => h.h_date === dateStr);
    
    if (isWeekend || isHoliday) {
      cIntTmp++;
      if (sMode === "INC") {
        currDate.setDate(currDate.getDate() + 1);
      } else {
        currDate.setDate(currDate.getDate() - 1);
      }
    } else {
      break;
    }
    limit++;
  }
  return cIntTmp;
}

// Computes interest up to current date matching VB6 DifDate
function calculateActiveInterest(ticket) {
  if (!ticket || !ticket.AppDate) {
    return { months: 0, interestAmount: 0, totalToPay: 0 };
  }
  const dFrDate = new Date(ticket.AppDate);
  if (isNaN(dFrDate.getTime())) {
    return { months: 0, interestAmount: 0, totalToPay: 0 };
  }
  dFrDate.setHours(0,0,0,0);
  
  let dToDate = new Date();
  dToDate.setHours(0,0,0,0);
  
  // Yesterday relative to dToDate
  const yesterday = new Date(dToDate);
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(0,0,0,0);
  
  const lHoli_Num = chkHD(yesterday, "DEC");
  if (lHoli_Num > 0) {
    dToDate.setDate(dToDate.getDate() - lHoli_Num);
  }
  
  // DateDiff("m", dFrDate, dToDate)
  let lMonth = (dToDate.getFullYear() - dFrDate.getFullYear()) * 12 + (dToDate.getMonth() - dFrDate.getMonth());
  if (isNaN(lMonth)) lMonth = 0;
  
  // check DateAdd("m", lMonth, dFrDate) > dToDate
  let dTmpDate = dateAddMonths(dFrDate, lMonth);
  dTmpDate.setHours(0,0,0,0);
  
  if (dTmpDate > dToDate) {
    lMonth = lMonth - 1;
    dTmpDate = dateAddMonths(dFrDate, lMonth);
    dTmpDate.setHours(0,0,0,0);
  }
  
  // DateDiff("d", dTmpDate, dToDate)
  const diffTime = dToDate - dTmpDate;
  const lDay = Math.round(diffTime / (1000 * 60 * 60 * 24));
  
  let lResult = 0;
  if (lDay === 0) {
    lResult = lMonth;
  } else if (lDay >= 1 && lDay <= 15) {
    lResult = lMonth + 0.5;
  } else {
    lResult = lMonth + 1;
  }
  
  if (lResult === 0) {
    lResult = 0.5;
  }
  
  const monthlyInterestVal = ticket.MonthInt || (ticket.Asstotal * 0.015);
  const interestAmount = monthlyInterestVal * lResult;
  
  return {
    months: lResult,
    interestAmount: interestAmount,
    totalToPay: interestAmount
  };
}

function isTicketOfCustomer(t, user) {
  if (!t || !user) return false;
  const userCustCode = String(user.CustCode || user.cust_code || '').trim();
  const userId = String(user.Id || user.id || '').trim();
  const ticketCustCode = String(t.CustCode || t.cust_code || '').trim();
  const ticketId = String(t.Id || t.id || '').trim();

  // 1. Primary Mapping: customer.cust_code = ticket.cust_code
  if (userCustCode && ticketCustCode && userCustCode === ticketCustCode) return true;
  // 2. Fallback Mapping: match by Id (card_no) or cross-match
  if (userId && ticketId && userId === ticketId) return true;
  if (userCustCode && ticketId && userCustCode === ticketId) return true;
  if (userId && ticketCustCode && userId === ticketCustCode) return true;
  return false;
}

function renderCustomerHome() {
  const custTickets = db.tickets.filter(t => isTicketOfCustomer(t, state.currentUser) && t.BillStat === 'N');
  
  // Ticket Count and Sum (คำนวณยอดเงินรับจำนำรวมอย่างถูกต้อง โดยแปลงเป็น Number ก่อน)
  document.getElementById('cust-ticket-count').innerText = custTickets.length;
  
  const totalSum = custTickets.reduce((acc, t) => acc + (Number(t.Asstotal) || 0), 0);
  document.getElementById('cust-ticket-sum').innerText = (Number(totalSum) || 0).toLocaleString('th-TH');
  
  // Calculate aggregate interest up to current date
  let totalInterest = 0;
  custTickets.forEach(t => {
    const calc = calculateActiveInterest(t);
    totalInterest += (Number(calc.interestAmount) || 0);
  });
  
  const todayVal = new Date();
  const padVal = (num) => String(num).padStart(2, '0');
  let y = todayVal.getFullYear();
  if (y < 2400) y += 543;
  const dateFormatted = `${padVal(todayVal.getDate())}/${padVal(todayVal.getMonth()+1)}/${y}`;
  
  const sumEl = document.getElementById('cust-interest-sum-val');
  if (sumEl) sumEl.innerText = totalInterest.toLocaleString('th-TH', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const dateEl = document.getElementById('cust-interest-calc-date');
  if (dateEl) dateEl.innerText = dateFormatted;
}

function renderCustomerTickets() {
  const container = document.getElementById('tickets-list-container');
  container.innerHTML = '';
  
  // Filter tickets for this customer
  const custTickets = db.tickets.filter(t => isTicketOfCustomer(t, state.currentUser));
  
  if (custTickets.length === 0) {
    container.innerHTML = '<p style="text-align: center; color: var(--text-light); margin-top: 4px;">ไม่พบรายการตั๋วรับจำนำของคุณ</p>';
    return;
  }
  
  // Order: BookNo and DocNo from low to high (ascending)
  custTickets.sort((a, b) => {
    const bookA = Number(a.BookNo) || 0;
    const bookB = Number(b.BookNo) || 0;
    if (bookA !== bookB) {
      return bookA - bookB;
    }
    const docA = Number(a.DocNo) || 0;
    const docB = Number(b.DocNo) || 0;
    return docA - docB;
  });

  custTickets.forEach(t => {
    const card = document.createElement('div');
    card.className = `ticket-card ticket-card-red`;
    
    let statusText = 'จำนำ';
    let badgeClass = 'badge-active';
    
    if (t.BillType === '9') {
      statusText = 'กำลังตรวจสอบ';
      badgeClass = 'badge-pending';
    } else if (t.BillType === '2') {
      statusText = 'ชำระแล้ว';
      badgeClass = 'badge-paid';
    }
    
    // Convert status symbols
    if (t.BillStat === 'I') statusText = 'ส่งดอกสำเร็จ';
    if (t.BillStat === 'R') statusText = 'ไถ่ถอนสำเร็จ';
    if (t.BillStat === 'C') statusText = 'เพิ่มต้นสำเร็จ';
    if (t.BillStat === 'D') statusText = 'ลดต้นสำเร็จ';
    
    const asstotalNum = Number(t.Asstotal) || 0;
    const interestCalc = calculateActiveInterest(t);
    const monthlyInt = Number(t.MonthInt) || (asstotalNum * 0.015);
    
    // Format dates
    const appDateFormatted = formatThaiDate(t.AppDate);
    const expDateFormatted = formatThaiDate(t.ExpDate);
    
    card.innerHTML = `
      <div class="ticket-header flex-row-between">
        <span class="ticket-id"><i class="fa-solid fa-receipt"></i> เล่มที่ ${escapeHtml(t.BookNo)} เลขที่ ${escapeHtml(t.DocNo)}</span>
        <span class="ticket-badge ${badgeClass}">${escapeHtml(statusText)}</span>
      </div>
      <div class="ticket-row flex-row-between">
        <span class="ticket-label">รายการทรัพย์สิน:</span>
        <span class="ticket-val">${escapeHtml(t.Model || '-')}</span>
      </div>
      <div class="ticket-row flex-row-between">
        <span class="ticket-label">ยอดเงินรับจำนำ:</span>
        <span class="ticket-val price">${asstotalNum.toLocaleString('th-TH')} บาท</span>
      </div>
      <div class="ticket-row flex-row-between">
        <span class="ticket-label">จำนวนเดือน:</span>
        <span class="ticket-val">${escapeHtml(interestCalc.months)} เดือน</span>
      </div>
      <div class="ticket-row flex-row-between">
        <span class="ticket-label">ดอกเบี้ยต่อเดือน:</span>
        <span class="ticket-val" style="color: var(--primary-red); font-weight: 700;">${monthlyInt.toLocaleString('th-TH', {minimumFractionDigits: 2, maximumFractionDigits: 2})} บาท</span>
      </div>
      <div class="ticket-row flex-row-between">
        <span class="ticket-label">วันที่รับจำนำ:</span>
        <span class="ticket-val">${escapeHtml(appDateFormatted)}</span>
      </div>
      <div class="ticket-row flex-row-between">
        <span class="ticket-label" style="font-weight: 600; color: var(--primary-red);">วันครบกำหนดตั๋ว:</span>
        <span class="ticket-val" style="font-weight: 600; color: var(--primary-red);">${escapeHtml(expDateFormatted)}</span>
      </div>
    `;
    
    container.appendChild(card);
  });
}

function renderCustomerPayInterest() {
  document.getElementById('pay-select-tickets-view').classList.remove('hidden');
  document.getElementById('pay-details-screen').classList.add('hidden');
  
  const container = document.getElementById('pay-ticket-list');
  container.innerHTML = '';
  
  const activeTickets = db.tickets.filter(t => isTicketOfCustomer(t, state.currentUser) && t.BillStat === 'N' && t.BillType !== '9');
  
  // Sort by BookNo and DocNo from low to high (ascending)
  activeTickets.sort((a, b) => {
    const bookA = Number(a.BookNo) || 0;
    const bookB = Number(b.BookNo) || 0;
    if (bookA !== bookB) {
      return bookA - bookB;
    }
    const docA = Number(a.DocNo) || 0;
    const docB = Number(b.DocNo) || 0;
    return docA - docB;
  });
  
  if (activeTickets.length === 0) {
    container.innerHTML = '<p style="text-align: center; color: var(--text-medium); padding: 20px;">ไม่มีตั๋วค้างชำระที่รอทำรายการชำระดอกเบี้ย</p>';
    document.getElementById('btn-select-all').classList.add('hidden');
    document.getElementById('btn-confirm-pay-interest').classList.add('hidden');
    return;
  }
  
  document.getElementById('btn-select-all').classList.remove('hidden');
  state.selectedTickets = [];
  updateSelectedCountUI();
  
  activeTickets.forEach(t => {
    const calc = calculateActiveInterest(t);
    const asstotalNum = Number(t.Asstotal) || 0;
    const card = document.createElement('div');
    card.className = 'selectable-ticket';
    card.id = `select-t-${t.DocNo}`;
    card.onclick = () => toggleSelectTicket(t.DocNo, t.BookNo, asstotalNum, calc.interestAmount);
    
    const expDateFormatted = formatThaiDate(t.ExpDate);
    
    card.innerHTML = `
      <div style="font-weight: 700; font-size: 15px; margin-bottom: 6px;">
        เล่มที่ ${escapeHtml(t.BookNo)} เลขที่ ${escapeHtml(t.DocNo)}
      </div>
      <div style="font-size: 13px; color: var(--text-medium); margin-bottom: 4px;">
        รายการ: ${escapeHtml(t.Model || '-')}
      </div>
      <div class="flex-row-between" style="font-size: 13px; margin-bottom: 4px;">
        <span>เงินรับจำนำ:</span>
        <span class="number" style="font-weight: 600;">${asstotalNum.toLocaleString('th-TH')} บาท</span>
      </div>
      <div class="flex-row-between" style="font-size: 13px; margin-bottom: 4px; color: var(--primary-red);">
        <span>ดอกเบี้ยค้างชำระ (${escapeHtml(calc.months)} เดือน):</span>
        <span class="number" style="font-weight: 700;">${calc.interestAmount.toLocaleString('th-TH', {minimumFractionDigits:2, maximumFractionDigits:2})} บาท</span>
      </div>
      <div style="font-size: 12px; color: var(--text-light); text-align: right; margin-top: 6px;">
        หมดอายุ: ${escapeHtml(expDateFormatted)}
      </div>
    `;
    
    container.appendChild(card);
  });
}

function toggleSelectTicket(docNo, bookNo, asstotal, interestAmt) {
  const idx = state.selectedTickets.findIndex(item => item.docNo === docNo && item.bookNo === bookNo);
  const card = document.getElementById(`select-t-${docNo}`);
  
  if (idx > -1) {
    state.selectedTickets.splice(idx, 1);
    card.classList.remove('selected');
  } else {
    state.selectedTickets.push({ docNo, bookNo, asstotal, interestAmt });
    card.classList.add('selected');
  }
  
  updateSelectedCountUI();
}

function toggleSelectAllTickets() {
  const activeTickets = db.tickets.filter(t => isTicketOfCustomer(t, state.currentUser) && t.BillStat === 'N' && t.BillType !== '9');
  const btn = document.getElementById('btn-select-all');
  
  if (state.selectedTickets.length === activeTickets.length) {
    state.selectedTickets = [];
    activeTickets.forEach(t => {
      const card = document.getElementById(`select-t-${t.DocNo}`);
      if (card) card.classList.remove('selected');
    });
    btn.innerHTML = '<i class="fa-solid fa-check-double"></i> เลือกทั้งหมด';
  } else {
    state.selectedTickets = [];
    activeTickets.forEach(t => {
      const calc = calculateActiveInterest(t);
      state.selectedTickets.push({ docNo: t.DocNo, bookNo: t.BookNo, asstotal: t.Asstotal, interestAmt: calc.interestAmount });
      const card = document.getElementById(`select-t-${t.DocNo}`);
      if (card) card.classList.add('selected');
    });
    btn.innerHTML = '<i class="fa-solid fa-xmark"></i> ยกเลิกเลือกทั้งหมด';
  }
  
  updateSelectedCountUI();
}

function updateSelectedCountUI() {
  const count = state.selectedTickets.length;
  const countSpan = document.getElementById('selected-tickets-count');
  const actionBtn = document.getElementById('btn-confirm-pay-interest');
  
  countSpan.innerText = count;
  
  if (count > 0) {
    actionBtn.classList.remove('hidden');
  } else {
    actionBtn.classList.add('hidden');
  }
}

// Payment details submission view
function showPaymentDetailsScreen() {
  document.getElementById('pay-select-tickets-view').classList.add('hidden');
  document.getElementById('pay-details-screen').classList.remove('hidden');
  
  // Render Bank Config & Styles immediately from storage
  applyBankSettingsToUI();
  
  // Load latest live bank config from Cloudflare in parallel
  loadLiveBankConfig();
  
  // Summarize payment values
  const count = state.selectedTickets.length;
  const total = state.selectedTickets.reduce((sum, item) => sum + item.interestAmt, 0);
  
  document.getElementById('summary-pay-count').innerText = count;
  document.getElementById('summary-pay-total').innerText = total.toLocaleString('th-TH', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  
  // Reset slip upload view
  state.selectedSlipBase64 = '';
  state.selectedPaymentDateTime = '';
  document.getElementById('slip-preview').classList.add('hidden');
  document.getElementById('slip-placeholder-icon').classList.remove('hidden');
  document.getElementById('slip-placeholder-text').innerText = 'กดเพื่อ เลือกรูปภาพ หรือ ถ่ายภาพสลิป';
  document.getElementById('payment-datetime-text').innerText = 'เลือก วันที่ และ เวลาชำระเงิน';
}

function hidePaymentDetailsScreen() {
  document.getElementById('pay-select-tickets-view').classList.remove('hidden');
  document.getElementById('pay-details-screen').classList.add('hidden');
}

function copyBankAccount() {
  const accNo = db.config.bank_acc.replace(/-/g, '');
  navigator.clipboard.writeText(accNo).then(() => {
    alert('คัดลอกเลขบัญชีธนาคารแล้ว: ' + db.config.bank_acc);
  }).catch(() => {
    alert('ไม่สามารถคัดลอกโดยอัตโนมัติได้ เลขบัญชีคือ: ' + db.config.bank_acc);
  });
}

function togglePasswordVisibility(inputId, iconId) {
  const input = document.getElementById(inputId);
  const icon = document.getElementById(iconId);
  if (!input || !icon) return;
  
  if (input.type === 'password') {
    input.type = 'text';
    input.inputMode = 'text';
    icon.classList.remove('fa-eye-slash');
    icon.classList.add('fa-eye');
    icon.style.color = 'var(--primary-red, #B30006)';
  } else {
    input.type = 'password';
    input.inputMode = 'numeric';
    icon.classList.remove('fa-eye');
    icon.classList.add('fa-eye-slash');
    icon.style.color = 'var(--text-medium, #888)';
  }
}

// Single Date-Time Picker button triggers hidden input
function triggerDateTimePicker() {
  const el = document.getElementById('payment-datetime-input');
  if (!el) return;
  try {
    if (typeof el.showPicker === 'function') {
      el.showPicker();
    } else {
      el.focus();
      el.click();
    }
  } catch (e) {
    try {
      el.focus();
      el.click();
    } catch (err) {}
  }
}

function onDateTimeSelected() {
  const val = document.getElementById('payment-datetime-input').value; // 'YYYY-MM-DDTHH:MM'
  if (val) {
    state.selectedPaymentDateTime = val;
    
    const parts = val.split('T');
    const dateParts = parts[0].split('-'); // ['YYYY', 'MM', 'DD']
    const timeFormatted = parts[1] || '00:00';
    
    // Convert to Thai Buddhist Year for display
    const christianYear = parseInt(dateParts[0], 10);
    const thaiYear2Digit = String(christianYear + 543).substring(2);
    
    const thaiMonths = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
    const monthIdx = parseInt(dateParts[1], 10) - 1;
    const monthName = thaiMonths[monthIdx] || dateParts[1];
    const day = parseInt(dateParts[2], 10);
    
    const dateFormatted = `${day} ${monthName} ${thaiYear2Digit}`;
    document.getElementById('payment-datetime-text').innerText = `${dateFormatted} เวลา ${timeFormatted} น.`;
  }
}

// Slip image handling
function showSlipOptionsModal() {
  // If image is already uploaded, show full view zoom popup instead
  if (state.selectedSlipBase64) {
    showImageViewer(state.selectedSlipBase64);
  } else {
    document.getElementById('slip-options-modal').classList.add('active');
  }
}

function closeSlipOptionsModal() {
  document.getElementById('slip-options-modal').classList.remove('active');
}

function triggerActualFileInput(type) {
  closeSlipOptionsModal();
  if (type === 'camera') {
    document.getElementById('slip-camera-input').click();
  } else {
    document.getElementById('slip-file-input').click();
  }
}

// Bind native file inputs
const slipFileInput = document.getElementById('slip-file-input');
const slipCameraInput = document.getElementById('slip-camera-input');

function handleSlipFileSelected(e) {
  const file = e.target.files[0];
  if (file) {
    const reader = new FileReader();
    reader.onload = function(evt) {
      state.selectedSlipBase64 = evt.target.result;
      
      // Update UI preview
      const preview = document.getElementById('slip-preview');
      preview.src = state.selectedSlipBase64;
      preview.classList.remove('hidden');
      document.getElementById('slip-placeholder-icon').classList.add('hidden');
      document.getElementById('slip-placeholder-text').innerText = 'คลิกเพื่อดูรูปขยาย / เลือกใหม่';
    };
    reader.readAsDataURL(file);
  }
}

if (slipFileInput) slipFileInput.addEventListener('change', handleSlipFileSelected);
if (slipCameraInput) slipCameraInput.addEventListener('change', handleSlipFileSelected);

// Image Viewer modal methods
function showImageViewer(src) {
  const modal = document.getElementById('image-viewer-modal');
  const img = document.getElementById('image-viewer-img');
  img.src = src;
  
  // Add re-upload controls in zoom view if customer is uploading
  const actions = document.querySelector('.image-viewer-actions');
  actions.innerHTML = '';
  
  if (state.userRole === 'customer' && !document.getElementById('pay-details-screen').classList.contains('hidden')) {
    const changeBtn = document.createElement('button');
    changeBtn.className = 'btn btn-gold';
    changeBtn.innerHTML = '<i class="fa-solid fa-camera-rotate"></i> เปลี่ยนรูปภาพสลิป';
    changeBtn.onclick = (e) => {
      e.stopPropagation();
      closeImageViewer();
      document.getElementById('slip-options-modal').classList.add('active');
    };
    actions.appendChild(changeBtn);
  }
  
  modal.classList.remove('hidden');
}

function closeImageViewer() {
  document.getElementById('image-viewer-modal').classList.add('hidden');
}

// Submit payment transaction
async function submitPayment() {
  if (!state.selectedTickets || state.selectedTickets.length === 0) {
    alert('กรุณาเลือกตั๋วรับจำนำที่ต้องการชำระเงินอย่างน้อย 1 ใบ');
    return;
  }
  if (!state.selectedPaymentDateTime) {
    alert('กรุณาระบุ วันที่ และ เวลาที่ชำระเงินตามใบสลิปการโอนเงิน');
    return;
  }
  if (!state.selectedSlipBase64) {
    alert('กรุณาอัปโหลดรูปภาพใบสลิปการโอนเงินเพื่อใช้เป็นหลักฐาน');
    return;
  }

  // Show loading state on button
  const submitBtn = document.querySelector('[onclick="submitPayment()"]');
  const originalBtnHTML = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังส่งข้อมูล...';
  }

  try {
    await _doSubmitPayment();
  } catch (unexpectedErr) {
    console.error('[submitPayment] Unexpected error:', unexpectedErr);
    alert('เกิดข้อผิดพลาดที่ไม่คาดคิด:\n' + (unexpectedErr && unexpectedErr.message ? unexpectedErr.message : String(unexpectedErr)));
  } finally {
    // Always restore the button
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnHTML;
    }
  }
}

// Internal implementation — separated so submitPayment() can always restore the button
async function _doSubmitPayment() {
  
  // Format Date format to yyyy/mm/dd hh:mm:ss (avoiding timezone offset issues)
  let formattedDate = '';
  try {
    const dtParts = String(state.selectedPaymentDateTime).split('T');
    const dateParts = (dtParts[0] || '').split('-');
    const timeParts = (dtParts[1] || '00:00').split(':');
    if (dateParts.length === 3) {
      formattedDate = `${dateParts[0]}/${dateParts[1]}/${dateParts[2]} ${timeParts[0] || '00'}:${timeParts[1] || '00'}:00`;
    } else {
      const now = new Date();
      const pad2 = (n) => String(n).padStart(2, '0');
      formattedDate = `${now.getFullYear()}/${pad2(now.getMonth()+1)}/${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:00`;
    }
  } catch (e) {
    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    formattedDate = `${now.getFullYear()}/${pad2(now.getMonth()+1)}/${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:00`;
  }
  
  // Generate BillNo: ดึงจาก Cloudflare server (/api/billseq) เพื่อป้องกัน Race Condition
  // หาก offline → fallback คำนวณจาก localStorage (พฤติกรรมเดิม)
  const today = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const year2 = String(today.getFullYear()).substring(2);
  const month2 = pad2(today.getMonth() + 1);
  const date2 = pad2(today.getDate());
  const prefix = `O${year2}${month2}${date2}`;

  let billNo = '';
  try {
    const seqRes = await authFetch('/api/billseq', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix })
    });
    if (seqRes.ok) {
      const seqData = await seqRes.json();
      if (seqData && seqData.success && seqData.bill_no) {
        billNo = seqData.bill_no;
        console.log('[BillNo] Server-side sequence:', billNo);
      }
    }
  } catch (seqErr) {
    console.warn('[BillNo] /api/billseq failed, fallback to local sequence:', seqErr.message);
  }

  // Fallback: นับจาก localStorage ถ้า server ไม่ตอบ
  if (!billNo) {
    let maxSeq = 0;
    if (!Array.isArray(db.payments)) db.payments = [];
    (db.payments || []).forEach(p => {
      if (p && p.BillNo && String(p.BillNo).startsWith(prefix)) {
        const parts = String(p.BillNo).split('-');
        if (parts.length === 2) {
          const num = parseInt(parts[1], 10);
          if (!isNaN(num) && num > maxSeq) maxSeq = num;
        }
      }
    });
    billNo = `${prefix}-${String(maxSeq + 1).padStart(4, '0')}`;
    console.warn('[BillNo] Using local fallback sequence:', billNo);
  }
  
  const currentCustId = (state.currentUser && (state.currentUser.Id || state.currentUser.id || state.currentUser.CustCode)) 
    ? String(state.currentUser.Id || state.currentUser.id || state.currentUser.CustCode) 
    : '';

  // Perform updates for each selected ticket
  state.selectedTickets.forEach(item => {
    const ticket = (db.tickets || []).find(t => Number(t.DocNo) === Number(item.docNo) && Number(t.BookNo) === Number(item.bookNo));
    if (ticket) {
      const calc = typeof calculateActiveInterest === 'function' ? calculateActiveInterest(ticket) : { interestAmount: Number(ticket.Totalint || 0), months: Number(ticket.MonthTotal || 1) };
      // 1. Update ticket fields
      ticket.BillType = '9'; // ยืนยันการชำระ / รอตรวจสอบ
      ticket.BillDate = formattedDate;
      ticket.BillNo = billNo;
      ticket.Totalint = calc.interestAmount; // Update to the calculated interest
      ticket.MonthTotal = calc.months; // Update to the calculated months
      
      // 2. Create payment record — Slip เก็บเป็น path (base64 ส่งแค่ไปยัง API เท่านั้น)
      const newPay = {
        BillNo: billNo,
        SystemID: String(ticket.SystemID || ''),
        BudYear: String(ticket.BudYear || ''),
        BookNo: String(ticket.BookNo || ''),
        DocNo: String(ticket.DocNo || ''),
        BillType: '9', // รออนุมัติ/ยืนยันการชำระ
        BillDate: formattedDate,
        Slip: '',  // จะอัปเดตเป็น path ("/Slip/BillNo.jpg") หลังจาก server ตอบกลับ
        Id: currentCustId || String(ticket.Id || '')
      };
      
      db.payments.push(newPay);
    }
  });
  
  // Save tables locally
  safeSetLocalStorage('pawn_tickets', db.tickets);
  safeSetLocalStorage('pawn_payments', db.payments);

  // Sync to Cloudflare immediately (fast lightweight payload ~50KB)
  const submittedTickets = state.selectedTickets.map(item => {
    return (db.tickets || []).find(t => Number(t.DocNo) === Number(item.docNo) && Number(t.BookNo) === Number(item.bookNo));
  }).filter(Boolean);
  // ส่ง base64 Slip ไปยัง API เพื่อ upload R2 (ไม่เก็บ base64 ใน localStorage)
  const newPayments = (db.payments || []).filter(p => p.BillNo === billNo).map(p => ({
    ...p,
    Slip: state.selectedSlipBase64  // ส่ง base64 ไปยัง server เพื่ออัปโหลด R2
  }));

  // Send to Cloudflare and wait for response — show error if failed
  let cloudOk = false;
  let cloudErrorCode = '';
  let cloudErrorMsg = '';
  try {
    const res = await authFetch('/api/payment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payment: newPayments[0], payments: newPayments, ticket: submittedTickets[0], tickets: submittedTickets })
    });

    if (res.ok) {
      cloudOk = true;
      const resData = await res.json();
      // อัปเดต Slip field ใน localStorage ให้เป็น path ที่ server คืนมา
      const returnedSlipUrl = resData.slip_url || '';
      if (returnedSlipUrl) {
        (db.payments || []).forEach(p => {
          if (p.BillNo === billNo) p.Slip = returnedSlipUrl;
        });
        safeSetLocalStorage('pawn_payments', db.payments);
      }
      // แจ้งเตือนถ้า R2 upload มีปัญหา
      if (resData.r2_warning) {
        console.warn('[Payment] R2 warning:', resData.r2_warning);
      }
    } else {
      cloudErrorCode = `HTTP ${res.status} ${res.statusText}`;
      try {
        const errJson = await res.json();
        cloudErrorMsg = errJson.error || errJson.message || JSON.stringify(errJson);
      } catch (je) {
        try { cloudErrorMsg = await res.text(); } catch (te) { cloudErrorMsg = '(ไม่สามารถอ่าน response ได้)'; }
      }
    }
  } catch (netErr) {
    cloudErrorCode = 'Network Error';
    cloudErrorMsg = netErr && netErr.message ? netErr.message : String(netErr);
  }

  if (!cloudOk) {
    // Show error modal with code
    showPaymentErrorModal(billNo, cloudErrorCode, cloudErrorMsg);
    return;
  }

  // Trigger In-App Payment Success Modal
  const billNoEl = document.getElementById('success-modal-bill-no');
  if (billNoEl) billNoEl.innerText = billNo;

  const successModal = document.getElementById('payment-success-modal');
  if (successModal) {
    successModal.classList.add('active');
  } else {
    alert(`✅ ส่งข้อมูลหลักฐานเรียบร้อยแล้ว!\nรหัสรับชำระ: ${billNo}\n\nระบบได้ส่งข้อมูลหลักฐานไปยังโรงรับจำนำเรียบร้อยแล้ว อยู่ระหว่างเจ้าหน้าที่ตรวจสอบ`);
    closePaymentSuccessModal();
  }
}

function showPaymentErrorModal(billNo, errorCode, errorMsg) {
  const modal = document.getElementById('payment-error-modal');
  if (modal) {
    const codeEl = document.getElementById('payment-error-code');
    const msgEl  = document.getElementById('payment-error-msg');
    const billEl = document.getElementById('payment-error-bill-no');
    if (codeEl) codeEl.innerText = errorCode || 'Unknown Error';
    if (msgEl)  msgEl.innerText  = errorMsg  || '-';
    if (billEl) billEl.innerText = billNo     || '-';
    modal.classList.add('active');
  } else {
    // Fallback: alert
    alert(`❌ ส่งข้อมูลขึ้น Cloudflare ไม่สำเร็จ\n\nรหัสรับชำระ: ${billNo}\nError Code: ${errorCode}\nรายละเอียด: ${errorMsg}\n\nข้อมูลได้บันทึกไว้บนเครื่องแล้ว กรุณาลองใหม่อีกครั้ง`);
  }
}

function closePaymentErrorModal() {
  const modal = document.getElementById('payment-error-modal');
  if (modal) modal.classList.remove('active');
}

function closePaymentSuccessModal() {
  const successModal = document.getElementById('payment-success-modal');
  if (successModal) successModal.classList.remove('active');
  
  // Reset payment states
  state.selectedTickets = [];
  state.selectedSlipBase64 = '';
  state.selectedPaymentDateTime = '';
  
  // Reset preview UI
  const previewImg = document.getElementById('slip-preview');
  if (previewImg) {
    previewImg.src = '';
    previewImg.classList.add('hidden');
  }
  const placeholderIcon = document.getElementById('slip-placeholder-icon');
  if (placeholderIcon) placeholderIcon.classList.remove('hidden');
  const placeholderText = document.getElementById('slip-placeholder-text');
  if (placeholderText) placeholderText.innerText = 'กดเพื่อ เลือกรูปภาพ หรือ ถ่ายภาพสลิป';
  const dtText = document.getElementById('payment-datetime-text');
  if (dtText) dtText.innerText = 'เลือก วันที่ และ เวลาชำระเงิน';
  
  // Hide details screen
  hidePaymentDetailsScreen();

  // Refresh customer views
  if (typeof renderCustomerTickets === 'function') renderCustomerTickets();
  if (typeof renderSelectTicketsForPayment === 'function') renderSelectTicketsForPayment();
  if (typeof renderCustomerHome === 'function') renderCustomerHome();

  // Switch to "ตั๋วจำนำ" tab immediately with yellow pending badge
  const navItems = document.querySelectorAll('.bottom-nav .nav-item');
  if (navItems && navItems[1] && typeof switchCustomerTab === 'function') {
    switchCustomerTab('tickets', navItems[1]);
  }
}

// ==================== 4. ADMINISTRATOR PORTAL LOGIC ====================
function toggleAdminSidebar() {
  document.body.classList.toggle('sidebar-collapsed');
}

async function loadOptionIni() {
  try {
    const res = await authFetch('/api/ping?t=' + Date.now());
    if (res.ok) {
      const data = await res.json();
      state.sysGov = data && typeof data.sys_gov === 'number' ? data.sys_gov : 0;
    } else {
      state.sysGov = 0;
    }
  } catch (e) {
    state.sysGov = 0;
  }
}

async function loadUsersFromCloud() {
  if (!state.authToken || state.userRole !== 'admin') return;
  try {
    const res = await authFetch('/api/users?t=' + Date.now());
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && Array.isArray(data.users)) {
        db.users = normalizeKeys(data.users);
        if (state.currentUser && state.currentUser.UserID) {
          const selfUser = db.users.find(u => u.UserID === state.currentUser.UserID);
          if (selfUser && (selfUser.Level || selfUser.level)) {
            state.currentUser.Level = Number(selfUser.Level || selfUser.level);
            state.currentUser.level = state.currentUser.Level;
          }
        }
        console.log('[Users] Loaded users from Cloudflare D1 (source of truth):', db.users.length);
      }
    }
  } catch (e) {
    console.warn('[Users] Could not load users from D1:', e.message || e);
  }
}


async function enterAdminPortal() {
  if (!state.authToken || state.userRole !== 'admin' || !state.currentUser) {
    logout();
    return;
  }
  await loadOptionIni();
  try { await loadUsersFromCloud(); } catch(e) {}
  
  if (state.sysGov === 1) {
    db.config.system_id = 1;
    saveDBTable('config');
    const settingsSysIdFormGroup = document.getElementById('cfg-edit-system-id').parentElement;
    if (settingsSysIdFormGroup) settingsSysIdFormGroup.style.display = 'none';
  } else {
    const settingsSysIdFormGroup = document.getElementById('cfg-edit-system-id').parentElement;
    if (settingsSysIdFormGroup) settingsSysIdFormGroup.style.display = 'block';
  }
  
  document.body.classList.add('admin-mode');
  document.getElementById('admin-portal').classList.remove('hidden');
  document.getElementById('admin-user-display').innerText = `${state.currentUser.Name} (${state.currentUser.Position})`;
  document.getElementById('admin-sidebar-shop-name').innerText = db.config.shop_name || 'EZY Pawnshop 2006';
  document.getElementById('admin-sidebar-user-name').innerText = (state.currentUser.Position || '') + ' ' + (state.currentUser.Name || '');
  
  // กำหนดสิทธิ์เมนูสำหรับผู้ใช้งานระดับ 1 (แสดงเมนูจัดการผู้ใช้ระบบและตั้งค่าเป็นสีเทาและกดไม่ได้)
  const currentAdminLevel = Number(
    (state.currentUser && state.currentUser.Level !== undefined ? state.currentUser.Level : undefined) ??
    (state.currentUser && state.currentUser.level !== undefined ? state.currentUser.level : 1)
  );
  const restrictedNavIds = ['admin-nav-users', 'admin-nav-settings'];
  restrictedNavIds.forEach((navId) => {
    const el = document.getElementById(navId);
    if (!el) return;
    if (currentAdminLevel === 1) {
      el.classList.add('nav-disabled');
      el.style.opacity = '0.45';
      el.style.pointerEvents = 'none';
      el.style.filter = 'grayscale(100%)';
      el.style.cursor = 'not-allowed';
      el.setAttribute('aria-disabled', 'true');
      el.title = 'ระดับสิทธิ์ 1 ไม่สามารถเข้าใช้งานเมนูนี้ได้';
    } else {
      el.classList.remove('nav-disabled');
      el.style.opacity = '';
      el.style.pointerEvents = '';
      el.style.filter = '';
      el.style.cursor = '';
      el.removeAttribute('aria-disabled');
      el.title = '';
    }
  });

  // Switch to default admin view (dashboard)
  switchAdminScreen('dash', document.querySelector('.admin-nav-item'));
  syncPushSubscriptionForCurrentUser();
  startNotificationPolling();
}

function switchAdminScreen(screenName, navItem) {
  const currentAdminLevel = Number(
    (state.currentUser && state.currentUser.Level !== undefined ? state.currentUser.Level : undefined) ??
    (state.currentUser && state.currentUser.level !== undefined ? state.currentUser.level : 1)
  );
  if (currentAdminLevel === 1 && (screenName === 'users' || screenName === 'settings')) {
    alert('สิทธิ์การใช้งานระดับ 1 ไม่สามารถเข้าเมนูจัดการผู้ใช้ระบบหรือตั้งค่าได้');
    return;
  }
  // Update nav item classes
  document.querySelectorAll('.admin-nav .admin-nav-item').forEach(item => {
    item.classList.remove('active');
  });
  navItem.classList.add('active');
  
  // Hide all screens
  document.querySelectorAll('.admin-viewport .admin-screen').forEach(screen => {
    screen.classList.add('hidden');
    screen.classList.remove('active');
  });
  
  // Show target
  const target = document.getElementById(`scr-${screenName}`);
  target.classList.remove('hidden');
  target.classList.add('active');
  
  // Title mapping
  const titleMap = {
    dash: 'Dashboard สรุปยอดสะสมการรับชำระดอกเบี้ย',
    reconcile: 'จัดการชำระดอกเบี้ย',
    report: 'รายงานส่งดอกเบี้ยออนไลน์ผ่านเว็บแอปพลิเคชัน',
    sync: 'อัปเดตข้อมูลไฟล์ฐานข้อมูล Cloud',
    backup: 'สำรองข้อมูลความปลอดภัยขึ้น Cloud (Cloudflare)',
    users: 'จัดการแฟ้มข้อมูลผู้ดูแลระบบ (User)',
    settings: 'ตั้งค่าการทำงานและฐานข้อมูลระบบ',
    notify: 'แจ้งเตือน',
    help: 'คู่มือระบบจัดการสำหรับผู้ดูแลระบบ'
  };
  document.getElementById('admin-view-title').innerText = titleMap[screenName] || 'Admin Portal';
  
  // Render functions
  if (screenName === 'dash') {
    renderAdminDashboard();
  } else if (screenName === 'reconcile') {
    const dateInput = document.getElementById('filter-date');
    const dateInputHidden = document.getElementById('filter-date-hidden');
    if (dateInputHidden && !dateInputHidden.value) {
      const today = new Date();
      const pad = (num) => String(num).padStart(2, '0');
      const todayVal = `${today.getFullYear()}-${pad(today.getMonth()+1)}-${pad(today.getDate())}`; // YYYY-MM-DD
      dateInputHidden.value = todayVal;
      
      const todayDisplay = `${pad(today.getDate())}/${pad(today.getMonth()+1)}/${today.getFullYear()}`; // DD/MM/YYYY
      if (dateInput) dateInput.value = todayDisplay;
    }
    renderAdminReconcile();
  } else if (screenName === 'report') {
    const startInput = document.getElementById('report-filter-start-date');
    const startInputHidden = document.getElementById('report-filter-start-date-hidden');
    const endInput = document.getElementById('report-filter-end-date');
    const endInputHidden = document.getElementById('report-filter-end-date-hidden');
    
    const today = new Date();
    const pad = (num) => String(num).padStart(2, '0');
    const todayVal = `${today.getFullYear()}-${pad(today.getMonth()+1)}-${pad(today.getDate())}`; // YYYY-MM-DD
    const todayDisplay = `${pad(today.getDate())}/${pad(today.getMonth()+1)}/${today.getFullYear()}`; // DD/MM/YYYY
    
    if (startInputHidden && !startInputHidden.value) {
      startInputHidden.value = todayVal;
      if (startInput) startInput.value = todayDisplay;
    }
    if (endInputHidden && !endInputHidden.value) {
      endInputHidden.value = todayVal;
      if (endInput) endInput.value = todayDisplay;
    }
    renderAdminReport();
  } else if (screenName === 'users') {
    renderAdminUsers();
  } else if (screenName === 'settings') {
    renderAdminSettings();
  } else if (screenName === 'sync') {
    renderSyncHistory();
  } else if (screenName === 'backup') {
    renderBackupHistory();
  } else if (screenName === 'notify') {
    loadNotifications();
  }
  updateSystemVersionDisplay();
}

async function renderAdminDashboard() {
  if (!state.authToken || state.userRole !== 'admin') return;
  // 1. Fetch live data directly from Cloudflare (D1 & Config)
  try {
    const [syncRes, cfgRes] = await Promise.all([
      authFetch('/api/sync?t=' + Date.now()).catch(() => null),
      authFetch('/api/config?t=' + Date.now()).catch(() => null)
    ]);
    if (syncRes && syncRes.ok) {
      const syncData = await syncRes.json();
      if (syncData) {
        if (Array.isArray(syncData.tickets) && syncData.tickets.length > 0) {
          db.tickets = normalizeKeys(syncData.tickets);
        }
        if (Array.isArray(syncData.customers) && syncData.customers.length > 0) {
          db.customers = normalizeKeys(syncData.customers);
        }
        if (Array.isArray(syncData.payments)) {
          db.payments = normalizeKeys(syncData.payments);
        }
      }
    }
    if (cfgRes && cfgRes.ok) {
      const cfgData = await cfgRes.json();
      if (cfgData && cfgData.config) {
        db.config = { ...db.config, ...cfgData.config };
        safeSetLocalStorage('pawn_config', db.config);
      }
    }
  } catch (err) {
    console.warn('[Dashboard] Cloudflare fetch warning, processing with available data:', err);
  }

  // 2. Process data for Dashboard from payments (only approved BillType === '2')
  const approvedPayments = (db.payments || []).filter(p => p && p.BillType === '2');
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1; // 1-12
  const curDate = now.getDate();
  
  const todayPrefix = `O${String(curYear).slice(-2)}${pad(curMonth)}${pad(curDate)}`;
  const monthPrefix = `O${String(curYear).slice(-2)}${pad(curMonth)}`;
  const yearPrefix = `O${String(curYear).slice(-2)}`;
  
  const todayYMD = `${curYear}/${pad(curMonth)}/${pad(curDate)}`;
  const todayYMDHyphen = `${curYear}-${pad(curMonth)}-${pad(curDate)}`;
  const monthYM = `${curYear}/${pad(curMonth)}`;
  const monthYMHyphen = `${curYear}-${pad(curMonth)}`;

  // Today calculations (ยอดชำระออนไลน์ประจำวัน)
  let todayTotal = 0;
  let todayPaidCount = 0;
  approvedPayments.forEach(p => {
    const bDate = String(p.BillDate || '').trim();
    const bNo = String(p.BillNo || '').trim();
    const isToday = bDate.startsWith(todayYMD) || bDate.startsWith(todayYMDHyphen) || (bNo && bNo.startsWith(todayPrefix));
    if (isToday) {
      const t = (db.tickets || []).find(tick => 
        Number(tick.SystemID) === Number(p.SystemID) && 
        Number(tick.BudYear) === Number(p.BudYear) && 
        Number(tick.BookNo) === Number(p.BookNo) && 
        Number(tick.DocNo) === Number(p.DocNo)
      );
      todayTotal += t ? getSafeInterest(t) : (Number(p.Totalint || p.totalint || p.Interest || 0));
      todayPaidCount++;
    }
  });

  // Month calculations (ยอดชำระออนไลน์ประจำเดือน)
  let monthTotal = 0;
  let monthCount = 0;
  approvedPayments.forEach(p => {
    const bDate = String(p.BillDate || '').trim();
    const bNo = String(p.BillNo || '').trim();
    const isMonth = bDate.startsWith(monthYM) || bDate.startsWith(monthYMHyphen) || (bNo && bNo.startsWith(monthPrefix));
    if (isMonth) {
      const t = (db.tickets || []).find(tick => 
        Number(tick.SystemID) === Number(p.SystemID) && 
        Number(tick.BudYear) === Number(p.BudYear) && 
        Number(tick.BookNo) === Number(p.BookNo) && 
        Number(tick.DocNo) === Number(p.DocNo)
      );
      monthTotal += t ? getSafeInterest(t) : (Number(p.Totalint || p.totalint || p.Interest || 0));
      monthCount++;
    }
  });

  // Year / Aggregate calculations (ยอดชำระออนไลน์สะสมปี)
  let yearTotal = 0;
  let yearCount = 0;
  approvedPayments.forEach(p => {
    const bDate = String(p.BillDate || '').trim();
    const bNo = String(p.BillNo || '').trim();
    const isYear = bDate.startsWith(String(curYear)) || (bNo && bNo.startsWith(yearPrefix));
    if (isYear) {
      const t = (db.tickets || []).find(tick => 
        Number(tick.SystemID) === Number(p.SystemID) && 
        Number(tick.BudYear) === Number(p.BudYear) && 
        Number(tick.BookNo) === Number(p.BookNo) && 
        Number(tick.DocNo) === Number(p.DocNo)
      );
      yearTotal += t ? getSafeInterest(t) : (Number(p.Totalint || p.totalint || p.Interest || 0));
      yearCount++;
    }
  });

  // Render values to DOM
  const elTodayTotal = document.getElementById('dash-today-total');
  if (elTodayTotal) elTodayTotal.innerText = todayTotal.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const elTodayCount = document.getElementById('dash-today-count');
  if (elTodayCount) elTodayCount.innerText = todayPaidCount;

  const elMonthTotal = document.getElementById('dash-month-total');
  if (elMonthTotal) elMonthTotal.innerText = monthTotal.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const elMonthCount = document.getElementById('dash-month-count');
  if (elMonthCount) elMonthCount.innerText = monthCount;

  const elYearTotal = document.getElementById('dash-year-total');
  if (elYearTotal) elYearTotal.innerText = yearTotal.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const elYearCount = document.getElementById('dash-year-count');
  if (elYearCount) elYearCount.innerText = yearCount;

  // Render Chart.js
  const ctx = document.getElementById('dashboardChart');
  if (ctx) {
    if (typeof Chart === 'undefined') {
      ctx.parentElement.innerHTML = `<div style="text-align: center; color: var(--text-medium); padding: 20px; font-size: 13px;">
        <i class="fa-solid fa-triangle-exclamation" style="color: var(--accent-gold); font-size: 18px;"></i><br>
        ไม่สามารถโหลดไลบรารี Chart.js ได้ (โปรดตรวจสอบการเชื่อมต่ออินเทอร์เน็ต)
      </div>`;
    } else {
      if (state.adminChart) {
        try { state.adminChart.destroy(); } catch(e) {}
      }

      // Group payments dynamically by month
      const monthlySum = { Jan: 0, Feb: 0, Mar: 0, Apr: 0, May: 0, Jun: 0, Jul: 0, Aug: 0, Sep: 0, Oct: 0, Nov: 0, Dec: 0 };
      const monthlyCount = { Jan: 0, Feb: 0, Mar: 0, Apr: 0, May: 0, Jun: 0, Jul: 0, Aug: 0, Sep: 0, Oct: 0, Nov: 0, Dec: 0 };
      const monthKeys = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

      approvedPayments.forEach(p => {
        let monthIdx = -1;
        if (p.BillDate) {
          const cleanDate = p.BillDate.replace(/-/g, '/');
          const parts = cleanDate.split(' ')[0].split('/');
          if (parts.length >= 2) {
            monthIdx = parseInt(parts[1], 10) - 1;
          }
        } else if (p.BillNo && /^O\d{6}/.test(p.BillNo)) {
          monthIdx = parseInt(p.BillNo.substring(3, 5), 10) - 1;
        }

        if (monthIdx >= 0 && monthIdx < 12) {
          const t = (db.tickets || []).find(tick => 
            Number(tick.SystemID) === Number(p.SystemID) && 
            Number(tick.BudYear) === Number(p.BudYear) && 
            Number(tick.BookNo) === Number(p.BookNo) && 
            Number(tick.DocNo) === Number(p.DocNo)
          );
          const interest = t ? getSafeInterest(t) : (Number(p.Totalint || p.totalint || p.Interest || 0));
          monthlySum[monthKeys[monthIdx]] += interest;
          monthlyCount[monthKeys[monthIdx]] += 1;
        }
      });

      state.adminChart = new Chart(ctx, {
        type: 'line',
        data: {
          labels: ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'],
          datasets: [
            {
              label: 'ยอดชำระดอกเบี้ยรวม (บาท)',
              data: Object.values(monthlySum),
              borderColor: '#B30006',
              backgroundColor: 'rgba(179, 0, 6, 0.05)',
              fill: true,
              tension: 0.3,
              borderWidth: 3,
              pointBackgroundColor: '#D4AF37',
              pointBorderColor: '#B30006',
              pointRadius: 5,
              yAxisID: 'y'
            },
            {
              label: 'จำนวนรายการ (รายการ)',
              data: Object.values(monthlyCount),
              type: 'bar',
              borderColor: '#D4AF37',
              backgroundColor: 'rgba(212, 175, 55, 0.35)',
              borderWidth: 1,
              borderRadius: 4,
              yAxisID: 'y1'
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              display: true,
              position: 'top',
              labels: {
                boxWidth: 12,
                font: { size: 12, family: "'Inter', 'Outfit', sans-serif" }
              }
            }
          },
          scales: {
            y: {
              type: 'linear',
              display: true,
              position: 'left',
              beginAtZero: true,
              grid: { color: '#E5E5EA' },
              title: {
                display: true,
                text: 'ยอดเงินดอกเบี้ย (บาท)',
                color: '#B30006',
                font: { weight: 'bold' }
              }
            },
            y1: {
              type: 'linear',
              display: true,
              position: 'right',
              beginAtZero: true,
              grid: { drawOnChartArea: false },
              title: {
                display: true,
                text: 'จำนวนรายการ (รายการ)',
                color: '#D4AF37',
                font: { weight: 'bold' }
              },
              ticks: {
                precision: 0
              }
            },
            x: {
              grid: { display: false }
            }
          }
        }
      });
    }
  }
}

// Function to trigger clean printing with live timestamp
function printInterestReport() {
  const now = new Date();
  const printTS = formatThaiDate(now) + ' ' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  const tsEl = document.getElementById('print-timestamp-val-header');
  if (tsEl) tsEl.innerText = printTS;
  
  const shopSubEl = document.getElementById('print-shop-name-sub');
  if (shopSubEl) shopSubEl.innerText = db.config.shop_name || 'โรงรับจำนำ อีซี่ Pawnshop 2006';
  
  window.print();
}

function renderAdminReconcile() {
  const tbody = document.getElementById('reconcile-table-body');
  tbody.innerHTML = '';
  
  // Read filter values
  const dateVal = document.getElementById('filter-date-hidden').value;
  const searchVal = document.getElementById('filter-search').value.toLowerCase().replace(/-/g, '');
  const sysConfigVal = db.config.system_id || 3;
  const systemIdEl = document.getElementById('filter-system-id');
  const systemIdContainer = document.getElementById('filter-system-id-container');
  const filterBar = document.querySelector('#scr-reconcile .filter-bar');
  
  // Always hide SystemID filter box
  if (systemIdContainer) {
    systemIdContainer.style.setProperty('display', 'none', 'important');
  }
  if (filterBar) {
    filterBar.style.gridTemplateColumns = '1.5fr 2fr auto';
  }
  
  if (Number(sysConfigVal) === 1) {
    if (systemIdEl && !systemIdEl.dataset.initialized) {
      systemIdEl.value = '1';
    }
  } else if (Number(sysConfigVal) === 2) {
    if (systemIdEl && !systemIdEl.dataset.initialized) {
      systemIdEl.value = '2';
    }
  } else {
    // Both systems (system_id = 3)
    if (systemIdEl && !systemIdEl.dataset.initialized) {
      systemIdEl.value = 'all';
      systemIdEl.dataset.initialized = 'true';
    }
  }
  const systemIdVal = systemIdEl ? systemIdEl.value : 'all';
  
  // Filter payments
  let filtered = db.payments;
  if (systemIdVal !== 'all') {
    filtered = filtered.filter(p => Number(p.SystemID) === Number(systemIdVal));
  }
  
  // Sort payments: เรียงลำดับ รหัสรับชำระ (BillNo) จากน้อยไปมาก
  filtered.sort((a, b) => {
    const billA = String(a.BillNo || '');
    const billB = String(b.BillNo || '');
    return billA.localeCompare(billB, undefined, { numeric: true, sensitivity: 'base' });
  });
  
  if (dateVal) {
    // Format input YYYY-MM-DD into YYYY/MM/DD
    const searchDate = dateVal.replace(/-/g, '/');
    filtered = filtered.filter(p => p.BillDate.startsWith(searchDate));
  }
  
  if (searchVal) {
    filtered = filtered.filter(p => {
      const cust = db.customers.find(c => c.Id === p.Id);
      const nameMatch = cust ? cust.Name.toLowerCase().includes(searchVal) : false;
      const telMatch = cust ? cust.Tel.includes(searchVal) : false;
      const idMatch = p.Id.replace(/-/g, '').includes(searchVal);
      const billNoMatch = p.BillNo.toLowerCase().includes(searchVal);
      return nameMatch || telMatch || idMatch || billNoMatch;
    });
  }
  
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align: center; color: var(--text-light); padding: 30px;">ไม่พบรายการชำระเงินที่ต้องการ</td></tr>`;
    updateSystemVersionDisplay();
    return;
  }
  
  filtered.forEach(p => {
    const cust = db.customers.find(c => c.Id === p.Id);
    const tick = db.tickets.find(t => 
      Number(t.SystemID) === Number(p.SystemID) && 
      Number(t.BudYear) === Number(p.BudYear) && 
      Number(t.BookNo) === Number(p.BookNo) && 
      Number(t.DocNo) === Number(p.DocNo)
    );
    const tr = document.createElement('tr');
    
    // Status text & colors
    const pBillType = String(p.BillType !== undefined && p.BillType !== null ? p.BillType : (p.bill_type || ''));
    let statusBadge = '';
    if (pBillType === '0') {
      statusBadge = '<span class="ticket-badge" style="background-color: var(--primary-red); color: white;">ยกเลิก</span>';
    } else if (pBillType === '9') {
      statusBadge = '<span class="ticket-badge badge-pending">รออนุมัติ</span>';
    } else if (pBillType === '2') {
      statusBadge = '<span class="ticket-badge badge-paid" style="background-color: var(--success-green); color: white;">อนุมัติแล้ว</span>';
    }
    
    // Display thumbnail of slip
    const safeSlip = escapeHtml(p.Slip || '');
    const slipHtml = safeSlip ? 
      `<img src="${safeSlip}" style="height: 32px; max-width: 60px; object-fit: contain; cursor: pointer; border: 1px solid var(--border-light); border-radius: 4px;" onclick="showImageViewer('${safeSlip}')" title="กดซูมดูรูป">` 
      : 'ไม่มีรูป';
      
    const formattedDate = formatThaiDate(p.BillDate.split(' ')[0]) + ' ' + p.BillDate.split(' ')[1].substring(0, 5) + ' น.';
    const customerName = cust ? cust.Name : 'ไม่ทราบชื่อ';
    const ticketDetails = tick ? `${tick.Model} (เล่ม ${tick.BookNo} เลขที่ ${tick.DocNo})` : `เลขที่ ${p.DocNo}`;
    
    // คำนวณดอกเบี้ยจ่ายต่อใบให้ตรงกับโหมดผู้ใช้ทั่วไป (calculateActiveInterest)
    const tickCalc = tick ? calculateActiveInterest(tick) : { months: 0, interestAmount: 0 };
    const interestAmtVal = tickCalc.interestAmount;
    
    // Select checkbox: เปิดให้เลือกได้สำหรับรายการรออนุมัติ ('9') และรายการที่อนุมัติแล้ว ('2') เพื่อใช้กับปุ่มยกเลิกการอนุมัติ
    let checkboxHtml = '';
    if (pBillType === '0') {
      checkboxHtml = '<i class="fa-solid fa-ban" style="color: var(--primary-red);" title="ยกเลิกแล้ว"></i>';
    } else {
      checkboxHtml = `
        <label class="checkbox-container">
          <input type="checkbox" name="reconcile-checkbox" value="${escapeHtml(p.SystemID)}_${escapeHtml(p.BudYear)}_${escapeHtml(p.BookNo)}_${escapeHtml(p.DocNo)}" data-billtype="${escapeHtml(pBillType)}">
          <span class="checkmark"></span>
        </label>
      `;
    }
    
    // Calculate total interest for this BillNo across all associated tickets (ตรงกับโหมดผู้ใช้ทั่วไป)
    const sameBillPays = (db.payments || []).filter(item => String(item.BillNo || item.bill_no) === String(p.BillNo || p.bill_no));
    let billTotalInterest = 0;
    sameBillPays.forEach(bp => {
      const bt = (db.tickets || []).find(t => 
        Number(t.SystemID) === Number(bp.SystemID) && 
        Number(t.BudYear) === Number(bp.BudYear) && 
        Number(t.BookNo) === Number(bp.BookNo) && 
        Number(t.DocNo) === Number(bp.DocNo)
      );
      if (bt) {
        billTotalInterest += calculateActiveInterest(bt).interestAmount;
      } else {
        billTotalInterest += Number(bp.Totalint || bp.totalint || bp.Interest || 0);
      }
    });

    const customerTel = cust && cust.Tel ? cust.Tel : (cust && cust.tel ? cust.tel : '-');

    tr.innerHTML = `
      <td style="text-align: center;">${checkboxHtml}</td>
      <td class="number" style="font-weight: 600;">${escapeHtml(p.BillNo)}</td>
      <td>
        <span style="font-weight: 600;">${escapeHtml(customerName)}</span><br>
        <span class="number" style="font-size: 12px; color: var(--text-medium);">${escapeHtml(p.Id)}</span><br>
        <span class="number" style="font-size: 12px; color: var(--text-medium);"><i class="fa-solid fa-phone" style="font-size: 10px; margin-right: 4px;"></i>${escapeHtml(customerTel)}</span>
      </td>
      <td class="number">${escapeHtml(formattedDate)}</td>
      <td style="font-size: 13px; max-width: 200px;">${escapeHtml(ticketDetails)}</td>
      <td style="text-align: center;">${slipHtml}</td>
      <td class="number" style="font-weight: 700; color: var(--primary-red); text-align: right;">${interestAmtVal.toLocaleString('th-TH', {minimumFractionDigits: 2})}</td>
      <td class="number" style="font-weight: 700; color: var(--accent-gold); text-align: right;">${billTotalInterest.toLocaleString('th-TH', {minimumFractionDigits: 2})}</td>
      <td>${statusBadge}</td>
      <td style="text-align: center;">
        <button class="btn btn-secondary" style="width: auto; padding: 6px 10px; font-size: 12px; border-radius: 6px;" onclick="showReconcileDetailModal('${escapeHtml(p.SystemID)}', '${escapeHtml(p.BudYear)}', '${escapeHtml(p.BookNo)}', '${escapeHtml(p.DocNo)}')">
          <i class="fa-solid fa-eye"></i>
        </button>
      </td>
    `;
    
    tbody.appendChild(tr);
  });

  // ปรับการเปิด-ปิดปุ่ม "ยกเลิกการอนุมัติ" ตาม Level (Level 1 = OFF/Disabled, Level 2 or 3 = ON/Enabled)
  const cancelBtn = document.getElementById('btn-reconcile-cancel');
  const userLevel = Number((state.currentUser && state.currentUser.Level) || (state.currentUser && state.currentUser.level) || 3);
  if (cancelBtn) {
    if (userLevel === 1) {
      cancelBtn.disabled = true;
      cancelBtn.style.opacity = '0.4';
      cancelBtn.style.cursor = 'not-allowed';
      cancelBtn.title = 'ฟังก์ชันนี้สำหรับระดับผู้ช่วยผู้จัดการ และผู้จัดการ เท่านั้น (Level 2 or 3)';
    } else {
      cancelBtn.disabled = false;
      cancelBtn.style.opacity = '1';
      cancelBtn.style.cursor = 'pointer';
      cancelBtn.title = 'ยกเลิกการอนุมัติรายการที่เลือก';
    }
  }

  updateSystemVersionDisplay();
}

async function refreshAdminReconcile() {
  const btn = document.getElementById('btn-reconcile-refresh');
  const oldText = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังดึงข้อมูลล่าสุด...';
  }
  try {
    await refreshCloudData(false);
    renderAdminReconcile();
  } catch (err) {
    console.error('[refreshAdminReconcile] Error:', err);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = oldText || '<i class="fa-solid fa-rotate"></i> รีเฟรชข้อมูล (Refresh)';
    }
  }
}

function applyReconcileFilters() {
  renderAdminReconcile();
}

function clearReconcileFilters() {
  const dateInput = document.getElementById('filter-date');
  const dateInputHidden = document.getElementById('filter-date-hidden');
  
  const today = new Date();
  const pad = (num) => String(num).padStart(2, '0');
  const todayVal = `${today.getFullYear()}-${pad(today.getMonth()+1)}-${pad(today.getDate())}`; // YYYY-MM-DD
  const todayDisplay = `${pad(today.getDate())}/${pad(today.getMonth()+1)}/${today.getFullYear()}`; // DD/MM/YYYY
  
  if (dateInputHidden) dateInputHidden.value = todayVal;
  if (dateInput) dateInput.value = todayDisplay;
  
  document.getElementById('filter-search').value = '';
  
  const systemIdEl = document.getElementById('filter-system-id');
  if (systemIdEl) {
    const sysConfigVal = db.config.system_id || 3;
    systemIdEl.value = Number(sysConfigVal) === 3 ? 'all' : String(sysConfigVal);
  }
  
  renderAdminReconcile();
}

function toggleSelectAllReconcile(master) {
  const checkboxes = document.getElementsByName('reconcile-checkbox');
  checkboxes.forEach(cb => cb.checked = master.checked);
}

// Reconcile detail viewer modal (The two-column details and slip popup)
function showReconcileDetailModal(systemId, budYear, bookNo, docNo) {
  const pay = db.payments.find(p => 
    Number(p.SystemID) === Number(systemId) && 
    Number(p.BudYear) === Number(budYear) && 
    Number(p.BookNo) === Number(bookNo) && 
    Number(p.DocNo) === Number(docNo)
  );
  if (!pay) return;
  
  const cust = db.customers.find(c => c.Id === pay.Id);
  const tick = db.tickets.find(t => 
    Number(t.SystemID) === Number(systemId) && 
    Number(t.BudYear) === Number(budYear) && 
    Number(t.BookNo) === Number(bookNo) && 
    Number(t.DocNo) === Number(docNo)
  );
  
  // Format info
  const custName = cust ? cust.Name : '-';
  const itemModel = tick ? tick.Model : '-';
  const asstotal = tick ? tick.Asstotal : 0;
  const monthInt = tick ? tick.MonthInt : 0;
  
  // คำนวณดอกเบี้ยจ่ายต่อใบให้ตรงกับโหมดผู้ใช้ทั่วไป (calculateActiveInterest)
  const tickCalc = tick ? calculateActiveInterest(tick) : { months: Number(tick ? tick.MonthTotal : 0), interestAmount: Number(tick ? tick.Totalint : 0) };
  const months = tickCalc.months;
  const interest = tickCalc.interestAmount;
  
  const appDateStr = tick ? formatThaiDate(tick.AppDate) : '-';
  const expDateStr = tick ? formatThaiDate(tick.ExpDate) : '-';
  const formattedDate = formatThaiDate(pay.BillDate.split(' ')[0]) + ' ' + pay.BillDate.split(' ')[1].substring(0, 5);
  const monthlyInterestVal = monthInt || (asstotal * 0.015);
  
  // Fields markup (left column)
  const fieldsContent = `
    <div style="background-color: var(--bg-light); padding: 16px; border-radius: var(--radius-md); border-left: 5px solid var(--primary-red); margin-bottom: 16px;">
      <h4 style="font-size: 14px; margin-bottom: 12px; color: var(--primary-red); font-weight: 700;">ข้อมูลการชำระเงิน</h4>
      <div style="display: grid; grid-template-columns: 1fr; gap: 8px; font-size: 13px;">
        <div><strong>รหัสชำระ (BillNo):</strong> <span class="number">${escapeHtml(pay.BillNo)}</span></div>
        <div><strong>ลูกค้า:</strong> ${escapeHtml(custName)}</div>
        <div><strong>เลขบัตรประชาชน:</strong> ${escapeHtml(pay.Id)}</div>
        <div><strong>วันที่ชำระเงิน:</strong> ${escapeHtml(formattedDate)} น.</div>
      </div>
    </div>

    <div style="background-color: var(--bg-light); padding: 16px; border-radius: var(--radius-md); border-left: 5px solid var(--accent-gold); font-size: 13px;">
      <h4 style="font-size: 14px; margin-bottom: 12px; color: var(--accent-gold); font-weight: 700;">ข้อมูลตั๋วรับจำนำ</h4>
      <div style="display: grid; grid-template-columns: 1fr; gap: 8px; margin-bottom: 10px;">
        <div><strong>เล่มที่/เลขที่ตั๋ว:</strong> เล่ม ${escapeHtml(pay.BookNo)} เลขที่ ${escapeHtml(pay.DocNo)}</div>
        <div><strong>รายการทรัพย์สิน:</strong> ${escapeHtml(itemModel)}</div>
        <div><strong>วงเงินจำนำ:</strong> ${asstotal.toLocaleString('th-TH')} บาท</div>
        <div><strong>ดอกเบี้ย:</strong> ${monthlyInterestVal.toLocaleString('th-TH', {minimumFractionDigits: 2})} บาท</div>
        <div><strong>จำนวนเดือน:</strong> ${escapeHtml(months)} เดือน</div>
        <div><strong>วันที่จำนำ:</strong> ${escapeHtml(appDateStr)}</div>
        <div><strong>วันครบกำหนดตั๋ว:</strong> ${escapeHtml(expDateStr)}</div>
      </div>
      </div>
      <div style="border-top: 1px dashed var(--border-light); padding-top: 10px; color: var(--primary-red); font-size: 15px; font-weight: 700; display: flex; justify-content: space-between;">
        <span>ดอกเบี้ยจ่ายต่อใบ:</span>
        <span>${interest.toLocaleString('th-TH', {minimumFractionDigits: 2})} บาท</span>
      </div>
    </div>
  `;
  
  // Set fields and slip image src
  document.getElementById('reconcile-detail-fields').innerHTML = fieldsContent;
  
  const slipImg = document.getElementById('reconcile-detail-slip-img');
  if (pay.Slip) {
    slipImg.src = pay.Slip;
    slipImg.parentElement.style.display = 'flex';
  } else {
    slipImg.src = '';
    slipImg.parentElement.style.display = 'none';
  }
  
  // Configure action buttons (bottom row)
  const actionsContainer = document.getElementById('reconcile-detail-actions');
  actionsContainer.innerHTML = '';
  
  const userLevel = Number((state.currentUser && state.currentUser.Level) || (state.currentUser && state.currentUser.level) || 3);
  const pBillType = String(pay.BillType !== undefined && pay.BillType !== null ? pay.BillType : (pay.bill_type || ''));

  if (pBillType === '9') {
    // Approve Button
    const approveBtn = document.createElement('button');
    approveBtn.type = 'button';
    approveBtn.className = 'btn btn-primary';
    approveBtn.style.backgroundColor = 'var(--success-green)';
    approveBtn.style.backgroundImage = 'none';
    approveBtn.style.width = 'auto';
    approveBtn.innerHTML = '<i class="fa-solid fa-circle-check"></i> อนุมัติรายการชำระดอกเบี้ย';
    approveBtn.onclick = () => {
      approveSinglePayment(pay.SystemID, pay.BudYear, pay.BookNo, pay.DocNo);
      closeReconcileDetailModal();
    };
    actionsContainer.appendChild(approveBtn);
  } else if (pBillType === '2' && userLevel >= 2) {
    // Cancel Approval Button (สำหรับ Level 2 ผู้ช่วยผู้จัดการ และ Level 3 ผู้จัดการ)
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn';
    cancelBtn.style.backgroundColor = 'var(--primary-red)';
    cancelBtn.style.color = '#fff';
    cancelBtn.style.width = 'auto';
    cancelBtn.innerHTML = '<i class="fa-solid fa-ban"></i> ยกเลิกการอนุมัติ';
    cancelBtn.onclick = () => {
      cancelSinglePaymentApproval(pay.SystemID, pay.BudYear, pay.BookNo, pay.DocNo);
      closeReconcileDetailModal();
    };
    actionsContainer.appendChild(cancelBtn);
  }
  
  // Close Button
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn btn-secondary';
  closeBtn.style.width = 'auto';
  closeBtn.innerHTML = 'ปิดหน้าต่าง';
  closeBtn.onclick = () => closeReconcileDetailModal();
  actionsContainer.appendChild(closeBtn);
  
  // Open modal overlay
  document.getElementById('reconcile-detail-modal').classList.add('active');
}

function closeReconcileDetailModal() {
  document.getElementById('reconcile-detail-modal').classList.remove('active');
}

// Approve a single payment transaction
async function approveSinglePayment(systemId, budYear, bookNo, docNo) {
  const pay = db.payments.find(p => 
    Number(p.SystemID) === Number(systemId) && 
    Number(p.BudYear) === Number(budYear) && 
    Number(p.BookNo) === Number(bookNo) && 
    Number(p.DocNo) === Number(docNo)
  );
  if (!pay) return;
  
  // Change payment status to approved (bill_type = 2)
  pay.BillType = '2'; // ชำระแล้ว / อนุมัติแล้ว
  pay.bill_type = '2';
  
  const ticket = db.tickets.find(t => 
    Number(t.SystemID) === Number(systemId) && 
    Number(t.BudYear) === Number(budYear) && 
    Number(t.BookNo) === Number(bookNo) && 
    Number(t.DocNo) === Number(docNo)
  );
  if (ticket) {
    ticket.BillStat = 'I'; // ส่งดอกสำเร็จแล้ว
    ticket.BillType = '2'; // ชำระแล้ว
    ticket.bill_stat = 'I';
    ticket.bill_type = '2';
  }
  
  saveDBTable('payments');
  saveDBTable('tickets');
  
  // อัปเดตข้อมูลขึ้น Cloudflare ทันที
  try {
    const updatedTickets = ticket ? [ticket] : [];
    const payload = {
      payments: [pay],
      tickets: updatedTickets,
      sync_time: new Date().toISOString()
    };
    await Promise.all([
      authFetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }),
      authFetch('/api/payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
    ]);
  } catch (err) {
    console.warn('[approveSinglePayment] Cloudflare sync error:', err);
  }
  
  alert('อนุมัติการชำระดอกเบี้ยเรียบร้อยแล้ว! (อัปเดต bill_type = 2 บน Cloudflare แล้ว)');
  renderAdminReconcile();
}

// Batch approve checked items
async function batchApprovePayments() {
  const checkboxes = document.getElementsByName('reconcile-checkbox');
  const selectedBills = [];
  checkboxes.forEach(cb => {
    if (cb.checked) selectedBills.push(cb.value);
  });
  
  if (selectedBills.length === 0) {
    alert('กรุณาเลือกรายการที่ต้องการอนุมัติอย่างน้อย 1 รายการ');
    return;
  }

  // กรองเฉพาะรายการที่รออนุมัติ (bill_type = '9')
  const pendingBills = selectedBills.filter(key => {
    const parts = key.split('_');
    if (parts.length < 4) return false;
    const p = db.payments.find(x => 
      Number(x.SystemID) === Number(parts[0]) && 
      Number(x.BudYear) === Number(parts[1]) && 
      Number(x.BookNo) === Number(parts[2]) && 
      Number(x.DocNo) === Number(parts[3])
    );
    return p && (String(p.BillType || p.bill_type || '') === '9');
  });

  if (pendingBills.length === 0) {
    alert('ไม่พบรายการที่รอการอนุมัติในรายการที่เลือก (รายการอาจได้รับอนุมัติหรือยกเลิกไปแล้ว)');
    return;
  }
  
  if (confirm(`คุณต้องการอนุมัติรายการชำระดอกเบี้ยที่เลือกทั้งหมด ${pendingBills.length} รายการ หรือไม่?`)) {
    const approvedPays = [];
    const updatedTickets = [];

    pendingBills.forEach(key => {
      const parts = key.split('_');
      if (parts.length < 4) return;
      const sysId = Number(parts[0]);
      const budYear = Number(parts[1]);
      const bookNo = Number(parts[2]);
      const docNo = Number(parts[3]);
      
      const pay = db.payments.find(p => 
        Number(p.SystemID) === sysId && 
        Number(p.BudYear) === budYear && 
        Number(p.BookNo) === bookNo && 
        Number(p.DocNo) === docNo
      );
      if (pay) {
        pay.BillType = '2'; // Approved (bill_type = 2)
        pay.bill_type = '2';
        approvedPays.push(pay);

        const ticket = db.tickets.find(t => 
          Number(t.SystemID) === sysId && 
          Number(t.BudYear) === budYear && 
          Number(t.BookNo) === bookNo && 
          Number(t.DocNo) === docNo
        );
        if (ticket) {
          ticket.BillStat = 'I';
          ticket.BillType = '2';
          ticket.bill_stat = 'I';
          ticket.bill_type = '2';
          updatedTickets.push(ticket);
        }
      }
    });
    
    saveDBTable('payments');
    saveDBTable('tickets');
    
    // อัปเดตข้อมูลขึ้น Cloudflare ทันที
    try {
      const payload = {
        payments: approvedPays,
        tickets: updatedTickets,
        sync_time: new Date().toISOString()
      };
      await Promise.all([
        authFetch('/api/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }),
        authFetch('/api/payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        })
      ]);
    } catch (err) {
      console.warn('[batchApprovePayments] Cloudflare sync error:', err);
    }
    
    alert(`อนุมัติสำเร็จเรียบร้อย ${pendingBills.length} รายการ! (อัปเดต bill_type = 2 บน Cloudflare แล้ว)`);
    
    // Reset top check-all box
    const selectAllEl = document.getElementById('reconcile-select-all');
    if (selectAllEl) selectAllEl.checked = false;
    renderAdminReconcile();
  }
}

// Cancel a single payment approval (Rollback ticket to N and payment to bill_type=0)
async function cancelSinglePaymentApproval(systemId, budYear, bookNo, docNo) {
  const userLevel = Number((state.currentUser && state.currentUser.Level) || (state.currentUser && state.currentUser.level) || 3);
  if (userLevel === 1) {
    alert('⚠️ คุณไม่มีสิทธิ์ใช้งานฟังก์ชันนี้ (เฉพาะพนักงานระดับผู้ช่วยผู้จัดการ และผู้จัดการ เท่านั้น)');
    return;
  }
  if (!confirm('คุณต้องการยกเลิกการอนุมัติรายการนี้หรือไม่?\n(ระบบจะดึงข้อมูลตั๋วกลับเป็นสถานะปกติ N และเปลี่ยนสถานะชำระเป็น "ยกเลิก")')) {
    return;
  }

  const pay = db.payments.find(p => 
    Number(p.SystemID) === Number(systemId) && 
    Number(p.BudYear) === Number(budYear) && 
    Number(p.BookNo) === Number(bookNo) && 
    Number(p.DocNo) === Number(docNo)
  );
  if (!pay) return;

  pay.BillType = '0'; // 0 = ยกเลิกรหัสชำระนี้
  pay.bill_type = '0';

  const ticket = db.tickets.find(t => 
    Number(t.SystemID) === Number(systemId) && 
    Number(t.BudYear) === Number(budYear) && 
    Number(t.BookNo) === Number(bookNo) && 
    Number(t.DocNo) === Number(docNo)
  );
  if (ticket) {
    ticket.BillStat = 'N';
    ticket.BillType = '';
    ticket.BillDate = '';
    ticket.BillNo = '';
    ticket.bill_stat = 'N';
    ticket.bill_type = '';
    ticket.bill_date = '';
    ticket.bill_no = '';
  }

  saveDBTable('payments');
  saveDBTable('tickets');

  try {
    const payload = {
      payments: [pay],
      tickets: ticket ? [ticket] : [],
      sync_time: new Date().toISOString()
    };
    await Promise.all([
      authFetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }),
      authFetch('/api/payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
    ]);
  } catch (err) {
    console.warn('[cancelSinglePaymentApproval] Cloudflare sync error:', err);
  }

  alert('ยกเลิกการอนุมัติรายการชำระดอกเบี้ยเรียบร้อยแล้ว!');
  renderAdminReconcile();
}

// Batch cancel approval for checked items
async function batchCancelApprovalPayments() {
  const userLevel = Number((state.currentUser && state.currentUser.Level) || (state.currentUser && state.currentUser.level) || 3);
  if (userLevel === 1) {
    alert('⚠️ คุณไม่มีสิทธิ์ใช้งานฟังก์ชันนี้ (เฉพาะพนักงานระดับผู้ช่วยผู้จัดการ และผู้จัดการ เท่านั้น)');
    return;
  }

  const checkboxes = document.getElementsByName('reconcile-checkbox');
  const selectedKeys = [];
  checkboxes.forEach(cb => {
    if (cb.checked) selectedKeys.push(cb.value);
  });

  if (selectedKeys.length === 0) {
    alert('กรุณาเลือกรายการที่ต้องการยกเลิกการอนุมัติอย่างน้อย 1 รายการ');
    return;
  }

  const validKeys = selectedKeys.filter(key => {
    const parts = key.split('_');
    if (parts.length < 4) return false;
    const p = db.payments.find(x => 
      Number(x.SystemID) === Number(parts[0]) && 
      Number(x.BudYear) === Number(parts[1]) && 
      Number(x.BookNo) === Number(parts[2]) && 
      Number(x.DocNo) === Number(parts[3])
    );
    return p && String(p.BillType || p.bill_type || '') !== '0';
  });

  if (validKeys.length === 0) {
    alert('รายการที่เลือกได้รับการยกเลิกไปแล้ว');
    return;
  }

  if (!confirm(`คุณต้องการยกเลิกการอนุมัติรายการที่เลือกทั้งหมด ${validKeys.length} รายการ หรือไม่?\n(ระบบจะดึงข้อมูลตั๋วกลับเป็นสถานะปกติ N และเปลี่ยนสถานะชำระเป็น "ยกเลิก")`)) {
    return;
  }

  const cancelledPays = [];
  const updatedTickets = [];

  validKeys.forEach(key => {
    const parts = key.split('_');
    const sysId = Number(parts[0]);
    const budYear = Number(parts[1]);
    const bookNo = Number(parts[2]);
    const docNo = Number(parts[3]);

    const pay = db.payments.find(p => 
      Number(p.SystemID) === sysId && 
      Number(p.BudYear) === budYear && 
      Number(p.BookNo) === bookNo && 
      Number(p.DocNo) === docNo
    );
    if (pay) {
      pay.BillType = '0'; // 0 = ยกเลิกรหัสชำระนี้
      pay.bill_type = '0';
      cancelledPays.push(pay);

      const ticket = db.tickets.find(t => 
        Number(t.SystemID) === sysId && 
        Number(t.BudYear) === budYear && 
        Number(t.BookNo) === bookNo && 
        Number(t.DocNo) === docNo
      );
      if (ticket) {
        ticket.BillStat = 'N';
        ticket.BillType = '';
        ticket.BillDate = '';
        ticket.BillNo = '';
        ticket.bill_stat = 'N';
        ticket.bill_type = '';
        ticket.bill_date = '';
        ticket.bill_no = '';
        updatedTickets.push(ticket);
      }
    }
  });

  saveDBTable('payments');
  saveDBTable('tickets');

  try {
    const payload = {
      payments: cancelledPays,
      tickets: updatedTickets,
      sync_time: new Date().toISOString()
    };
    await Promise.all([
      authFetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }),
      authFetch('/api/payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
    ]);
  } catch (err) {
    console.warn('[batchCancelApprovalPayments] Cloudflare sync error:', err);
  }

  alert(`ยกเลิกการอนุมัติสำเร็จเรียบร้อย ${validKeys.length} รายการ!\n(อัปเดต tickets เป็น bill_stat='N' และ payments bill_type=0 เรียบร้อยแล้ว)`);

  const selectAllEl = document.getElementById('reconcile-select-all');
  if (selectAllEl) selectAllEl.checked = false;
  renderAdminReconcile();
}

function renderAdminReport() {
  const tbody = document.getElementById('report-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';
  
  const startVal = document.getElementById('report-filter-start-date-hidden') ? document.getElementById('report-filter-start-date-hidden').value : '';
  const endVal = document.getElementById('report-filter-end-date-hidden') ? document.getElementById('report-filter-end-date-hidden').value : '';
  const sysConfigVal = db.config.system_id || 3;
  const systemIdEl = document.getElementById('report-filter-system-id');
  const systemIdContainer = document.getElementById('report-filter-system-id-container');
  const filterBar = document.querySelector('#scr-report .filter-bar');
  
  // Always hide SystemID filter box
  if (systemIdContainer) {
    systemIdContainer.style.setProperty('display', 'none', 'important');
  }
  if (filterBar) {
    filterBar.style.gridTemplateColumns = '1.5fr 1.5fr auto';
  }
  
  if (Number(sysConfigVal) === 1) {
    if (systemIdEl && !systemIdEl.dataset.initialized) {
      systemIdEl.value = '1';
    }
  } else if (Number(sysConfigVal) === 2) {
    if (systemIdEl && !systemIdEl.dataset.initialized) {
      systemIdEl.value = '2';
    }
  } else {
    // Both systems (system_id = 3)
    if (systemIdEl && !systemIdEl.dataset.initialized) {
      systemIdEl.value = 'all';
      systemIdEl.dataset.initialized = 'true';
    }
  }
  const systemIdVal = systemIdEl ? systemIdEl.value : 'all';
  
  // Toggle print system indicator
  const indicatorEl = document.getElementById('report-print-system-indicator');
  if (indicatorEl) {
    if (systemIdVal === '2') {
      indicatorEl.style.display = 'block';
      indicatorEl.classList.remove('hidden-indicator');
    } else {
      indicatorEl.style.display = 'none';
      indicatorEl.classList.add('hidden-indicator');
    }
  }
  
  // Show payments: approved (2), pending (9), and cancelled (0)
  let approved = db.payments.filter(p => p.BillType === '2' || p.BillType === '9' || p.BillType === '0' || p.bill_type === '2' || p.bill_type === '9' || p.bill_type === '0');
  if (systemIdVal !== 'all') {
    approved = approved.filter(p => Number(p.SystemID) === Number(systemIdVal));
  }
  
  // Date filtering
  if (startVal) {
    approved = approved.filter(p => {
      const pDateStr = p.BillDate.split(' ')[0].replace(/\//g, '-');
      return pDateStr >= startVal;
    });
  }
  if (endVal) {
    approved = approved.filter(p => {
      const pDateStr = p.BillDate.split(' ')[0].replace(/\//g, '-');
      return pDateStr <= endVal;
    });
  }
  
  // Update Print-Only Header subtitle and footer timestamp
  const startFormatted = startVal ? formatThaiDate(startVal) : '';
  const endFormatted = endVal ? formatThaiDate(endVal) : '';
  let rangeText = 'รายการธุรกรรมทั้งหมด';
  if (startFormatted && endFormatted) {
    rangeText = `ประจำวันที่ ${startFormatted} ถึง วันที่ ${endFormatted}`;
  } else if (startFormatted) {
    rangeText = `ตั้งแต่วันที่ ${startFormatted}`;
  } else if (endFormatted) {
    rangeText = `จนถึงวันที่ ${endFormatted}`;
  }
  
  const subEl = document.getElementById('print-date-range-sub');
  if (subEl) subEl.innerText = rangeText;
  
  const shopSubEl = document.getElementById('print-shop-name-sub');
  if (shopSubEl) shopSubEl.innerText = db.config.shop_name || 'โรงรับจำนำ อีซี่ Pawnshop 2006';
  
  const now = new Date();
  const printTS = formatThaiDate(now) + ' ' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  const tsEl = document.getElementById('print-timestamp-val-header');
  if (tsEl) tsEl.innerText = printTS;
  
  // Calculate and render Grand Total (ข้ามรายการที่ยกเลิก ไม่นำมารวม)
  const activeApproved = approved.filter(p => String(p.BillType || p.bill_type || '') !== '0');
  let grandCount = activeApproved.length;
  let grandInterest = 0;
  activeApproved.forEach(p => {
    const tick = db.tickets.find(t => 
      Number(t.SystemID) === Number(p.SystemID) && 
      Number(t.BudYear) === Number(p.BudYear) && 
      Number(t.BookNo) === Number(p.BookNo) && 
      Number(t.DocNo) === Number(p.DocNo)
    );
    if (tick) {
      grandInterest += calculateActiveInterest(tick).interestAmount;
    }
  });

  const summaryCountEl = document.getElementById('report-summary-count');
  if (summaryCountEl) summaryCountEl.innerText = grandCount;
  const summaryTotalEl = document.getElementById('report-summary-total');
  if (summaryTotalEl) summaryTotalEl.innerText = grandInterest.toLocaleString('th-TH', {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' บาท';

  if (approved.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-light); padding: 30px;">ไม่มีรายการธุรกรรมในรายงานคัดกรองขณะนี้</td></tr>`;
    return;
  }

  // Sort approved payments chronologically (ascending) for date-grouping breakouts
  approved.sort((a, b) => new Date(a.BillDate) - new Date(b.BillDate));

  let lastDate = '';
  let lastMonth = '';
  
  let dailyInterest = 0;
  let dailyCount = 0;
  
  let monthlyInterest = 0;
  let monthlyCount = 0;
  
  function printDailySubtotal() {
    if (dailyCount === 0) return;
    const formattedDate = formatThaiDate(lastDate);
    const tr = document.createElement('tr');
    tr.style.backgroundColor = 'rgba(212, 175, 55, 0.08)'; // Light gold background
    tr.style.fontWeight = 'bold';
    tr.innerHTML = `
      <td colspan="6" style="text-align: right; color: var(--accent-gold); font-size: 13px; padding: 10px;">
        <i class="fa-solid fa-calendar-day"></i> ยอดรวมประจำวันที่ ${formattedDate} (${dailyCount} รายการ):
      </td>
      <td style="text-align: right; color: var(--primary-red); font-size: 14px; padding: 10px; border-top: 1px solid var(--border-light); border-bottom: 1px solid var(--border-light); font-weight: 700;" class="number">
        ${dailyInterest.toLocaleString('th-TH', {minimumFractionDigits: 2, maximumFractionDigits: 2})}
      </td>
      <td></td>
    `;
    tbody.appendChild(tr);
    
    dailyInterest = 0;
    dailyCount = 0;
  }
  
  function printMonthlySubtotal() {
    if (monthlyCount === 0) return;
    const parts = lastMonth.split('/');
    const monthIndex = parseInt(parts[1] || lastMonth.split('-')[1], 10);
    const thaiMonths = ['', 'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
    const thaiMonthName = thaiMonths[monthIndex] || lastMonth;
    const thaiYearStr = parseInt(parts[0], 10) + 543;
    
    const tr = document.createElement('tr');
    tr.style.backgroundColor = 'rgba(179, 0, 6, 0.05)'; // Light red background
    tr.style.fontWeight = '800';
    tr.style.borderTop = '2px solid var(--primary-red)';
    tr.style.borderBottom = '2px solid var(--primary-red)';
    tr.innerHTML = `
      <td colspan="6" style="text-align: right; color: var(--primary-red); font-size: 13px; padding: 12px;">
        <i class="fa-solid fa-calendar-days"></i> ยอดรวมประจำเดือน ${thaiMonthName} พ.ศ. ${thaiYearStr} (${monthlyCount} รายการ):
      </td>
      <td style="text-align: right; color: var(--primary-red); font-size: 15px; padding: 12px; font-weight: 800;" class="number">
        ${monthlyInterest.toLocaleString('th-TH', {minimumFractionDigits: 2, maximumFractionDigits: 2})}
      </td>
      <td></td>
    `;
    tbody.appendChild(tr);
    
    monthlyInterest = 0;
    monthlyCount = 0;
  }

  approved.forEach(p => {
    const pDate = p.BillDate.split(' ')[0].replace(/-/g, '/'); // Normalize to YYYY/MM/DD
    const pMonth = pDate.substring(0, 7); // YYYY/MM
    
    if (lastMonth && pMonth !== lastMonth) {
      printDailySubtotal();
      printMonthlySubtotal();
    } else if (lastDate && pDate !== lastDate) {
      printDailySubtotal();
    }
    
    lastDate = pDate;
    lastMonth = pMonth;
    
    const cust = db.customers.find(c => c.Id === p.Id);
    const tick = db.tickets.find(t => 
      Number(t.SystemID) === Number(p.SystemID) && 
      Number(t.BudYear) === Number(p.BudYear) && 
      Number(t.BookNo) === Number(p.BookNo) && 
      Number(t.DocNo) === Number(p.DocNo)
    );
    
    const custName = cust ? cust.Name : '-';
    const appDateFormatted = formatThaiDate(p.BillDate.split(' ')[0]) + ' ' + p.BillDate.split(' ')[1].substring(0, 5);
    const model = tick ? tick.Model : '-';
    const asstotal = tick ? tick.Asstotal : 0;
    
    // คำนวณดอกเบี้ยให้ตรงกับโหมดผู้ใช้ทั่วไป (calculateActiveInterest)
    const tickCalc = tick ? calculateActiveInterest(tick) : { months: 0, interestAmount: 0 };
    const interest = tickCalc.interestAmount;
    
    const pBillType = String(p.BillType !== undefined && p.BillType !== null ? p.BillType : (p.bill_type || ''));
    const isCancelled = pBillType === '0';
    const isApproved = pBillType === '2';

    if (!isCancelled) {
      dailyInterest += interest;
      dailyCount++;
      monthlyInterest += interest;
      monthlyCount++;
    }
    
    let statusBadgeHtml = '';
    if (isCancelled) {
      statusBadgeHtml = '<span class="ticket-badge" style="background-color: var(--primary-red); color: #fff; padding: 4px 8px; border-radius: 4px; display: inline-block;">ยกเลิก</span>';
    } else if (isApproved) {
      statusBadgeHtml = '<span class="ticket-badge badge-paid" style="background-color: var(--success-green); padding: 4px 8px; border-radius: 4px; display: inline-block;">อนุมัติแล้ว</span>';
    } else {
      statusBadgeHtml = '<span class="ticket-badge badge-pending" style="background-color: var(--accent-gold); color: #fff; padding: 4px 8px; border-radius: 4px; display: inline-block;">รอการตรวจสอบ</span>';
    }
    
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="number">${escapeHtml(p.BillNo)}</td>
      <td>${escapeHtml(custName)}</td>
      <td class="number">${escapeHtml(appDateFormatted)}</td>
      <td class="number">เล่ม ${escapeHtml(p.BookNo)} เลขที่ ${escapeHtml(p.DocNo)}</td>
      <td>${escapeHtml(model)}</td>
      <td class="number" style="text-align: right;">${asstotal.toLocaleString('th-TH')}</td>
      <td class="number" style="text-align: right; font-weight: 700; color: var(--primary-red);">${interest.toLocaleString('th-TH', {minimumFractionDigits:2})}</td>
      <td style="text-align: left;">
        ${statusBadgeHtml}
      </td>
    `;
    tbody.appendChild(tr);
  });
  
  if (approved.length > 0) {
    printDailySubtotal();
    printMonthlySubtotal();
  }
  updateSystemVersionDisplay();
}

function clearReportFilter() {
  const startInput = document.getElementById('report-filter-start-date');
  const startInputHidden = document.getElementById('report-filter-start-date-hidden');
  const endInput = document.getElementById('report-filter-end-date');
  const endInputHidden = document.getElementById('report-filter-end-date-hidden');
  const systemIdEl = document.getElementById('report-filter-system-id');
  
  const today = new Date();
  const pad = (num) => String(num).padStart(2, '0');
  const todayVal = `${today.getFullYear()}-${pad(today.getMonth()+1)}-${pad(today.getDate())}`; // YYYY-MM-DD
  const todayDisplay = `${pad(today.getDate())}/${pad(today.getMonth()+1)}/${today.getFullYear()}`; // DD/MM/YYYY
  
  if (startInputHidden) startInputHidden.value = todayVal;
  if (startInput) startInput.value = todayDisplay;
  
  if (endInputHidden) endInputHidden.value = todayVal;
  if (endInput) endInput.value = todayDisplay;
  
  if (systemIdEl) {
    const sysConfigVal = db.config.system_id || 3;
    systemIdEl.value = Number(sysConfigVal) === 3 ? 'all' : String(sysConfigVal);
  }
  
  renderAdminReport();
}

async function renderAdminUsers() {
  // โหลดข้อมูล users จาก D1 ก่อนแสดงเสมอ (single source of truth)
  await loadUsersFromCloud();

  const tbody = document.getElementById('users-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';
  
  const levelNames = {
    1: '1 - พนักงานทั่วไป',
    2: '2 - พนักงานผู้ช่วยผู้จัดการ',
    3: '3 - ผู้จัดการ'
  };

  db.users.forEach(u => {
    const tr = document.createElement('tr');
    const safeUserId = escapeHtml(u.UserID);
    const uLevel = Number(u.Level !== undefined && u.Level !== null ? u.Level : (u.level || 1));
    const levelDisplay = levelNames[uLevel] || String(uLevel);
    
    // Disable delete on current user to prevent self-deletion
    const isSelf = u.UserID === state.currentUser.UserID;
    const deleteBtnHtml = isSelf ? 
      `<button type="button" class="btn btn-secondary" style="width: auto; padding: 6px 10px; font-size: 12px; border-radius: 6px; opacity: 0.5; cursor: not-allowed;" disabled title="ไม่สามารถลบตัวเองได้"><i class="fa-solid fa-trash-can"></i></button>` : 
      `<button type="button" class="btn btn-outline" style="width: auto; padding: 6px 10px; font-size: 12px; border-radius: 6px; color: var(--primary-red); border-color: var(--primary-red); margin-left: 6px;" onclick="deleteUser('${safeUserId}')"><i class="fa-solid fa-trash-can"></i></button>`;
      
    tr.innerHTML = `
      <td style="font-weight: 600;" class="number">${safeUserId}</td>
      <td>${escapeHtml(u.Name)}</td>
      <td>${escapeHtml(u.Position)}</td>
      <td><span style="font-size: 13px; font-weight: 600; color: var(--primary-red);">${escapeHtml(levelDisplay)}</span></td>
      <td><span class="ticket-badge badge-paid" style="background-color: var(--primary-red-light); color: var(--primary-red);">Active</span></td>
      <td style="text-align: center; display: flex; gap: 4px; justify-content: center;">
        <button type="button" class="btn btn-secondary" style="width: auto; padding: 6px 10px; font-size: 12px; border-radius: 6px;" onclick="openEditUserModal('${safeUserId}')">
          <i class="fa-solid fa-pen-to-square"></i>
        </button>
        ${deleteBtnHtml}
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function populatePositionsDropdown(selectedValue) {
  const select = document.getElementById('user-crud-pos');
  if (!select) return;
  select.innerHTML = '';
  db.positions.forEach(pos => {
    const opt = document.createElement('option');
    opt.value = pos;
    opt.innerText = pos;
    if (pos === selectedValue) {
      opt.selected = true;
    }
    select.appendChild(opt);
  });
}

function openAddUserModal() {
  document.getElementById('user-crud-title').innerText = 'เพิ่มผู้ใช้งานระบบใหม่';
  document.getElementById('user-crud-mode').value = 'add';
  document.getElementById('user-crud-id').value = '';
  document.getElementById('user-crud-id').disabled = false;
  document.getElementById('user-crud-name').value = '';
  const passInput = document.getElementById('user-crud-pass');
  passInput.value = '';
  passInput.required = true;
  passInput.placeholder = 'กรอกรหัสผ่านสำหรับเข้าใช้งาน';
  
  populatePositionsDropdown(db.positions[0] || 'ผู้จัดการ');
  
  const levelSelect = document.getElementById('user-crud-level');
  if (levelSelect) levelSelect.value = '1';
  
  document.getElementById('user-crud-modal').classList.add('active');
}

function openEditUserModal(userId) {
  const user = db.users.find(u => u.UserID === userId);
  if (!user) return;
  
  document.getElementById('user-crud-title').innerText = 'แก้ไขข้อมูลผู้ใช้งานระบบ';
  document.getElementById('user-crud-mode').value = 'edit';
  document.getElementById('user-crud-old-id').value = user.UserID;
  
  document.getElementById('user-crud-id').value = user.UserID;
  document.getElementById('user-crud-id').disabled = true; // ID cannot be edited
  document.getElementById('user-crud-name').value = user.Name;
  const passInput = document.getElementById('user-crud-pass');
  passInput.value = '';
  passInput.required = false;
  passInput.placeholder = 'เว้นว่างไว้หากไม่ต้องการเปลี่ยนรหัสผ่าน';
  
  populatePositionsDropdown(user.Position);
  
  const levelSelect = document.getElementById('user-crud-level');
  if (levelSelect) levelSelect.value = String(user.Level !== undefined && user.Level !== null ? user.Level : (user.level || 1));
  
  document.getElementById('user-crud-modal').classList.add('active');
}

function closeUserCrudModal() {
  document.getElementById('user-crud-modal').classList.remove('active');
}

function saveUserCrud() {
  const mode = document.getElementById('user-crud-mode').value;
  const userId = document.getElementById('user-crud-id').value.trim();
  const name = document.getElementById('user-crud-name').value.trim();
  const pass = document.getElementById('user-crud-pass').value.trim();
  const pos = document.getElementById('user-crud-pos').value;
  const levelVal = parseInt(document.getElementById('user-crud-level').value, 10) || 1;
  
  if (mode === 'add') {
    if (!pass) {
      alert('กรุณากำหนดรหัสผ่านสำหรับผู้ใช้งานใหม่');
      return;
    }
    const exist = db.users.some(u => u.UserID.toLowerCase() === userId.toLowerCase());
    if (exist) {
      alert('ขออภัย: รหัสพนักงาน (UserID) นี้มีอยู่ในระบบแล้ว!');
      return;
    }
    
    db.users.push({ UserID: userId, Name: name, Position: pos, Level: levelVal, level: levelVal });
  } else {
    const oldId = document.getElementById('user-crud-old-id').value;
    const user = db.users.find(u => u.UserID === oldId);
    if (user) {
      user.Name = name;
      user.Position = pos;
      user.Level = levelVal;
      user.level = levelVal;
    }
  }

  // Sync ขึ้น Cloudflare D1 (/api/users) ซึ่งจะทำการ Hash รหัสผ่านด้วย PBKDF2
  const userToSave = { UserID: userId, Password: pass, Name: name, Position: pos, Level: levelVal, level: levelVal };
  authFetch('/api/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'upsert', user: userToSave })
  }).then(r => r.json()).then(d => {
    if (d.success) {
      console.log('[Users] Synced to Cloudflare D1:', userId);
      renderAdminUsers();
    } else {
      console.warn('[Users] Cloud sync warning:', d.error);
      alert('เกิดข้อผิดพลาดในการบันทึกผู้ใช้: ' + (d.error || 'Unknown error'));
    }
  }).catch(e => console.warn('[Users] Cloud sync error:', e.message));

  closeUserCrudModal();
  alert('บันทึกข้อมูลผู้ใช้งานระบบเสร็จสิ้น!');
}

function deleteUser(userId) {
  if (confirm(`คุณต้องการลบผู้ใช้งาน: ${userId} ออกจากระบบใช่หรือไม่?`)) {
    const idx = db.users.findIndex(u => u.UserID === userId);
    if (idx !== -1) {
      db.users.splice(idx, 1);

      // Sync การลบขึ้น Cloudflare D1
      authFetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', user_id: userId })
      }).then(r => r.json()).then(d => {
        if (d.success) console.log('[Users] Deleted from Cloudflare D1:', userId);
        else console.warn('[Users] Cloud delete warning:', d.error);
        renderAdminUsers();
      }).catch(e => console.warn('[Users] Cloud delete error:', e.message));

      alert('ลบผู้ใช้งานเรียบร้อยแล้ว!');
    }
  }
}


// ==================== 4.5 SYSTEM SETTINGS LOGIC (BANK INFO, LINE OA & POSITIONS CRUD) ====================
function copyLineWebhookUrl() {
  const input = document.getElementById('cfg-line-webhook-url');
  if (!input) return;
  const url = input.value;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(() => {
      alert(`คัดลอก Webhook URL:\n${url}\nเรียบร้อยแล้ว`);
    }).catch(() => {});
  }
}

async function renderAdminSettings() {
  // ดึงค่า config ล่าสุดพร้อม LINE Token/Secret จาก Cloudflare (เฉพาะ Admin)
  try {
    const res = await authFetch('/api/config?t=' + Date.now());
    if (res.ok) {
      const data = await res.json();
      if (data && data.config) {
        db.config = { ...db.config, ...data.config };
      }
    }
  } catch (e) {}

  // 1. Load Bank, Shop, and LINE OA settings into inputs
  document.getElementById('cfg-edit-shop-name').value = db.config.shop_name || '';
  document.getElementById('cfg-edit-bank-logo').value = db.config.bank_logo || '';
  document.getElementById('cfg-edit-bank-name').value = db.config.bank_name || '';
  document.getElementById('cfg-edit-bank-acc').value = db.config.bank_acc || '';
  document.getElementById('cfg-edit-bank-acc-name').value = db.config.bank_acc_name || '';
  document.getElementById('cfg-edit-system-id').value = db.config.system_id || 1;
  
  const colorVal = db.config.bank_color || '#178e3d';
  document.getElementById('cfg-edit-bank-color').value = colorVal;
  document.getElementById('cfg-edit-bank-color-picker').value = colorVal;

  const lineOaEl = document.getElementById('cfg-edit-line-oa-id');
  if (lineOaEl) lineOaEl.value = db.config.line_oa_id || '';
  const lineTokenEl = document.getElementById('cfg-edit-line-token');
  if (lineTokenEl) lineTokenEl.value = db.config.line_channel_token || '';
  const lineSecretEl = document.getElementById('cfg-edit-line-secret');
  if (lineSecretEl) lineSecretEl.value = db.config.line_channel_secret || '';
  const webhookEl = document.getElementById('cfg-line-webhook-url');
  if (webhookEl) {
    webhookEl.value = db.config.line_webhook_url || ((window.location && window.location.origin ? window.location.origin : 'https://ezy-pawnshop2006.rainbow-ocean.site') + '/api/line-webhook');
  }
  const forwardWebhookEl = document.getElementById('cfg-line-forward-webhook-url');
  if (forwardWebhookEl) {
    forwardWebhookEl.value = db.config.line_forward_webhook_url || 'https://expsoon.rainbow-ocean.site/line/webhook';
  }
  
  // 2. Render positions table
  renderAdminPositions();
}

function applyBankSettingsToUI() {
  // Always read latest config from localStorage or memory
  let cfg = db.config;
  try {
    const raw = localStorage.getItem('pawn_config');
    if (raw) {
      cfg = JSON.parse(raw);
      db.config = cfg;
    }
  } catch(e) {}
  if (!cfg) cfg = {};
  
  // 1. Bank Name
  const nameEl = document.getElementById('cfg-bank-name');
  if (nameEl) nameEl.innerText = cfg.bank_name || 'ธนาคารกสิกรไทย';
  
  // 2. Bank Acc
  const accEl = document.getElementById('cfg-bank-acc');
  if (accEl) accEl.innerText = cfg.bank_acc || '026-8-91256-0';
  
  // 3. Bank Acc Name
  const accNameEl = document.getElementById('cfg-bank-acc-name');
  if (accNameEl) accNameEl.innerText = cfg.bank_acc_name || 'บจ. อีซี่ โรงรับจำนำ 2006';

  // 4. Smart Bank Color Detection
  let customColor = cfg.bank_color || '';
  const bankNameStr = String(cfg.bank_name || '').toLowerCase();
  const bankLogoStr = String(cfg.bank_logo || '').toUpperCase();
  
  if (!customColor || customColor === '#178e3d') {
    if (bankLogoStr.includes('KTB') || bankNameStr.includes('กรุงไทย')) customColor = '#00a5e5';
    else if (bankLogoStr.includes('SCB') || bankNameStr.includes('ไทยพาณิชย์')) customColor = '#4e2a84';
    else if (bankLogoStr.includes('BBL') || bankNameStr.includes('กรุงเทพ')) customColor = '#1e4598';
    else if (bankLogoStr.includes('BAY') || bankNameStr.includes('กรุงศรี')) customColor = '#fec43b';
    else if (bankLogoStr.includes('TTB') || bankNameStr.includes('ทหารไทย')) customColor = '#002d63';
    else if (bankLogoStr.includes('GSB') || bankNameStr.includes('ออมสิน')) customColor = '#eb1985';
    else if (bankLogoStr.includes('KB') || bankNameStr.includes('กสิกร')) customColor = '#178e3d';
    else customColor = cfg.bank_color || '#178e3d';
  }

  // 5. Bank Logo (Image or Text)
  const logoEl = document.getElementById('cfg-bank-logo');
  const logoVal = String(cfg.bank_logo || 'KB').trim();
  const isImagePath = /\.(jpg|jpeg|png|gif|ico|webp)$/i.test(logoVal) || logoVal.includes('\\') || logoVal.includes('/') || logoVal.startsWith('data:image/') || /^https?:\/\//i.test(logoVal);
  
  if (logoEl) {
    logoEl.innerHTML = '';
    if (isImagePath) {
      let srcVal = logoVal;
      if (srcVal.includes('\\') || srcVal.includes('/')) {
        if (!/^https?:\/\//i.test(srcVal) && !srcVal.startsWith('data:image/')) {
          const parts = srcVal.split(/[\\/]/);
          srcVal = parts[parts.length - 1];
        }
      }
      const img = document.createElement('img');
      img.src = srcVal;
      img.alt = 'Bank Logo';
      img.style.cssText = 'width: 100%; height: 100%; object-fit: contain; border-radius: 50%; display: block;';
      img.onerror = function() {
        this.onerror = null;
        if (this.parentNode) {
          this.parentNode.innerText = logoVal.substring(0, 4);
          this.parentNode.style.backgroundColor = customColor;
          this.parentNode.style.color = '#ffffff';
        }
      };
      logoEl.appendChild(img);
      logoEl.style.setProperty('padding', '0', 'important');
      logoEl.style.setProperty('background', 'transparent', 'important');
      logoEl.style.setProperty('border', '1px solid ' + customColor, 'important');
    } else {
      logoEl.innerText = logoVal || 'KB';
      logoEl.style.setProperty('padding', '', '');
      logoEl.style.setProperty('background-color', customColor, 'important');
      logoEl.style.setProperty('color', '#ffffff', 'important');
      logoEl.style.setProperty('font-weight', '800', 'important');
      logoEl.style.setProperty('border', 'none', 'important');
    }
  }

  // 6. Bank Card Styling (border, background tint)
  const bankCard = document.querySelector('.bank-info-card');
  if (bankCard) {
    bankCard.className = 'bank-info-card'; // reset classes
    bankCard.style.setProperty('background-color', customColor + '18', 'important'); // 18% opacity tint
    bankCard.style.setProperty('border-left', '6px solid ' + customColor, 'important');
    bankCard.style.setProperty('border-color', customColor, 'important');
  }

  // 7. Admin Sidebar Shop Name
  const sidebarShopEl = document.getElementById('admin-sidebar-shop-name');
  if (sidebarShopEl && cfg.shop_name) sidebarShopEl.innerText = cfg.shop_name;
}

async function saveBankSettings() {
  const shopName = document.getElementById('cfg-edit-shop-name').value.trim();
  const logo = document.getElementById('cfg-edit-bank-logo').value.trim();
  const name = document.getElementById('cfg-edit-bank-name').value.trim();
  const acc = document.getElementById('cfg-edit-bank-acc').value.trim();
  const accName = document.getElementById('cfg-edit-bank-acc-name').value.trim();
  const color = document.getElementById('cfg-edit-bank-color').value.trim();
  const systemId = parseInt(document.getElementById('cfg-edit-system-id').value, 10) || 1;
  const lineOaEl = document.getElementById('cfg-edit-line-oa-id');
  const lineTokenEl = document.getElementById('cfg-edit-line-token');
  const lineSecretEl = document.getElementById('cfg-edit-line-secret');
  const lineWebhookEl = document.getElementById('cfg-line-webhook-url');
  const lineForwardWebhookEl = document.getElementById('cfg-line-forward-webhook-url');
  const lineOaId = lineOaEl ? lineOaEl.value.trim() : '';
  const lineToken = lineTokenEl ? lineTokenEl.value.trim() : '';
  const lineSecret = lineSecretEl ? lineSecretEl.value.trim() : '';
  const lineWebhookUrl = lineWebhookEl ? lineWebhookEl.value.trim() : '';
  const lineForwardWebhookUrl = lineForwardWebhookEl ? lineForwardWebhookEl.value.trim() : '';
  
  db.config.shop_name = shopName;
  db.config.bank_logo = logo;
  db.config.bank_name = name;
  db.config.bank_acc = acc;
  db.config.bank_acc_name = accName;
  db.config.bank_color = color;
  db.config.system_id = systemId;
  db.config.line_oa_id = lineOaId;
  db.config.line_webhook_url = lineWebhookUrl;
  db.config.line_forward_webhook_url = lineForwardWebhookUrl;
  
  // 1. บันทึกเฉพาะข้อมูลสาธารณะลงในเครื่อง (LocalStorage) และอัปเดต UI ทันที (ไม่เก็บ Token ลับลง localStorage)
  const publicConfig = {
    shop_name: shopName,
    bank_logo: logo,
    bank_name: name,
    bank_acc: acc,
    bank_acc_name: accName,
    bank_color: color,
    system_id: systemId,
    line_oa_id: lineOaId,
    line_webhook_url: lineWebhookUrl,
    line_forward_webhook_url: lineForwardWebhookUrl
  };
  localStorage.setItem('pawn_config', JSON.stringify(publicConfig));
  db.config.line_channel_token = lineToken;
  db.config.line_channel_secret = lineSecret;
  applyBankSettingsToUI();
  
  // 2. แสดงสถานะกำลังบันทึกที่ปุ่ม
  const submitBtn = document.querySelector('#bank-settings-form button[type="submit"]');
  const origBtnHtml = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังบันทึกข้อมูลขึ้น Cloudflare...';
  }
  
  // 3. ตรวจสอบการบันทึกขึ้น Cloudflare ว่าสำเร็จหรือไม่
  let cloudSuccess = false;
  let cloudErrMsg = '';
  
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s Timeout
    
    // ลองส่งไปยัง /api/config
    const res = await authFetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config: {
          ...publicConfig,
          line_channel_token: lineToken,
          line_channel_secret: lineSecret
        }
      }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const resData = await res.json();
      if (resData && resData.success !== false) {
        cloudSuccess = true;
      } else {
        cloudErrMsg = resData.error || resData.message || 'Cloudflare ปฏิเสธคำขอ';
      }
    } else if (res.ok) {
      // ตอบกลับ 200 OK
      cloudSuccess = true;
    } else {
      // หาก /api/config ไม่ตอบสนอง ลองส่งผ่าน /api/sync สำรอง
      const controllerSync = new AbortController();
      const timeoutSyncId = setTimeout(() => controllerSync.abort(), 10000);
      const resSync = await authFetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: db.config }),
        signal: controllerSync.signal
      });
      clearTimeout(timeoutSyncId);
      
      const syncContentType = resSync.headers.get('content-type') || '';
      if (resSync.ok && syncContentType.includes('application/json')) {
        const syncData = await resSync.json();
        if (syncData && syncData.success !== false) {
          cloudSuccess = true;
        } else {
          cloudErrMsg = syncData.error || 'สถานะตอบกลับ: ' + resSync.status;
        }
      } else if (resSync.ok) {
        cloudSuccess = true;
      } else {
        cloudErrMsg = `HTTP Status: ${res.status} (${res.statusText || 'Error'})`;
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      cloudErrMsg = 'หมดเวลาการเชื่อมต่อ (Request Timeout 10s) กรุณาตรวจสอบอินเทอร์เน็ต';
    } else {
      cloudErrMsg = err.message || 'ไม่สามารถติดต่อ Cloudflare Server ได้';
    }
  } finally {
    // คืนสถานะปุ่มบันทึก
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = origBtnHtml || '<i class="fa-solid fa-floppy-disk"></i> บันทึกข้อมูลตั้งค่าระบบ';
    }
  }
  
  // 4. แจ้งเตือนผลลัพธ์การบันทึกอย่างชัดเจน
  if (cloudSuccess) {
    alert('✅ บันทึกข้อมูลตั้งค่าการทำงานและฐานข้อมูลระบบขึ้น Cloudflare สำเร็จ!\n\nอัปเดตไฟล์ pawn_config.json บนระบบเรียบร้อยแล้ว\n');
  } else {
    alert(`❌ บันทึกข้อมูลขึ้น Cloudflare ไม่สำเร็จ!\nสาเหตุ: ${cloudErrMsg}\n\n(ระบบได้บันทึกค่าลงในเบราว์เซอร์นี้ไว้เรียบร้อยแล้ว กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ตหรือ Cloudflare อีกครั้ง)\n`);
  }
}

function renderAdminPositions() {
  const tbody = document.getElementById('positions-table-body');
  if (!tbody) return;
  tbody.innerHTML = '';
  
  if (db.positions.length === 0) {
    tbody.innerHTML = `<tr><td colspan="2" style="text-align: center; color: var(--text-light); padding: 15px;">ไม่มีตำแหน่งงานในฐานข้อมูลขณะนี้</td></tr>`;
    return;
  }
  
  db.positions.forEach(p => {
    const tr = document.createElement('tr');
    const safeP = escapeHtml(p);
    tr.innerHTML = `
      <td style="font-weight: 600;">${safeP}</td>
      <td style="text-align: center; display: flex; gap: 4px; justify-content: center; align-items: center;">
        <button type="button" class="btn btn-secondary" style="width: auto; padding: 6px 10px; font-size: 11px; border-radius: 4px;" onclick="openEditPositionModal('${safeP}')">
          <i class="fa-solid fa-pen-to-square"></i>
        </button>
        <button type="button" class="btn btn-outline" style="width: auto; padding: 6px 10px; font-size: 11px; border-radius: 4px; color: var(--primary-red); border-color: var(--primary-red); margin-left: 6px;" onclick="deletePosition('${safeP}')">
          <i class="fa-solid fa-trash-can"></i>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function openAddPositionModal() {
  document.getElementById('position-crud-title').innerText = 'เพิ่มตำแหน่งงานใหม่';
  document.getElementById('position-crud-mode').value = 'add';
  document.getElementById('position-crud-name').value = '';
  
  document.getElementById('position-crud-modal').classList.add('active');
}

function openEditPositionModal(name) {
  document.getElementById('position-crud-title').innerText = 'แก้ไขชื่อตำแหน่งงาน';
  document.getElementById('position-crud-mode').value = 'edit';
  document.getElementById('position-crud-old-name').value = name;
  document.getElementById('position-crud-name').value = name;
  
  document.getElementById('position-crud-modal').classList.add('active');
}

function closePositionCrudModal() {
  document.getElementById('position-crud-modal').classList.remove('active');
}

function savePositionCrud() {
  const mode = document.getElementById('position-crud-mode').value;
  const name = document.getElementById('position-crud-name').value.trim();
  
  if (!name) return;
  
  if (mode === 'add') {
    // Duplication check
    const exist = db.positions.some(p => p.toLowerCase() === name.toLowerCase());
    if (exist) {
      alert('ขออภัย: ตำแหน่งงานนี้มีอยู่ในระบบแล้ว!');
      return;
    }
    db.positions.push(name);
  } else {
    // Edit mode
    const oldName = document.getElementById('position-crud-old-name').value;
    const idx = db.positions.indexOf(oldName);
    if (idx !== -1) {
      db.positions[idx] = name;
      
      // Update any users that have this position
      db.users.forEach(u => {
        if (u.Position === oldName) {
          u.Position = name;
        }
      });
      saveDBTable('users');
    }
  }
  
  saveDBTable('positions');
  renderAdminPositions();
  closePositionCrudModal();
  alert('บันทึกข้อมูลตำแหน่งงานเสร็จสิ้น!');
}

function deletePosition(name) {
  // Check if position is currently used by any user
  const isUsed = db.users.some(u => u.Position === name);
  if (isUsed) {
    alert(`ไม่สามารถลบได้: ตำแหน่งงาน "${name}" กำลังใช้งานอยู่โดยผู้ใช้บางราย! กรุณาย้ายตำแหน่งผู้ใช้ก่อนลบ`);
    return;
  }
  
  if (confirm(`คุณต้องการลบตำแหน่งงาน: "${name}" ใช่หรือไม่?`)) {
    const idx = db.positions.indexOf(name);
    if (idx !== -1) {
      db.positions.splice(idx, 1);
      saveDBTable('positions');
      renderAdminPositions();
      alert('ลบตำแหน่งงานเรียบร้อยแล้ว!');
    }
  }
}

// ==================== 5. CLOUD SYNC & BACKUP SIMULATION ====================
function triggerFileInput(id) {
  document.getElementById(id).click();
}

// Open file picker, try to hint towards S:\Backup via File System Access API
async function openBackupFilePicker() {
  // Try File System Access API (Chrome/Edge) - opens native file dialog
  if (window.showOpenFilePicker) {
    try {
      const [fileHandle] = await window.showOpenFilePicker({
        types: [{
          description: 'Backup Files (*.zip, *.rar)',
          accept: {
            'application/zip': ['.zip', '.rar'],
            'application/x-rar-compressed': ['.rar'],
            'application/vnd.rar': ['.rar']
          }
        }],
        multiple: false
      });
      const file = await fileHandle.getFile();
      const fn = file.name.toLowerCase();
      if (!fn.endsWith('.zip') && !fn.endsWith('.rar')) {
        alert('⚠️ กรุณาเลือกไฟล์สำรองข้อมูลนามสกุล .zip หรือ .rar เท่านั้น');
        return;
      }
      state.uploadedBackupFile = file;
      const display = document.getElementById('backup-file-name');
      if (display) display.innerText = `✅ เลือกไฟล์สำเร็จ: ${file.name} (${(file.size/1024/1024).toFixed(2)} MB)`;
      const btn = document.getElementById('btn-backup-upload');
      if (btn) { btn.disabled = false; btn.style.opacity = '1'; btn.style.cursor = 'pointer'; }
      return;
    } catch (e) {
      if (e.name !== 'AbortError') {
        // Fallback to classic input
        document.getElementById('backup-zip-file').click();
      }
      return;
    }
  }
  // Fallback: classic <input type="file">
  document.getElementById('backup-zip-file').click();
}

function handleFileSelect(input, type) {
  const file = input.files[0];
  if (file) {
    if (type === 'customer') {
      state.uploadedSyncCustFile = file;
      document.getElementById('cust-file-name').innerText = `เลือกไฟล์สำเร็จ: ${file.name} (${(file.size/1024).toFixed(1)} KB)`;
    } else if (type === 'ticket') {
      state.uploadedSyncTicketFile = file;
      document.getElementById('ticket-file-name').innerText = `เลือกไฟล์สำเร็จ: ${file.name} (${(file.size/1024).toFixed(1)} KB)`;
    } else if (type === 'backup') {
      // Use dedicated handler for backup to enable upload button
      handleBackupFileSelect(input);
    }
  }
}

// Dedicated handler for backup file selection - enables upload button
function handleBackupFileSelect(input) {
  const file = input.files[0];
  if (file) {
    const fn = file.name.toLowerCase();
    if (!fn.endsWith('.zip') && !fn.endsWith('.rar')) {
      alert('⚠️ กรุณาเลือกไฟล์สำรองข้อมูลนามสกุล .zip หรือ .rar เท่านั้น');
      input.value = '';
      state.uploadedBackupFile = null;
      const display = document.getElementById('backup-file-name');
      if (display) display.innerText = '';
      const btn = document.getElementById('btn-backup-upload');
      if (btn) { btn.disabled = true; btn.style.opacity = '0.4'; btn.style.cursor = 'not-allowed'; }
      return;
    }
    state.uploadedBackupFile = file;
    const display = document.getElementById('backup-file-name');
    if (display) display.innerText = `✅ เลือกไฟล์สำเร็จ: ${file.name} (${(file.size/1024/1024).toFixed(2)} MB)`;
    // Enable upload button
    const btn = document.getElementById('btn-backup-upload');
    if (btn) { btn.disabled = false; btn.style.opacity = '1'; btn.style.cursor = 'pointer'; }
  }
}

// Drag & drop handlers
function setupDragAndDrop() {
  const setupZone = (zoneId, inputId, type) => {
    const zone = document.getElementById(zoneId);
    if (!zone) return;
    
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.style.borderColor = 'var(--primary-red)';
      zone.style.backgroundColor = 'var(--primary-red-light)';
    });
    
    zone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      zone.style.borderColor = 'var(--border-light)';
      zone.style.backgroundColor = 'var(--bg-white)';
    });
    
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.style.borderColor = 'var(--border-light)';
      zone.style.backgroundColor = 'var(--bg-white)';
      
      const file = e.dataTransfer.files[0];
      if (file) {
        const input = document.getElementById(inputId);
        // Bind files to input element programmatically
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(file);
        input.files = dataTransfer.files;
        handleFileSelect(input, type);
      }
    });
  };
  
  setupZone('drop-zone-customer', 'sync-cust-file', 'customer');
  setupZone('drop-zone-ticket', 'sync-ticket-file', 'ticket');
  setupZone('drop-zone-backup', 'backup-zip-file', 'backup');
}

// Sync data up to Cloud — MySQL → db_sync.py → Cloudflare D1 (ตรง ไม่ผ่าน KV)
async function runCloudSync() {
  const btn = document.querySelector('#scr-sync button.btn-primary');
  const oldText = btn ? btn.innerHTML : '';
  if (btn) btn.disabled = true;

  // Helper: แบ่ง array เป็น chunks
  const chunkArray = (arr, size) => {
    const chunks = [];
    for (let i = 0; i < arr.length; i += size) chunks.push(arr.slice(i, i + size));
    return chunks;
  };

  // Helper: POST chunk ไปยัง /api/sync (Cloudflare D1 via Pages Function)
  const postChunk = async (payload) => {
    const res = await authFetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    let r = { success: false };
    try { r = await res.json(); } catch(e) { r = { success: res.ok }; }
    if (!res.ok && !r.success) throw new Error(r.error || `HTTP ${res.status}`);
    return r;
  };

  try {
    if (btn) btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังตรวจสอบการเชื่อมต่อ Local Server (MySQL)...';

    // 1. ตรวจสอบ Local Server ในเครื่อง (server.py / server.exe) ที่สามารถเข้าถึง MySQL ในไดรฟ์ S:\AppServ\MySQL\data\Pawnshop\ และอ่าน option.ini
    let localUrl = null;
    const candidateHosts = [
      'http://127.0.0.1:8000',
      'http://localhost:8000'
    ];

    for (const host of candidateHosts) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 4000);
        const res = await authFetch(`${host}/api/ping?t=` + Date.now(), { method: 'GET', signal: controller.signal });
        clearTimeout(timeoutId);
        if (res.ok) {
          localUrl = host;
          break;
        }
      } catch (e) {}
    }

    // หากไม่พบ Local Server ให้แจ้งเตือนพร้อมแนะนำเปิด Start_Server.bat หรือรัน Sync_MySQL_To_Cloud.bat
    if (!localUrl) {
      alert(
        '⚠️ ไม่สามารถเชื่อมต่อกับโปรแกรมซิงค์ในเครื่องได้ (http://localhost:8000)\n\n' +
        'เนื่องจากท่านเปิดหน้าเว็บผ่าน Cloudflare Pages บนอินเทอร์เน็ต การดึงข้อมูล MySQL ในไดรฟ์ S:\\ และไฟล์ option.ini จะต้องมีโปรแกรมเชื่อมต่อที่เครื่องแม่ทำงานอยู่\n\n' +
        'วิธีแก้ไข:\n' +
        '1. ไปที่โฟลเดอร์โปรเจกต์ ดับเบิ้ลคลิกไฟล์ "Start_Server.bat" เพื่อเปิดเซิร์ฟเวอร์\n' +
        '   (หรือดับเบิ้ลคลิก "Sync_MySQL_To_Cloud.bat" เพื่อสั่งซิงค์ขึ้น Cloudflare ทันที 1-Click)\n' +
        '2. จากนั้นกดปุ่มซิงค์บนหน้าเว็บนี้อีกครั้งครับ'
      );
      if (btn) { btn.disabled = false; btn.innerHTML = oldText; }
      return;
    }

    // 2. สั่ง Local Server ให้รัน db_sync.py
    // ซึ่งจะอ่านค่า config จาก option.ini [mysql] (host, user, password, database)
    // ดึงข้อมูลตั๋ว (เฉพาะ bill_stat = 'N') และลูกค้าจาก S:\AppServ\MySQL\data\Pawnshop\
    // แล้วอัปโหลดตรงขึ้น Cloudflare D1
    if (btn) btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังอ่าน MySQL (S:\\...\\Pawnshop) และอัปโหลดขึ้น Cloudflare...';
    
    // แสดง popup การทำงานระหว่างโหลดข้อมูลตามข้อกำหนด ( format: ' ชื่อแฟ้ม  :  ข้อมูลที่ต้องโหลดทั้งหมด / ข้อมูลที่โหลดสำเร็จแล้ว ' )
    const modal = document.getElementById('sync-progress-modal');
    const displayEl = document.getElementById('sync-progress-display');
    const barEl = document.getElementById('sync-progress-bar');
    if (modal) modal.classList.add('active');
    if (displayEl) displayEl.innerText = ' กำลังเตรียมข้อมูลสำหรับอัปเดต... ';
    if (barEl) barEl.style.width = '2%';

    let pollTimer = setInterval(async () => {
      try {
        const pRes = await authFetch(`${localUrl}/api/sync-progress?t=` + Date.now());
        if (pRes.ok) {
          const prog = await pRes.json();
          if (prog && prog.table && prog.total > 0) {
            const tableLabel = (prog.table === 'customer' || prog.table === 'customers') ? 'customer' : 'tickets';
            const totalFmt = (Number(prog.total) || 0).toLocaleString();
            const loadedFmt = (Number(prog.loaded) || 0).toLocaleString();
            if (displayEl) displayEl.innerText = ` ${tableLabel}  :  ${totalFmt} / ${loadedFmt} `;
            const pct = Math.min(100, Math.round(((prog.loaded || 0) / (prog.total || 1)) * 100));
            if (barEl) barEl.style.width = `${pct}%`;
          }
        }
      } catch (pollErr) {}
    }, 300);

    let syncResData = null;
    try {
      const syncRes = await authFetch(`${localUrl}/api/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_mysql', sync_time: new Date().toISOString() })
      });
      if (syncRes.ok) {
        syncResData = await syncRes.json();
      } else {
        throw new Error(`Local Server ตอบกลับ HTTP ${syncRes.status}`);
      }
    } catch (postErr) {
      throw new Error(`เกิดข้อผิดพลาดในการสั่งซิงค์: ${postErr.message}`);
    } finally {
      if (pollTimer) clearInterval(pollTimer);
    }

    if (!syncResData || !syncResData.success) {
      const errMsg = (syncResData && syncResData.error) || (syncResData && syncResData.message) || 'การดึงข้อมูลจาก MySQL ล้มเหลว';
      throw new Error(errMsg);
    }

    // 3. เคลียร์ Cache และ LocalStorage เดิมใน Browser เพื่อให้ข้อมูลสะอาด
    if (btn) btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังล้าง Cache และอัปเดตข้อมูลล่าสุด...';
    localStorage.removeItem('pawn_customers');
    localStorage.removeItem('pawn_tickets');
    db.customers = [];
    db.tickets = [];

    // 4. ดึงข้อมูลล่าสุดจาก Cloudflare D1 กลับมาในหน่วยความจำ
    let d1Data = null;
    try {
      const d1Res = await authFetch('/api/sync?t=' + Date.now());
      if (d1Res.ok) {
        d1Data = await d1Res.json();
      }
    } catch (e) {
      console.warn('[CloudSync] Fetch D1 error:', e);
    }

    // Fallback: หากดึง /api/sync ไม่ได้ ให้ดึงจาก Local Server last_cloud_sync.json
    if (!d1Data || (!d1Data.tickets && !d1Data.customers)) {
      try {
        const fRes = await authFetch(`${localUrl}/api/sync?t=` + Date.now());
        if (fRes.ok) {
          d1Data = await fRes.json();
        }
      } catch (e) {}
    }

    if (d1Data) {
      db.customers = normalizeKeys(d1Data.customers || []);
      db.tickets   = normalizeKeys(d1Data.tickets || []);
      db.customers.forEach(c => {
        if (c.Name) c.Name = String(c.Name).replace(/\s+/g, ' ').trim();
      });
    }

    const ticketCount = (syncResData && syncResData.tickets) || db.tickets.length;
    const custCount   = (syncResData && syncResData.customers) || db.customers.length;
    const timestampStr = new Date().toISOString().replace('T', ' ').substring(0, 19);

    db.sync.unshift({
      timestamp: timestampStr,
      status: 'สำเร็จ (MySQL→Cloudflare D1)',
      count: `ซิงค์สำเร็จ: ${ticketCount} ตั๋ว / ${custCount} ลูกค้า`
    });
    safeSetLocalStorage('pawn_sync_history', db.sync);
    renderSyncHistory();
    renderAll();

    alert(
      `✅ ซิงค์ข้อมูลจาก MySQL ขึ้น Cloudflare สำเร็จเรียบร้อย!\n\n` +
      `  • ที่ตั้งฐานข้อมูล MySQL : S:\\AppServ\\MySQL\\data\\Pawnshop (option.ini)\n` +
      `  • ตั๋วรับจำนำ (Tickets)  : ${ticketCount.toLocaleString()} รายการ (เฉพาะ bill_stat = 'N')\n` +
      `  • ลูกค้า (Customers)     : ${custCount.toLocaleString()} รายการ\n\n` +
      `ข้อมูลบน Cloudflare D1 และในระบบตรงกัน 100% เรียบร้อยแล้ว`
    );

  } catch (error) {
    console.error(error);
    alert('เกิดข้อผิดพลาดในการซิงค์ข้อมูล: ' + error.message);
  } finally {
    const modal = document.getElementById('sync-progress-modal');
    if (modal) modal.classList.remove('active');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = oldText;
    }
  }
}

// Alias for backward compatibility
async function runCloudSyncSimulation() {
  return await runCloudSync();
}



// Refresh all visible admin/customer panels after a data sync
function renderAll() {
  // Re-render the admin dashboard stats if visible
  try { renderAdminDashboard(); } catch(e) {}
  // Re-render reconciliation if visible  
  try { renderAdminReconcile(); } catch(e) {}
  // Refresh sync history list
  try { renderSyncHistory(); } catch(e) {}
}


function renderSyncHistory() {
  const container = document.getElementById('sync-history-log');
  if (!container) return;
  
  container.innerHTML = '';
  db.sync.forEach(h => {
    const div = document.createElement('div');
    div.className = 'sync-status-item';
    const timePart = h.timestamp.includes(' ') ? ' ' + h.timestamp.split(' ')[1].substring(0, 5) : '';
    const formattedTS = formatThaiDate(h.timestamp) + timePart;
    div.innerHTML = `
      <div>
        <strong style="color: var(--text-dark); font-size: 14px;">ซิงค์ไฟล์ฐานข้อมูล</strong><br>
        <span class="number" style="font-size: 12px; color: var(--text-medium);">${escapeHtml(formattedTS)}</span>
      </div>
      <div>
        <span class="number" style="font-size: 13px; margin-right: 12px; font-weight: 500;">${escapeHtml(h.count)}</span>
        <span class="ticket-badge badge-paid" style="background-color: var(--success-green);">${escapeHtml(h.status)}</span>
      </div>
    `;
    container.appendChild(div);
  });
}

// Real Backup file upload function to Cloudflare R2
async function runCloudBackup() {
  // Guard: ต้องเลือกไฟล์ก่อน
  if (!state.uploadedBackupFile) {
    alert('กรุณาแตะกรอบเพื่อเลือกไฟล์ .zip หรือ .rar จากไดรฟ์ S:\\Backup ก่อน');
    return;
  }
  
  const btn = document.getElementById('btn-backup-upload');
  const oldText = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.style.opacity = '0.6';
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังอัปโหลดไฟล์สำรองไปยัง Cloudflare R2...';
  }
  
  const file = state.uploadedBackupFile;
  const fileName = file.name;
  const isRar = fileName.toLowerCase().endsWith('.rar');
  const contentType = isRar ? 'application/x-rar-compressed' : 'application/zip';
  
  try {
    // ส่งไฟล์ zip/rar จริงไปยัง R2 API endpoint (/api/backup/:filename)
    const response = await authFetch('/api/backup/' + encodeURIComponent(fileName), {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
        'X-Filename': encodeURIComponent(fileName)
      },
      body: file
    });
    
    let result = {};
    try { result = await response.json(); } catch(e) {}
    
    if (response.ok && (result.success || result.success === undefined)) {
      const timestampStr = new Date().toISOString().replace('T', ' ').substring(0, 19);
      
      db.backup.unshift({
        timestamp: timestampStr,
        filename: fileName,
        status: 'จัดเก็บเรียบร้อย (Cloudflare R2)'
      });
      
      saveDBTable('backup');
      renderBackupHistory();
      
      // Reset state
      state.uploadedBackupFile = null;
      const zipInput = document.getElementById('backup-zip-file');
      if (zipInput) zipInput.value = '';
      const fnDisplay = document.getElementById('backup-file-name');
      if (fnDisplay) fnDisplay.innerText = '';
      
      alert(`✅ สำรองข้อมูลประจำวัน "${fileName}" ขึ้น Cloudflare R2 สำเร็จเรียบร้อย!`);
    } else {
      throw new Error(result.error || `HTTP Status ${response.status}`);
    }
  } catch (error) {
    console.error(error);
    alert('เกิดข้อผิดพลาดในการอัปโหลดไฟล์สำรอง: ' + error.message);
  } finally {
    if (btn) {
      btn.disabled = true;
      btn.style.opacity = '0.4';
      btn.style.cursor = 'not-allowed';
      btn.innerHTML = oldText;
    }
  }
}

// Alias for backward compatibility
function runCloudBackupSimulation() {
  runCloudBackup();
}

async function downloadBackupFile(filename) {
  try {
    const res = await authFetch('/api/backup/' + encodeURIComponent(filename));
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        const errData = await res.json();
        if (errData && errData.error) errMsg = errData.error;
      } catch (e) {}
      alert('ไม่สามารถดาวน์โหลดไฟล์สำรองได้: ' + errMsg);
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (e) {
    alert('เกิดข้อผิดพลาดในการดาวน์โหลดไฟล์สำรอง: ' + e.message);
  }
}

async function renderBackupHistory() {
  const container = document.getElementById('backup-history-log');
  if (!container) return;
  
  container.innerHTML = '<div style="padding: 15px; text-align: center; color: var(--text-medium); font-size: 13px;"><i class="fa-solid fa-spinner fa-spin"></i> กำลังโหลดรายการไฟล์สำรองข้อมูลบน Cloudflare R2...</div>';
  
  let r2Files = [];
  try {
    const res = await authFetch('/api/backups?t=' + Date.now());
    if (res.ok) {
      const data = await res.json();
      if (data && data.files) {
        r2Files = data.files;
      }
    }
  } catch (e) {
    console.log('[R2 Backup] Running in local fallback mode');
  }
  
  container.innerHTML = '';
  
  const allBackups = [...r2Files];
  db.backup.forEach(localH => {
    if (!allBackups.some(f => f.filename === localH.filename)) {
      allBackups.push(localH);
    }
  });
  
  if (allBackups.length === 0) {
    container.innerHTML = '<div style="padding: 20px; text-align: center; color: var(--text-medium); font-size: 13px;">ยังไม่มีไฟล์สำรองข้อมูล zip ในระบบจัดเก็บ R2 Storage</div>';
    return;
  }
  
  allBackups.forEach(h => {
    const div = document.createElement('div');
    div.className = 'sync-status-item';
    const rawTime = h.uploaded || h.timestamp || '';
    const timePart = rawTime.includes(' ') ? ' ' + rawTime.split(' ')[1].substring(0, 5) : '';
    const formattedTS = rawTime ? (formatThaiDate(rawTime.split(' ')[0]) + timePart) : '-';
    const safeFilename = escapeHtml(h.filename);
    const safeStatus = escapeHtml(h.status || 'จัดเก็บเรียบร้อย (Cloudflare R2)');
    
    div.innerHTML = `
      <div>
        <strong style="color: var(--text-dark); font-size: 14px;"><i class="fa-solid fa-file-zipper" style="color: var(--primary-red); margin-right: 6px;"></i>${safeFilename}</strong><br>
        <span class="number" style="font-size: 12px; color: var(--text-medium);">เวลาอัปโหลด: ${escapeHtml(formattedTS)}</span>
      </div>
      <div style="display: flex; align-items: center; gap: 8px;">
        <span class="ticket-badge badge-paid" style="background-color: var(--primary-red-light); color: var(--primary-red); font-weight: 600;">${safeStatus}</span>
        <button type="button" onclick="downloadBackupFile('${safeFilename}')" class="btn btn-secondary" style="width: auto; padding: 4px 10px; font-size: 12px; border-radius: 6px; text-decoration: none; display: inline-flex; align-items: center; gap: 4px;">
          <i class="fa-solid fa-download"></i> ดาวน์โหลด
        </button>
      </div>
    `;
    container.appendChild(div);
  });
}

function resetDatabase() {
  if (confirm("ต้องการรีเซ็ตข้อมูลจำลองทั้งหมดเพื่อเริ่มทดสอบใหม่ใช่หรือไม่? (ระบบจะล้างแคชและ Service Worker เพื่อโหลดเวอร์ชันล่าสุดให้ด้วย)")) {
    localStorage.clear();
    
    // Unregister service workers to force reload newest code
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(registrations => {
        for (let registration of registrations) {
          registration.unregister();
        }
      });
    }
    
    // Clear browser caches
    if ('caches' in window) {
      caches.keys().then(names => {
        for (let name of names) {
          caches.delete(name);
        }
      });
    }
    
    setTimeout(() => {
      location.reload();
    }, 600);
  }
}

// Helper to open hidden date picker when clicking on text inputs
function triggerHiddenDatePicker(id) {
  const hiddenInput = document.getElementById(id);
  if (hiddenInput) {
    if (typeof hiddenInput.showPicker === 'function') {
      hiddenInput.showPicker();
    } else {
      hiddenInput.click();
    }
  }
}

// Helper to format yyyy-mm-dd to dd/mm/yyyy AD
function handleHiddenDateChange(input, targetId, callback) {
  if (!input.value) {
    document.getElementById(targetId).value = '';
    if (callback) callback();
    return;
  }
  const parts = input.value.split('-'); // [yyyy, mm, dd]
  if (parts.length === 3) {
    const formatted = `${parts[2]}/${parts[1]}/${parts[0]}`;
    document.getElementById(targetId).value = formatted;
    if (callback) callback();
  }
}

function updateSystemVersionDisplay() {
  const versionEl = document.getElementById('admin-sys-version-indicator');
  if (!versionEl) return;
  
  // Check active screen
  const activeScreen = document.querySelector('.admin-viewport .admin-screen.active');
  const screenId = activeScreen ? activeScreen.id : '';
  
  // Display Version text ONLY if SysGov === 0 AND active screen is 'scr-reconcile' or 'scr-report'
  if (state.sysGov === 0 && (screenId === 'scr-reconcile' || screenId === 'scr-report')) {
    let currentSysId = '1';
    if (screenId === 'scr-reconcile') {
      const el = document.getElementById('filter-system-id');
      currentSysId = el ? el.value : 'all';
    } else if (screenId === 'scr-report') {
      const el = document.getElementById('report-filter-system-id');
      currentSysId = el ? el.value : 'all';
    }
    
    let versionNum = '1';
    if (currentSysId === '2') {
      versionNum = '2';
    } else if (currentSysId === '3' || currentSysId === 'all') {
      versionNum = '3';
    } else {
      versionNum = currentSysId;
    }
    
    versionEl.innerText = `Version. ${versionNum}`;
    versionEl.style.display = 'block';
  } else {
    versionEl.style.display = 'none';
  }
}

function startAdminClock() {
  const timeEl = document.getElementById('admin-live-time');
  if (!timeEl) return;
  const update = () => {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    timeEl.innerText = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  };
  update();
  setInterval(update, 1000);
}

// Keyboard shortcuts helper for SystemID filtering
function setAdminSystemIdFilter(val) {
  const filterReconcile = document.getElementById('filter-system-id');
  const filterReport = document.getElementById('report-filter-system-id');
  
  if (filterReconcile) filterReconcile.value = val;
  if (filterReport) filterReport.value = val;
  
  // Find active admin screen and trigger re-render
  const activeScreen = document.querySelector('.admin-viewport .admin-screen.active');
  if (activeScreen) {
    if (activeScreen.id === 'scr-reconcile') {
      renderAdminReconcile();
    } else if (activeScreen.id === 'scr-report') {
      renderAdminReport();
    }
  }
  updateSystemVersionDisplay();
}

// Execute on script load
window.onload = function() {
  setupDragAndDrop();
  startAdminClock();
  updateSystemVersionDisplay();
  applyBankSettingsToUI();
  loadLiveBankConfig();
  
  // Register keyboard shortcut listeners
  window.addEventListener('keydown', (e) => {
    // Only capture shortcut keys in admin portal
    if (!document.body.classList.contains('admin-mode')) return;
    
    // If SysGov = 1, disable Ctrl+1/2/3 shortcut keys completely
    if (state.sysGov === 1) return;
    
    if (e.ctrlKey) {
      if (e.key === '1') {
        e.preventDefault();
        setAdminSystemIdFilter('1');
        alert('SystemID=1');
      } else if (e.key === '2') {
        e.preventDefault();
        setAdminSystemIdFilter('2');
        alert('SystemID=2');
      } else if (e.key === '3') {
        e.preventDefault();
        setAdminSystemIdFilter('all');
        alert('SystemID=3');
      }
    }
  });
};

/**
 * Cloudflare Pages Function: /api/notifications
 * Manages in-app notifications (read/unread, read-all clear) for both Admin and Customer portals,
 * backed by Cloudflare D1 `notifications` table.
 */

const ALLOWED_ORIGINS = [
  'https://ezy-pawnshop2006.rainbow-ocean.site',
  'https://ezy-pawnshop-web.pages.dev',
  'http://localhost:8000',
  'http://127.0.0.1:8000'
];

function getCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  let reqOrigin = '';
  try { reqOrigin = new URL(request.url).origin; } catch (e) {}
  const allowOrigin = (origin && (origin === reqOrigin || ALLOWED_ORIGINS.includes(origin) || origin.endsWith('.pages.dev')))
    ? origin
    : (reqOrigin || ALLOWED_ORIGINS[0]);
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    'Vary': 'Origin'
  };
}

function bufToHex(buffer) {
  return Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function base64UrlToBytes(str) {
  const base64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function timingSafeEqual(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  if (strA.length !== strB.length) return false;
  let diff = 0;
  for (let i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

async function getSystemSecret(env) {
  if (env.AUTH_SECRET) return String(env.AUTH_SECRET);
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS _sys_secrets (key TEXT PRIMARY KEY, value TEXT)`).run();
  let row = await env.DB.prepare(`SELECT value FROM _sys_secrets WHERE key = 'jwt_secret'`).first();
  if (!row || !row.value) {
    const rnd = new Uint8Array(32);
    crypto.getRandomValues(rnd);
    const newSecret = bufToHex(rnd);
    await env.DB.prepare(`INSERT OR IGNORE INTO _sys_secrets (key, value) VALUES ('jwt_secret', ?)`).bind(newSecret).run();
    row = await env.DB.prepare(`SELECT value FROM _sys_secrets WHERE key = 'jwt_secret'`).first();
  }
  return row.value;
}

async function hmacSha256Hex(message, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return bufToHex(sig);
}

async function verifyToken(tokenStr, secret) {
  if (!tokenStr || typeof tokenStr !== 'string') return null;
  const parts = tokenStr.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  const expectedSig = await hmacSha256Hex(b64, secret);
  if (!timingSafeEqual(sig, expectedSig)) return null;
  try {
    const bytes = base64UrlToBytes(b64);
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

async function getAuthUser(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ') || !env.DB) return null;
  const token = authHeader.slice(7).trim();
  const secret = await getSystemSecret(env);
  const payload = await verifyToken(token, secret);
  if (!payload || (payload.role !== 'admin' && payload.role !== 'customer')) return null;
  return payload;
}

export async function ensureNotificationsTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      user_key TEXT NOT NULL,
      cust_code TEXT DEFAULT '',
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      bill_no TEXT DEFAULT '',
      is_read INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL
    )
  `).run();
}

export async function createNotification(env, { role, userKey, custCode = '', title, body, billNo = '' }) {
  if (!env || !env.DB) return 1;
  try {
    await ensureNotificationsTable(env);
    const rnd = new Uint8Array(8);
    crypto.getRandomValues(rnd);
    const id = `ntf_${Date.now()}_${bufToHex(rnd)}`;
    const safeRole = role === 'admin' ? 'admin' : 'customer';
    const safeKey = String(userKey || (safeRole === 'admin' ? 'ALL' : '')).trim();
    const safeCustCode = String(custCode || '').trim();

    await env.DB.prepare(`
      INSERT INTO notifications (id, role, user_key, cust_code, title, body, bill_no, is_read, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).bind(
      id,
      safeRole,
      safeKey,
      safeCustCode,
      String(title || 'แจ้งเตือน'),
      String(body || ''),
      String(billNo || ''),
      Date.now()
    ).run();

    // คืนจำนวนรายการที่ยังไม่อ่านเพื่อนำไปแสดงบน App Icon Badge
    if (safeRole === 'admin') {
      const row = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM notifications WHERE role = 'admin' AND is_read = 0`
      ).first();
      return Number((row && row.cnt) || 1);
    } else {
      const stripped = safeKey.replace(/-/g, '');
      const row = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM notifications
         WHERE role = 'customer' AND is_read = 0
           AND (user_key = ? OR replace(user_key, '-', '') = ? OR (cust_code != '' AND cust_code = ?))`
      ).bind(safeKey, stripped, safeCustCode || safeKey).first();
      return Number((row && row.cnt) || 1);
    }
  } catch (err) {
    console.error('[notifications] createNotification error:', err && err.message ? err.message : err);
    return 1;
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  const corsHeaders = getCorsHeaders(request);

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  if (!env.DB) {
    return new Response(JSON.stringify({ success: false, error: 'D1 binding not found' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', ...corsHeaders }
    });
  }

  const authUser = await getAuthUser(request, env);
  if (!authUser) {
    return new Response(JSON.stringify({ success: false, error: 'Unauthorized: กรุณาเข้าสู่ระบบก่อนใช้งาน' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json', ...corsHeaders }
    });
  }

  await ensureNotificationsTable(env);
  const isAdmin = authUser.role === 'admin';
  const userKey = String(authUser.sub || '').trim();
  const strippedKey = userKey.replace(/-/g, '');
  const custCode = String(authUser.custCode || '').trim();

  // GET: ดึงรายการแจ้งเตือนทั้งหมดของ user ปัจจุบัน
  if (request.method === 'GET') {
    try {
      let results = [];
      if (isAdmin) {
        const res = await env.DB.prepare(
          `SELECT id, role, user_key, cust_code, title, body, bill_no, is_read, created_at
           FROM notifications
           WHERE role = 'admin'
           ORDER BY created_at DESC
           LIMIT 100`
        ).all();
        results = res.results || [];
      } else {
        const res = await env.DB.prepare(
          `SELECT id, role, user_key, cust_code, title, body, bill_no, is_read, created_at
           FROM notifications
           WHERE role = 'customer'
             AND (user_key = ? OR replace(user_key, '-', '') = ? OR (cust_code != '' AND cust_code = ?))
           ORDER BY created_at DESC
           LIMIT 100`
        ).bind(userKey, strippedKey, custCode || userKey).all();
        results = res.results || [];
      }

      const unreadCount = results.filter(n => Number(n.is_read || 0) === 0).length;
      return new Response(JSON.stringify({
        success: true,
        notifications: results,
        unread_count: unreadCount,
        total_count: results.length
      }), {
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    } catch (err) {
      return new Response(JSON.stringify({ success: false, error: err.message }), {
        status: 500,
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    }
  }

  // POST: อ่านรายข้อความ (read_one) หรือ อ่านทั้งหมดและเคลียร์รายการ (read_all)
  if (request.method === 'POST') {
    try {
      const data = await request.json().catch(() => ({}));
      const action = String(data.action || '').toLowerCase();

      if (action === 'read_one') {
        const ntfId = String(data.id || '').trim();
        if (!ntfId) {
          return new Response(JSON.stringify({ success: false, error: 'ไม่พบรหัสข้อความแจ้งเตือน' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json', ...corsHeaders }
          });
        }
        if (isAdmin) {
          await env.DB.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND role = 'admin'`).bind(ntfId).run();
        } else {
          await env.DB.prepare(
            `UPDATE notifications SET is_read = 1
             WHERE id = ? AND role = 'customer'
               AND (user_key = ? OR replace(user_key, '-', '') = ? OR (cust_code != '' AND cust_code = ?))`
          ).bind(ntfId, userKey, strippedKey, custCode || userKey).run();
        }
        return new Response(JSON.stringify({ success: true }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders }
        });
      }

      if (action === 'read_all') {
        if (isAdmin) {
          await env.DB.prepare(`DELETE FROM notifications WHERE role = 'admin'`).run();
        } else {
          await env.DB.prepare(
            `DELETE FROM notifications
             WHERE role = 'customer'
               AND (user_key = ? OR replace(user_key, '-', '') = ? OR (cust_code != '' AND cust_code = ?))`
          ).bind(userKey, strippedKey, custCode || userKey).run();
        }
        return new Response(JSON.stringify({ success: true, message: 'อ่านทั้งหมด สำเร็จ' }), {
          headers: { 'Content-Type': 'application/json', ...corsHeaders }
        });
      }

      return new Response(JSON.stringify({ success: false, error: 'action ไม่ถูกต้อง (ใช้ read_one หรือ read_all)' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    } catch (err) {
      return new Response(JSON.stringify({ success: false, error: err.message }), {
        status: 500,
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    }
  }

  return new Response('Method Not Allowed', { status: 405, headers: corsHeaders });
}

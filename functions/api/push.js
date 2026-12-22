/**
 * Cloudflare Pages Function: /api/push
 * Web Push Notification API (RFC 8291 aes128gcm + RFC 8292 VAPID ES256)
 * Auto-generates and stores VAPID keys in D1 `_sys_secrets`, manages `push_subscriptions`,
 * and exports `sendPushToAdmins` / `sendPushToCustomer` for use by payment.js.
 */

const ALLOWED_ORIGINS = [
  'https://ezy-pawnshop2006.rainbow-ocean.site',
  'https://ezy-pawnshop-web.pages.dev',
  'http://localhost:8000',
  'http://127.0.0.1:8000'
];

const VAPID_SUBJECT = 'mailto:admin@ezy-pawnshop2006.rainbow-ocean.site';

function getCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  let reqOrigin = '';
  try { reqOrigin = new URL(request.url).origin; } catch (e) {}
  const allowOrigin = (origin && (origin === reqOrigin || ALLOWED_ORIGINS.includes(origin) || origin.endsWith('.pages.dev')))
    ? origin
    : (reqOrigin || ALLOWED_ORIGINS[0]);
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    'Vary': 'Origin'
  };
}

function bufToHex(buffer) {
  return Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64Url(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  const base64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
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

async function ensurePushTables(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS _sys_secrets (key TEXT PRIMARY KEY, value TEXT)`).run();
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      user_key TEXT NOT NULL,
      cust_code TEXT DEFAULT '',
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `).run();
}

export async function getOrCreateVapidKeys(env) {
  await ensurePushTables(env);

  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_JWK) {
    return {
      publicKey: String(env.VAPID_PUBLIC_KEY).trim(),
      privateJwk: JSON.parse(String(env.VAPID_PRIVATE_JWK))
    };
  }

  const pubRow = await env.DB.prepare(`SELECT value FROM _sys_secrets WHERE key = 'vapid_public_key'`).first();
  const privRow = await env.DB.prepare(`SELECT value FROM _sys_secrets WHERE key = 'vapid_private_jwk'`).first();

  if (pubRow && pubRow.value && privRow && privRow.value) {
    return {
      publicKey: String(pubRow.value).trim(),
      privateJwk: JSON.parse(String(privRow.value))
    };
  }

  // Generate ECDSA P-256 key pair for VAPID
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const publicKeyB64Url = bytesToBase64Url(rawPub);
  const privJwkStr = JSON.stringify(privJwk);

  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO _sys_secrets (key, value) VALUES ('vapid_public_key', ?)`).bind(publicKeyB64Url),
    env.DB.prepare(`INSERT OR IGNORE INTO _sys_secrets (key, value) VALUES ('vapid_private_jwk', ?)`).bind(privJwkStr)
  ]);

  // Re-read in case of concurrent initialization
  const finalPub = await env.DB.prepare(`SELECT value FROM _sys_secrets WHERE key = 'vapid_public_key'`).first();
  const finalPriv = await env.DB.prepare(`SELECT value FROM _sys_secrets WHERE key = 'vapid_private_jwk'`).first();
  return {
    publicKey: String(finalPub.value).trim(),
    privateJwk: JSON.parse(String(finalPriv.value))
  };
}

async function hmacSha256Raw(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

async function hkdfExpandSingle(prk, info, length) {
  const input = concatBytes(info, new Uint8Array([1]));
  const full = await hmacSha256Raw(prk, input);
  return full.slice(0, length);
}

async function createVapidAuthHeader(endpoint, vapidKeys) {
  const url = new URL(endpoint);
  const audience = `${url.protocol}//${url.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

  const enc = new TextEncoder();
  const headerB64 = bytesToBase64Url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = bytesToBase64Url(enc.encode(JSON.stringify({ aud: audience, exp, sub: VAPID_SUBJECT })));
  const signingInput = `${headerB64}.${payloadB64}`;

  const privateKey = await crypto.subtle.importKey(
    'jwk',
    vapidKeys.privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      enc.encode(signingInput)
    )
  );
  const jwt = `${signingInput}.${bytesToBase64Url(signature)}`;
  return `vapid t=${jwt}, k=${vapidKeys.publicKey}`;
}

async function encryptWebPushPayload(payloadObj, uaPublicKeyB64Url, authSecretB64Url) {
  const enc = new TextEncoder();
  const uaPubRaw = base64UrlToBytes(uaPublicKeyB64Url);
  const authSecret = base64UrlToBytes(authSecretB64Url);

  const uaPubKey = await crypto.subtle.importKey(
    'raw',
    uaPubRaw,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const asKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));

  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPubKey },
      asKeyPair.privateKey,
      256
    )
  );

  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);

  // RFC 8291 Section 3.3: IKM derivation
  const prkKey = await hmacSha256Raw(authSecret, ecdhSecret);
  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPubRaw, asPubRaw);
  const ikm = await hkdfExpandSingle(prkKey, keyInfo, 32);

  // RFC 8188: CEK & Nonce derivation
  const prk = await hmacSha256Raw(salt, ikm);
  const cek = await hkdfExpandSingle(prk, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpandSingle(prk, enc.encode('Content-Encoding: nonce\0'), 12);

  // Plaintext + record delimiter 0x02
  const payloadBytes = enc.encode(JSON.stringify(payloadObj));
  const paddedPlaintext = concatBytes(payloadBytes, new Uint8Array([2]));

  const aesKey = await crypto.subtle.importKey(
    'raw',
    cek,
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce },
      aesKey,
      paddedPlaintext
    )
  );

  // RFC 8188 aes128gcm header: salt(16) || rs(4) || idlen(1) || keyid(65)
  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, 4096, false);
  const header = concatBytes(salt, rsBytes, new Uint8Array([asPubRaw.length]), asPubRaw);

  return concatBytes(header, ciphertext);
}

async function sendSinglePush(env, sub, payloadObj, vapidKeys) {
  try {
    const authHeader = await createVapidAuthHeader(sub.endpoint, vapidKeys);
    const body = await encryptWebPushPayload(payloadObj, sub.p256dh, sub.auth);

    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        'Authorization': authHeader,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        'TTL': '86400',
        'Urgency': 'high'
      },
      body
    });

    if (res.status === 404 || res.status === 410) {
      try {
        await env.DB.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`).bind(sub.endpoint).run();
      } catch (e) {}
      return { ok: false, expired: true, status: res.status };
    }
    return { ok: res.ok, status: res.status };
  } catch (err) {
    console.error('[push] sendSinglePush error:', err && err.message ? err.message : err);
    return { ok: false, error: String(err) };
  }
}

export async function sendPushToAdmins(env, payloadObj) {
  if (!env || !env.DB) return { sent: 0 };
  try {
    await ensurePushTables(env);
    const { results } = await env.DB.prepare(
      `SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE role = 'admin'`
    ).all();
    if (!results || results.length === 0) return { sent: 0 };

    const vapidKeys = await getOrCreateVapidKeys(env);
    const outcomes = await Promise.all(results.map(sub => sendSinglePush(env, sub, payloadObj, vapidKeys)));
    return { sent: outcomes.filter(o => o.ok).length, total: results.length };
  } catch (err) {
    console.error('[push] sendPushToAdmins error:', err && err.message ? err.message : err);
    return { sent: 0, error: String(err) };
  }
}

export async function sendPushToCustomer(env, customerKeys, payloadObj) {
  if (!env || !env.DB) return { sent: 0 };
  try {
    const rawKeys = Array.isArray(customerKeys) ? customerKeys : [customerKeys];
    const keySet = new Set();
    for (const k of rawKeys) {
      const s = String(k || '').trim();
      if (!s) continue;
      keySet.add(s);
      const stripped = s.replace(/-/g, '');
      if (stripped) keySet.add(stripped);
    }
    if (keySet.size === 0) return { sent: 0 };

    await ensurePushTables(env);
    const keysArr = Array.from(keySet);
    const placeholders = keysArr.map(() => '?').join(',');
    const sql = `
      SELECT endpoint, p256dh, auth
      FROM push_subscriptions
      WHERE role = 'customer'
        AND (
          user_key IN (${placeholders})
          OR replace(user_key, '-', '') IN (${placeholders})
          OR cust_code IN (${placeholders})
        )
    `;
    const { results } = await env.DB.prepare(sql).bind(...keysArr, ...keysArr, ...keysArr).all();
    if (!results || results.length === 0) return { sent: 0 };

    const vapidKeys = await getOrCreateVapidKeys(env);
    const outcomes = await Promise.all(results.map(sub => sendSinglePush(env, sub, payloadObj, vapidKeys)));
    return { sent: outcomes.filter(o => o.ok).length, total: results.length };
  } catch (err) {
    console.error('[push] sendPushToCustomer error:', err && err.message ? err.message : err);
    return { sent: 0, error: String(err) };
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

  // GET: Return VAPID public key for browser PushManager.subscribe()
  if (request.method === 'GET') {
    try {
      const vapidKeys = await getOrCreateVapidKeys(env);
      return new Response(JSON.stringify({ success: true, publicKey: vapidKeys.publicKey }), {
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    } catch (err) {
      return new Response(JSON.stringify({ success: false, error: err.message }), {
        status: 500,
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    }
  }

  // POST: Save / update push subscription for authenticated admin or customer
  if (request.method === 'POST') {
    const authUser = await getAuthUser(request, env);
    if (!authUser) {
      return new Response(JSON.stringify({ success: false, error: 'Unauthorized: กรุณาเข้าสู่ระบบก่อนเปิดการแจ้งเตือน' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    }

    try {
      const data = await request.json();
      const sub = data.subscription || data;
      const endpoint = String(sub.endpoint || '').trim();
      const p256dh = String((sub.keys && sub.keys.p256dh) || sub.p256dh || '').trim();
      const auth = String((sub.keys && sub.keys.auth) || sub.auth || '').trim();

      if (!endpoint || !/^https:\/\//i.test(endpoint) || !p256dh || !auth) {
        return new Response(JSON.stringify({ success: false, error: 'ข้อมูลการสมัครรับแจ้งเตือนไม่ถูกต้อง' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...corsHeaders }
        });
      }

      await ensurePushTables(env);
      const role = authUser.role === 'admin' ? 'admin' : 'customer';
      const userKey = String(authUser.sub || '').trim();
      const custCode = role === 'customer' ? String(authUser.custCode || '').trim() : '';

      await env.DB.prepare(`
        INSERT INTO push_subscriptions (endpoint, role, user_key, cust_code, p256dh, auth, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET
          role = excluded.role,
          user_key = excluded.user_key,
          cust_code = excluded.cust_code,
          p256dh = excluded.p256dh,
          auth = excluded.auth,
          updated_at = excluded.updated_at
      `).bind(endpoint, role, userKey, custCode, p256dh, auth, Date.now()).run();

      return new Response(JSON.stringify({ success: true, message: 'เปิดรับการแจ้งเตือนเรียบร้อยแล้ว' }), {
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    } catch (err) {
      return new Response(JSON.stringify({ success: false, error: err.message }), {
        status: 500,
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    }
  }

  // DELETE: Unsubscribe a device endpoint
  if (request.method === 'DELETE') {
    const authUser = await getAuthUser(request, env);
    if (!authUser) {
      return new Response(JSON.stringify({ success: false, error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    }

    try {
      const data = await request.json().catch(() => ({}));
      const endpoint = String(data.endpoint || '').trim();
      if (endpoint) {
        await ensurePushTables(env);
        await env.DB.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`).bind(endpoint).run();
      }
      return new Response(JSON.stringify({ success: true, message: 'ปิดการแจ้งเตือนเรียบร้อยแล้ว' }), {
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

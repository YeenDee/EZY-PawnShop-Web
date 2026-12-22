/**
 * Cloudflare Pages Function: /api/payment
 * Instant endpoint for customer payment submission and admin approval
 * - Customer token: บังคับสถานะ bill_type = '9' และ bill_stat = '9' (ป้องกันการปลอมสถานะอนุมัติ)
 * - Admin token: อนุญาตให้อัปเดตสถานะเป็น '2' / 'I' (อนุมัติการชำระ)
 * - สุ่มรหัสท้ายชื่อไฟล์สลิป (Unguessable Token) เพื่อป้องกันการไล่เดาชื่อไฟล์สลิปของผู้อื่น (IDOR)
 */

import { sendPushToAdmins, sendPushToCustomer } from './push.js';
import { createNotification } from './notifications.js';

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
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    'Vary': 'Origin'
  };
}

function bufToHex(buffer) {
  return Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');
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
    const pad = b64.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

async function requireUserAuth(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const secret = await getSystemSecret(env);
  const payload = await verifyToken(token, secret);
  if (!payload || (payload.role !== 'customer' && payload.role !== 'admin')) return null;
  return payload;
}

export async function onRequest(context) {
  const { request, env } = context;
  const corsHeaders = getCorsHeaders(request);

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  // POST: Customer submits payment slip or Admin approves payment
  if (request.method === 'POST') {
    if (!env.DB) {
      return new Response(JSON.stringify({ success: false, error: 'D1 binding not found' }), {
        status: 500, headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    }

    const authUser = await requireUserAuth(request, env);
    if (!authUser) {
      return new Response(JSON.stringify({ success: false, error: 'Unauthorized: กรุณาเข้าสู่ระบบก่อนทำรายการชำระเงิน' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      });
    }

    const isAdmin = authUser.role === 'admin';

    try {
      const data = await request.json();
      
      const payments = Array.isArray(data.payments) && data.payments.length > 0
        ? data.payments
        : (data.payment ? [data.payment] : (data.bill_no || data.BillNo ? [data] : []));

      const tickets = Array.isArray(data.tickets) && data.tickets.length > 0
        ? data.tickets
        : (data.ticket ? [data.ticket] : []);

      if (payments.length === 0) {
        return new Response(JSON.stringify({ success: false, error: 'ไม่พบรหัสรับชำระ (BillNo)' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...corsHeaders }
        });
      }

      const mainBillNo = String(payments[0].BillNo || payments[0].bill_no || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!mainBillNo) {
        return new Response(JSON.stringify({ success: false, error: 'รูปแบบรหัสรับชำระไม่ถูกต้อง' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...corsHeaders }
        });
      }

      // สร้างรหัสสุ่ม 8 ไบต์ (16 hex chars) ต่อท้ายชื่อไฟล์สลิปเพื่อป้องกันการไล่เดา URL (IDOR)
      const rndBytes = new Uint8Array(8);
      crypto.getRandomValues(rndBytes);
      const slipToken = bufToHex(rndBytes);

      let r2Warning = null;
      const uploadedCache = new Map();

      async function processSlip(p, bno) {
        const safeBno = String(bno || '').replace(/[^a-zA-Z0-9_-]/g, '');
        let rawSlip = String(p.Slip || p.slip || '');
        if (!rawSlip || rawSlip.length < 200) {
          // กรณีเป็น path เดิมอยู่แล้ว ตรวจสอบว่าเป็น path ที่ปลอดภัยเท่านั้น
          if (rawSlip.startsWith('/Slip/') && !rawSlip.includes('..')) {
            return rawSlip;
          }
          return '';
        }

        if (uploadedCache.has(safeBno)) {
          return uploadedCache.get(safeBno);
        }

        // ตรวจสอบว่าเป็น data URL ของรูปภาพที่อนุญาตเท่านั้น
        if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(rawSlip)) {
          r2Warning = 'รูปแบบไฟล์สลิปไม่ถูกต้อง (รองรับเฉพาะ JPG, PNG, WEBP)';
          return '';
        }

        const fileNameWithToken = `${safeBno}_${slipToken}.jpg`;
        const pathUrl = `/Slip/${fileNameWithToken}`;

        if (env.SLIP_BUCKET) {
          try {
            const base64Data = rawSlip.replace(/^data:image\/\w+;base64,/, '');
            const binaryStr = atob(base64Data);
            const len = binaryStr.length;
            if (len > 10 * 1024 * 1024) {
              r2Warning = 'ขนาดไฟล์สลิปเกิน 10MB';
              return '';
            }
            const bytes = new Uint8Array(len);
            for (let i = 0; i < len; i++) {
              bytes[i] = binaryStr.charCodeAt(i);
            }
            let contentType = 'image/jpeg';
            if (rawSlip.startsWith('data:image/png')) contentType = 'image/png';
            else if (rawSlip.startsWith('data:image/webp')) contentType = 'image/webp';

            await env.SLIP_BUCKET.put(`Slip/${fileNameWithToken}`, bytes, {
              httpMetadata: { contentType }
            });
            uploadedCache.set(safeBno, pathUrl);
            return pathUrl;
          } catch (r2Err) {
            const errMsg = r2Err.message || String(r2Err);
            console.error(`[payment] R2 Upload Error for ${safeBno}: ${errMsg}`);
            r2Warning = `R2 upload failed for ${safeBno}: ${errMsg}`;
            return '';
          }
        }
        return '';
      }

      let d1Error = null;
      const slipUrls = {};

      if (env.DB) {
        try {
          await env.DB.prepare(
            `CREATE TABLE IF NOT EXISTS payments (bill_no TEXT, system_id TEXT, bud_year TEXT, book_no TEXT, doc_no TEXT, bill_type TEXT, bill_date TEXT, slip TEXT, id TEXT, PRIMARY KEY (bill_no, system_id, bud_year, book_no, doc_no))`
          ).run();

          await env.DB.prepare(
            `CREATE TABLE IF NOT EXISTS tickets (system_id TEXT, bud_year TEXT, book_no TEXT, doc_no TEXT, bill_stat TEXT, bill_type TEXT, bill_date TEXT, bill_no TEXT, asstotal TEXT, month_total TEXT, month_int TEXT, totalint TEXT, app_date TEXT, exp_date TEXT, model TEXT, id TEXT, cust_code TEXT, PRIMARY KEY (system_id, bud_year, book_no, doc_no))`
          ).run();

          try { await env.DB.prepare(`ALTER TABLE tickets ADD COLUMN bill_stat TEXT`).run(); } catch(e){}
          try { await env.DB.prepare(`ALTER TABLE tickets ADD COLUMN bill_type TEXT`).run(); } catch(e){}
          try { await env.DB.prepare(`ALTER TABLE tickets ADD COLUMN bill_date TEXT`).run(); } catch(e){}
          try { await env.DB.prepare(`ALTER TABLE tickets ADD COLUMN bill_no TEXT`).run(); } catch(e){}

          try {
            const pkInfo = await env.DB.prepare(`PRAGMA table_info(payments)`).all();
            const pkCols = (pkInfo.results || []).filter(c => c.pk > 0);
            if (pkCols.length === 1 && pkCols[0].name === 'bill_no') {
              await env.DB.batch([
                env.DB.prepare(`CREATE TABLE IF NOT EXISTS payments_v2 (bill_no TEXT, system_id TEXT, bud_year TEXT, book_no TEXT, doc_no TEXT, bill_type TEXT, bill_date TEXT, slip TEXT, id TEXT, PRIMARY KEY (bill_no, system_id, bud_year, book_no, doc_no))`),
                env.DB.prepare(`INSERT OR IGNORE INTO payments_v2 SELECT * FROM payments`),
                env.DB.prepare(`DROP TABLE payments`),
                env.DB.prepare(`ALTER TABLE payments_v2 RENAME TO payments`)
              ]);
            }
          } catch(migErr) {}

          const payStmts = [];
          for (const p of payments) {
            const bno = String(p.BillNo || p.bill_no || '').replace(/[^a-zA-Z0-9_-]/g, '');
            if (!bno) continue;
            const slipUrl = await processSlip(p, bno);
            if (slipUrl) slipUrls[bno] = slipUrl;

            // ป้องกันการปลอมสถานะ: ลูกค้าส่งได้เฉพาะ '9' (รอตรวจสอบ) เท่านั้น! เฉพาะ Admin จึงตั้งเป็น '2' หรือ '0' (ยกเลิก) ได้
            let bType = '9';
            if (isAdmin) {
              const rawType = p.BillType !== undefined && p.BillType !== null ? p.BillType : p.bill_type;
              bType = (rawType !== undefined && rawType !== null && rawType !== '') ? String(rawType) : '2';
            }
            const ownerId = isAdmin ? String(p.Id || p.id || '') : String(authUser.sub || p.Id || p.id || '');

            payStmts.push(
              env.DB.prepare(
                `UPDATE payments SET bill_type = ?, bill_date = CASE WHEN ? != '' THEN ? ELSE bill_date END WHERE bill_no = ?`
              ).bind(bType, String(p.BillDate || p.bill_date || ''), String(p.BillDate || p.bill_date || ''), bno)
            );
            payStmts.push(
              env.DB.prepare(
                `INSERT OR REPLACE INTO payments (bill_no,system_id,bud_year,book_no,doc_no,bill_type,bill_date,slip,id) VALUES(?,?,?,?,?,?,?,?,?)`
              ).bind(
                bno,
                String(p.SystemID || p.system_id || ''),
                String(p.BudYear || p.bud_year || ''),
                String(p.BookNo || p.book_no || ''),
                String(p.DocNo || p.doc_no || ''),
                bType,
                String(p.BillDate || p.bill_date || ''),
                slipUrl,
                ownerId
              )
            );
          }

          for (const t of tickets) {
            if (!t.DocNo && !t.doc_no) continue;
            const bno = (t.BillNo !== undefined && t.BillNo !== null) ? String(t.BillNo).replace(/[^a-zA-Z0-9_-]/g, '') : ((t.bill_no !== undefined && t.bill_no !== null) ? String(t.bill_no).replace(/[^a-zA-Z0-9_-]/g, '') : mainBillNo);
            const bdate = (t.BillDate !== undefined && t.BillDate !== null) ? String(t.BillDate) : ((t.bill_date !== undefined && t.bill_date !== null) ? String(t.bill_date) : '');
            const sysId = String(t.SystemID || t.system_id || '');
            const budYr = String(t.BudYear || t.bud_year || '');
            const bookNo = String(t.BookNo || t.book_no || '');
            const docNo = String(t.DocNo || t.doc_no || '');

            // ป้องกันการปลอมสถานะตั๋ว: ลูกค้าตั้งได้เฉพาะ '9' (รอตรวจสอบ) เท่านั้น
            const tBillStat = isAdmin ? (t.BillStat !== undefined && t.BillStat !== null ? String(t.BillStat) : (t.bill_stat !== undefined && t.bill_stat !== null ? String(t.bill_stat) : 'I')) : '9';
            const tBillType = isAdmin ? (t.BillType !== undefined && t.BillType !== null ? String(t.BillType) : (t.bill_type !== undefined && t.bill_type !== null ? String(t.bill_type) : '2')) : '9';

            if (isAdmin) {
              payStmts.push(
                env.DB.prepare(
                  `UPDATE tickets SET bill_stat=?, bill_type=?, bill_date=?, bill_no=? WHERE system_id=? AND bud_year=? AND book_no=? AND doc_no=?`
                ).bind(tBillStat, tBillType, bdate, bno, sysId, budYr, bookNo, docNo)
              );
            } else {
              // ตรวจสอบความเป็นเจ้าของตั๋วสำหรับลูกค้า
              const custId = String(authUser.sub || '');
              const custCode = String(authUser.custCode || custId);
              payStmts.push(
                env.DB.prepare(
                  `UPDATE tickets SET bill_stat='9', bill_type='9', bill_date=?, bill_no=?
                   WHERE system_id=? AND bud_year=? AND book_no=? AND doc_no=?
                   AND (id=? OR cust_code=? OR replace(id,'-','')=replace(?,'-',''))`
                ).bind(bdate, bno, sysId, budYr, bookNo, docNo, custId, custCode, custId)
              );
            }
          }

          if (payStmts.length > 0) {
            await env.DB.batch(payStmts);
          }
        } catch (dbErr) {
          console.error('D1 Payment Insert Error:', dbErr);
          d1Error = dbErr.message || String(dbErr);
        }
      }

      let kvError = null;
      if (env.PAWNSHOP_KV) {
        try {
          const raw = await env.PAWNSHOP_KV.get('db_sync_latest');
          let prev = {};
          if (raw) { try { prev = JSON.parse(raw); } catch(e){} }
          let curPayments = (prev.payments || []).map(cp => {
            const c = { ...cp }; delete c.Slip; delete c.slip; return c;
          });
          for (const p of payments) {
            const bno   = String(p.BillNo   || p.bill_no   || '').replace(/[^a-zA-Z0-9_-]/g, '');
            const sysId = String(p.SystemID || p.system_id || '');
            const docNo = String(p.DocNo    || p.doc_no    || '');
            const enforcedType = isAdmin ? String(p.BillType || p.bill_type || '2') : '9';
            const pKV = { ...p, BillType: enforcedType, bill_type: enforcedType };
            delete pKV.Slip;
            delete pKV.slip;
            const idx = curPayments.findIndex(cp =>
              String(cp.BillNo   || cp.bill_no)   === bno &&
              String(cp.SystemID || cp.system_id) === sysId &&
              String(cp.DocNo    || cp.doc_no)    === docNo
            );
            if (idx > -1) curPayments[idx] = pKV;
            else curPayments.push(pKV);
          }
          prev.payments = curPayments;
          const kvPayload = JSON.stringify(prev);
          await env.PAWNSHOP_KV.put('db_sync_latest', kvPayload);
        } catch (kvErr) {
          console.error('[payment] KV put error:', kvErr);
          kvError = kvErr.message || String(kvErr);
        }
      }

      const mainSlipUrl = slipUrls[mainBillNo] || '';

      // ส่งการแจ้งเตือน Web Push และบันทึกแจ้งเตือนในระบบ (ไม่ให้ error กระทบการบันทึกหลัก)
      if (!d1Error && env.DB) {
        const formatTicketDetailLine = (row) => {
          if (!row) return '';
          const bookNo = String(row.book_no || row.BookNo || '').trim();
          const docNo = String(row.doc_no || row.DocNo || '').trim();
          const model = String(row.model || row.Model || '').trim();
          const rawAmt = row.asstotal !== undefined && row.asstotal !== null && row.asstotal !== ''
            ? row.asstotal
            : (row.AssTotal !== undefined && row.AssTotal !== null && row.AssTotal !== '' ? row.AssTotal : '');
          const numAmt = Number(String(rawAmt).replace(/,/g, ''));
          const amtText = rawAmt !== '' && !Number.isNaN(numAmt)
            ? `${numAmt.toLocaleString('en-US')} บาท`
            : '';
          const parts = [];
          if (bookNo) parts.push(`เล่มที่ ${bookNo}`);
          if (docNo) parts.push(`เลขที่ ${docNo}`);
          if (model) parts.push(model);
          if (amtText) parts.push(amtText);
          return parts.join(' ');
        };

        const lookupTicketInfo = async (item) => {
          const sysId = String(item.SystemID || item.system_id || '').trim();
          const budYr = String(item.BudYear || item.bud_year || '').trim();
          const bookNo = String(item.BookNo || item.book_no || '').trim();
          const docNo = String(item.DocNo || item.doc_no || '').trim();
          let row = null;
          if (docNo) {
            try {
              row = await env.DB.prepare(
                `SELECT id, cust_code, book_no, doc_no, model, asstotal
                 FROM tickets
                 WHERE system_id = ? AND bud_year = ? AND book_no = ? AND doc_no = ?
                 LIMIT 1`
              ).bind(sysId, budYr, bookNo, docNo).first();
            } catch (e) {}
          }
          return {
            id: (row && row.id) || item.Id || item.id || '',
            cust_code: (row && row.cust_code) || item.CustCode || item.cust_code || '',
            book_no: (row && row.book_no) || bookNo,
            doc_no: (row && row.doc_no) || docNo,
            model: (row && row.model) || item.Model || item.model || '',
            asstotal: (row && row.asstotal !== undefined && row.asstotal !== null && row.asstotal !== '')
              ? row.asstotal
              : (item.AssTotal !== undefined ? item.AssTotal : (item.asstotal !== undefined ? item.asstotal : ''))
          };
        };

        const pushTask = (async () => {
          try {
            if (!isAdmin) {
              // ลูกค้าส่งสลิปชำระเงินใหม่ (สถานะ 9) → แจ้งเตือนแอดมินทุกคนทุก Level ที่เปิดแจ้งเตือนไว้
              const custName = String(authUser.name || '').trim();
              const sourceList = tickets.length > 0 ? tickets : payments;
              const ticketCount = sourceList.length;
              const detailLines = [];
              const seenKeys = new Set();
              for (const item of sourceList) {
                const k = `${item.SystemID || item.system_id || ''}|${item.BudYear || item.bud_year || ''}|${item.BookNo || item.book_no || ''}|${item.DocNo || item.doc_no || ''}`;
                if (seenKeys.has(k)) continue;
                seenKeys.add(k);
                const info = await lookupTicketInfo(item);
                const line = formatTicketDetailLine(info);
                if (line) detailLines.push(line);
              }
              const detailSuffix = detailLines.length > 0 ? ` ${detailLines.join(', ')}` : '';
              const bodyText = custName
                ? `${custName} ส่งสลิปเลขที่ ${mainBillNo} (${ticketCount} ตั๋ว)${detailSuffix}`
                : `มีสลิปชำระดอกเบี้ยใหม่ เลขที่ ${mainBillNo} (${ticketCount} ตั๋ว)${detailSuffix}`;
              const unreadCount = await createNotification(env, {
                role: 'admin',
                userKey: 'ALL',
                title: 'มีหลักฐานสลิปชำระเงินใหม่',
                body: bodyText,
                billNo: mainBillNo
              });
              await sendPushToAdmins(env, {
                title: 'มีหลักฐานสลิปชำระเงินใหม่',
                body: bodyText,
                url: '/',
                tag: `slip-${mainBillNo}`,
                unread_count: unreadCount
              });
            } else {
              // แอดมินอนุมัติ (เฉพาะสถานะ '2') → แจ้งเตือนเฉพาะลูกค้ารายนั้นๆ
              const approvedPayments = payments.filter(p => {
                const rawType = p.BillType !== undefined && p.BillType !== null ? p.BillType : p.bill_type;
                const bType = (rawType !== undefined && rawType !== null && rawType !== '') ? String(rawType) : '2';
                return bType === '2';
              });

              if (approvedPayments.length > 0) {
                const customerGroups = new Map();
                for (const p of approvedPayments) {
                  const bno = String(p.BillNo || p.bill_no || mainBillNo).replace(/[^a-zA-Z0-9_-]/g, '');
                  const keys = new Set();
                  const pid = String(p.Id || p.id || '').trim();
                  if (pid) keys.add(pid);

                  const ticketInfo = await lookupTicketInfo(p);
                  if (ticketInfo.id) keys.add(String(ticketInfo.id).trim());
                  if (ticketInfo.cust_code) keys.add(String(ticketInfo.cust_code).trim());

                  // ค้นหา id / cust_code เพิ่มเติมจาก D1 ด้วย bill_no เผื่อยังหาไม่เจอ
                  if (keys.size === 0 && bno) {
                    try {
                      const row = await env.DB.prepare(
                        `SELECT t.id, t.cust_code, t.book_no, t.doc_no, t.model, t.asstotal FROM tickets t WHERE t.bill_no = ? LIMIT 1`
                      ).bind(bno).first();
                      if (row) {
                        if (row.id) keys.add(String(row.id).trim());
                        if (row.cust_code) keys.add(String(row.cust_code).trim());
                        if (!ticketInfo.book_no && row.book_no) ticketInfo.book_no = row.book_no;
                        if (!ticketInfo.doc_no && row.doc_no) ticketInfo.doc_no = row.doc_no;
                        if (!ticketInfo.model && row.model) ticketInfo.model = row.model;
                        if (!ticketInfo.asstotal && row.asstotal) ticketInfo.asstotal = row.asstotal;
                      }
                    } catch (lookupErr) {}
                  }

                  const groupKey = Array.from(keys).sort().join('|');
                  if (!groupKey) continue;
                  if (!customerGroups.has(groupKey)) {
                    customerGroups.set(groupKey, { keys: Array.from(keys), bills: new Set(), details: [], seenDetail: new Set(), count: 0 });
                  }
                  const grp = customerGroups.get(groupKey);
                  if (bno) grp.bills.add(bno);
                  const dLine = formatTicketDetailLine(ticketInfo);
                  if (dLine && !grp.seenDetail.has(dLine)) {
                    grp.seenDetail.add(dLine);
                    grp.details.push(dLine);
                  }
                  grp.count += 1;
                }

                for (const grp of customerGroups.values()) {
                  const billList = Array.from(grp.bills).slice(0, 2).join(', ');
                  const detailSuffix = grp.details.length > 0 ? ` ${grp.details.join(', ')}` : '';
                  const bodyText = billList
                    ? `รายการชำระดอกเบี้ยเลขที่ ${billList} (${grp.count} ตั๋ว)${detailSuffix} ได้รับการอนุมัติแล้ว`
                    : `รายการชำระดอกเบี้ยของท่าน (${grp.count} ตั๋ว)${detailSuffix} ได้รับการอนุมัติแล้ว`;
                  const unreadCount = await createNotification(env, {
                    role: 'customer',
                    userKey: grp.keys[0] || '',
                    custCode: grp.keys[1] || '',
                    title: 'อนุมัติการชำระดอกเบี้ยแล้ว',
                    body: bodyText,
                    billNo: Array.from(grp.bills)[0] || ''
                  });
                  await sendPushToCustomer(env, grp.keys, {
                    title: 'อนุมัติการชำระดอกเบี้ยแล้ว',
                    body: bodyText,
                    url: '/',
                    tag: `approve-${Array.from(grp.bills)[0] || Date.now()}`,
                    unread_count: unreadCount
                  });
                }
              }
            }
          } catch (pushErr) {
            console.error('[payment] push notification error:', pushErr && pushErr.message ? pushErr.message : pushErr);
          }
        })();

        if (typeof context.waitUntil === 'function') {
          context.waitUntil(pushTask);
        } else {
          await pushTask;
        }
      }

      return new Response(JSON.stringify({
        success: !d1Error,
        message: d1Error
          ? `เกิดข้อผิดพลาดในการบันทึก D1 Database: ${d1Error}`
          : `บันทึกรายการชำระเงิน ${mainBillNo} (${payments.length} รายการ) ขึ้น Cloudflare สำเร็จ`,
        bill_no: mainBillNo,
        slip_url: r2Warning ? '' : mainSlipUrl,
        slip_urls: r2Warning ? {} : slipUrls,
        count: payments.length,
        d1_error: d1Error || undefined,
        kv_warning: kvError ? `KV sync warning: ${kvError}` : undefined,
        r2_warning: r2Warning || undefined
      }), {
        status: d1Error ? 500 : 200,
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

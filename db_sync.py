#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
EZY Pawnshop 2006 - CLI Database Sync & Backup Tool
This utility connects to the local MySQL pawnshop database, filters active transactions, 
and uploads sync data and daily backup zip files to Cloudflare Storage.
"""

import os
import sys
import datetime
import decimal
import ssl
import urllib.request
import urllib.error
import json
import zipfile

try:
    if sys.stdout is None:
        sys.stdout = open(os.devnull, 'w', encoding='utf-8')
    elif hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    if sys.stderr is None:
        sys.stderr = open(os.devnull, 'w', encoding='utf-8')
    elif hasattr(sys.stderr, 'reconfigure'):
        sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

BASE_DIR = os.path.dirname(os.path.abspath(sys.executable)) if getattr(sys, 'frozen', False) else os.path.dirname(os.path.abspath(__file__))

# ใช้ SSL Context มาตรฐานที่ตรวจสอบใบรับรอง (รวมทั้ง Windows OS Store และ certifi)
def _create_ssl_context():
    ctx = ssl.create_default_context()
    try:
        import certifi
        ctx.load_verify_locations(cafile=certifi.where())
    except Exception:
        pass
    return ctx

_ssl_ctx = _create_ssl_context()

# Custom JSON encoder: แปลง datetime / Decimal / bytes จาก MySQL -> string
class MySQLJSONEncoder(json.JSONEncoder):
    def default(self, obj):
        if isinstance(obj, (datetime.datetime, datetime.date)):
            return obj.strftime('%Y-%m-%d %H:%M:%S') if isinstance(obj, datetime.datetime) else obj.strftime('%Y-%m-%d')
        if isinstance(obj, decimal.Decimal):
            return str(obj)
        if isinstance(obj, bytes):
            try:
                return obj.decode('utf-8')
            except Exception:
                return obj.decode('tis620', errors='replace')
        return super().default(obj)

def sanitize_rows(rows):
    """แปลงทุก field ใน list of dict ให้เป็น JSON-serializable (str/int/float/None)"""
    result = []
    for row in rows:
        clean = {}
        for k, v in row.items():
            if isinstance(v, (datetime.datetime, datetime.date)):
                clean[k] = v.strftime('%Y-%m-%d %H:%M:%S') if isinstance(v, datetime.datetime) else v.strftime('%Y-%m-%d')
            elif isinstance(v, decimal.Decimal):
                clean[k] = str(v)
            elif isinstance(v, bytes):
                try:
                    val_str = v.decode('utf-8')
                except Exception:
                    val_str = v.decode('tis620', errors='replace')
                clean[k] = ' '.join(val_str.split()).strip() if k == 'Name' else val_str
            elif k == 'Name' and isinstance(v, str):
                # ตัดช่องว่างซ้ำและช่องว่างท้ายชื่อออกอย่างสมบูรณ์ (.strip())
                clean[k] = ' '.join(v.split()).strip()
            else:
                clean[k] = v
        result.append(clean)
    return result

# ==================== CONFIGURATION ====================
import configparser as _cp

def _load_config():
    """อ่านค่า config ทั้งหมดจาก option.ini (MySQL + Cloudflare)
    ถ้าไม่มีไฟล์หรือไม่มี key จะใช้ค่า fallback ที่กำหนดไว้"""
    ini_path = os.path.join(BASE_DIR, 'option.ini')
    cfg = _cp.ConfigParser()
    if os.path.exists(ini_path):
        try:
            cfg.read(ini_path, encoding='utf-8')
            print(f"[*] โหลด config จาก: {ini_path}")
        except Exception as e:
            print(f"[!] อ่าน option.ini ไม่ได้: {e} — ใช้ค่า default")
    else:
        print(f"[!] ไม่พบ option.ini ที่ {ini_path} — ใช้ค่า default")

    # ── MySQL ───────────────────────────────────────────
    mysql = {
        'host':     cfg.get('mysql', 'host',     fallback=''),
        'user':     cfg.get('mysql', 'user',     fallback=''),
        'password': cfg.get('mysql', 'password', fallback=''),
        'database': cfg.get('mysql', 'database', fallback=''),
    }

    # ── Cloudflare ──────────────────────────────────────
    # ลำดับการอ่าน token: option.ini → Environment Variable → fallback
    cf_token = (
        cfg.get('cloudflare', 'api_token',  fallback='').strip() or
        os.environ.get('CF_API_TOKEN', '').strip() or
        'PUT_YOUR_CLOUDFLARE_API_TOKEN_HERE'
    )
    sync_secret = (
        cfg.get('cloudflare', 'sync_secret', fallback='').strip() or
        os.environ.get('CF_SYNC_SECRET', '').strip() or
        '9f4a8c2e7b1d6f3a5c8e0b2d4f6a8c1e3b5d7f9a2c4e6b8d0f1a3c5e7b9d2f4a'
    )
    cloud_url = (
        cfg.get('cloudflare', 'cloud_url', fallback='').strip().rstrip('/') or
        os.environ.get('CF_CLOUD_URL', '').strip().rstrip('/') or
        'https://EZY-Pawnshop2006.rainbow-ocean.site'
    )
    cf = {
        'account_id':   cfg.get('cloudflare', 'account_id',   fallback='').strip(),
        'api_token':    cf_token,
        'kv_namespace': cfg.get('cloudflare', 'kv_namespace', fallback='').strip(),
        'sync_secret':  sync_secret,
        'cloud_url':    cloud_url,
    }

    return mysql, cf

_MYSQL_CFG, _CF_CFG = _load_config()

# MySQL Server Settings — อ่านจาก option.ini [mysql]
MYSQL_HOST     = _MYSQL_CFG['host']
MYSQL_USER     = _MYSQL_CFG['user']
MYSQL_PASSWORD = _MYSQL_CFG['password']
MYSQL_DB       = _MYSQL_CFG['database']

# Cloudflare Configuration — อ่านจาก option.ini [cloudflare]
CF_ACCOUNT_ID   = _CF_CFG['account_id']
CF_API_TOKEN    = _CF_CFG['api_token']
CF_KV_NAMESPACE = _CF_CFG['kv_namespace']
CF_SYNC_SECRET  = _CF_CFG['sync_secret']
CF_CLOUD_URL    = _CF_CFG['cloud_url']
CF_R2_ENDPOINT  = f'https://{CF_ACCOUNT_ID}.r2.cloudflarestorage.com'
CF_R2_BUCKET    = 'ezy-pawnshop-backups'

# Local System Paths
LOCAL_DB_DIR = (
    r"S:\AppServ\MySQL\data\PawnShop"     if os.path.exists(r"S:\AppServ\MySQL\data\PawnShop") else
    r"D:\AppServ\MySQL\data\PawnShop"     if os.path.exists(r"D:\AppServ\MySQL\data\PawnShop") else
    r"S:\server\AppServ\MySQL\data\Pawnshop"
)
LOCAL_BACKUP_DIR = (
    r"S:\Backup" if os.path.exists(r"S:\Backup") else
    r"d:\backup" if os.path.exists(r"d:\backup") else
    r"D:\Backup"
)
# =======================================================


def fetch_cloud_config():
    """ดึงการตั้งค่าจาก Cloudflare D1 /api/config เพื่อไม่ให้ค่า bank_acc_name, bank_name ถูก hardcode ทับ"""
    endpoints = [f"{CF_CLOUD_URL}/api/config"]
    if 'ezy-pawnshop2006.rainbow-ocean.site' in CF_CLOUD_URL.lower():
        endpoints.append("https://ezy-pawnshop-web.pages.dev/api/config")
    for url in endpoints:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "EZY-PawnShop-Sync/1.0"})
            with urllib.request.urlopen(req, timeout=10, context=_ssl_ctx) as resp:
                data = json.loads(resp.read().decode('utf-8'))
                if data and data.get('success') and data.get('config'):
                    cfg = data['config']
                    print(f"[+] โหลดการตั้งค่าจาก Cloudflare D1 สำเร็จ: {cfg.get('shop_name', '')} ({cfg.get('bank_name', '')})")
                    return cfg
        except Exception as e:
            pass
    print("[!] ไม่สามารถดึง config จาก Cloudflare ได้ — ใช้ค่ามาตรฐาน")
    return {
        "shop_name": "โรงรับจำนำ อีซี่ Pawnshop 2006",
        "bank_name": "ธนาคารกสิกรไทย",
        "bank_logo": "KB",
        "bank_color": "#178e3d",
        "bank_acc": "026-8-91256-0",
        "bank_acc_name": "บ. อีซี่ โรงรับจำนำ 2006",
        "system_id": 3
    }

def get_mysql_connection(custom_pass=None):
    """Attempts to connect to MySQL database via PyMySQL or mysql.connector."""
    pwd = custom_pass if custom_pass is not None else MYSQL_PASSWORD
    
    # 1. Try PyMySQL driver (supports legacy AppServ MySQL 4.0/4.1/5.0 old_passwords)
    try:
        import pymysql
        conn = pymysql.connect(
            host=MYSQL_HOST,
            user=MYSQL_USER,
            password=pwd,
            database=MYSQL_DB,
            charset='tis620',
            use_unicode=True,
            cursorclass=pymysql.cursors.DictCursor
        )
        return conn
    except Exception as e1:
        print(f"[!] PyMySQL ไม่สามารถเชื่อมต่อได้: {e1}")

    # 2. Try PyMySQL with ssl_disabled and no_auth_plugin (for very old MySQL)
    try:
        import pymysql
        conn = pymysql.connect(
            host=MYSQL_HOST,
            user=MYSQL_USER,
            password=pwd,
            database=MYSQL_DB,
            charset='tis620',
            use_unicode=True,
            cursorclass=pymysql.cursors.DictCursor,
            ssl_disabled=True
        )
        return conn
    except Exception as e2:
        print(f"[!] PyMySQL (ssl_disabled) ล้มเหลว: {e2}")

    # 3. Try mysql.connector driver
    try:
        import mysql.connector
        conn = mysql.connector.connect(
            host=MYSQL_HOST,
            user=MYSQL_USER,
            password=pwd,
            database=MYSQL_DB,
            charset='tis620',
            auth_plugin='mysql_native_password'
        )
        return conn
    except Exception as e3:
        print(f"\n[!] ไม่สามารถเชื่อมต่อ MySQL เซิร์ฟเวอร์ได้ด้วย driver ทุกตัว: {e3}")
        return None

def upload_to_cloudflare_kv(key, data_str):
    """Uploads synced customer & ticket JSON payload to Cloudflare KV & Pages Function API."""
    # ลอง KV API ก่อน (ถ้า token ยังใช้ได้)
    if CF_KV_NAMESPACE and CF_KV_NAMESPACE != 'pawnshop_kv_namespace' and CF_API_TOKEN and 'PUT_YOUR' not in CF_API_TOKEN:
        url = f"https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT_ID}/storage/kv/namespaces/{CF_KV_NAMESPACE}/values/{key}"
        headers = {
            "Authorization": f"Bearer {CF_API_TOKEN}",
            "Content-Type": "application/json"
        }
        try:
            print(f"[*] กำลังส่งข้อมูลไปยัง Cloudflare KV API key: {key}...")
            req = urllib.request.Request(url, data=data_str.encode('utf-8'), headers=headers, method='PUT')
            with urllib.request.urlopen(req, timeout=30, context=_ssl_ctx) as response:
                res_body = response.read().decode('utf-8')
                print(f"[+] ส่งข้อมูลตั๋วและลูกค้าขึ้น Cloudflare KV API สำเร็จ! Response: {res_body}")
                return True, res_body
        except Exception as e:
            print(f"[!] Cloudflare KV API ล้มเหลว: {e}")
            print(f"    (token อาจหมดอายุ — จะสลับไปใช้วิธี chunked POST แทน)")

    return False, "KV upload failed"

SYNC_PROGRESS = {
    "active": False,
    "table": "",
    "total": 0,
    "loaded": 0,
    "done": False,
    "error": None
}

def upload_chunked_to_pages(customers_data, tickets_data, payments_data=None, clear_tables=True):
    """ส่งข้อมูลแบบ chunk เล็กๆ ผ่าน POST /api/sync ไปยัง Pages Function โดยตรง
    แต่ละ chunk มีขนาดไม่เกิน 100 records เพื่อไม่ให้โดน Cloudflare WAF/body size limit"""
    global SYNC_PROGRESS
    if payments_data is None:
        payments_data = []
        
    CHUNK_SIZE = 100
    endpoints = [f"{CF_CLOUD_URL}/api/sync"]
    if 'ezy-pawnshop2006.rainbow-ocean.site' in CF_CLOUD_URL.lower():
        endpoints.append("https://ezy-pawnshop-web.pages.dev/api/sync")
    
    # เลือก endpoint ที่ใช้งานได้
    working_ep = None
    sync_headers = {
        "Content-Type": "application/json",
        "User-Agent": "EZY-PawnShop-Sync/1.0",
        "X-Sync-Secret": CF_SYNC_SECRET
    }
    for ep in endpoints:
        try:
            test_payload = json.dumps({"customers": [], "tickets": [], "payments": [], "sync_time": "test"}, ensure_ascii=False)
            req = urllib.request.Request(ep, data=test_payload.encode('utf-8'), 
                headers=sync_headers, method='POST')
            with urllib.request.urlopen(req, timeout=15, context=_ssl_ctx) as resp:
                working_ep = ep
                print(f"[+] เชื่อมต่อ {ep} สำเร็จ")
                break
        except Exception as e:
            print(f"[!] ทดสอบ {ep}: {e}")
    
    if not working_ep:
        print("[!] ไม่สามารถเชื่อมต่อ Pages Function ได้ทุก endpoint")
        SYNC_PROGRESS["error"] = "Cannot connect to Pages Function"
        SYNC_PROGRESS["active"] = False
        return False
    
    def post_chunk(payload_dict):
        data_str = json.dumps(payload_dict, ensure_ascii=False, cls=MySQLJSONEncoder)
        req = urllib.request.Request(working_ep, data=data_str.encode('utf-8'),
            headers=sync_headers, method='POST')
        with urllib.request.urlopen(req, timeout=60, context=_ssl_ctx) as resp:
            return json.loads(resp.read().decode('utf-8'))
    
    total_sent = 0
    total_items = len(customers_data) + len(tickets_data) + len(payments_data)
    is_first_chunk = clear_tables
    
    # ส่ง Customers ทีละ chunk
    SYNC_PROGRESS["active"] = True
    SYNC_PROGRESS["table"] = "customer"
    SYNC_PROGRESS["total"] = len(customers_data)
    SYNC_PROGRESS["loaded"] = 0
    SYNC_PROGRESS["done"] = False
    SYNC_PROGRESS["error"] = None

    for i in range(0, max(1, len(customers_data)), CHUNK_SIZE):
        chunk = customers_data[i:i+CHUNK_SIZE]
        if not chunk:
            continue
        try:
            post_chunk({
                "customers": chunk,
                "tickets": [],
                "payments": [],
                "clear_tables": is_first_chunk,
                "sync_time": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            })
            is_first_chunk = False
            total_sent += len(chunk)
            loaded_count = min(i+CHUNK_SIZE, len(customers_data))
            SYNC_PROGRESS["loaded"] = loaded_count
            print(f"    ลูกค้า {loaded_count:,}/{len(customers_data):,} ({total_sent:,}/{total_items:,})")
        except Exception as e:
            print(f"    [!] chunk ลูกค้า {i}-{i+CHUNK_SIZE} error: {e}")
            SYNC_PROGRESS["error"] = str(e)
            SYNC_PROGRESS["active"] = False
            return False
    
    # ส่ง Tickets ทีละ chunk
    SYNC_PROGRESS["table"] = "tickets"
    SYNC_PROGRESS["total"] = len(tickets_data)
    SYNC_PROGRESS["loaded"] = 0

    for i in range(0, max(1, len(tickets_data)), CHUNK_SIZE):
        chunk = tickets_data[i:i+CHUNK_SIZE]
        if not chunk:
            continue
        try:
            post_chunk({
                "customers": [],
                "tickets": chunk,
                "payments": [],
                "clear_tables": is_first_chunk,
                "sync_time": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            })
            is_first_chunk = False
            total_sent += len(chunk)
            loaded_count = min(i+CHUNK_SIZE, len(tickets_data))
            SYNC_PROGRESS["loaded"] = loaded_count
            print(f"    ตั๋วจำนำ {loaded_count:,}/{len(tickets_data):,} ({total_sent:,}/{total_items:,})")
        except Exception as e:
            print(f"    [!] chunk ตั๋ว {i}-{i+CHUNK_SIZE} error: {e}")
            SYNC_PROGRESS["error"] = str(e)
            SYNC_PROGRESS["active"] = False
            return False
    
    # ส่ง Payments ทีละ chunk (ถ้ามี)
    if payments_data:
        SYNC_PROGRESS["table"] = "payments"
        SYNC_PROGRESS["total"] = len(payments_data)
        SYNC_PROGRESS["loaded"] = 0
        for i in range(0, len(payments_data), CHUNK_SIZE):
            chunk = payments_data[i:i+CHUNK_SIZE]
            try:
                post_chunk({"customers": [], "tickets": [], "payments": chunk, "sync_time": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")})
                total_sent += len(chunk)
                loaded_count = min(i+CHUNK_SIZE, len(payments_data))
                SYNC_PROGRESS["loaded"] = loaded_count
                print(f"    การชำระ {loaded_count:,}/{len(payments_data):,} ({total_sent:,}/{total_items:,})")
            except Exception as e:
                print(f"    [!] chunk ชำระ {i}-{i+CHUNK_SIZE} error: {e}")
                SYNC_PROGRESS["error"] = str(e)
                SYNC_PROGRESS["active"] = False
                return False
    
    SYNC_PROGRESS["done"] = True
    SYNC_PROGRESS["active"] = False
    return True
    
    return True

def run_db_sync(mock_mode=False):
    """Queries customer and ticket tables, filters bill_stat = 'N', and uploads."""
    print("\n" + "="*50)
    print(" เริ่มต้นกระบวนการส่งข้อมูลขึ้น Cloud (Cloud Sync)")
    print("="*50)
    
    customers_data = []
    tickets_data = []
    
    if not mock_mode:
        conn = get_mysql_connection()
        if conn is None:
            print("[!] การเชื่อมต่อล้มเหลว จะสลับเข้าสู่โหมดทดสอบ (Mock Mode) อัตโนมัติ...")
            mock_mode = True
        else:
            try:
                cursor = conn.cursor()
                
                # Query 1: Get active tickets where bill_stat = 'N'
                # MySQL real columns: SystemID, bud_year, book_no, doc_no, bill_stat, ass_total, month_tot, month_int, tot_int, app_date, bill_expired, model, cust_code
                print("[*] ดึงข้อมูลจากตาราง ticket (เฉพาะ bill_stat = 'N')...")
                cursor.execute("""
                    SELECT 
                        SystemID   AS SystemID,
                        bud_year   AS BudYear,
                        book_no    AS BookNo,
                        doc_no     AS DocNo,
                        bill_stat  AS BillStat,
                        ass_total  AS Asstotal,
                        month_tot  AS MonthTotal,
                        month_int  AS MonthInt,
                        tot_int    AS Totalint,
                        app_date   AS AppDate,
                        bill_expired AS ExpDate,
                        model      AS Model,
                        cust_code  AS CustCode,
                        cust_code  AS Id
                    FROM ticket WHERE bill_stat = 'N'
                """)
                rows = cursor.fetchall()
                
                # Convert rows to list of dicts (handle both dict cursor and tuple cursor)
                if rows and isinstance(rows[0], dict):
                    tickets_data = rows
                elif rows and cursor.description:
                    cols = [d[0] for d in cursor.description]
                    tickets_data = [dict(zip(cols, r)) for r in rows]
                else:
                    tickets_data = []
                print(f"    พบตั๋วจำนำปกติ (N) จำนวน {len(tickets_data)} รายการ")
                
                if tickets_data:
                    # รวบรวม cust_code ที่ไม่ซ้ำจาก ticket
                    active_cust_codes = list(set([t.get('CustCode') or t.get('Id') or '' for t in tickets_data if (t.get('CustCode') or t.get('Id'))]))
                    
                    # Query 2: ดึงข้อมูลลูกค้า
                    # MySQL: cust_code = internal link, card_no = เลขบัตรประชาชน (ใช้ Login)
                    print("[*] ดึงข้อมูลจากตาราง customer...")
                    if active_cust_codes:
                        # ตรวจสอบ column จริงด้วย SHOW COLUMNS (ป้องกัน DictCursor parsing bug)
                        cursor.execute("SHOW COLUMNS FROM customer")
                        raw_cols = cursor.fetchall()
                        # raw_cols อาจเป็น tuple หรือ dict ขึ้นอยู่กับ cursor
                        if raw_cols and isinstance(raw_cols[0], dict):
                            col_names = [r.get('Field') or list(r.values())[0] for r in raw_cols]
                        elif raw_cols and isinstance(raw_cols[0], (list, tuple)):
                            col_names = [r[0] for r in raw_cols]
                        else:
                            col_names = []
                        print(f"    [INFO] columns ใน customer: {col_names}")

                        # เลือก column ที่ถูกต้อง
                        id_col      = 'card_no'   if 'card_no'  in col_names else 'cust_code'
                        cust_fk_col = 'cust_code' if 'cust_code' in col_names else id_col
                        name_col    = 'name'      if 'name'     in col_names else ('Name' if 'Name' in col_names else 'name')
                        surname_col = 'surname'   if 'surname'  in col_names else ('Surname' if 'Surname' in col_names else '')
                        tel_col     = 'tel'       if 'tel'      in col_names else ('Tel' if 'Tel' in col_names else 'tel')

                        name_expr = f"TRIM(CONCAT(TRIM(IFNULL({name_col},'')), ' ', TRIM(IFNULL({surname_col},''))))" if surname_col else f"TRIM(IFNULL({name_col},''))"
                        print(f"    [INFO] Id={id_col}, name={name_expr}, tel={tel_col}, link={cust_fk_col}")

                        format_strings = ','.join(['%s'] * len(active_cust_codes))
                        cursor.execute(f"""
                            SELECT 
                                {id_col}      AS Id,
                                {cust_fk_col} AS CustCode,
                                {name_expr}   AS Name,
                                {tel_col}     AS Tel
                            FROM customer WHERE {cust_fk_col} IN ({format_strings})
                        """, tuple(active_cust_codes))
                        cust_rows = cursor.fetchall()
                        if cust_rows and isinstance(cust_rows[0], dict):
                            customers_data = cust_rows
                        elif cust_rows and cursor.description:
                            cols = [d[0] for d in cursor.description]
                            customers_data = [dict(zip(cols, r)) for r in cust_rows]
                        else:
                            customers_data = []
                        print(f"    พบข้อมูลลูกค้าจำนำจำนวน {len(customers_data)} รายการ")

                cursor.close()
                conn.close()
            except Exception as e:
                print(f"[!] เกิดข้อผิดพลาดขณะคิวรี่ฐานข้อมูล MySQL: {e}")
                import traceback
                traceback.print_exc()
                if not mock_mode:
                    print("[!] ยุติการทำงานเนื่องจากเชื่อมต่อฐานข้อมูลจริงไม่ได้ (ใช้ข้อมูลจริงจาก S:\\AppServ\\MySQL\\data\\PawnShop)")
                    return

    # Construct Cloud Database JSON Payload
    # Sanitize rows: แปลง datetime / Decimal / bytes -> JSON serializable
    tickets_data   = sanitize_rows(tickets_data)
    customers_data = sanitize_rows(customers_data)

    # อ่าน bank config จาก Cloudflare D1 แทน hardcode
    # (ป้องกัน bank_acc_name, bank_name ถูก overwrite กลับเป็นค่าเดิมทุกครั้งที่ sync)
    cloud_config = fetch_cloud_config()

    payload = {
        "sync_time": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "customers": customers_data,
        "tickets": tickets_data,
        "payments": [],
        "config": cloud_config,
        "mode": "mock" if mock_mode else "production"
    }
    
    payload_str = json.dumps(payload, ensure_ascii=False, indent=2, cls=MySQLJSONEncoder)
    
    # Save local copy of synced data
    local_sync_file = os.path.join(BASE_DIR, "last_cloud_sync.json")
    with open(local_sync_file, 'w', encoding='utf-8') as f:
        f.write(payload_str)
    print(f"[*] บันทึกสำเนาไฟล์ซิงค์ล่าสุดที่: {local_sync_file}")
    
    # ส่งข้อมูลตรงเข้า Cloudflare D1 ผ่าน Pages Function /api/sync (ไม่ผ่าน KV)
    print(f"\n[*] === ขั้นตอนที่ 2: ส่งข้อมูลตรงเข้า Cloudflare D1 (MySQL -> D1) ===")
    success = upload_chunked_to_pages(customers_data, tickets_data, [], clear_tables=True)
    
    if success:
        print(f"\n{'='*50}")
        print(f"  [OK] ซิงค์ข้อมูลขึ้น Cloudflare D1 สำเร็จ! (MySQL -> D1 โดยตรง)")
        print(f"  - ตั๋วจำนำ  : {len(tickets_data):,} รายการ")
        print(f"  - ลูกค้า   : {len(customers_data):,} รายการ")
        print(f"  (อ่านเฉพาะ customer และ ticket ตามคำสั่ง)")
        print(f"{'='*50}")
        print(f"  ข้อมูลถูกบันทึกเข้า Cloudflare D1 Database เรียบร้อยแล้ว")
        print(f"{'='*50}\n")
    else:
        print(f"\n{'='*50}")
        print(f"  [FAIL] ไม่สามารถส่งข้อมูลขึ้น Cloudflare ได้")
        print(f"  กรุณาตรวจสอบ:")
        print(f"  1. อินเทอร์เน็ตเชื่อมต่ออยู่ไหม")
        print(f"  2. URL ของ Pages Function ถูกต้องไหม")
        print(f"{'='*50}\n")

    print("="*50 + "\n")
    return success



def run_db_backup(date_str=None, mock_mode=False):
    """Locates the local backup zip file and uploads it to Cloudflare R2 storage."""
    print("="*50)
    print(" เริ่มต้นกระบวนการสำรองข้อมูลประจำวัน (Daily Cloud Backup)")
    print("="*50)
    print(f"[*] ที่ตั้งไฟล์สำรองข้อมูล: {LOCAL_BACKUP_DIR}")
    
    today = datetime.date.today()
    ce_date_hyphen = f"{today.year}-{today.month:02d}-{today.day:02d}"
    ce_date_underscore = f"{today.year}_{today.month:02d}_{today.day:02d}"
    buddhist_year = today.year + 543
    th_date_hyphen = f"{buddhist_year}-{today.month:02d}-{today.day:02d}"
    th_date_underscore = f"{buddhist_year}_{today.month:02d}_{today.day:02d}"
    
    candidate_filenames = []
    if date_str:
        candidate_filenames.extend([
            f"pawnshop_{date_str}.zip",
            f"pawnshop-{date_str}.zip",
            f"PawnShop_{date_str}.zip",
            f"PawnShop-{date_str}.zip"
        ])
    else:
        candidate_filenames.extend([
            f"pawnshop_{ce_date_hyphen}.zip",
            f"pawnshop_{ce_date_underscore}.zip",
            f"pawnshop-{ce_date_hyphen}.zip",
            f"pawnshop-{ce_date_underscore}.zip",
            f"pawnshop_{th_date_hyphen}.zip",
            f"pawnshop_{th_date_underscore}.zip",
            f"PawnShop_{ce_date_hyphen}.zip",
            f"PawnShop_{ce_date_underscore}.zip"
        ])
        
    filepath = None
    filename = candidate_filenames[0]
    
    for fn in candidate_filenames:
        check_path = os.path.join(LOCAL_BACKUP_DIR, fn)
        if os.path.exists(check_path):
            filename = fn
            filepath = check_path
            break
            
    if filepath is None and os.path.exists(LOCAL_BACKUP_DIR):
        all_zips = [f for f in os.listdir(LOCAL_BACKUP_DIR) if f.lower().endswith('.zip')]
        if all_zips:
            all_zips.sort(key=lambda x: os.path.getmtime(os.path.join(LOCAL_BACKUP_DIR, x)), reverse=True)
            filename = all_zips[0]
            filepath = os.path.join(LOCAL_BACKUP_DIR, filename)
            
    if filepath and os.path.exists(filepath):
        print(f"[*] พบไฟล์สำรองข้อมูลล่าสุดที่: {filepath}")
    else:
        filepath = os.path.join(LOCAL_BACKUP_DIR, filename)
        print(f"[*] ค้นหาไฟล์สำรองข้อมูลที่: {filepath}")
    
    if not os.path.exists(filepath):
        print(f"[!] ไม่พบไฟล์สำรองข้อมูล: {filepath}")
        if mock_mode or input("ต้องการสร้างไฟล์ zip จำลองเพื่อทดสอบหรือไม่? (y/n): ").lower() == 'y':
            os.makedirs(LOCAL_BACKUP_DIR, exist_ok=True)
            # Create a mock zip
            with zipfile.ZipFile(filepath, 'w') as zipf:
                zipf.writestr("customer.myd", "mock customer database binary data")
                zipf.writestr("ticket.myd", "mock ticket database binary data")
            print(f"[+] สร้างไฟล์สำรองจำลองสำเร็จ: {filepath}")
        else:
            print("[!] ยุติการทำงาน")
            return
            
    file_size_mb = os.path.getsize(filepath) / (1024 * 1024)
    print(f"    พบไฟล์ขนาด: {file_size_mb:.2f} MB")
    
    # Perform real R2 Upload
    upload_to_cloudflare_r2(filename, filepath)
    print("="*50 + "\n")

def upload_to_cloudflare_r2(filename, filepath):
    """Uploads daily zip backup file to Cloudflare R2 Storage Bucket via Pages Function API."""
    print(f"[*] กำลังส่งไฟล์สำรองข้อมูล {filename} ไปยัง Cloudflare R2 Storage Bucket ({CF_R2_BUCKET})...")
    
    endpoints = [f"{CF_CLOUD_URL}/api/backup/{filename}"]
    if 'ezy-pawnshop2006.rainbow-ocean.site' in CF_CLOUD_URL.lower():
        endpoints.append(f"https://ezy-pawnshop-web.pages.dev/api/backup/{filename}")
    
    try:
        with open(filepath, 'rb') as f:
            file_bytes = f.read()
            
        file_size_mb = len(file_bytes) / (1024 * 1024)
        print(f"    อ่านไฟล์ขนาด: {file_size_mb:.2f} MB")
        
        for url in endpoints:
            try:
                print(f"[*] กำลังอัปโหลดไปยัง: {url}")
                req = urllib.request.Request(
                    url,
                    data=file_bytes,
                    headers={
                        "Content-Type": "application/zip",
                        "User-Agent": "EZY-PawnShop-Sync/1.0",
                        "X-Sync-Secret": CF_SYNC_SECRET
                    },
                    method='PUT'
                )
                with urllib.request.urlopen(req, timeout=60, context=_ssl_ctx) as response:
                    res_text = response.read().decode('utf-8')
                    print(f"[+] อัปโหลดไฟล์ {filename} ขึ้น Cloudflare R2 Bucket สำเร็จ! Response: {res_text}")
                    return True, res_text
            except Exception as e:
                print(f"[!] อัปโหลดไปยัง {url} ไม่สำเร็จ: {e}")
    except Exception as err:
        print(f"[!] เกิดข้อผิดพลาดในการอ่านไฟล์ {filepath}: {err}")
        
    return False, "R2 upload error"

if __name__ == '__main__':
    # รัน run_db_sync (choice=1) อัตโนมัติเสมอ ไม่มีเมนู
    # รองรับ argument เสริม:
    #   python db_sync.py           → sync จริง (production)
    #   python db_sync.py sync      → sync จริง (production)
    #   python db_sync.py --mock    → sync โหมดทดสอบ (mock)
    #   python db_sync.py backup    → สำรองข้อมูลขึ้น R2
    mock = '--mock' in sys.argv
    cmd  = sys.argv[1].lower() if len(sys.argv) > 1 and not sys.argv[1].startswith('--') else 'sync'

    if cmd == 'backup':
        date_arg = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith('--') else None
        run_db_backup(date_str=date_arg, mock_mode=mock)
    else:
        # default → sync (choice=1)
        run_db_sync(mock_mode=mock)


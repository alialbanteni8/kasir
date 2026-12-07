"""
Inisialisasi database DapuQite.
  python seed.py            -> buat DB + data DEMO (transaksi 1 Agu - 30 Sep 2026)
  python seed.py --empty    -> buat DB kosong (hanya menu, user & pengaturan)
Data transaksi demo hanya data contoh/simulasi. Ganti dengan data asli DapuQite.
"""
import json
import os
import random
import sqlite3
import sys
import datetime as dt
from werkzeug.security import generate_password_hash

BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("DB_PATH", os.path.join(BASE, "dapuqite.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','kasir')), active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, price INTEGER NOT NULL,
  emoji TEXT DEFAULT '', active INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS shifts(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, shift_name TEXT, clock_in TEXT NOT NULL, clock_out TEXT,
  opening_cash INTEGER DEFAULT 0, closing_cash INTEGER, expected_cash INTEGER, note TEXT, employee_id INTEGER);
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL, user_id INTEGER, shift_id INTEGER,
  subtotal INTEGER, tax INTEGER, total INTEGER,
  payment_method TEXT NOT NULL CHECK(payment_method IN ('tunai','qris','debit')),
  paid_amount INTEGER, change_amount INTEGER, payment_ref TEXT, customer TEXT, status TEXT DEFAULT 'selesai',
  employee_id INTEGER, voided_by INTEGER, voided_at TEXT, void_reason TEXT);
CREATE TABLE IF NOT EXISTS order_items(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, product_id INTEGER NOT NULL, name TEXT, price INTEGER, qty INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS open_bills(
  id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, items TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, user_id INTEGER);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS employees(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, position TEXT DEFAULT 'Kasir', is_cashier INTEGER DEFAULT 0,
  pin_hash TEXT NOT NULL, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS attendance(
  id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL, shift_name TEXT, clock_in TEXT NOT NULL, clock_out TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS expenses(
  id INTEGER PRIMARY KEY, shift_id INTEGER, user_id INTEGER, employee_id INTEGER, created_at TEXT NOT NULL,
  category TEXT DEFAULT 'Lainnya', description TEXT NOT NULL, amount INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'kasir' CHECK(source IN ('kasir','luar')), paid_by TEXT);
CREATE TABLE IF NOT EXISTS shift_handovers(
  id INTEGER PRIMARY KEY, shift_id INTEGER NOT NULL, from_employee_id INTEGER, to_employee_id INTEGER NOT NULL,
  created_at TEXT NOT NULL, expected_cash INTEGER, counted_cash INTEGER, diff INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS stock_items(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'PCS', category TEXT NOT NULL DEFAULT 'Bahan',
  initial REAL NOT NULL DEFAULT 0, min_stock REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS stock_days(
  id INTEGER PRIMARY KEY, day TEXT NOT NULL, item_id INTEGER NOT NULL, opening REAL NOT NULL DEFAULT 0,
  masuk REAL NOT NULL DEFAULT 0, keluar REAL NOT NULL DEFAULT 0, closing REAL NOT NULL DEFAULT 0,
  employee_id INTEGER, user_id INTEGER, updated_at TEXT, UNIQUE(day, item_id));
CREATE INDEX IF NOT EXISTS ix_stock_day ON stock_days(day);
CREATE INDEX IF NOT EXISTS ix_ho_shift ON shift_handovers(shift_id);
CREATE INDEX IF NOT EXISTS ix_exp_shift ON expenses(shift_id);
CREATE INDEX IF NOT EXISTS ix_att_in ON attendance(clock_in);
CREATE INDEX IF NOT EXISTS ix_orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS ix_items_order ON order_items(order_id);
"""

DEFAULT_SETTINGS = {
    "store_name": "DapuQite",
    "tagline": "Makanan & Minuman Rumahan",
    "logo_emoji": "",
    "store_address": "Dasana Indah Blok So.6 No.4",
    "primary_color": "#c2410c",
    "theme": "light",
    "menu_layout": "grid",
    "menu_columns": 4,
    "show_emoji": False,
    "show_price": True,
    "show_category_tabs": True,
    "show_recommendation": True,
    "rec_max": 4,
    "tax_percent": 0,
    "receipt_footer": "Terima kasih, selamat menikmati!",
    "shift_names": "Pagi,Siang,Malam",
    "min_support": 0.02,
    "min_confidence": 0.3,
    "min_lift": 1.0,
    "fp_date_from": "",
    "fp_date_to": "",
    "bundle_discount": 10,
    "kitchen_categories": ["Makanan"],
    "print_checker": True,
    "print_kitchen": True,
    "pay_methods": {
        "tunai": {"label": "Tunai", "enabled": True},
        "qris": {"label": "QRIS", "enabled": True},
        "debit": {"label": "Debit", "enabled": True},
    },
}

# (nama, kategori, harga, emoji)
MENU = [
    ("Ayam Serundeng", "Makanan", 18000, ""), ("Ayam Geprek", "Makanan", 17000, ""),
    ("Ayam Bakar", "Makanan", 20000, ""), ("Ayam Goreng Kremes", "Makanan", 18000, ""),
    ("Nasi Putih", "Makanan", 5000, ""), ("Nasi Uduk", "Makanan", 8000, ""),
    ("Pempek Kapal Selam", "Makanan", 15000, ""), ("Pempek Lenjer", "Makanan", 12000, ""),
    ("Pempek Adaan", "Makanan", 10000, ""), ("Tekwan", "Makanan", 14000, ""),
    ("Model", "Makanan", 13000, ""), ("Mie Ayam", "Makanan", 13000, ""),
    ("Bakso", "Makanan", 15000, ""), ("Soto Ayam", "Makanan", 15000, ""),
    ("Gado-gado", "Makanan", 14000, ""), ("Batagor", "Makanan", 12000, ""),
    ("Siomay", "Makanan", 12000, ""), ("Tahu Crispy", "Makanan", 8000, ""),
    ("Kentang Goreng", "Makanan", 10000, ""), ("Pisang Goreng", "Makanan", 8000, ""),
    ("Jus Mangga", "Minuman", 12000, ""), ("Es Lumut", "Minuman", 8000, ""),
    ("Es Teh Manis", "Minuman", 5000, ""), ("Teh Hangat", "Minuman", 4000, ""),
    ("Es Jeruk", "Minuman", 7000, ""), ("Kopi Susu", "Minuman", 12000, ""),
    ("Jus Alpukat", "Minuman", 14000, ""), ("Es Cendol", "Minuman", 10000, ""),
    ("Air Mineral", "Minuman", 4000, ""), ("Es Campur", "Minuman", 12000, ""),
]

MAIN = {  # menu utama: bobot kemunculan
    "Ayam Serundeng": 14, "Ayam Geprek": 10, "Ayam Bakar": 8, "Ayam Goreng Kremes": 7,
    "Pempek Kapal Selam": 10, "Pempek Lenjer": 8, "Pempek Adaan": 5, "Tekwan": 5, "Model": 3,
    "Mie Ayam": 6, "Bakso": 5, "Soto Ayam": 4, "Gado-gado": 3, "Batagor": 3, "Siomay": 3,
}
AFFINITY = {  # pola pembelian yang ditanam di data simulasi
    "Ayam Serundeng": [("Nasi Putih", .70), ("Es Teh Manis", .55), ("Tahu Crispy", .20)],
    "Ayam Geprek": [("Nasi Putih", .70), ("Es Jeruk", .45)],
    "Ayam Bakar": [("Nasi Putih", .70), ("Es Teh Manis", .40)],
    "Ayam Goreng Kremes": [("Nasi Uduk", .50), ("Teh Hangat", .35)],
    "Pempek Kapal Selam": [("Es Lumut", .50), ("Pempek Adaan", .25)],
    "Pempek Lenjer": [("Es Lumut", .45), ("Tekwan", .20)],
    "Pempek Adaan": [("Es Lumut", .30)],
    "Tekwan": [("Model", .35), ("Es Lumut", .20)],
    "Model": [("Tekwan", .30)],
    "Mie Ayam": [("Es Teh Manis", .40), ("Air Mineral", .20)],
    "Bakso": [("Es Jeruk", .40)],
    "Soto Ayam": [("Nasi Putih", .50), ("Teh Hangat", .30)],
    "Gado-gado": [("Es Cendol", .25)],
    "Batagor": [("Es Campur", .30)],
    "Siomay": [("Jus Mangga", .30)],
}
DRINKS = [m[0] for m in MENU if m[1] == "Minuman"]
SNACKS = ["Kentang Goreng", "Pisang Goreng", "Tahu Crispy"]
EMPLOYEES = [  # (nama, posisi, boleh pegang kasir, PIN) - contoh, ganti di Back Office -> Karyawan
    ("Rina", "Kasir", 1, "1111"), ("Dimas", "Kasir", 1, "2222"), ("Wulan", "Kasir", 1, "5555"),
    ("Sari", "Pelayan", 0, "3333"), ("Budi", "Koki", 0, "4444"),
]
# (nama, satuan, kategori, stok awal, stok minimum) - CONTOH, ganti di Back Office -> Daftar Bahan
STOCK_ITEMS = [
    ("Ayam potong", "KG", "Bahan", 20, 5), ("Ikan tenggiri", "KG", "Bahan", 12, 3), ("Tepung sagu", "KG", "Bahan", 10, 2),
    ("Tepung terigu", "KG", "Bahan", 10, 2), ("Beras", "KG", "Bahan", 40, 10), ("Mie kuning", "KG", "Bahan", 6, 2),
    ("Telur", "BUTIR", "Bahan", 60, 20), ("Tahu", "PCS", "Bahan", 40, 10), ("Kentang", "KG", "Bahan", 5, 1),
    ("Pisang", "KG", "Bahan", 4, 1), ("Kelapa parut", "KG", "Bahan", 3, 1), ("Minyak goreng", "LITER", "Bahan", 15, 4),
    ("Gula pasir", "KG", "Bahan", 10, 2), ("Teh celup", "PCS", "Bahan", 120, 30), ("Kopi bubuk", "GRAM", "Bahan", 1000, 250),
    ("Susu kental manis", "KALENG", "Bahan", 6, 2), ("Mangga", "KG", "Bahan", 3, 1), ("Alpukat", "KG", "Bahan", 3, 1),
    ("Cup plastik", "PCS", "Kemasan", 500, 100), ("Sedotan", "PCS", "Kemasan", 400, 100), ("Box makanan", "PCS", "Kemasan", 150, 30),
    ("Plastik kresek", "PACK", "Kemasan", 5, 1), ("Sabun cuci piring", "BOTOL", "Kebersihan", 2, 1), ("Tissue", "PACK", "Kebersihan", 6, 2),
]
WIB = dt.timezone(dt.timedelta(hours=7))


def seed_stock_items(con):
    for i, (n, u, c, ini, mn) in enumerate(STOCK_ITEMS, 1):
        con.execute("INSERT INTO stock_items(name,unit,category,initial,min_stock,sort_order) VALUES(?,?,?,?,?,?)", (n, u, c, ini, mn, i))


def connect(path=DB_PATH):
    con = sqlite3.connect(path, timeout=15)
    con.row_factory = sqlite3.Row
    return con


def _cols(con, t):
    return {r[1] for r in con.execute(f"PRAGMA table_info({t})")}


def migrate(path=DB_PATH):
    """Upgrade database versi lama (tanpa tabel karyawan) tanpa menghapus data."""
    con = connect(path)
    con.executescript(SCHEMA)
    for t, c, d in [("shifts", "employee_id", "INTEGER"), ("orders", "employee_id", "INTEGER"), ("orders", "voided_by", "INTEGER"),
                    ("orders", "voided_at", "TEXT"), ("orders", "void_reason", "TEXT"), ("order_items", "note", "TEXT")]:
        if c not in _cols(con, t):
            con.execute(f"ALTER TABLE {t} ADD COLUMN {c} {d}")
    if not con.execute("SELECT 1 FROM employees LIMIT 1").fetchone():
        for u in con.execute("SELECT id,name FROM users WHERE role='kasir'").fetchall():
            eid = con.execute("INSERT INTO employees(name,position,is_cashier,pin_hash) VALUES(?,?,1,?)",
                              (u["name"], "Kasir", generate_password_hash("1234"))).lastrowid
            con.execute("UPDATE shifts SET employee_id=? WHERE user_id=? AND employee_id IS NULL", (eid, u["id"]))
            con.execute("UPDATE orders SET employee_id=? WHERE user_id=? AND employee_id IS NULL", (eid, u["id"]))
    if not con.execute("SELECT 1 FROM stock_items LIMIT 1").fetchone():
        seed_stock_items(con)
    con.commit()
    con.close()


def basket(rng):
    items = []
    if rng.random() < 0.10:  # pembeli minuman saja
        return [rng.choice(["Jus Mangga", "Jus Alpukat", "Kopi Susu", "Es Lumut", "Es Cendol"])]
    m = rng.choices(list(MAIN), weights=list(MAIN.values()))[0]
    items.append(m)
    for it, p in AFFINITY[m]:
        if rng.random() < p:
            items.append(it)
    if rng.random() < 0.25:
        items.append(rng.choice(SNACKS))
    if rng.random() < 0.18:
        items.append(rng.choices(list(MAIN), weights=list(MAIN.values()))[0])
    if rng.random() < 0.20:
        items.append(rng.choice(DRINKS))
    return list(dict.fromkeys(items))


def init(path=DB_PATH, demo=True):
    if os.path.exists(path):
        os.remove(path)
    con = connect(path)
    con.executescript(SCHEMA)
    for k, v in DEFAULT_SETTINGS.items():
        con.execute("INSERT INTO settings VALUES(?,?)", (k, json.dumps(v)))
    users = [("admin", "admin123", "Pemilik DapuQite", "admin"),
             ("kasir1", "kasir123", "Kasir 1", "kasir"),
             ("kasir2", "kasir123", "Kasir 2", "kasir")]
    for u, p, n, r in users:
        con.execute("INSERT INTO users(username,password_hash,name,role) VALUES(?,?,?,?)",
                    (u, generate_password_hash(p), n, r))
    for n, pos, cashier, pin in EMPLOYEES:
        con.execute("INSERT INTO employees(name,position,is_cashier,pin_hash) VALUES(?,?,?,?)",
                    (n, pos, cashier, generate_password_hash(pin)))
    for i, (n, c, p, e) in enumerate(MENU, 1):
        con.execute("INSERT INTO products(id,name,category,price,emoji,sort_order) VALUES(?,?,?,?,?,?)",
                    (i, n, c, p, e, i))
    seed_stock_items(con)
    if demo:
        _demo(con)
    con.commit()
    con.close()


def _demo(con):
    rng = random.Random(2026)
    emp = {r["name"]: r["id"] for r in con.execute("SELECT id,name FROM employees")}
    cashiers = [emp["Rina"], emp["Dimas"], emp["Wulan"]]
    prod = {r["name"]: r for r in con.execute("SELECT * FROM products")}
    day = dt.date(2026, 8, 1)
    end = dt.date(2026, 9, 30)
    while day <= end:
        uid = 2 + (day.toordinal() % 2)
        n = rng.randint(62, 90) + (14 if day.weekday() >= 5 else 0)
        shifts = {}
        for nm, h_in, h_out in (("Pagi", 8, 15), ("Siang", 15, 21)):
            u = uid if nm == "Pagi" else 5 - uid
            holder = rng.choice(cashiers)
            t_in, t_out = f"{day} {h_in:02d}:{rng.randint(0, 10):02d}:00", f"{day} {h_out:02d}:{rng.randint(0, 20):02d}:00"
            cur = con.execute("INSERT INTO shifts(user_id,shift_name,clock_in,opening_cash,employee_id) VALUES(?,?,?,?,?)",
                              (u, nm, t_in, 200000, holder))
            shifts[nm] = [cur.lastrowid, u, 200000, t_out, holder]
            con.execute("INSERT INTO attendance(employee_id,shift_name,clock_in,clock_out) VALUES(?,?,?,?)", (holder, nm, t_in, t_out))
        for who in ("Sari", "Budi"):
            if rng.random() > 0.06:
                con.execute("INSERT INTO attendance(employee_id,shift_name,clock_in,clock_out) VALUES(?,?,?,?)",
                            (emp[who], "Pagi", f"{day} 07:{rng.randint(40, 59):02d}:00" if rng.random() < .8 else f"{day} 08:{rng.randint(5, 25):02d}:00",
                             f"{day} 17:{rng.randint(0, 30):02d}:00"))
        times = sorted(rng.choices(range(9 * 60, 21 * 60), weights=[3 if 11 * 60 <= m <= 13 * 60 + 30 or 17 * 60 <= m <= 19 * 60 else 1 for m in range(9 * 60, 21 * 60)], k=n))
        for seq, minute in enumerate(times, 1):
            ts = f"{day} {minute // 60:02d}:{minute % 60:02d}:{rng.randint(0, 59):02d}"
            sh = shifts["Pagi" if minute < 15 * 60 else "Siang"]
            lines = [(prod[x], 2 if rng.random() < 0.08 else 1) for x in basket(rng)]
            total = sum(p["price"] * q for p, q in lines)
            m = rng.choices(["tunai", "qris", "debit"], weights=[45, 40, 15])[0]
            paid, chg, ref = total, 0, None
            void = rng.random() < 0.006
            if m == "tunai":
                bigger = [v for v in (20000, 50000, 100000, 200000) if v >= total]
                paid = total if (rng.random() < 0.3 or not bigger) else rng.choice(bigger[:2])
                chg = paid - total
                sh[2] += 0 if void else total
            elif m == "qris":
                ref = f"QR{rng.randint(10**7, 10**8 - 1)}"
            else:
                ref = f"{rng.randint(1000, 9999)}-{rng.randint(100000, 999999)}"
            code = f"DQ-{day:%Y%m%d}-{seq:04d}"
            cur = con.execute(
                "INSERT INTO orders(code,created_at,user_id,shift_id,subtotal,tax,total,payment_method,paid_amount,change_amount,payment_ref,employee_id,status,voided_by,voided_at,void_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (code, ts, sh[1], sh[0], total, 0, total, m, paid, chg, ref, sh[4],
                 "batal" if void else "selesai", 1 if void else None, ts if void else None,
                 rng.choice(["Salah input pesanan", "Pelanggan batal", "Salah pilih metode bayar"]) if void else None))
            con.executemany("INSERT INTO order_items(order_id,product_id,name,price,qty) VALUES(?,?,?,?,?)",
                            [(cur.lastrowid, p["id"], p["name"], p["price"], q) for p, q in lines])
        for sid, u, cash, out, holder in shifts.values():
            diff = -rng.choice([2000, 5000, 10000, 15000]) if rng.random() < (0.35 if holder == emp["Wulan"] else 0.06) else 0
            con.execute("UPDATE shifts SET clock_out=?, closing_cash=?, expected_cash=?, note='Data simulasi' WHERE id=?",
                        (out, cash + diff, cash, sid))
        day += dt.timedelta(days=1)


if __name__ == "__main__":
    init(demo="--empty" not in sys.argv)
    print("Database dibuat:", DB_PATH, "(kosong)" if "--empty" in sys.argv else "(dengan data demo)")

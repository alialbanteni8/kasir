"""
DapuQite POS - Sistem Penjualan (Kasir) Berbasis Web
Flask + SQLite. Menjalankan:  python app.py   -> http://localhost:5000
"""
import csv
import io
import json
import os
import secrets
import sqlite3
import time
import datetime as dt
from functools import wraps

from flask import Flask, Response, g, jsonify, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

import fpgrowth
import seed

app = Flask(__name__, static_folder="static", static_url_path="/static")


def _load_secret():
    """SECRET_KEY dari environment; jika tidak ada, dibuat acak sekali & disimpan di file .secret_key (di luar Git)."""
    k = os.environ.get("SECRET_KEY")
    if k:
        return k
    path = os.path.join(os.path.dirname(os.path.abspath(seed.DB_PATH)), ".secret_key")
    try:
        with open(path) as f:
            v = f.read().strip()
        if v:
            return v
    except OSError:
        pass
    v = secrets.token_hex(32)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        os.write(fd, v.encode())
        os.close(fd)
    except OSError:
        pass
    return v


app.secret_key = _load_secret()
app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax", MAX_CONTENT_LENGTH=2 * 1024 * 1024,
                  SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "0") == "1")  # set COOKIE_SECURE=1 jika sudah HTTPS
if os.environ.get("TRUST_PROXY", "0") == "1":  # di belakang nginx / load balancer
    from werkzeug.middleware.proxy_fix import ProxyFix
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

# --- pembatas percobaan gagal (login & PIN): 5x salah -> terkunci 5 menit
_FAILS, LOCK_AFTER, LOCK_SECS = {}, 5, 300


def _lock_left(key):
    f = _FAILS.get(key)
    if not f:
        return 0
    if time.time() >= f[1]:
        _FAILS.pop(key, None)
        return 0
    return int(f[1] - time.time()) + 1 if f[0] >= LOCK_AFTER else 0


def _fail(key):
    _FAILS[key] = (_FAILS.get(key, (0, 0))[0] + 1, time.time() + LOCK_SECS)


def _locked_msg(sec):
    return f"Terlalu banyak percobaan gagal. Coba lagi dalam {max(1, round(sec / 60))} menit."
WIB = dt.timezone(dt.timedelta(hours=7))


def now():
    return dt.datetime.now(WIB).strftime("%Y-%m-%d %H:%M:%S")


# ---------------------------------------------------------------- database
def db():
    if "db" not in g:
        g.db = seed.connect()
    return g.db


@app.teardown_appcontext
def close_db(_):
    d = g.pop("db", None)
    if d:
        d.close()


def rows(sql, args=()):
    return [dict(r) for r in db().execute(sql, args).fetchall()]


def one(sql, args=()):
    r = db().execute(sql, args).fetchone()
    return dict(r) if r else None


def get_settings():
    out = dict(seed.DEFAULT_SETTINGS)
    for r in db().execute("SELECT key,value FROM settings"):
        out[r["key"]] = json.loads(r["value"])
    return out


# ---------------------------------------------------------------- auth
def login_required(admin=False):
    def deco(f):
        @wraps(f)
        def w(*a, **k):
            u = current_user()
            if not u:
                return jsonify(error="Silakan login terlebih dahulu"), 401
            if admin and u["role"] != "admin":
                return jsonify(error="Hanya admin yang boleh mengakses"), 403
            return f(*a, **k)
        return w
    return deco


def current_user():
    uid = session.get("uid")
    if not uid:
        return None
    return one("SELECT id,username,name,role FROM users WHERE id=? AND active=1", (uid,))


@app.post("/api/login")
def login():
    d = request.get_json(force=True)
    uname = str(d.get("username", "")).strip()
    key = ("login", request.remote_addr, uname.lower())
    left = _lock_left(key)
    if left:
        return jsonify(error=_locked_msg(left)), 429
    u = one("SELECT * FROM users WHERE username=? AND active=1", (uname,))
    if not u or not check_password_hash(u["password_hash"], str(d.get("password", ""))):
        _fail(key)
        return jsonify(error="Username atau password salah"), 401
    _FAILS.pop(key, None)
    session.clear()
    session["uid"] = u["id"]
    return jsonify(user={k: u[k] for k in ("id", "username", "name", "role")})


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@app.get("/healthz")
def healthz():
    return "ok"


_SEC = {"key": None, "w": []}


@app.get("/api/security-check")
@login_required(admin=True)
def security_check():
    """Peringatan bila masih ada password / PIN contoh. Di-cache; dihitung ulang hanya jika data kredensial berubah."""
    us = rows("SELECT username,role,password_hash FROM users WHERE active=1")
    es = rows("SELECT name,pin_hash FROM employees WHERE active=1")
    key = hash(tuple(u["password_hash"] for u in us) + tuple(e["pin_hash"] for e in es))
    if _SEC["key"] != key:
        w = []
        for u in us:
            if check_password_hash(u["password_hash"], "admin123" if u["role"] == "admin" else "kasir123"):
                w.append(f"Akun login '{u['username']}' masih memakai password contoh")
        sample = {n: p for n, _, _, p in seed.EMPLOYEES}
        for e in es:
            if any(check_password_hash(e["pin_hash"], p) for p in {sample.get(e["name"], "1234"), "1234"}):
                w.append(f"PIN karyawan '{e['name']}' masih PIN contoh")
        _SEC.update(key=key, w=w)
    return jsonify(warnings=_SEC["w"])


@app.get("/api/me")
def me():
    return jsonify(user=current_user(), settings=public_settings())


def public_settings():
    return get_settings()


@app.post("/api/me/password")
@login_required(admin=True)  # kasir tidak boleh ganti sendiri; reset lewat Back Office -> Akun Login
def change_password():
    d = request.get_json(force=True)
    u = one("SELECT * FROM users WHERE id=?", (session["uid"],))
    if not check_password_hash(u["password_hash"], d.get("old", "")):
        return jsonify(error="Password lama salah"), 400
    if len(d.get("new", "")) < 6:
        return jsonify(error="Password baru minimal 6 karakter"), 400
    db().execute("UPDATE users SET password_hash=? WHERE id=?", (generate_password_hash(d["new"]), u["id"]))
    db().commit()
    return jsonify(ok=True)


# ---------------------------------------------------------------- settings (Back Office: tampilan)
@app.put("/api/settings")
@login_required(admin=True)
def put_settings():
    d = request.get_json(force=True)
    if "pay_methods" in d:
        pm, clean = d["pay_methods"], {}
        for k, base in seed.DEFAULT_SETTINGS["pay_methods"].items():
            v = (pm or {}).get(k) or {}
            label = str(v.get("label") or "").strip()[:20] or base["label"]
            clean[k] = {"label": label, "enabled": bool(v.get("enabled", True))}
        if not any(v["enabled"] for v in clean.values()):
            return jsonify(error="Minimal satu metode pembayaran harus aktif"), 400
        d["pay_methods"] = clean
    if "kitchen_categories" in d:
        kc = d["kitchen_categories"]
        d["kitchen_categories"] = [str(c)[:40] for c in kc] if isinstance(kc, list) else seed.DEFAULT_SETTINGS["kitchen_categories"]
    for k, v in d.items():
        if k in seed.DEFAULT_SETTINGS:
            db().execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                         (k, json.dumps(v)))
    db().commit()
    return jsonify(settings=get_settings())


# ---------------------------------------------------------------- produk / menu
@app.get("/api/products")
@login_required()
def products():
    if request.args.get("all") and current_user()["role"] == "admin":
        return jsonify(rows("SELECT * FROM products ORDER BY category DESC, sort_order, name"))
    return jsonify(rows("SELECT * FROM products WHERE active=1 ORDER BY category DESC, sort_order, name"))


def _product_payload(d):
    name = str(d.get("name", "")).strip()
    cat = str(d.get("category", "")).strip() or "Makanan"
    try:
        price = int(d.get("price"))
    except (TypeError, ValueError):
        raise ValueError("Harga harus berupa angka")
    if not name or price < 0:
        raise ValueError("Nama wajib diisi dan harga tidak boleh negatif")
    return name, cat, price, "", 1 if d.get("active", True) else 0


@app.post("/api/products")
@login_required(admin=True)
def add_product():
    try:
        n, c, p, e, a = _product_payload(request.get_json(force=True))
    except ValueError as ex:
        return jsonify(error=str(ex)), 400
    cur = db().execute("INSERT INTO products(name,category,price,emoji,active,sort_order) VALUES(?,?,?,?,?,(SELECT IFNULL(MAX(sort_order),0)+1 FROM products))", (n, c, p, e, a))
    db().commit()
    return jsonify(id=cur.lastrowid)


@app.put("/api/products/<int:pid>")
@login_required(admin=True)
def edit_product(pid):
    try:
        n, c, p, e, a = _product_payload(request.get_json(force=True))
    except ValueError as ex:
        return jsonify(error=str(ex)), 400
    db().execute("UPDATE products SET name=?,category=?,price=?,emoji=?,active=? WHERE id=?", (n, c, p, e, a, pid))
    db().commit()
    return jsonify(ok=True)


@app.delete("/api/products/<int:pid>")
@login_required(admin=True)
def del_product(pid):
    if one("SELECT 1 x FROM order_items WHERE product_id=? LIMIT 1", (pid,)):
        db().execute("UPDATE products SET active=0 WHERE id=?", (pid,))  # punya riwayat: nonaktifkan saja
        db().commit()
        return jsonify(ok=True, archived=True)
    db().execute("DELETE FROM products WHERE id=?", (pid,))
    db().commit()
    return jsonify(ok=True)


# ---------------------------------------------------------------- pengguna
@app.get("/api/users")
@login_required(admin=True)
def users():
    return jsonify(rows("SELECT id,username,name,role,active FROM users ORDER BY role,username"))


@app.post("/api/users")
@login_required(admin=True)
def add_user():
    d = request.get_json(force=True)
    if not d.get("username") or len(d.get("password", "")) < 6 or d.get("role") not in ("admin", "kasir"):
        return jsonify(error="Username, role, dan password (min. 6 karakter) wajib diisi"), 400
    try:
        db().execute("INSERT INTO users(username,password_hash,name,role) VALUES(?,?,?,?)",
                     (d["username"].strip(), generate_password_hash(d["password"]), d.get("name") or d["username"], d["role"]))
        db().commit()
    except sqlite3.IntegrityError:
        return jsonify(error="Username sudah dipakai"), 400
    return jsonify(ok=True)


@app.put("/api/users/<int:uid>")
@login_required(admin=True)
def edit_user(uid):
    d = request.get_json(force=True)
    if uid == session["uid"] and (not d.get("active", True) or d.get("role") != "admin"):
        return jsonify(error="Tidak bisa menonaktifkan/menurunkan akun Anda sendiri"), 400
    db().execute("UPDATE users SET name=?, role=?, active=? WHERE id=?",
                 (d.get("name"), d.get("role"), 1 if d.get("active", True) else 0, uid))
    if d.get("password"):
        if len(d["password"]) < 6:
            return jsonify(error="Password minimal 6 karakter"), 400
        db().execute("UPDATE users SET password_hash=? WHERE id=?", (generate_password_hash(d["password"]), uid))
    db().commit()
    return jsonify(ok=True)


# ---------------------------------------------------------------- karyawan & absensi karyawan
def _pin_ok(pin):
    return isinstance(pin, str) and pin.isdigit() and 4 <= len(pin) <= 6


@app.get("/api/employees")
@login_required()
def employees():
    adm = current_user()["role"] == "admin" and request.args.get("all")
    sql = "SELECT id,name,position,is_cashier,active FROM employees" + ("" if adm else " WHERE active=1") + " ORDER BY active DESC, is_cashier DESC, name"
    return jsonify(rows(sql))


@app.post("/api/employees")
@login_required(admin=True)
def add_employee():
    d = request.get_json(force=True)
    name = str(d.get("name", "")).strip()
    if not name or not _pin_ok(str(d.get("pin", ""))):
        return jsonify(error="Nama wajib diisi dan PIN harus 4-6 digit angka"), 400
    db().execute("INSERT INTO employees(name,position,is_cashier,pin_hash) VALUES(?,?,?,?)",
                 (name, str(d.get("position") or "Kasir")[:30], 1 if d.get("is_cashier") else 0, generate_password_hash(str(d["pin"]))))
    db().commit()
    return jsonify(ok=True)


@app.put("/api/employees/<int:eid>")
@login_required(admin=True)
def edit_employee(eid):
    d = request.get_json(force=True)
    name = str(d.get("name", "")).strip()
    if not name:
        return jsonify(error="Nama wajib diisi"), 400
    db().execute("UPDATE employees SET name=?, position=?, is_cashier=?, active=? WHERE id=?",
                 (name, str(d.get("position") or "Kasir")[:30], 1 if d.get("is_cashier") else 0, 1 if d.get("active", True) else 0, eid))
    if d.get("pin"):
        if not _pin_ok(str(d["pin"])):
            return jsonify(error="PIN harus 4-6 digit angka"), 400
        db().execute("UPDATE employees SET pin_hash=? WHERE id=?", (generate_password_hash(str(d["pin"])), eid))
    db().commit()
    return jsonify(ok=True)


@app.get("/api/attendance/today")
@login_required()
def attendance_today():
    d = request.args.get("date") or now()[:10]
    out = []
    for e in rows("SELECT id,name,position FROM employees WHERE active=1 ORDER BY is_cashier DESC, name"):
        e["record"] = one("SELECT * FROM attendance WHERE employee_id=? AND (clock_out IS NULL OR date(clock_in)=?) "
                          "ORDER BY (clock_out IS NULL) DESC, id DESC LIMIT 1", (e["id"], d))
        out.append(e)
    return jsonify(employees=out, date=d)


@app.post("/api/attendance/in")
@login_required()
def att_in():
    d = request.get_json(force=True)
    e, err = check_pin(d.get("employee_id"), d.get("pin"))
    if err:
        return jsonify(error=err), 400
    if one("SELECT 1 x FROM attendance WHERE employee_id=? AND clock_out IS NULL", (e["id"],)):
        return jsonify(error=f"{e['name']} sudah absen masuk dan belum absen pulang"), 400
    db().execute("INSERT INTO attendance(employee_id,shift_name,clock_in) VALUES(?,?,?)", (e["id"], d.get("shift_name") or "Pagi", now()))
    db().commit()
    return jsonify(ok=True, name=e["name"])


@app.post("/api/attendance/out")
@login_required()
def att_out():
    d = request.get_json(force=True)
    e, err = check_pin(d.get("employee_id"), d.get("pin"))
    if err:
        return jsonify(error=err), 400
    r = one("SELECT id FROM attendance WHERE employee_id=? AND clock_out IS NULL ORDER BY id DESC LIMIT 1", (e["id"],))
    if not r:
        return jsonify(error=f"{e['name']} belum absen masuk"), 400
    if one("SELECT 1 x FROM shifts WHERE employee_id=? AND clock_out IS NULL", (e["id"],)):
        return jsonify(error=f"{e['name']} masih memegang kasir. Tutup shift / serah terima dulu."), 400
    db().execute("UPDATE attendance SET clock_out=? WHERE id=?", (now(), r["id"]))
    db().commit()
    return jsonify(ok=True, name=e["name"])


@app.get("/api/attendance")
@login_required(admin=True)
def attendance_list():
    f, t = request.args.get("from") or "0000-01-01", request.args.get("to") or "9999-12-31"
    sql = ("SELECT a.*, e.name, e.position FROM attendance a JOIN employees e ON e.id=a.employee_id WHERE date(a.clock_in) BETWEEN ? AND ?")
    args = [f, t]
    if request.args.get("employee_id"):
        sql += " AND a.employee_id=?"
        args.append(request.args["employee_id"])
    return jsonify(rows(sql + " ORDER BY a.clock_in DESC LIMIT 500", args))


def _ts(v):
    v = str(v or "").strip().replace("T", " ")
    if not v:
        return None
    if len(v) == 16:
        v += ":00"
    dt.datetime.strptime(v, "%Y-%m-%d %H:%M:%S")  # validasi format
    return v


@app.post("/api/attendance")
@login_required(admin=True)
def att_manual():
    d = request.get_json(force=True)
    try:
        cin, cout = _ts(d.get("clock_in")), _ts(d.get("clock_out"))
    except ValueError:
        return jsonify(error="Format waktu tidak valid"), 400
    if not cin or not d.get("employee_id"):
        return jsonify(error="Karyawan dan jam masuk wajib diisi"), 400
    db().execute("INSERT INTO attendance(employee_id,shift_name,clock_in,clock_out,note) VALUES(?,?,?,?,?)",
                 (d["employee_id"], d.get("shift_name") or "Pagi", cin, cout, ("Input manual admin. " + (d.get("note") or ""))[:200]))
    db().commit()
    return jsonify(ok=True)


@app.put("/api/attendance/<int:aid>")
@login_required(admin=True)
def att_edit(aid):
    d = request.get_json(force=True)
    try:
        cin, cout = _ts(d.get("clock_in")), _ts(d.get("clock_out"))
    except ValueError:
        return jsonify(error="Format waktu tidak valid"), 400
    if not cin:
        return jsonify(error="Jam masuk wajib diisi"), 400
    db().execute("UPDATE attendance SET clock_in=?, clock_out=?, note=? WHERE id=?", (cin, cout, (d.get("note") or "")[:200], aid))
    db().commit()
    return jsonify(ok=True)


@app.delete("/api/attendance/<int:aid>")
@login_required(admin=True)
def att_delete(aid):
    db().execute("DELETE FROM attendance WHERE id=?", (aid,))
    db().commit()
    return jsonify(ok=True)


@app.get("/api/reports/cashiers")
@login_required(admin=True)
def report_cashiers():
    """Rekap per kasir pemegang: transaksi, void, selisih kas - untuk menelusuri siapa yang memegang kasir saat ada minus.
    Pada shift yang ada serah terima, selisih dibagi per segmen: kasir lama = selisih saat serah terima (bila kas dihitung),
    kasir terakhir = selisih akhir dikurangi selisih yang sudah dibebankan ke kasir sebelumnya."""
    f, t = request.args.get("from") or "0000-01-01", request.args.get("to") or "9999-12-31"
    r = "BETWEEN ? AND ?"
    sql = f"""SELECT e.id, e.name, e.active,
      (SELECT COUNT(*) FROM orders o WHERE o.employee_id=e.id AND o.status='selesai' AND date(o.created_at) {r}) orders,
      (SELECT IFNULL(SUM(total),0) FROM orders o WHERE o.employee_id=e.id AND o.status='selesai' AND date(o.created_at) {r}) sales,
      (SELECT COUNT(*) FROM orders o WHERE o.employee_id=e.id AND o.status='batal' AND date(o.created_at) {r}) voids,
      (SELECT IFNULL(SUM(total),0) FROM orders o WHERE o.employee_id=e.id AND o.status='batal' AND date(o.created_at) {r}) void_value
      FROM employees e WHERE e.is_cashier=1"""
    out = {x["id"]: dict(x, shifts=0, minus_shifts=0, cash_diff=0) for x in rows(sql, [f, t] * 4)}
    held = set()
    for sh in rows("SELECT id, employee_id, clock_out, closing_cash, expected_cash FROM shifts WHERE date(clock_in) " + r, (f, t)):
        prev = 0
        for h in rows("SELECT from_employee_id, diff FROM shift_handovers WHERE shift_id=? ORDER BY id", (sh["id"],)):
            held.add((sh["id"], h["from_employee_id"]))
            if h["diff"] is not None and h["from_employee_id"] in out:
                out[h["from_employee_id"]]["cash_diff"] += h["diff"]
                out[h["from_employee_id"]]["minus_shifts"] += 1 if h["diff"] < 0 else 0
                prev += h["diff"]
        held.add((sh["id"], sh["employee_id"]))
        if sh["clock_out"] and sh["employee_id"] in out:
            seg = (sh["closing_cash"] - sh["expected_cash"]) - prev
            out[sh["employee_id"]]["cash_diff"] += seg
            out[sh["employee_id"]]["minus_shifts"] += 1 if seg < 0 else 0
    for sid, eid in held:
        if eid in out:
            out[eid]["shifts"] += 1
    return jsonify(sorted(out.values(), key=lambda x: x["cash_diff"]))


# ---------------------------------------------------------------- absensi shift
def active_shift(uid):
    return one("SELECT s.*, e.name employee_name FROM shifts s LEFT JOIN employees e ON e.id=s.employee_id "
               "WHERE s.user_id=? AND s.clock_out IS NULL ORDER BY s.id DESC LIMIT 1", (uid,))


def check_pin(emp_id, pin, need_cashier=False):
    """Validasi karyawan + PIN. Return (employee, error)."""
    e = one("SELECT * FROM employees WHERE id=? AND active=1", (emp_id,))
    if not e:
        return None, "Karyawan tidak ditemukan / nonaktif"
    if need_cashier and not e["is_cashier"]:
        return None, f"{e['name']} tidak terdaftar sebagai kasir"
    key = ("pin", e["id"])
    left = _lock_left(key)
    if left:
        return None, _locked_msg(left)
    if not check_password_hash(e["pin_hash"], str(pin or "")):
        _fail(key)
        return None, "PIN salah"
    _FAILS.pop(key, None)
    return e, None


def open_shift(uid, emp, shift_name, cash):
    ts = now()
    db().execute("INSERT INTO shifts(user_id,shift_name,clock_in,opening_cash,employee_id) VALUES(?,?,?,?,?)",
                 (uid, shift_name or "Pagi", ts, cash, emp["id"]))
    # pemegang kasir otomatis tercatat hadir bila belum absen masuk
    if not one("SELECT 1 x FROM attendance WHERE employee_id=? AND clock_out IS NULL", (emp["id"],)):
        db().execute("INSERT INTO attendance(employee_id,shift_name,clock_in,note) VALUES(?,?,?,?)",
                     (emp["id"], shift_name or "Pagi", ts, "Otomatis saat mulai shift kasir"))


EXP_CATS = ["Bahan Baku", "Gas / Listrik / Air", "Operasional", "Gaji / Upah", "Lainnya"]


def shift_expenses(sid):
    """Pengeluaran selama shift. 'kasir' = diambil dari uang laci (mengurangi kas); 'luar' = uang pribadi/pemilik (tidak mengurangi kas)."""
    items = rows("SELECT * FROM expenses WHERE shift_id=? ORDER BY id", (sid,))
    return {"items": items,
            "kasir": sum(x["amount"] for x in items if x["source"] == "kasir"),
            "luar": sum(x["amount"] for x in items if x["source"] == "luar")}


def expected_cash(s):
    """Kas tunai seharusnya di laci = modal + penjualan tunai - pengeluaran yang memakai uang kasir."""
    return s["opening_cash"] + shift_stats(s["id"])["by_method"]["tunai"]["total"] - shift_expenses(s["id"])["kasir"]


def shift_handovers(sid):
    return rows("SELECT h.*, ef.name from_name, et.name to_name FROM shift_handovers h "
                "LEFT JOIN employees ef ON ef.id=h.from_employee_id JOIN employees et ON et.id=h.to_employee_id "
                "WHERE h.shift_id=? ORDER BY h.id", (sid,))


def shift_stats(sid):
    r = rows("SELECT payment_method m, COUNT(*) n, SUM(total) t FROM orders WHERE shift_id=? AND status='selesai' GROUP BY payment_method", (sid,))
    by = {x["m"]: {"n": x["n"], "total": x["t"] or 0} for x in r}
    for m in ("tunai", "qris", "debit"):
        by.setdefault(m, {"n": 0, "total": 0})
    return {"count": sum(v["n"] for v in by.values()), "total": sum(v["total"] for v in by.values()), "by_method": by}


@app.get("/api/shift/current")
@login_required()
def shift_current():
    s = active_shift(session["uid"])
    if s:
        s["stats"] = shift_stats(s["id"])
        s["expenses"] = shift_expenses(s["id"])
        s["expected_cash"] = s["opening_cash"] + s["stats"]["by_method"]["tunai"]["total"] - s["expenses"]["kasir"]
        s["handovers"] = shift_handovers(s["id"])
    return jsonify(shift=s)


@app.post("/api/shift/start")
@login_required()
def shift_start():
    if active_shift(session["uid"]):
        return jsonify(error="Anda masih memiliki shift yang aktif"), 400
    d = request.get_json(force=True)
    try:
        cash = int(d.get("opening_cash", 0))
    except (TypeError, ValueError):
        return jsonify(error="Modal awal harus angka"), 400
    if cash < 0:
        return jsonify(error="Modal awal tidak boleh negatif"), 400
    emp, err = check_pin(d.get("employee_id"), d.get("pin"), need_cashier=True)
    if err:
        return jsonify(error=err), 400
    open_shift(session["uid"], emp, d.get("shift_name"), cash)
    db().commit()
    return jsonify(ok=True)


@app.post("/api/shift/handover")
@login_required()
def shift_handover():
    """Serah terima kasir: SHIFT TIDAK DITUTUP. Transaksi, penjualan, pengeluaran & kas tetap berlanjut;
    hanya pemegang kasir yang berganti. Hitung kas saat serah terima bersifat opsional (untuk menelusuri selisih per orang)."""
    s = active_shift(session["uid"])
    if not s:
        return jsonify(error="Tidak ada shift aktif"), 400
    d = request.get_json(force=True)
    counted = None
    if str(d.get("counted_cash", "")).strip() != "":
        try:
            counted = int(d.get("counted_cash"))
        except (TypeError, ValueError):
            return jsonify(error="Uang kas yang dihitung harus angka"), 400
        if counted < 0:
            return jsonify(error="Uang kas tidak boleh negatif"), 400
    emp, err = check_pin(d.get("employee_id"), d.get("pin"), need_cashier=True)
    if err:
        return jsonify(error=err), 400
    if emp["id"] == s["employee_id"]:
        return jsonify(error="Pilih kasir pengganti yang berbeda"), 400
    ts = now()
    expected = expected_cash(s)
    diff = None if counted is None else counted - expected
    db().execute("INSERT INTO shift_handovers(shift_id,from_employee_id,to_employee_id,created_at,expected_cash,counted_cash,diff,note) VALUES(?,?,?,?,?,?,?,?)",
                 (s["id"], s["employee_id"], emp["id"], ts, expected, counted, diff, (d.get("note") or "")[:150]))
    db().execute("UPDATE shifts SET employee_id=? WHERE id=?", (emp["id"], s["id"]))
    if not one("SELECT 1 x FROM attendance WHERE employee_id=? AND clock_out IS NULL", (emp["id"],)):
        db().execute("INSERT INTO attendance(employee_id,shift_name,clock_in,note) VALUES(?,?,?,?)",
                     (emp["id"], s["shift_name"], ts, "Otomatis saat serah terima kasir"))
    db().commit()
    return jsonify(ok=True, from_name=s["employee_name"], to_name=emp["name"], expected=expected, counted=counted, diff=diff)


@app.post("/api/shift/end")
@login_required()
def shift_end():
    s = active_shift(session["uid"])
    if not s:
        return jsonify(error="Tidak ada shift aktif"), 400
    d = request.get_json(force=True)
    try:
        closing = int(d.get("closing_cash"))
    except (TypeError, ValueError):
        return jsonify(error="Uang kas akhir harus angka"), 400
    expected = expected_cash(s)
    db().execute("UPDATE shifts SET clock_out=?, closing_cash=?, expected_cash=?, note=? WHERE id=?",
                 (now(), closing, expected, (d.get("note") or "")[:200], s["id"]))
    db().commit()
    return jsonify(ok=True, expected=expected, diff=closing - expected, shift_id=s["id"])


# ---------------------------------------------------------------- pengeluaran toko
@app.post("/api/expenses")
@login_required()
def add_expense():
    sh = active_shift(session["uid"])
    if not sh:
        return jsonify(error="Mulai shift dulu untuk mencatat pengeluaran"), 400
    d = request.get_json(force=True)
    desc = str(d.get("description", "")).strip()[:100]
    try:
        amount = int(d.get("amount"))
    except (TypeError, ValueError):
        return jsonify(error="Nominal harus berupa angka"), 400
    if not desc or amount <= 0:
        return jsonify(error="Keterangan wajib diisi dan nominal harus lebih dari 0"), 400
    source = d.get("source")
    if source not in ("kasir", "luar"):
        return jsonify(error="Pilih sumber uang: uang kasir atau uang di luar kasir"), 400
    cat = d.get("category") if d.get("category") in EXP_CATS else "Lainnya"
    paid_by = str(d.get("paid_by", "")).strip()[:40] if source == "luar" else ""
    db().execute("INSERT INTO expenses(shift_id,user_id,employee_id,created_at,category,description,amount,source,paid_by) VALUES(?,?,?,?,?,?,?,?,?)",
                 (sh["id"], session["uid"], sh["employee_id"], now(), cat, desc, amount, source, paid_by or None))
    db().commit()
    return jsonify(ok=True)


@app.delete("/api/expenses/<int:eid>")
@login_required()
def del_expense(eid):
    u = current_user()
    x = one("SELECT e.*, s.clock_out FROM expenses e LEFT JOIN shifts s ON s.id=e.shift_id WHERE e.id=?", (eid,))
    if not x:
        return jsonify(error="Data tidak ditemukan"), 404
    # kasir hanya boleh menghapus catatan miliknya selama shift masih berjalan (koreksi salah ketik); admin kapan saja
    if u["role"] != "admin" and (x["user_id"] != u["id"] or x["clock_out"]):
        return jsonify(error="Pengeluaran pada shift yang sudah ditutup hanya bisa dihapus admin"), 403
    db().execute("DELETE FROM expenses WHERE id=?", (eid,))
    if x["clock_out"]:  # shift sudah ditutup: hitung ulang kas seharusnya yang tersimpan agar selisih tetap konsisten
        sh = one("SELECT * FROM shifts WHERE id=?", (x["shift_id"],))
        db().execute("UPDATE shifts SET expected_cash=? WHERE id=?", (expected_cash(sh), sh["id"]))
    db().commit()
    return jsonify(ok=True)


@app.get("/api/expenses")
@login_required(admin=True)
def list_expenses():
    f, t = request.args.get("from") or "0000-01-01", request.args.get("to") or "9999-12-31"
    data = rows("SELECT x.*, IFNULL(e.name,u.name) cashier, s.shift_name FROM expenses x LEFT JOIN users u ON u.id=x.user_id "
                "LEFT JOIN employees e ON e.id=x.employee_id LEFT JOIN shifts s ON s.id=x.shift_id "
                "WHERE date(x.created_at) BETWEEN ? AND ? ORDER BY x.created_at DESC LIMIT 500", (f, t))
    return jsonify(items=data, kasir=sum(x["amount"] for x in data if x["source"] == "kasir"),
                   luar=sum(x["amount"] for x in data if x["source"] == "luar"))


# ---------------------------------------------------------------- laporan shift (teks siap kirim ke WhatsApp)
HARI = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"]
BULAN = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"]


def rupiah(n):
    n = int(round(n or 0))
    return ("-" if n < 0 else "") + "Rp " + f"{abs(n):,}".replace(",", ".")


def build_shift_report(sid, with_stock=True):
    """Susun laporan shift sebagai teks berformat WhatsApp (*tebal*, _miring_)."""
    s = one("SELECT s.*, IFNULL(e.name,u.name) holder FROM shifts s JOIN users u ON u.id=s.user_id "
            "LEFT JOIN employees e ON e.id=s.employee_id WHERE s.id=?", (sid,))
    if not s:
        return None
    st = shift_stats(sid)
    by = st["by_method"]
    ex = shift_expenses(sid)
    expected = s["opening_cash"] + by["tunai"]["total"] - ex["kasir"]
    closed = s["clock_out"] is not None
    void = one("SELECT COUNT(*) n, IFNULL(SUM(total),0) v FROM orders WHERE shift_id=? AND status='batal'", (sid,))
    top = rows("SELECT i.name, SUM(i.qty) qty FROM order_items i JOIN orders o ON o.id=i.order_id "
               "WHERE o.shift_id=? AND o.status='selesai' GROUP BY i.name ORDER BY qty DESC, i.name LIMIT 10", (sid,))
    hos = shift_handovers(sid)
    holders = " → ".join([h["from_name"] or "?" for h in hos] + [s["holder"]])
    day = dt.datetime.strptime(s["clock_in"][:10], "%Y-%m-%d")
    store = get_settings().get("store_name") or "DapuQite"
    L = [f"*LAPORAN SHIFT {s['shift_name'].upper()}*", f"*{store}*",
         f"{HARI[day.weekday()]}, {day.day} {BULAN[day.month - 1]} {day.year}",
         f"Kasir: *{holders}*",
         f"{s['clock_in'][11:16]} – {s['clock_out'][11:16] if closed else 'masih berjalan'} WIB"
         + ("" if closed else " _(laporan sementara)_"),
         "", "*PENJUALAN*",
         f"Jumlah transaksi: {st['count']}",
         f"Total penjualan: *{rupiah(st['total'])}*"]
    if st["count"]:
        L.append(f"Rata-rata/transaksi: {rupiah(st['total'] / st['count'])}")
    L += ["", "*METODE PEMBAYARAN*"]
    for k, label in ((k, v["label"]) for k, v in get_settings()["pay_methods"].items()):
        L.append(f"• {label}: {rupiah(by[k]['total'])} ({by[k]['n']} trx)")
    L += ["", "*KAS TUNAI*",
          f"Modal awal: {rupiah(s['opening_cash'])}",
          f"Penjualan tunai: {rupiah(by['tunai']['total'])}",
          f"Pengeluaran dari uang kasir: {'-' if ex['kasir'] else ''}{rupiah(ex['kasir'])}",
          f"Kas seharusnya: *{rupiah(expected)}*"]
    if closed:
        diff = s["closing_cash"] - expected
        L.append(f"Kas dihitung: *{rupiah(s['closing_cash'])}*")
        L.append("Selisih: *PAS* " if diff == 0 else
                 f"Selisih: *{'+' if diff > 0 else ''}{rupiah(diff)}* " + ("(lebih)" if diff > 0 else "(KURANG) "))
    else:
        L.append("_Kas dihitung: belum (shift belum ditutup)_")
    if hos:
        L += ["", "*SERAH TERIMA KASIR*"]
        for h in hos:
            tail = ("kas tidak dihitung" if h["counted_cash"] is None else
                    f"kas dihitung {rupiah(h['counted_cash'])} dari {rupiah(h['expected_cash'])}, selisih "
                    + ("PAS" if h["diff"] == 0 else f"{'+' if h['diff'] > 0 else ''}{rupiah(h['diff'])}"))
            L.append(f"• {h['created_at'][11:16]} {h['from_name']} ➜ {h['to_name']} — {tail}")
        if closed and any(h["diff"] is not None for h in hos):
            fin = (s["closing_cash"] - expected) - sum(h["diff"] or 0 for h in hos)
            L.append(f"Selisih kasir akhir ({s['holder']}): " + ("*PAS*" if fin == 0 else f"*{'+' if fin > 0 else ''}{rupiah(fin)}*"))
    if ex["items"]:
        L += ["", "*PENGELUARAN*"]
        for x in ex["items"]:
            tag = "uang kasir" if x["source"] == "kasir" else "uang luar kasir" + (f", {x['paid_by']}" if x["paid_by"] else "")
            L.append(f"• {x['description']} — {rupiah(x['amount'])} _({tag})_")
        L.append(f"Dari uang kasir: *{rupiah(ex['kasir'])}*")
        if ex["luar"]:
            L.append(f"Dari uang di luar kasir: *{rupiah(ex['luar'])}* _(tidak mengurangi kas laci)_")
    if void["n"]:
        L += ["", "*TRANSAKSI BATAL*", f"{void['n']} transaksi, senilai {rupiah(void['v'])}"]
    if with_stock:
        L += stock_report_lines(s["clock_in"][:10])
    if top:
        L += ["", "*MENU TERJUAL*"]
        L += [f"{i}. {t['name']} — {t['qty']} porsi" for i, t in enumerate(top, 1)]
    note = (s.get("note") or "").strip()
    if note and note != "Data simulasi":
        L += ["", f"Catatan: {note}"]
    return "\n".join(L)


@app.get("/api/shifts/<int:sid>/report")
@login_required()
def shift_report(sid):
    s = one("SELECT user_id, clock_out FROM shifts WHERE id=?", (sid,))
    if not s:
        return jsonify(error="Shift tidak ditemukan"), 404
    u = current_user()
    if u["role"] != "admin" and s["user_id"] != u["id"]:
        return jsonify(error="Anda tidak berhak melihat laporan shift ini"), 403
    if not s["clock_out"]:
        return jsonify(error="Laporan shift hanya tersedia setelah shift ditutup"), 400
    return jsonify(text=build_shift_report(sid, request.args.get("stok") != "0"))


@app.get("/api/shifts")
@login_required()
def shifts():
    u = current_user()
    f, t = request.args.get("from", "0000-01-01"), request.args.get("to", "9999-12-31")
    sql = ("SELECT s.*, u.name user_name, IFNULL(e.name,u.name) holder, (SELECT COUNT(*) FROM orders o WHERE o.shift_id=s.id AND o.status='selesai') n_orders,"
           " (SELECT IFNULL(SUM(total),0) FROM orders o WHERE o.shift_id=s.id AND o.status='selesai') sales"
           " FROM shifts s JOIN users u ON u.id=s.user_id LEFT JOIN employees e ON e.id=s.employee_id WHERE date(s.clock_in) BETWEEN ? AND ?")
    args = [f, t]
    if u["role"] != "admin":
        sql += " AND s.user_id=?"
        args.append(u["id"])
    data = rows(sql + " ORDER BY s.id DESC LIMIT 200", args)
    chain = {}
    for h in rows("SELECT h.shift_id, ef.name fname FROM shift_handovers h LEFT JOIN employees ef ON ef.id=h.from_employee_id ORDER BY h.id"):
        chain.setdefault(h["shift_id"], []).append(h["fname"] or "?")
    for r in data:
        r["holder_chain"] = " → ".join(chain[r["id"]] + [r["holder"]]) if r["id"] in chain else r["holder"]
    return jsonify(data)


# ---------------------------------------------------------------- open bill (pesanan belum dibayar)
def clean_bill_items(raw):
    out = []
    for it in raw or []:
        try:
            pid, q = int(it.get("product_id")), int(it.get("qty", 0))
        except (TypeError, ValueError, AttributeError):
            return None
        if q < 1 or q > 99 or not one("SELECT 1 x FROM products WHERE id=?", (pid,)):
            return None
        out.append({"product_id": pid, "qty": q, "note": str(it.get("note") or "").strip()[:100]})
    return out or None


def make_slips(label, code, lines, addition=False, reprint=False):
    """Data struk order checker (semua item) dan struk dapur (hanya kategori dapur, hanya item yang belum dikirim).
    lines: [{product_id, qty, note, delta}] - delta = jumlah yang baru dikirim ke dapur."""
    kc = set(get_settings().get("kitchen_categories") or [])
    allv, kitchen = [], []
    for ln in lines:
        p = one("SELECT name,category FROM products WHERE id=?", (ln["product_id"],))
        name = p["name"] if p else "(menu dihapus)"
        allv.append({"name": name, "qty": ln["qty"], "note": ln.get("note") or "", "new": ln["delta"] > 0})
        if p and p["category"] in kc and ln["delta"] > 0:
            kitchen.append({"name": name, "qty": ln["delta"], "note": ln.get("note") or ""})
    return {"label": label or "", "code": code, "time": now(), "addition": addition, "reprint": reprint, "all": allv, "kitchen": kitchen}


def sent_map(items_json):
    return {(i["product_id"], i.get("note") or ""): i.get("sent", 0) for i in json.loads(items_json or "[]")}


def bill_view(r):
    items, total = json.loads(r["items"]), 0
    for it in items:
        p = one("SELECT name,price,active FROM products WHERE id=?", (it["product_id"],))
        it["name"], it["price"] = (p["name"], p["price"]) if p else ("(menu dihapus)", 0)
        total += it["price"] * it["qty"]
    return {"id": r["id"], "label": r["label"], "created_at": r["created_at"], "items": items,
            "n_items": sum(i["qty"] for i in items), "total": total}


@app.get("/api/open-bills")
@login_required()
def list_open_bills():
    return jsonify([bill_view(r) for r in rows("SELECT * FROM open_bills ORDER BY created_at")])


@app.post("/api/open-bills")
@login_required()
def save_open_bill():
    d = request.get_json(force=True)
    label = str(d.get("label") or "").strip()[:30]
    items = clean_bill_items(d.get("items"))
    if not label:
        return jsonify(error="Isi nama pelanggan / nomor meja"), 400
    if not items:
        return jsonify(error="Pesanan masih kosong"), 400
    ts, bid = now(), d.get("id")
    old = one("SELECT * FROM open_bills WHERE id=?", (bid,)) if bid else None
    sent = sent_map(old["items"]) if old else {}
    lines = []
    for it in items:
        s = min(sent.get((it["product_id"], it["note"]), 0), it["qty"])
        lines.append({**it, "delta": it["qty"] - s})
        it["sent"] = it["qty"]  # setelah slip keluar, seluruh item dianggap sudah dikirim ke dapur
    if old:
        db().execute("UPDATE open_bills SET label=?, items=?, updated_at=? WHERE id=?", (label, json.dumps(items), ts, bid))
    else:
        bid = db().execute("INSERT INTO open_bills(label,items,created_at,updated_at,user_id) VALUES(?,?,?,?,?)",
                           (label, json.dumps(items), ts, ts, session["uid"])).lastrowid
    db().commit()
    slips = make_slips(label, f"BILL-{bid}", lines, addition=any(sent.values()))
    if old and not any(ln["delta"] > 0 for ln in lines):
        slips["all"] = []  # tidak ada item baru: tidak perlu mencetak ulang
    return jsonify(bill=bill_view(one("SELECT * FROM open_bills WHERE id=?", (bid,))), slips=slips)


@app.get("/api/open-bills/<int:bid>/slips")
@login_required()
def reprint_bill_slips(bid):
    r = one("SELECT * FROM open_bills WHERE id=?", (bid,))
    if not r:
        return jsonify(error="Bill tidak ditemukan"), 404
    lines = [{**i, "delta": i["qty"]} for i in json.loads(r["items"])]
    return jsonify(slips=make_slips(r["label"], f"BILL-{bid}", lines, reprint=True))


@app.post("/api/open-bills/move")
@login_required()
def move_bill_items():
    """Pindahkan item antar open bill, atau gabungkan seluruh bill ke bill lain."""
    d = request.get_json(force=True)
    src = one("SELECT * FROM open_bills WHERE id=?", (d.get("from_id"),))
    if not src:
        return jsonify(error="Bill asal tidak ditemukan"), 404
    s_items = json.loads(src["items"])
    picks, seen = [], set()
    for x in d.get("items") or []:
        try:
            i, q = int(x.get("index")), int(x.get("qty"))
        except (TypeError, ValueError, AttributeError):
            return jsonify(error="Pilihan item tidak valid"), 400
        if i in seen or not 0 <= i < len(s_items) or not 1 <= q <= s_items[i]["qty"]:
            return jsonify(error="Pilihan item tidak valid"), 400
        seen.add(i)
        picks.append((i, q))
    if not picks:
        return jsonify(error="Pilih minimal satu item untuk dipindahkan"), 400
    ts = now()
    if d.get("to_id"):
        dst = one("SELECT * FROM open_bills WHERE id=?", (d.get("to_id"),))
        if not dst or dst["id"] == src["id"]:
            return jsonify(error="Bill tujuan tidak valid"), 400
        d_items = json.loads(dst["items"])
    else:
        label = str(d.get("new_label") or "").strip()[:30]
        if not label:
            return jsonify(error="Isi nama bill tujuan"), 400
        dst, d_items = None, []
    for i, q in picks:
        it = s_items[i]
        same = next((z for z in d_items if z["product_id"] == it["product_id"] and (z.get("note") or "") == (it.get("note") or "")), None)
        left = it["qty"] - q
        moved_sent = it.get("sent", 0) - min(it.get("sent", 0), left)
        if same:
            if same["qty"] + q > 99:
                return jsonify(error=f"Jumlah {one('SELECT name FROM products WHERE id=?', (it['product_id'],))['name']} di bill tujuan melebihi 99"), 400
            same["qty"] += q
            same["sent"] = same.get("sent", 0) + moved_sent
        else:
            d_items.append({"product_id": it["product_id"], "qty": q, "note": it.get("note") or "", "sent": moved_sent})
    for i, q in picks:
        s_items[i]["sent"] = min(s_items[i].get("sent", 0), s_items[i]["qty"] - q)
        s_items[i]["qty"] -= q
    s_items = [z for z in s_items if z["qty"] > 0]
    if dst:
        db().execute("UPDATE open_bills SET items=?, updated_at=? WHERE id=?", (json.dumps(d_items), ts, dst["id"]))
        dst_id = dst["id"]
    else:
        dst_id = db().execute("INSERT INTO open_bills(label,items,created_at,updated_at,user_id) VALUES(?,?,?,?,?)",
                              (label, json.dumps(d_items), ts, ts, session["uid"])).lastrowid
    if s_items:
        db().execute("UPDATE open_bills SET items=?, updated_at=? WHERE id=?", (json.dumps(s_items), ts, src["id"]))
    else:
        db().execute("DELETE FROM open_bills WHERE id=?", (src["id"],))
    db().commit()
    return jsonify(target=bill_view(one("SELECT * FROM open_bills WHERE id=?", (dst_id,))), source_deleted=not s_items)


@app.delete("/api/open-bills/<int:bid>")
@login_required()
def delete_open_bill(bid):
    db().execute("DELETE FROM open_bills WHERE id=?", (bid,))
    db().commit()
    return jsonify(ok=True)


# ---------------------------------------------------------------- pesanan / transaksi
@app.post("/api/orders")
@login_required()
def create_order():
    uid = session["uid"]
    sh = active_shift(uid)
    if not sh:
        return jsonify(error="Mulai shift terlebih dahulu di menu Absensi Shift"), 400
    d = request.get_json(force=True)
    method = d.get("payment_method")
    pm = get_settings()["pay_methods"]
    if method not in pm or not pm[method]["enabled"]:
        return jsonify(error="Metode pembayaran tidak tersedia"), 400
    items = d.get("items") or []
    if not items:
        return jsonify(error="Keranjang masih kosong"), 400
    lines, subtotal = [], 0
    for it in items:
        p = one("SELECT * FROM products WHERE id=? AND active=1", (it.get("product_id"),))
        try:
            q = int(it.get("qty", 0))
        except (TypeError, ValueError):
            q = 0
        if not p or q < 1 or q > 99:
            return jsonify(error="Item pesanan tidak valid"), 400
        lines.append((p, q, str(it.get("note") or "").strip()[:100] or None))
        subtotal += p["price"] * q
    tax = round(subtotal * float(get_settings().get("tax_percent", 0)) / 100)
    total = subtotal + tax
    paid, change, ref = total, 0, (d.get("payment_ref") or "").strip()[:40] or None
    if method == "tunai":
        try:
            paid = int(d.get("paid_amount"))
        except (TypeError, ValueError):
            return jsonify(error="Nominal uang tunai tidak valid"), 400
        if paid < total:
            return jsonify(error="Uang yang diterima kurang dari total"), 400
        change = paid - total
    ts = now()
    n = one("SELECT COUNT(*) c FROM orders WHERE date(created_at)=date(?)", (ts,))["c"] + 1
    code = f"DQ-{ts[:10].replace('-', '')}-{n:04d}"
    cur = db().execute(
        "INSERT INTO orders(code,created_at,user_id,shift_id,subtotal,tax,total,payment_method,paid_amount,change_amount,payment_ref,customer,employee_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (code, ts, uid, sh["id"], subtotal, tax, total, method, paid, change, ref, (d.get("customer") or "")[:40], sh["employee_id"]))
    db().executemany("INSERT INTO order_items(order_id,product_id,name,price,qty,note) VALUES(?,?,?,?,?,?)",
                     [(cur.lastrowid, p["id"], p["name"], p["price"], q, n) for p, q, n in lines])
    sent, ob = {}, None
    if d.get("open_bill_id"):
        ob = one("SELECT * FROM open_bills WHERE id=?", (d.get("open_bill_id"),))
        sent = sent_map(ob["items"]) if ob else {}
        db().execute("DELETE FROM open_bills WHERE id=?", (d.get("open_bill_id"),))
    db().commit()
    slines = [{"product_id": p["id"], "qty": q, "note": n or "", "delta": q - min(sent.get((p["id"], n or ""), 0), q)} for p, q, n in lines]
    slips = make_slips((d.get("customer") or "")[:40], code, slines, addition=any(sent.values()))
    if ob and not any(ln["delta"] > 0 for ln in slines):
        slips["all"] = []  # semua item sudah pernah dicetak saat bill disimpan
    return jsonify(order=order_detail(cur.lastrowid), slips=slips)


def order_detail(oid):
    o = one("SELECT o.*, IFNULL(e.name,u.name) cashier, vu.name voided_by_name FROM orders o LEFT JOIN users u ON u.id=o.user_id "
            "LEFT JOIN employees e ON e.id=o.employee_id LEFT JOIN users vu ON vu.id=o.voided_by WHERE o.id=?", (oid,))
    if o:
        o["items"] = rows("SELECT product_id,name,price,qty,note FROM order_items WHERE order_id=?", (oid,))
    return o


@app.get("/api/orders")
@login_required()
def list_orders():
    f = request.args.get("from") or now()[:10]
    t = request.args.get("to") or f
    sql = ("SELECT o.id,o.code,o.created_at,o.total,o.payment_method,o.status,o.void_reason,IFNULL(e.name,u.name) cashier,"
           " (SELECT GROUP_CONCAT(name || ' x' || qty || IFNULL(' (' || note || ')', ''), ', ') FROM order_items WHERE order_id=o.id) items"
           " FROM orders o LEFT JOIN users u ON u.id=o.user_id LEFT JOIN employees e ON e.id=o.employee_id WHERE date(o.created_at) BETWEEN ? AND ?")
    args = [f, t]
    if request.args.get("method"):
        sql += " AND o.payment_method=?"
        args.append(request.args["method"])
    if request.args.get("q"):
        sql += " AND (o.code LIKE ? OR EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.name LIKE ?))"
        args += [f"%{request.args['q']}%"] * 2
    data = rows(sql + " ORDER BY o.created_at DESC LIMIT 500", args)
    return jsonify(orders=data, total=sum(o["total"] for o in data if o["status"] == "selesai"))


@app.get("/api/orders/<int:oid>")
@login_required()
def get_order(oid):
    o = order_detail(oid)
    return (jsonify(order=o) if o else (jsonify(error="Tidak ditemukan"), 404))


@app.post("/api/orders/<int:oid>/void")
@login_required(admin=True)
def void_order(oid):
    reason = str((request.get_json(silent=True) or {}).get("reason", "")).strip()[:120]
    if not reason:
        return jsonify(error="Alasan pembatalan wajib diisi"), 400
    db().execute("UPDATE orders SET status='batal', voided_by=?, voided_at=?, void_reason=? WHERE id=? AND status='selesai'",
                 (session["uid"], now(), reason, oid))
    db().commit()
    return jsonify(ok=True)


# ---------------------------------------------------------------- laporan
@app.get("/api/reports/summary")
@login_required(admin=True)
def report_summary():
    f = request.args.get("from", "0000-01-01")
    t = request.args.get("to", "9999-12-31")
    base = "FROM orders WHERE status='selesai' AND date(created_at) BETWEEN ? AND ?"
    tot = one(f"SELECT COUNT(*) n, IFNULL(SUM(total),0) revenue {base}", (f, t))
    return jsonify(
        orders=tot["n"], revenue=tot["revenue"], avg=round(tot["revenue"] / tot["n"]) if tot["n"] else 0,
        by_method=rows(f"SELECT payment_method m, COUNT(*) n, SUM(total) total {base} GROUP BY payment_method", (f, t)),
        daily=rows(f"SELECT date(created_at) d, COUNT(*) n, SUM(total) total {base} GROUP BY d ORDER BY d DESC LIMIT 31", (f, t))[::-1],
        top=rows("SELECT i.name, SUM(i.qty) qty, SUM(i.qty*i.price) revenue FROM order_items i JOIN orders o ON o.id=i.order_id "
                 "WHERE o.status='selesai' AND date(o.created_at) BETWEEN ? AND ? GROUP BY i.name ORDER BY qty DESC LIMIT 8", (f, t)),
        range=one("SELECT MIN(date(created_at)) a, MAX(date(created_at)) b FROM orders"))


# ---------------------------------------------------------------- FP-Growth
def load_transactions(f="", t=""):
    sql = ("SELECT o.id, i.product_id FROM orders o JOIN order_items i ON i.order_id=o.id WHERE o.status='selesai'")
    args = []
    if f:
        sql += " AND date(o.created_at)>=?"
        args.append(f)
    if t:
        sql += " AND date(o.created_at)<=?"
        args.append(t)
    tx = {}
    for r in db().execute(sql, args):
        tx.setdefault(r["id"], set()).add(r["product_id"])
    return list(tx.values())


def product_names():
    return {r["id"]: r["name"] for r in db().execute("SELECT id,name FROM products")}


def run_fp(f, t, sup, conf, lift, max_len=4):
    tx = load_transactions(f, t)
    return tx, fpgrowth.fpgrowth(tx, sup, conf, lift, max_len)


def _num(v, default):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


@app.get("/api/fpgrowth")
@login_required(admin=True)
def api_fp():
    s = get_settings()
    a = request.args
    f, t = a.get("from", s["fp_date_from"]), a.get("to", s["fp_date_to"])
    sup = min(max(_num(a.get("min_support"), s["min_support"]), 0.0005), 1)
    conf = min(max(_num(a.get("min_confidence"), s["min_confidence"]), 0), 1)
    lift = max(_num(a.get("min_lift"), s["min_lift"]), 0)
    tx, r = run_fp(f, t, sup, conf, lift)
    names = product_names()
    nm = lambda ids: [names.get(i, str(i)) for i in ids]
    n = r["n"]
    price = {p["id"]: p["price"] for p in rows("SELECT id,price FROM products")}
    disc = float(s.get("bundle_discount", 10))

    freq_items = sorted(({"item": names.get(i, i), "count": c, "support": c / n} for i, c in r["item_counts"].items()),
                        key=lambda x: -x["count"]) if n else []
    itemsets = sorted(({"items": nm(sorted(k)), "size": len(k), "count": v, "support": v / n}
                       for k, v in r["itemsets"].items() if len(k) >= 2), key=lambda x: (-x["size"] < 0, -x["count"]))
    itemsets.sort(key=lambda x: (-x["count"]))
    rules = [{"antecedent": nm(x["antecedent"]), "consequent": nm(x["consequent"]), "count": x["count"],
              "support": x["support"], "confidence": x["confidence"], "lift": x["lift"]} for x in r["rules"]]
    # bundling: itemset dengan rule terbaik (lift > 1)
    best = {}
    for x in r["rules"]:
        if x["lift"] <= 1:
            continue
        key = frozenset(x["antecedent"] + x["consequent"])
        if key not in best or x["confidence"] * x["lift"] > best[key]["confidence"] * best[key]["lift"]:
            best[key] = x
    bundles = []
    for key, x in best.items():
        normal = sum(price.get(i, 0) for i in key)
        bundles.append({"items": nm(sorted(key)), "count": x["count"], "support": x["support"], "confidence": x["confidence"],
                        "lift": x["lift"], "normal_price": normal, "bundle_price": int(round(normal * (1 - disc / 100) / 500.0) * 500)})
    bundles.sort(key=lambda b: -(b["lift"] * b["confidence"]))
    # contoh "perhitungan manual": transaksi terurut sesuai prioritas frekuensi
    rank = r.get("rank", {})
    sample = [{"no": i + 1, "items": nm(sorted(tr, key=lambda z: rank.get(z, 10**9)))} for i, tr in enumerate(tx[:15])]
    tree = fpgrowth.tree_outline(fpgrowth.build_tree(tx, r["min_count"])[0], names) if n else []
    return jsonify(params={"from": f, "to": t, "min_support": sup, "min_confidence": conf, "min_lift": lift},
                   n=n, min_count=r["min_count"], n_items=len(freq_items), n_itemsets=len(r["itemsets"]), n_rules=len(rules),
                   freq_items=freq_items, itemsets=itemsets[:300], rules=rules[:500], bundles=bundles[:30],
                   sample=sample, tree=tree)


@app.get("/api/fpgrowth/validate")
@login_required(admin=True)
def api_validate():
    """Bandingkan hasil FP-Growth dengan hitung manual (brute-force) untuk bukti validasi."""
    s = get_settings()
    a = request.args
    f, t = a.get("from", s["fp_date_from"]), a.get("to", s["fp_date_to"])
    sup = min(max(_num(a.get("min_support"), s["min_support"]), 0.0005), 1)
    tx, r = run_fp(f, t, sup, 0, 0, 4)
    manual = fpgrowth.brute_force(tx, sup, 4)
    fp = r["itemsets"]
    names = product_names()
    diff = [{"items": [names.get(i, i) for i in sorted(k)], "fpgrowth": fp.get(k), "manual": manual.get(k)}
            for k in set(fp) | set(manual) if fp.get(k) != manual.get(k)]
    return jsonify(n=r["n"], fpgrowth_itemsets=len(fp), manual_itemsets=len(manual), mismatches=diff[:50],
                   identical=not diff)


_rec_cache = {"key": None, "rules": []}


def cached_rules():
    s = get_settings()
    n = one("SELECT COUNT(*) c FROM orders")["c"]
    key = (n // 25, s["fp_date_from"], s["fp_date_to"], s["min_support"], s["min_confidence"], s["min_lift"])
    if _rec_cache["key"] != key:
        _, r = run_fp(s["fp_date_from"], s["fp_date_to"], s["min_support"], s["min_confidence"], max(s["min_lift"], 1.0001))
        _rec_cache.update(key=key, rules=r["rules"])
    return _rec_cache["rules"]


@app.get("/api/recommend")
@login_required()
def recommend():
    s = get_settings()
    if not s["show_recommendation"]:
        return jsonify(recs=[])
    cart = {int(x) for x in request.args.get("items", "").split(",") if x.strip().isdigit()}
    if not cart:
        return jsonify(recs=[])
    names = product_names()
    active = {r["id"] for r in db().execute("SELECT id FROM products WHERE active=1")}
    best = {}
    for r in cached_rules():
        if set(r["antecedent"]) <= cart:
            for c in r["consequent"]:
                if c in cart or c not in active:
                    continue
                score = r["confidence"] * r["lift"]
                if c not in best or score > best[c][0]:
                    best[c] = (score, r)
    recs = [{"product_id": c, "name": names[c], "confidence": r["confidence"], "lift": r["lift"], "support": r["support"],
             "because": [names[i] for i in r["antecedent"]]}
            for c, (sc, r) in sorted(best.items(), key=lambda kv: -kv[1][0])[:int(s["rec_max"])]]
    return jsonify(recs=recs)


@app.get("/api/fpgrowth/export")
@login_required(admin=True)
def export_rules():
    resp = api_fp().get_json()
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["Antecedent (jika membeli)", "Consequent (maka membeli)", "Jumlah", "Support", "Confidence", "Lift"])
    for r in resp["rules"]:
        w.writerow([" + ".join(r["antecedent"]), " + ".join(r["consequent"]), r["count"],
                    f"{r['support']:.4f}", f"{r['confidence']:.4f}", f"{r['lift']:.4f}"])
    return Response(out.getvalue(), mimetype="text/csv",
                    headers={"Content-Disposition": "attachment; filename=aturan_asosiasi_fpgrowth.csv"})


@app.post("/api/reset-demo")
@login_required(admin=True)
def reset_demo():
    """Kosongkan SEMUA transaksi & absensi (untuk mulai memakai data asli). Menu, user, pengaturan tetap."""
    c = db()
    for t in ("order_items", "orders", "shifts", "attendance", "expenses", "stock_days"):
        c.execute(f"DELETE FROM {t}")
    c.commit()
    _rec_cache["key"] = None
    return jsonify(ok=True)


# ---------------------------------------------------------------- stok harian
# Aturan: Awal = Akhir hari terakhir yang tersimpan (otomatis lintas hari). Masuk & Keluar diisi kasir.
# Akhir = Awal + Masuk - Keluar (otomatis). Kasir mengisi di halaman Kasir > Stok; Back Office hanya melihat.
def _qty(v):
    try:
        x = float(str(v).strip().replace(",", ".")) if v not in (None, "") else 0.0
    except ValueError:
        raise ValueError("Jumlah harus berupa angka")
    if x != x or x < 0 or x > 1e9:
        raise ValueError("Jumlah tidak valid (tidak boleh minus)")
    return round(x, 3)


def fnum(x):
    """Angka gaya Indonesia: 1.470 / 24,5 (maks. 3 desimal, tanpa nol di belakang)."""
    s = f"{round(float(x), 3):,.3f}".rstrip("0").rstrip(".")
    return s.replace(",", "_").replace(".", ",").replace("_", ".")


def _day_arg(v):
    v = (v or now()[:10]).strip()
    try:
        dt.date.fromisoformat(v)
    except ValueError:
        raise ValueError("Tanggal tidak valid")
    return v


def stock_day(day):
    saved = {r["item_id"]: r for r in rows("SELECT * FROM stock_days WHERE day=?", (day,))}
    items = rows("SELECT * FROM stock_items WHERE active=1 OR id IN (SELECT item_id FROM stock_days WHERE day=?) "
                 "ORDER BY sort_order, id", (day,))
    prev = {r["item_id"]: r["closing"] for r in rows(
        "SELECT d.item_id, d.closing FROM stock_days d JOIN (SELECT item_id, MAX(day) md FROM stock_days WHERE day<? "
        "GROUP BY item_id) m ON m.item_id=d.item_id AND m.md=d.day", (day,))}
    out = []
    for it in items:
        r = saved.get(it["id"])
        opening = r["opening"] if r else prev.get(it["id"], it["initial"])
        masuk, keluar = (r["masuk"], r["keluar"]) if r else (0.0, 0.0)
        closing = round(opening + masuk - keluar, 3)
        out.append(dict(id=it["id"], name=it["name"], unit=it["unit"], category=it["category"], min_stock=it["min_stock"],
                        opening=opening, masuk=masuk, keluar=keluar, closing=closing,
                        low=bool(it["min_stock"] and closing <= it["min_stock"])))
    by = None
    if saved:
        last = max(saved.values(), key=lambda r: r["updated_at"] or "")
        e = one("SELECT name FROM employees WHERE id=?", (last["employee_id"],)) if last["employee_id"] else None
        by = e["name"] if e else None
    d = dt.date.fromisoformat(day)
    return dict(day=day, label=f"{HARI[d.weekday()]}, {d.day} {BULAN[d.month - 1]} {d.year}", saved=bool(saved), by=by, items=out)


def stock_report_lines(day):
    st = stock_day(day)
    if not st["saved"]:
        return ["", "*STOK HARIAN*", "_Belum diisi hari ini_"]
    used = [i for i in st["items"] if i["masuk"] or i["keluar"]]
    L = ["", f"*STOK HARIAN* ({len(used)} barang bergerak)" if used else "*STOK HARIAN*"]
    if not used:
        L.append("Tidak ada barang masuk/keluar")
    for i in used:
        parts = [fnum(i["opening"])] + (["+" + fnum(i["masuk"])] if i["masuk"] else []) + (["-" + fnum(i["keluar"])] if i["keluar"] else [])
        L.append(f"• {i['name']}: {' '.join(parts)} = *{fnum(i['closing'])}* {i['unit']}")
    low = [i for i in st["items"] if i["low"]]
    if low:
        L += ["", "*STOK MENIPIS*"] + [f"• {i['name']}: {fnum(i['closing'])} {i['unit']} (min. {fnum(i['min_stock'])})" for i in low]
    rest = len(st["items"]) - len(used)
    if used and rest > 0:
        L.append(f"_{rest} barang lain tidak berubah_")
    return L


@app.get("/api/stock/day")
@login_required()
def api_stock_day():
    try:
        return jsonify(stock_day(_day_arg(request.args.get("date"))))
    except ValueError as e:
        return jsonify(error=str(e)), 400


@app.put("/api/stock/day")
@login_required()
def api_stock_save():
    u = current_user()
    if u["role"] == "admin":
        return jsonify(error="Back Office hanya menampilkan hasil. Stok diisi kasir di halaman Kasir > Stok"), 403
    sh = active_shift(u["id"])
    if not sh:
        return jsonify(error="Mulai shift dulu supaya tercatat siapa yang mengisi stok"), 400
    day = now()[:10]  # kasir hanya boleh mengisi stok hari ini
    d = request.get_json(force=True) or {}
    try:
        sub = {int(x["id"]): (_qty(x.get("masuk")), _qty(x.get("keluar"))) for x in d.get("items", [])}
    except (ValueError, KeyError, TypeError) as e:
        return jsonify(error=str(e) if isinstance(e, ValueError) else "Data stok tidak valid"), 400
    st = stock_day(day)
    c, ts = db(), now()
    for it in st["items"]:
        m, k = sub.get(it["id"], (it["masuk"], it["keluar"]))
        if k > it["opening"] + m + 1e-9:
            return jsonify(error=f"Keluar {it['name']} ({fnum(k)}) melebihi stok tersedia ({fnum(it['opening'] + m)} {it['unit']})"), 400
    for it in st["items"]:
        m, k = sub.get(it["id"], (it["masuk"], it["keluar"]))
        c.execute("INSERT INTO stock_days(day,item_id,opening,masuk,keluar,closing,employee_id,user_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?) "
                  "ON CONFLICT(day,item_id) DO UPDATE SET masuk=excluded.masuk, keluar=excluded.keluar, closing=excluded.closing, "
                  "employee_id=excluded.employee_id, user_id=excluded.user_id, updated_at=excluded.updated_at",
                  (day, it["id"], it["opening"], m, k, round(it["opening"] + m - k, 3), sh["employee_id"], u["id"], ts))
    c.commit()
    return jsonify(ok=True)


@app.get("/api/stock/days")
@login_required(admin=True)
def api_stock_days():
    n = min(max(int(request.args.get("n", 30) or 30), 1), 366)
    today = now()[:10]
    start = (dt.date.fromisoformat(today) - dt.timedelta(days=n - 1)).isoformat()
    names = {e["id"]: e["name"] for e in rows("SELECT id,name FROM employees")}
    sv = {r["day"]: r for r in rows(
        "SELECT day, COUNT(*) n, SUM(CASE WHEN masuk>0 OR keluar>0 THEN 1 ELSE 0 END) used, MAX(employee_id) eid "
        "FROM stock_days WHERE day>=? GROUP BY day", (start,))}
    first = one("SELECT MIN(day) d FROM stock_days")["d"]
    out = []
    for i in range(n):
        day = (dt.date.fromisoformat(today) - dt.timedelta(days=i)).isoformat()
        r = sv.get(day)
        out.append(dict(day=day, saved=bool(r), used=(r["used"] or 0) if r else 0, by=names.get(r["eid"]) if r else None,
                        missed=bool(not r and day < today and first and day > first)))
        if first and day <= first:
            break
    return jsonify(out)


@app.get("/api/stock/export")
@login_required(admin=True)
def api_stock_export():
    f, t = request.args.get("from", "0000-01-01"), request.args.get("to", "9999-12-31")
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["Tanggal", "Barang", "Kategori", "Satuan", "Awal", "Masuk", "Keluar", "Akhir", "Diisi oleh"])
    for r in rows("SELECT d.*, i.name, i.unit, i.category, (SELECT e.name FROM employees e WHERE e.id=d.employee_id) filled_by "
                  "FROM stock_days d JOIN stock_items i ON i.id=d.item_id WHERE d.day BETWEEN ? AND ? ORDER BY d.day, i.sort_order, i.id", (f, t)):
        w.writerow([r["day"], r["name"], r["category"], r["unit"], r["opening"], r["masuk"], r["keluar"], r["closing"], r["filled_by"] or ""])
    return Response(out.getvalue(), mimetype="text/csv", headers={"Content-Disposition": "attachment; filename=stok_harian.csv"})


def _item_payload(d):
    name, unit = (d.get("name") or "").strip(), (d.get("unit") or "").strip().upper()
    if not name or not unit:
        raise ValueError("Nama dan satuan wajib diisi")
    return (name[:60], unit[:12], ((d.get("category") or "Bahan").strip() or "Bahan")[:30], _qty(d.get("initial")), _qty(d.get("min_stock")),
            1 if d.get("active", True) else 0)


@app.get("/api/stock/items")
@login_required(admin=True)
def api_stock_items():
    return jsonify(rows("SELECT * FROM stock_items ORDER BY sort_order, id"))


@app.post("/api/stock/items")
@login_required(admin=True)
def api_stock_item_add():
    try:
        p = _item_payload(request.get_json(force=True))
    except ValueError as e:
        return jsonify(error=str(e)), 400
    mx = one("SELECT IFNULL(MAX(sort_order),0) m FROM stock_items")["m"]
    db().execute("INSERT INTO stock_items(name,unit,category,initial,min_stock,active,sort_order) VALUES(?,?,?,?,?,?,?)", p + (mx + 1,))
    db().commit()
    return jsonify(ok=True)


@app.put("/api/stock/items/<int:iid>")
@login_required(admin=True)
def api_stock_item_edit(iid):
    try:
        p = _item_payload(request.get_json(force=True))
    except ValueError as e:
        return jsonify(error=str(e)), 400
    db().execute("UPDATE stock_items SET name=?,unit=?,category=?,initial=?,min_stock=?,active=? WHERE id=?", p + (iid,))
    db().commit()
    return jsonify(ok=True)


# ---------------------------------------------------------------- halaman
@app.get("/")
def index():
    return send_from_directory("static", "index.html")


if not os.path.exists(seed.DB_PATH):
    seed.init()
else:
    seed.migrate()  # upgrade otomatis database lama

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    try:
        app.run(host="0.0.0.0", port=port, debug=False)
    except OSError:
        print(f"\nPort {port} sedang dipakai program lain. Jalankan ulang dengan port lain, mis. (Windows) set PORT=5001 lalu python app.py")

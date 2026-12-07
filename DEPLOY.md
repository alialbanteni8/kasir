# Panduan Hosting DapuQite POS

> Aplikasi ini **Flask + SQLite**. Tidak bisa di-host di Streamlit Cloud / hosting statis (Netlify, GitHub Pages).
> Butuh server Python dengan **disk permanen** (file `dapuqite.db` harus awet).

## Variabel lingkungan (environment)
| Nama | Fungsi |
|---|---|
| `SECRET_KEY` | Kunci sesi login. Kalau kosong, dibuat acak otomatis & disimpan di `.secret_key` |
| `DB_PATH` | Lokasi file database (default: folder aplikasi). Arahkan ke disk permanen bila perlu |
| `COOKIE_SECURE=1` | Aktifkan jika sudah HTTPS |
| `TRUST_PROXY=1` | Aktifkan jika di belakang nginx / load balancer |
| `PORT` | Port (default 5000, untuk `python app.py`) |

## A. PythonAnywhere (paling mudah, cocok demo/sidang)
1. Daftar di pythonanywhere.com → tab **Files** → unggah zip → **Bash console**: `unzip dapuqite.zip`
2. Tab **Web** → *Add a new web app* → **Manual configuration** → pilih versi Python
3. **Source code**: `/home/USERNAME/dapuqite`
4. Buka *WSGI configuration file*, ganti seluruh isinya:
   ```python
   import sys, os
   sys.path.insert(0, '/home/USERNAME/dapuqite')
   os.environ['COOKIE_SECURE'] = '1'
   os.environ['TRUST_PROXY'] = '1'
   from wsgi import application
   ```
5. **Reload** → buka `USERNAME.pythonanywhere.com`

## B. VPS (Ubuntu) — untuk pemakaian nyata
```bash
sudo apt install python3-venv nginx
cd /opt && sudo unzip dapuqite.zip && cd dapuqite
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
```
`/etc/systemd/system/dapuqite.service`
```ini
[Unit]
Description=DapuQite POS
After=network.target
[Service]
WorkingDirectory=/opt/dapuqite
Environment=COOKIE_SECURE=1 TRUST_PROXY=1
ExecStart=/opt/dapuqite/.venv/bin/gunicorn -w 2 -b 127.0.0.1:8000 wsgi:app
Restart=always
User=www-data
[Install]
WantedBy=multi-user.target
```
nginx (`proxy_pass http://127.0.0.1:8000;` + header `X-Forwarded-For/Proto/Host`), lalu HTTPS: `sudo certbot --nginx`.

## C. Render / Railway / Fly.io
Gunakan `Procfile` yang ada. **Wajib pasang Volume/Disk permanen**, set `DB_PATH` ke dalam volume tersebut
(contoh `/data/dapuqite.db`). Tanpa itu data hilang tiap deploy ulang.

## Sebelum online — wajib
- [ ] Ganti semua password & PIN contoh (aplikasi menampilkan peringatan kuning untuk admin selama masih default)
- [ ] Kosongkan data simulasi: Back Office → Data
- [ ] Jangan jalankan `python seed.py` di server produksi (menghapus seluruh database)
- [ ] Repo GitHub **Private**; `dapuqite.db` & `.secret_key` jangan di-commit (sudah ada di `.gitignore`)
- [ ] Backup harian: `sqlite3 dapuqite.db ".backup '/backup/dapuqite-$(date +%F).db'"`

## Keamanan bawaan
- 5× salah login/PIN → terkunci 5 menit
- Cookie `HttpOnly`, `SameSite=Lax`, `Secure` (jika `COOKIE_SECURE=1`)
- Endpoint cek kesehatan: `/healthz`

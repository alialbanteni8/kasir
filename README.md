# DapuQite POS — Sistem Penjualan (Kasir) Berbasis Web + Rekomendasi FP-Growth

Aplikasi pendukung skripsi **"Analisis Pola Transaksi Penjualan Menggunakan Algoritma FP-Growth untuk
Rekomendasi Kombinasi Produk Sistem Penjualan Berbasis Web pada DapuQite"** (Ali Al Banteni, 231011401898).

## Menjalankan
```bash
pip install -r requirements.txt
python app.py          # buka http://localhost:5000
```
Database SQLite (`dapuqite.db`) dibuat otomatis berisi **data simulasi** 1 Agu–30 Sep 2026 (±4.900 transaksi).
- `python seed.py`          → reset ke data demo
- `python seed.py --empty`  → database kosong (menu, user, pengaturan saja) untuk data asli

Akun awal (WAJIB diganti): `admin / admin123`, `kasir1 / kasir123`, `kasir2 / kasir123`.
PIN karyawan contoh (ganti di Back Office → Karyawan): Rina `1111`, Dimas `2222`, Wulan `5555`, Sari `3333`, Budi `4444`.
Akun login = perangkat/kasir yang membuka aplikasi; **karyawan** = orang yang bertanggung jawab (dipilih + PIN saat mulai shift).
Void transaksi wajib mengisi alasan dan mencatat siapa yang membatalkan.
Database lama otomatis di-upgrade saat `python app.py` dijalankan (karyawan dibuat dari akun kasir, PIN `1234`).
Produksi: set env `SECRET_KEY` dan jalankan di belakang HTTPS / gunicorn.

## Fitur
| Fitur | Keterangan |
|---|---|
| Login | Peran **admin** & **kasir**, password ter-hash, sesi cookie |
| Tampilan menu | Grid/list, kategori, pencarian, keranjang, rekomendasi "sering dibeli bersamaan" |
| Pembayaran | **Tunai** (kembalian otomatis), **QRIS** (unggah QR toko / simulasi), **Debit** (no. referensi EDC) + struk cetak |
| Riwayat pesanan | Filter tanggal/metode/pencarian, detail struk, void (admin) |
| Absensi shift kasir | Pilih **kasir pemegang** + PIN pribadi, modal kas, tutup shift + selisih kas, **serah terima kasir** di tengah shift. Setiap transaksi, void, dan selisih kas tercatat atas nama pemegang kasir |
| Laporan shift | Teks rapi (penjualan, metode bayar, kas & selisih, void, menu terjual) siap **disalin / dikirim ke grup WhatsApp**. Muncul setelah tutup shift/serah terima, sebagai *laporan sementara* saat shift berjalan, dan per baris di riwayat shift |
| Pengeluaran | Kasir mencatat belanja/biaya saat shift (keterangan, nominal, kategori) dengan **sumber uang**: *uang kasir* (mengurangi kas laci → "kas seharusnya" ikut turun, jadi bukan selisih) atau *di luar kasir* (uang pribadi/pemilik, hanya dicatat + siapa yang menalangi). Masuk ke laporan shift; admin melihat rekap di Back Office → Pengeluaran |
| Absensi karyawan | Semua karyawan (kasir, koki, pelayan, dst.) absen masuk/pulang dengan PIN pribadi; admin bisa koreksi/input manual |
| Stok harian | Menu **Stok** di halaman Kasir: Awal (otomatis = Akhir hari sebelumnya), **Masuk** & **Keluar** diisi kasir, **Akhir** dihitung otomatis. Ikut masuk ke laporan shift WhatsApp (bisa dicentang). Back Office → *Hasil Stok Harian* hanya menampilkan hasil + ekspor CSV; *Daftar Bahan* untuk kelola barang & stok minimum |
| Back Office | Dashboard, **pengaturan tampilan kasir** (nama, warna, tema, layout, kolom, toggle elemen, pajak, shift, footer struk, QRIS), kelola menu, **karyawan & PIN**, **rekap per kasir** (transaksi, void, selisih kas), rekap absensi, akun login, analisis FP-Growth |

## FP-Growth (`fpgrowth.py`)
Implementasi dari nol: hitung frekuensi → urut item → bangun **FP-Tree** (2× scan) → conditional pattern base →
frequent itemset → aturan asosiasi dengan **Support, Confidence, Lift Ratio**.
Back Office → *Analisis FP-Growth* menyediakan: aturan, usulan bundling, frekuensi item, frequent itemset,
bahan perhitungan manual + FP-Tree, ekspor CSV, dan **Validasi** (bandingkan dengan hitung brute-force).
Parameter yang disimpan ("Simpan sebagai parameter kasir") dipakai untuk rekomendasi di layar kasir.

## Struktur
```
app.py        API Flask (auth, menu, order, shift, laporan, FP-Growth)
fpgrowth.py   algoritma FP-Growth
seed.py       skema DB + data demo
static/       index.html, style.css, app.js (SPA tanpa build)
```

## Struk order checker & struk dapur

Keluar otomatis saat kasir menekan **Simpan Bill** atau **membayar** pesanan.
- **Order checker**: seluruh pesanan (semua kategori), dengan catatan per menu.
- **Struk dapur**: hanya menu dari kategori dapur (atur di Back Office → Tampilan Aplikasi → *Struk dapur & order checker*, default: Makanan).
- Item yang sudah pernah dicetak tidak dicetak ulang. Saat bill ditambah, hanya item baru yang masuk struk dapur (bertanda *TAMBAHAN*).
- Cetak ulang manual: Open Bill → **Cetak**.

Agar struk langsung keluar tanpa dialog cetak, jalankan Chrome/Edge dengan opsi `--kiosk-printing` dan atur printer thermal sebagai printer default.

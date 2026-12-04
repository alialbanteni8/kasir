/* DapuQite POS - frontend (vanilla JS, tanpa build step) */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rp = n => 'Rp ' + Math.round(Number(n || 0)).toLocaleString('id-ID');
const fx = (n, d = 2) => Number(n).toFixed(d).replace('.', ',');
/* ---- input nominal: pemisah ribuan otomatis (1.062.000) ---- */
const fmtMoney = v => { const d = String(v ?? '').replace(/\D/g, ''); return d ? Number(d).toLocaleString('id-ID') : ''; };
const num = v => Number(String(v ?? '').replace(/\D/g, '')) || 0;
document.addEventListener('input', e => {
  const el = e.target; if (!el.classList || !el.classList.contains('money')) return;
  const pos = el.selectionStart ?? el.value.length, digits = el.value.slice(0, pos).replace(/\D/g, '').length;
  el.value = fmtMoney(el.value);
  let n = 0, i = 0; for (; i < el.value.length && n < digits; i++) if (/\d/.test(el.value[i])) n++;
  try { el.setSelectionRange(i, i); } catch (er) {}
});
// sebelum form dikirim, titik dibuang agar handler membaca angka murni; setelah itu tampilan dikembalikan
document.addEventListener('submit', e => {
  const f = e.target, ms = f.querySelectorAll ? [...f.querySelectorAll('.money')] : [];
  ms.forEach(x => { x.value = x.value.replace(/\D/g, ''); });
  setTimeout(() => ms.forEach(x => { x.value = fmtMoney(x.value); }), 0);
}, true);
const pct = (n, d = 1) => (n * 100).toFixed(d).replace('.', ',') + '%';
const today = () => new Date(Date.now() + (new Date().getTimezoneOffset() + 420) * 60000).toISOString().slice(0, 10);
const METHOD_DEF = { tunai: 'Tunai', qris: 'QRIS', debit: 'Debit' };
const mlabel = k => (S.set.pay_methods && S.set.pay_methods[k] && S.set.pay_methods[k].label) || METHOD_DEF[k] || k;
const activeMethods = () => Object.keys(METHOD_DEF).filter(k => !S.set.pay_methods || S.set.pay_methods[k]?.enabled !== false);

async function api(path, opt = {}) {
  const o = { method: opt.method || 'GET', headers: {} };
  if (opt.body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(opt.body); }
  const r = await fetch('/api' + path, o);
  let d = {}; try { d = await r.json(); } catch (e) {}
  if (!r.ok) { if (r.status === 401 && S.me) { S.me = null; renderLogin(); } throw new Error(d.error || 'Terjadi kesalahan'); }
  return d;
}
function toast(msg, bad) {
  const d = document.createElement('div'); d.textContent = msg; if (bad) d.className = 'bad';
  $('#toast').appendChild(d); setTimeout(() => d.remove(), 2800);
}
const S = { bill: null, billN: 0, notes: {}, me: null, set: {}, products: [], cart: {}, shift: null, view: 'kasir', cat: 'Semua', q: '', bo: 'dashboard' };

/* ---------- tema & pengaturan tampilan ---------- */
function applySettings(s = S.set) {
  const r = document.documentElement;
  r.style.setProperty('--primary', s.primary_color || '#c2410c');
  r.dataset.theme = s.theme === 'dark' ? 'dark' : 'light';
  document.title = (s.store_name || 'DapuQite') + ' POS';
}

/* ---------- modal ---------- */
function modal(html, wide) {
  closeModal();
  const b = document.createElement('div'); b.className = 'back'; b.id = 'modal';
  b.innerHTML = `<div class="modal ${wide ? 'wide' : ''}">${html}</div>`;
  b.addEventListener('mousedown', e => { if (e.target === b) closeModal(); });
  document.body.appendChild(b); return b.firstChild;
}
function closeModal() { $('#modal')?.remove(); }

/* ---------- LOGIN ---------- */
function renderLogin() {
  const s = S.set;
  $('#app').innerHTML = `<div class="login"><form class="box card" id="lf">
    <div class="logo">${esc((s.store_name || 'D').trim().charAt(0).toUpperCase())}</div><h1>${esc(s.store_name)}</h1><div class="muted">${esc(s.tagline)}</div>
    <div style="height:18px"></div>
    <label class="f"><span>Username</span><input name="username" autocomplete="username" required autofocus></label>
    <label class="f"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
    <div class="err" id="le"></div>
    <button class="btn primary block">Masuk</button>
    <div class="hint"><b>Akun contoh:</b> admin / admin123 &nbsp;·&nbsp; kasir1 / kasir123<br>Segera ganti password di Back Office → Pengguna.</div>
  </form></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target);
    try {
      const d = await api('/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } });
      S.me = d.user; S.cart = {}; S.bill = null; await loadAll(); S.view = d.user.role === 'admin' ? 'bo' : 'kasir'; renderShell();
    } catch (er) { $('#le').textContent = er.message; }
  };
}

async function loadAll() {
  const [p, sh] = await Promise.all([api('/products'), api('/shift/current')]);
  S.products = p; S.shift = sh.shift;
}

/* ---------- SHELL ---------- */
function renderShell() {
  const s = S.set, admin = S.me.role === 'admin';
  $('#app').innerHTML = `<header class="top">
    <div class="brand"><span class="logo">${esc((s.store_name || 'D').trim().charAt(0).toUpperCase())}</span><div>${esc(s.store_name)}<small>${esc(s.tagline)}</small></div></div>
    <nav class="nav">
      ${admin ? '<button data-v="bo">Back Office</button>' : '<button data-v="kasir">Kasir</button><button data-v="riwayat">Riwayat Pesanan</button><button data-v="shift">Absensi Shift</button><button data-v="stok">Stok</button>'}
    </nav>
    <div class="who"><div class="right"><b>${esc(S.me.name)}</b><br><span class="muted">${S.me.role === 'admin' ? 'Admin' : 'Kasir'}${S.shift ? ' · kasir: ' + esc(S.shift.employee_name || '-') + ' (' + esc(S.shift.shift_name) + ')' : ''}</span></div>
    ${admin ? '<button class="btn sm" id="pw">Ganti Password</button>' : ''}<button class="btn sm" id="lo">Keluar</button></div>
  </header><main class="main" id="view"></main>`;
  $$('.nav button').forEach(b => b.onclick = () => go(b.dataset.v));
  $('#lo').onclick = async () => { await api('/logout', { method: 'POST' }); S.me = null; renderLogin(); };
  if ($('#pw')) $('#pw').onclick = pwModal;
  go(S.view);
}
function go(v) {
  S.view = v;
  $$('.nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  ({ kasir: viewKasir, riwayat: viewRiwayat, shift: viewShift, stok: viewStok, bo: viewBO }[v])();
}
function pwModal() {
  const m = modal(`<h2>Ganti Password</h2><form id="pf">
    <label class="f"><span>Password lama</span><input type="password" name="old" required></label>
    <label class="f"><span>Password baru (min. 6 karakter)</span><input type="password" name="new" required minlength="6"></label>
    <div class="row"><button class="btn primary">Simpan</button><button type="button" class="btn" onclick="closeModal()">Batal</button></div></form>`);
  $('#pf', m).onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target);
    try { await api('/me/password', { method: 'POST', body: { old: f.get('old'), new: f.get('new') } }); closeModal(); toast('Password diganti'); }
    catch (er) { toast(er.message, 1); }
  };
}

/* ================= KASIR ================= */
function cartItems() { return Object.entries(S.cart).map(([id, q]) => ({ p: S.products.find(x => x.id == id), q })).filter(x => x.p); }
function cartTotals() {
  const sub = cartItems().reduce((a, x) => a + x.p.price * x.q, 0);
  const tax = Math.round(sub * (S.set.tax_percent || 0) / 100);
  return { sub, tax, total: sub + tax };
}
function viewKasir() {
  const s = S.set;
  $('#view').innerHTML = `${S.shift ? '' : `<div class="banner"><span>Anda belum memulai shift. Mulai shift dulu agar bisa membuat transaksi.</span><button class="btn primary sm" onclick="go('shift')">Mulai Shift</button></div>`}
  <div class="pos"><section>
    ${S.shift ? `<div class="muted" style="margin-bottom:8px">Kasir bertugas: <b>${esc(S.shift.employee_name || '-')}</b> · shift ${esc(S.shift.shift_name)}</div>` : ''}
    <div class="row" style="margin-bottom:8px"><input id="q" class="grow" style="margin:0" placeholder="Cari menu…" value="${esc(S.q)}"><button class="btn" id="bills">Open Bill (${S.billN})</button></div>
    ${s.show_category_tabs ? '<div class="tabs" id="tabs"></div>' : ''}
    <div class="menu ${s.menu_layout === 'list' ? 'list' : ''}" id="menu" style="grid-template-columns:repeat(${s.menu_columns || 4},1fr)"></div>
  </section>
  <aside class="card cart"><h3>Pesanan${S.bill ? ` <span class="chip ok">Bill: ${esc(S.bill.label)}</span>` : ''}</h3><div class="items" id="items"></div>
    <div id="rec"></div><div id="tots"></div>
    <div class="row" style="margin-top:10px"><button class="btn" id="clr">Kosongkan</button><button class="btn" id="sbill">Simpan Bill</button><button class="btn primary grow" id="pay">Bayar</button></div></aside></div>`;
  $('#q').oninput = e => { S.q = e.target.value; drawMenu(); };
  $('#clr').onclick = () => { S.cart = {}; S.notes = {}; S.bill = null; viewKasir(); };
  $('#pay').onclick = payModal;
  $('#sbill').onclick = saveBillModal;
  $('#bills').onclick = billsModal;
  refreshBillCount();
  drawTabs(); drawMenu(); drawCart();
}
async function refreshBillCount() {
  try { const b = await api('/open-bills'); S.billN = b.length; const el = $('#bills'); if (el) el.textContent = `Open Bill (${b.length})`; } catch (e) {}
}
function billPayload(label) {
  return { id: S.bill?.id, label, items: cartItems().map(x => ({ product_id: x.p.id, qty: x.q, note: (S.notes[x.p.id] || '').trim() })) };
}
async function persistBill(label) {
  const d = await api('/open-bills', { method: 'POST', body: billPayload(label) });
  S.cart = {}; S.notes = {}; S.bill = null; closeModal(); toast('Bill disimpan'); viewKasir();
  printSlips(d.slips);
}
function saveBillModal() {
  if (!cartItems().length) return;
  if (S.bill) return persistBill(S.bill.label).catch(er => toast(er.message, 1));
  const m = modal(`<h2>Simpan Open Bill</h2><p class="muted" style="margin-top:0">Pesanan disimpan dulu dan bisa dibayar nanti.</p><form id="bf">
    <label class="f"><span>Nama pelanggan / nomor meja</span><input name="label" maxlength="30" placeholder="mis. Meja 3 atau Pak Budi" required autofocus></label>
    <div class="err" id="be"></div>
    <div class="row"><button type="button" class="btn" onclick="closeModal()">Batal</button><button class="btn primary grow">Simpan Bill</button></div></form>`);
  $('#bf', m).onsubmit = async e => {
    e.preventDefault();
    try { await persistBill(new FormData(e.target).get('label')); } catch (er) { $('#be', m).textContent = er.message; }
  };
}
async function billsModal() {
  let bills = []; try { bills = await api('/open-bills'); } catch (e) { return toast(e.message, 1); }
  S.billN = bills.length;
  const m = modal(`<h2>Open Bill (${bills.length})</h2>${bills.length ? `<div class="scroll"><table><thead><tr><th>Pelanggan / Meja</th><th>Dibuat</th><th>Pesanan</th><th class="right">Total</th><th></th></tr></thead><tbody>${bills.map(b => `<tr><td><b>${esc(b.label)}</b></td><td>${esc(b.created_at.slice(11, 16))}</td>
    <td>${b.items.map(i => `${esc(i.name)} x${i.qty}${i.note ? ` <span class="muted">(${esc(i.note)})</span>` : ''}`).join(', ')}</td><td class="right num">${rp(b.total)}</td>
    <td class="right" style="white-space:nowrap"><button class="btn sm primary" data-open="${b.id}">Buka</button> <button class="btn sm" data-move="${b.id}">Pindah</button> <button class="btn sm" data-pre="${b.id}">Cetak</button> <button class="btn sm danger" data-del="${b.id}">Hapus</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Belum ada open bill.</div>'}
    <div class="row" style="margin-top:12px"><button class="btn grow" onclick="closeModal()">Tutup</button></div>`, true);
  $$('[data-open]', m).forEach(b => b.onclick = () => {
    const bill = bills.find(x => x.id == b.dataset.open);
    if (cartItems().length && !confirm('Pesanan di keranjang saat ini akan diganti dengan bill ini. Lanjutkan?')) return;
    S.cart = {}; S.notes = {};
    bill.items.forEach(i => { if (S.products.some(p => p.id == i.product_id)) { S.cart[i.product_id] = i.qty; if (i.note) S.notes[i.product_id] = i.note; } else toast(i.name + ' tidak tersedia lagi', 1); });
    S.bill = { id: bill.id, label: bill.label }; closeModal(); viewKasir();
  });
  $$('[data-move]', m).forEach(b => b.onclick = () => moveModal(bills.find(x => x.id == b.dataset.move), bills));
  $$('[data-pre]', m).forEach(b => b.onclick = () => printMenuModal(bills.find(x => x.id == b.dataset.pre)));
  $$('[data-del]', m).forEach(b => b.onclick = async () => {
    if (!confirm('Hapus open bill ini? Pesanan di dalamnya akan hilang.')) return;
    try { await api('/open-bills/' + b.dataset.del, { method: 'DELETE' }); if (S.bill?.id == b.dataset.del) S.bill = null; billsModal(); refreshBillCount(); } catch (er) { toast(er.message, 1); }
  });
}
/* ---------- struk order checker & dapur ---------- */
function slipHTML(kind, d) {
  const isK = kind === 'kitchen';
  const list = isK ? d.kitchen : d.all;
  const mark = d.addition && !isK;
  const head = isK ? 'DAPUR' : 'ORDER CHECKER';
  return `<div class="slip ${isK ? 'k' : ''}"><div class="c"><b style="font-size:1.3em">${head}</b>${d.addition ? '<br><b>** TAMBAHAN **</b>' : ''}${d.reprint ? '<br><b>(CETAK ULANG)</b>' : ''}</div><hr>
    ${d.label ? `<div style="font-size:1.25em"><b>${esc(d.label)}</b></div>` : ''}
    <div class="l"><span>${esc(d.code)}</span><span>${esc(d.time.slice(5, 16))}</span></div><div>Kasir: ${esc(d.cashier || '-')}</div><hr>
    ${list.map(i => `<div class="si"><b>${mark && i.new ? '* ' : ''}${i.qty} x ${esc(i.name)}</b>${i.note ? `<div class="sn">&gt; ${esc(i.note)}</div>` : ''}</div>`).join('')}
    <hr><div class="l"><b>Total item</b><b>${list.reduce((a, i) => a + i.qty, 0)}</b></div>${mark ? '<div class="c" style="margin-top:6px">* = item baru</div>' : ''}</div>`;
}
function printSlips(d, only) {
  if (!d) return;
  d = { ...d, cashier: S.shift?.employee_name || S.me.name };
  const parts = [];
  if ((only ? only === 'checker' : S.set.print_checker !== false) && d.all.length) parts.push(slipHTML('checker', d));
  if ((only ? only === 'kitchen' : S.set.print_kitchen !== false) && d.kitchen.length) parts.push(slipHTML('kitchen', d));
  if (!parts.length) return only ? toast('Tidak ada item dapur pada bill ini', 1) : undefined;
  let box = $('#slips'); if (!box) { box = document.createElement('div'); box.id = 'slips'; document.body.appendChild(box); }
  box.innerHTML = parts.join('');
  const done = () => { document.body.classList.remove('slip-print'); box.innerHTML = ''; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  document.body.classList.add('slip-print');
  setTimeout(() => window.print(), 50);
}
function printMenuModal(b) {
  const m = modal(`<h2>Cetak - ${esc(b.label)}</h2><div class="stack" style="display:grid;gap:8px">
    <button class="btn block" data-p="pre">Bill sementara (untuk pelanggan)</button>
    <button class="btn block" data-p="checker">Order checker (semua pesanan)</button>
    <button class="btn block" data-p="kitchen">Struk dapur (menu dapur saja)</button>
    <button class="btn block" onclick="closeModal()">Tutup</button></div>`);
  $$('[data-p]', m).forEach(x => x.onclick = async () => {
    if (x.dataset.p === 'pre') return preBill(b);
    try { const d = await api(`/open-bills/${b.id}/slips`); closeModal(); printSlips(d.slips, x.dataset.p); } catch (er) { toast(er.message, 1); }
  });
}
function preBill(b) {
  const sub = b.total, tax = Math.round(sub * (S.set.tax_percent || 0) / 100);
  showReceipt({ pre: true, code: 'BILL SEMENTARA', created_at: b.created_at, cashier: S.shift?.employee_name || S.me.name, customer: b.label,
    items: b.items, subtotal: sub, tax, total: sub + tax }, 'Bill Sementara');
}
function moveModal(bill, bills) {
  if (S.bill && S.bill.id == bill.id) return toast('Bill ini sedang dibuka di keranjang. Simpan bill dulu sebelum memindahkan item.', 1);
  const others = bills.filter(x => x.id != bill.id && !(S.bill && S.bill.id == x.id));
  const m = modal(`<h2>Pindah Item - ${esc(bill.label)}</h2><p class="muted" style="margin-top:0">Pilih item dan jumlah yang dipindahkan. Kalau semua item dipindahkan, bill ini otomatis hilang (tergabung).</p>
    <div class="scroll"><table><tbody>${bill.items.map((i, n) => `<tr><td style="width:28px"><input type="checkbox" data-ck="${n}" checked></td>
      <td>${esc(i.name)}${i.note ? `<br><small class="muted">${esc(i.note)}</small>` : ''}</td><td class="right" style="width:90px"><input type="number" data-q="${n}" min="1" max="${i.qty}" value="${i.qty}" style="padding:5px 8px"></td><td class="muted" style="width:44px">/ ${i.qty}</td></tr>`).join('')}</tbody></table></div>
    <label class="f" style="margin-top:12px"><span>Pindahkan ke</span><select id="mt">${others.map(o => `<option value="${o.id}">${esc(o.label)} (${o.n_items} item)</option>`).join('')}<option value="new">Bill baru...</option></select></label>
    <label class="f" id="nl" style="display:${others.length ? 'none' : 'block'}"><span>Nama bill baru</span><input id="nlv" maxlength="30" placeholder="mis. Meja 5"></label>
    <div class="err" id="me"></div>
    <div class="row"><button class="btn" onclick="closeModal()">Batal</button><button class="btn primary grow" id="mgo">Pindahkan</button></div>`, true);
  const sel = $('#mt', m);
  sel.onchange = () => { $('#nl', m).style.display = sel.value === 'new' ? 'block' : 'none'; };
  $('#mgo', m).onclick = async () => {
    const items = $$('[data-ck]', m).filter(c => c.checked).map(c => ({ index: +c.dataset.ck, qty: +$(`[data-q="${c.dataset.ck}"]`, m).value }));
    const body = { from_id: bill.id, items };
    if (sel.value === 'new') body.new_label = $('#nlv', m).value; else body.to_id = +sel.value;
    try {
      const d = await api('/open-bills/move', { method: 'POST', body });
      toast(d.source_deleted ? `${bill.label} digabung ke ${d.target.label}` : `Item dipindahkan ke ${d.target.label}`);
      billsModal(); refreshBillCount();
    } catch (er) { $('#me', m).textContent = er.message; }
  };
}
function drawTabs() {
  const t = $('#tabs'); if (!t) return;
  const cats = ['Semua', ...new Set(S.products.map(p => p.category))];
  t.innerHTML = cats.map(c => `<button class="${c === S.cat ? 'on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('');
  $$('button', t).forEach(b => b.onclick = () => { S.cat = b.dataset.c; drawTabs(); drawMenu(); });
}
function drawMenu() {
  const s = S.set, q = S.q.toLowerCase();
  const list = S.products.filter(p => (!s.show_category_tabs || S.cat === 'Semua' || p.category === S.cat) && p.name.toLowerCase().includes(q));
  $('#menu').innerHTML = list.map(p => `<button class="prod" data-id="${p.id}">
    ${S.cart[p.id] ? `<span class="qty">${S.cart[p.id]}</span>` : ''}
    <b>${esc(p.name)}</b>
    ${s.show_price ? `<span class="pr">${rp(p.price)}</span>` : ''}</button>`).join('') || '<div class="empty">Menu tidak ditemukan</div>';
  $$('.prod').forEach(b => b.onclick = () => addCart(+b.dataset.id, 1));
}
function addCart(id, d) {
  S.cart[id] = (S.cart[id] || 0) + d;
  if (S.cart[id] <= 0) { delete S.cart[id]; delete S.notes[id]; }
  drawCart(); drawMenu();
}
let recTimer;
function drawCart() {
  const its = cartItems();
  Object.keys(S.notes).forEach(k => { if (!S.cart[k]) delete S.notes[k]; });
  $('#items').innerHTML = its.map(({ p, q }) => `<div class="line"><div><b>${esc(p.name)}</b><br><span class="muted">${rp(p.price)}</span></div><b class="num">${rp(p.price * q)}</b>
    <div class="q"><button data-d="-1" data-id="${p.id}">−</button><b>${q}</b><button data-d="1" data-id="${p.id}">+</button></div>
    <input class="note" data-note="${p.id}" maxlength="100" placeholder="Catatan, mis. es sedikit" value="${esc(S.notes[p.id] || '')}"></div>`).join('') || '<div class="empty">Belum ada pesanan.<br>Pilih menu di sebelah kiri.</div>';
  $$('.q button').forEach(b => b.onclick = () => addCart(+b.dataset.id, +b.dataset.d));
  $$('[data-note]').forEach(i => i.oninput = () => { S.notes[i.dataset.note] = i.value; });
  const t = cartTotals();
  $('#tots').innerHTML = `${t.tax ? `<div class="tot muted"><span>Subtotal</span><span>${rp(t.sub)}</span></div><div class="tot muted"><span>Pajak ${S.set.tax_percent}%</span><span>${rp(t.tax)}</span></div>` : ''}<div class="tot big"><span>Total</span><span class="num">${rp(t.total)}</span></div>`;
  $('#pay').disabled = !its.length; $('#sbill').disabled = !its.length;
  clearTimeout(recTimer);
  if (!its.length || !S.set.show_recommendation) { $('#rec').innerHTML = ''; return; }
  recTimer = setTimeout(async () => {
    try {
      const { recs } = await api('/recommend?items=' + its.map(x => x.p.id).join(','));
      if (!$('#rec')) return;
      $('#rec').innerHTML = recs.length ? `<div class="rec"><h4>Sering dibeli bersamaan</h4>${recs.map(r => `<button data-id="${r.product_id}">
        <span class="grow"><b>${esc(r.name)}</b><br><small>${pct(r.confidence, 0)} pembeli ${esc(r.because.join(' + '))} juga membeli ini · lift ${fx(r.lift)}</small></span><b>+</b></button>`).join('')}</div>` : '';
      $$('#rec button').forEach(b => b.onclick = () => addCart(+b.dataset.id, 1));
    } catch (e) {}
  }, 150);
}

function receiptHTML(o) {
  const s = S.set;
  return `<div class="receipt"><div class="c"><b>${esc(s.store_name)}</b><br>${esc(s.store_address || '')}</div><hr>
    <div class="l"><span>${esc(o.code)}</span><span>${esc(o.created_at.slice(0, 16))}</span></div><div>Kasir: ${esc(o.cashier || '-')}</div>${o.customer ? `<div>Pelanggan: ${esc(o.customer)}</div>` : ''}<hr>
    ${o.items.map(i => `<div>${esc(i.name)}</div>${i.note ? `<div>&nbsp;&nbsp;<i>Catatan: ${esc(i.note)}</i></div>` : ''}<div class="l"><span>&nbsp;&nbsp;${i.qty} x ${Number(i.price).toLocaleString('id-ID')}</span><span>${(i.qty * i.price).toLocaleString('id-ID')}</span></div>`).join('')}<hr>
    <div class="l"><span>Subtotal</span><span>${rp(o.subtotal)}</span></div>${o.tax ? `<div class="l"><span>Pajak</span><span>${rp(o.tax)}</span></div>` : ''}
    <div class="l"><b>TOTAL</b><b>${rp(o.total)}</b></div>
    ${o.pre ? '<div class="c"><b>** BELUM DIBAYAR **</b></div>' : `<div class="l"><span>Bayar (${mlabel(o.payment_method)})</span><span>${rp(o.paid_amount)}</span></div>
    ${o.payment_method === 'tunai' ? `<div class="l"><span>Kembali</span><span>${rp(o.change_amount)}</span></div>` : ''}`}
    ${o.status === 'batal' ? `<div class="c"><b>** DIBATALKAN **</b><br>${esc(o.void_reason || '')}</div>` : ''}<hr><div class="c">${esc(s.receipt_footer || '')}</div></div>`;
}
function showReceipt(o, title) {
  const m = modal(`<h2>${title || 'Struk'}</h2>${receiptHTML(o)}<div class="row" style="margin-top:14px"><button class="btn primary grow" id="pr">Cetak</button><button class="btn grow" onclick="closeModal()">Tutup</button></div>`);
  $('#pr', m).onclick = () => window.print();
}

function payModal() {
  const t = cartTotals(); if (!t.total) return;
  if (!S.shift) { toast('Mulai shift dulu di menu Absensi Shift', 1); return; }
  let method = activeMethods()[0];
  const m = modal(`<h2>Pembayaran</h2><div class="tot big" style="padding-top:0"><span>Total</span><span>${rp(t.total)}</span></div>
    <div class="seg" style="margin-top:12px">${activeMethods().map(k => `<label data-m="${k}"><input type="radio" name="m">${mlabel(k)}</label>`).join('')}</div>
    <div id="pbody"></div><div class="err" id="pe"></div>
    <div class="row"><button class="btn" onclick="closeModal()">Batal</button><button class="btn primary grow" id="ok">Konfirmasi Pembayaran</button></div>`);
  const body = $('#pbody', m);
  function draw() {
    $$('.seg label', m).forEach(l => l.classList.toggle('on', l.dataset.m === method));
    if (method === 'tunai') {
      const q = [...new Set([t.total, Math.ceil(t.total / 5000) * 5000, Math.ceil(t.total / 10000) * 10000, 20000, 50000, 100000].filter(v => v >= t.total))].sort((a, b) => a - b).slice(0, 5);
      body.innerHTML = `<label class="f"><span>Uang diterima</span><input id="paid" inputmode="numeric" class="money" autocomplete="off" value="${fmtMoney(t.total)}"></label>
        <div class="quick">${q.map(v => `<button class="btn sm" data-v="${v}">${v === t.total ? 'Uang pas' : rp(v)}</button>`).join('')}</div>
        <div class="tot"><span>Kembalian</span><b id="chg" class="good">${rp(0)}</b></div>`;
      const upd = () => { const c = num($('#paid', m).value) - t.total; $('#chg', m).textContent = rp(Math.max(c, 0)); $('#chg', m).className = c >= 0 ? 'good' : 'bad'; };
      $('#paid', m).oninput = upd; $$('.quick button', m).forEach(b => b.onclick = () => { $('#paid', m).value = fmtMoney(b.dataset.v); upd(); });
      $('#paid', m).select();
    } else body.innerHTML = '';
  }
  $$('.seg label', m).forEach(l => l.onclick = () => { method = l.dataset.m; draw(); });
  draw();
  $('#ok', m).onclick = async () => {
    const btn = $('#ok', m); btn.disabled = true; $('#pe', m).textContent = '';
    try {
      const d = await api('/orders', { method: 'POST', body: {
        items: cartItems().map(x => ({ product_id: x.p.id, qty: x.q, note: (S.notes[x.p.id] || '').trim() })), payment_method: method, open_bill_id: S.bill?.id, customer: S.bill?.label,
        paid_amount: method === 'tunai' ? num($('#paid', m).value) : undefined } });
      S.cart = {}; S.notes = {}; S.bill = null; showReceipt(d.order, 'Transaksi Berhasil'); viewKasir(); printSlips(d.slips);
    } catch (er) { $('#pe', m).textContent = er.message; btn.disabled = false; }
  };
}

/* ================= RIWAYAT ================= */
async function viewRiwayat() {
  $('#view').innerHTML = `<div class="card"><h3>Riwayat Pesanan</h3>
    <div class="row" style="margin-bottom:12px">
      <label class="f" style="margin:0"><span>Dari</span><input type="date" id="rf" value="${today()}"></label>
      <label class="f" style="margin:0"><span>Sampai</span><input type="date" id="rt" value="${today()}"></label>
      <label class="f" style="margin:0"><span>Metode</span><select id="rm"><option value="">Semua</option><option value="tunai">Tunai</option><option value="qris">QRIS</option><option value="debit">Debit</option></select></label>
      <label class="f grow" style="margin:0"><span>Cari kode / menu</span><input id="rq" placeholder="DQ-… atau nama menu"></label></div>
    <div id="rsum" class="muted" style="margin-bottom:8px"></div><div class="scroll"><table><thead><tr><th>Kode</th><th>Waktu</th><th>Pesanan</th><th>Metode</th><th>Kasir</th><th class="right">Total</th></tr></thead><tbody id="rb"></tbody></table></div></div>`;
  const load = async () => {
    const p = new URLSearchParams({ from: $('#rf').value, to: $('#rt').value, method: $('#rm').value, q: $('#rq').value });
    const d = await api('/orders?' + p);
    $('#rsum').innerHTML = `<b>${d.orders.length}</b> pesanan · total penjualan <b>${rp(d.total)}</b>${d.orders.length >= 500 ? ' (menampilkan 500 terbaru)' : ''}`;
    $('#rb').innerHTML = d.orders.map(o => `<tr class="click" data-id="${o.id}"><td><b>${esc(o.code)}</b> ${o.status === 'batal' ? `<span class="chip batal">batal</span><br><small class="muted">${esc(o.void_reason || '')}</small>` : ''}</td><td>${esc(o.created_at.slice(11, 16))}<br><span class="muted">${esc(o.created_at.slice(0, 10))}</span></td>
      <td>${esc(o.items)}</td><td><span class="chip ${o.payment_method}">${mlabel(o.payment_method)}</span></td><td>${esc(o.cashier || '-')}</td><td class="right num"><b>${rp(o.total)}</b></td></tr>`).join('') || '<tr><td colspan="6" class="empty">Tidak ada pesanan</td></tr>';
    $$('#rb tr.click').forEach(tr => tr.onclick = async () => {
      const { order } = await api('/orders/' + tr.dataset.id); showReceipt(order, order.code);
      if (S.me.role === 'admin' && order.status === 'selesai') {
        const b = document.createElement('button'); b.className = 'btn danger block'; b.style.marginTop = '8px'; b.textContent = 'Batalkan transaksi (void)';
        b.onclick = async () => { const reason = prompt('Alasan pembatalan ' + order.code + ' (wajib diisi). Transaksi batal tidak ikut laporan & analisis:'); if (!reason || !reason.trim()) return;
          try { await api(`/orders/${order.id}/void`, { method: 'POST', body: { reason } }); closeModal(); toast('Transaksi dibatalkan'); load(); } catch (er) { toast(er.message, 1); } };
        $('.modal').appendChild(b);
      }
    });
  };
  ['rf', 'rt', 'rm'].forEach(i => $('#' + i).onchange = load); $('#rq').oninput = load; load();
}

/* ================= ABSENSI: SHIFT KASIR + KARYAWAN ================= */
const hrs = (a, b) => { if (!b) return '-'; const h = (new Date(b.replace(' ', 'T')) - new Date(a.replace(' ', 'T'))) / 36e5; return h.toFixed(1).replace('.', ',') + ' jam'; };
async function viewShift() {
  S.absTab = S.absTab || 'shift';
  $('#view').innerHTML = `<div class="tabs" style="margin-top:0"><button data-t="shift" class="${S.absTab === 'shift' ? 'on' : ''}">Shift Kasir</button><button data-t="karyawan" class="${S.absTab === 'karyawan' ? 'on' : ''}">Absensi Karyawan</button></div><div id="abs"></div>`;
  $$('#view .tabs button').forEach(b => b.onclick = () => { S.absTab = b.dataset.t; viewShift(); });
  if (S.absTab === 'shift') await shiftTab(); else await karyawanTab();
}
async function shiftTab() {
  const [cur, emps, stk] = await Promise.all([api('/shift/current'), api('/employees'), api('/stock/day')]);
  const sh = cur.shift; S.shift = sh;
  const stokBanner = `<div class="banner" style="margin-top:14px;${stk.saved ? 'background:#dcfce7;color:#166534' : ''}"><span>${stk.saved ? 'Stok harian sudah diisi' + (stk.by ? ' oleh <b>' + esc(stk.by) + '</b>' : '') + '.' : 'Stok harian <b>belum diisi</b> hari ini.'}</span><button type="button" class="btn sm" data-gostok>${stk.saved ? 'Lihat / ubah' : 'Isi Stok'}</button></div>`;
  const openBills = sh ? await api('/open-bills') : [];
  const cashiers = emps.filter(e => e.is_cashier);
  const names = String(S.set.shift_names || 'Pagi,Siang,Malam').split(',').map(x => x.trim()).filter(Boolean);
  let box;
  if (!sh) box = `<h3>Mulai Shift Kasir</h3>${cashiers.length ? '' : '<p class="bad">Belum ada karyawan berperan kasir. Tambahkan di Back Office → Karyawan.</p>'}<form id="sf">
    <label class="f"><span>Siapa yang memegang kasir?</span><select name="employee_id" required>${cashiers.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select></label>
    <label class="f"><span>PIN kasir</span><input name="pin" type="password" inputmode="numeric" autocomplete="off" required><small>PIN pribadi, supaya tercatat siapa yang bertanggung jawab atas kas dan transaksi.</small></label>
    <div class="grid2"><label class="f"><span>Shift</span><select name="shift_name">${names.map(n => `<option>${esc(n)}</option>`).join('')}</select></label>
    <label class="f"><span>Modal awal kas (Rp)</span><input name="opening_cash" inputmode="numeric" class="money" autocomplete="off" value="200.000" required></label></div>
    <button class="btn primary block">Mulai Shift</button></form>`;
  else {
    const st = sh.stats;
    box = `<h3>Shift ${esc(sh.shift_name)} berjalan</h3><p style="font-size:16px;margin:4px 0"><b>Kasir pemegang: ${esc(sh.employee_name || '-')}</b></p><p class="muted">Masuk: ${esc(sh.clock_in)} · akun login: ${esc(S.me.name)}</p>
    ${(sh.handovers || []).length ? `<p class="muted" style="margin:0 0 8px">Serah terima: ${sh.handovers.map(h => `${esc(h.created_at.slice(11, 16))} ${esc(h.from_name || '?')} ➜ ${esc(h.to_name)}${h.diff == null ? '' : h.diff === 0 ? ' (kas pas)' : ` (selisih ${rp(h.diff)})`}`).join(' · ')}</p>` : ''}
    <div class="stats"><div class="stat"><small>Transaksi</small><b>${st.count}</b></div><div class="stat"><small>Penjualan</small><b>${rp(st.total)}</b></div>
    ${['tunai', 'qris', 'debit'].map(k => `<div class="stat"><small>${mlabel(k)} (${st.by_method[k].n})</small><b>${rp(st.by_method[k].total)}</b></div>`).join('')}</div>
    <div class="tot"><span>Modal awal</span><span>${rp(sh.opening_cash)}</span></div><div class="tot"><span>+ Penjualan tunai</span><span>${rp(st.by_method.tunai.total)}</span></div>
    <div class="tot"><span>− Pengeluaran dari uang kasir</span><span>${rp(sh.expenses.kasir)}</span></div><div class="tot"><b>Kas tunai seharusnya</b><b>${rp(sh.expected_cash)}</b></div>
    <div style="margin-top:14px"><div class="row" style="align-items:center"><b class="grow">Pengeluaran shift ini</b><button type="button" class="btn sm primary" id="ex">+ Catat Pengeluaran</button></div>
    ${sh.expenses.items.length ? `<table><tbody>${sh.expenses.items.map(x => `<tr><td>${esc(x.description)}<br><small class="muted">${esc(x.category)} · ${esc(x.created_at.slice(11, 16))}</small></td>
      <td><span class="chip ${x.source === 'kasir' ? 'batal' : 'ok'}">${x.source === 'kasir' ? 'uang kasir' : 'luar kasir'}</span>${x.paid_by ? `<br><small class="muted">${esc(x.paid_by)}</small>` : ''}</td>
      <td class="right num"><b>${rp(x.amount)}</b></td><td class="right"><button type="button" class="btn sm danger" data-xd="${x.id}">Hapus</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted" style="margin:6px 0">Belum ada pengeluaran. Catat setiap belanja/biaya agar kas tidak dianggap selisih.</p>'}</div>
    ${openBills.length ? `<div class="banner" style="margin-top:14px"><span>Masih ada <b>${openBills.length} open bill</b> belum dibayar: ${openBills.map(b => esc(b.label)).join(', ')}. Bill tetap tersimpan dan bisa dilanjutkan kasir berikutnya.</span></div>` : ''}${stokBanner}<form id="ef" style="margin-top:14px"><label class="f"><span>Uang kas tunai di laci saat ini (Rp)</span><input name="closing_cash" inputmode="numeric" class="money" autocomplete="off" required></label>
    <label class="f"><span>Catatan (opsional)</span><input name="note" maxlength="200"></label>
    <div class="row"><button class="btn primary grow">Tutup Shift</button><button type="button" class="btn" id="ho" title="Ganti pemegang kasir tanpa menutup shift">Serah Terima Kasir</button></div></form>`;
  }
  $('#abs').innerHTML = `<div class="grid2" style="align-items:start"><div class="card">${box}</div><div class="card"><h3>Riwayat Shift Kasir ${S.me.role === 'admin' ? '(semua)' : 'Saya'}</h3><div id="sh"></div></div></div>`;
  $('#sh').innerHTML = shiftTable(await api('/shifts'));
  if ($('#sf')) $('#sf').onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target);
    try { await api('/shift/start', { method: 'POST', body: { employee_id: +f.get('employee_id'), pin: f.get('pin'), shift_name: f.get('shift_name'), opening_cash: +f.get('opening_cash') } }); toast('Shift dimulai'); await loadAll(); renderShell(); }
    catch (er) { toast(er.message, 1); }
  };
  const result = (title, d) => modal(`<h2>${title}</h2><div class="tot"><span>Kas seharusnya</span><b>${rp(d.expected)}</b></div><div class="tot"><span>Kas dihitung</span><b>${rp(d.expected + d.diff)}</b></div>
    <div class="tot big"><span>Selisih</span><span class="${d.diff === 0 ? 'good' : 'bad'}">${d.diff === 0 ? 'Pas ' : rp(d.diff)}</span></div>
    ${d.shift_id ? `<button class="btn primary block" style="margin-top:14px" data-rep="${d.shift_id}">Laporan Shift · kirim ke WhatsApp</button>` : ''}<button class="btn block" style="margin-top:8px" onclick="closeModal()">Tutup</button>`);
  if ($('#ef')) $('#ef').onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target);
    const warn = [openBills.length ? `Masih ada ${openBills.length} open bill belum dibayar.` : '', stk.saved ? '' : 'Stok harian belum diisi.'].filter(Boolean).join(' ');
    if (!confirm(warn ? warn + ' Tetap tutup shift?' : 'Tutup shift sekarang?')) return;
    try {
      const d = await api('/shift/end', { method: 'POST', body: { closing_cash: +f.get('closing_cash'), note: f.get('note') } });
      S.shift = null; S.cart = {}; renderShell(); result('Shift Ditutup', d);
    } catch (er) { toast(er.message, 1); }
  };
  $$('[data-gostok]').forEach(b => b.onclick = () => go('stok'));
  if ($('#ex')) {
    $('#ex').onclick = () => expenseModal(shiftTab);
    $$('[data-xd]').forEach(b => b.onclick = async () => { if (!confirm('Hapus catatan pengeluaran ini?')) return;
      try { await api('/expenses/' + b.dataset.xd, { method: 'DELETE' }); toast('Dihapus'); shiftTab(); } catch (er) { toast(er.message, 1); } });
  }
  if ($('#ho')) $('#ho').onclick = () => {
    const m = modal(`<h2>Serah Terima Kasir</h2><p class="muted">Shift <b>tidak ditutup</b>: transaksi, penjualan, pengeluaran, dan kas tetap berlanjut. Hanya pemegang kasir yang diganti dari <b>${esc(sh.employee_name)}</b> ke kasir berikutnya.</p>
      <form id="hf"><label class="f"><span>Kasir pengganti</span><select name="employee_id">${cashiers.filter(e => e.id !== sh.employee_id).map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select></label>
      <label class="f"><span>PIN kasir pengganti</span><input name="pin" type="password" inputmode="numeric" required></label>
      <label class="f"><span>Hitung uang kas di laci sekarang (opsional)</span><input name="counted_cash" inputmode="numeric" class="money" autocomplete="off" placeholder="kosongkan jika tidak dihitung"><small>Kalau diisi, selisih saat serah terima dicatat atas nama ${esc(sh.employee_name)} (kas seharusnya sekarang ${rp(sh.expected_cash)}).</small></label>
      <label class="f"><span>Catatan</span><input name="note" maxlength="150"></label>
      <div class="row"><button class="btn primary grow">Serah Terima</button><button type="button" class="btn" onclick="closeModal()">Batal</button></div></form>`);
    $('#hf', m).onsubmit = async e => {
      e.preventDefault(); const f = new FormData(e.target);
      try {
        const d = await api('/shift/handover', { method: 'POST', body: { employee_id: +f.get('employee_id'), pin: f.get('pin'), counted_cash: f.get('counted_cash'), note: f.get('note') } });
        await loadAll(); renderShell();
        modal(`<h2>Serah Terima Berhasil</h2><p>Kasir sekarang: <b>${esc(d.to_name)}</b>. Shift tetap berjalan.</p>
          ${d.counted == null ? '<p class="muted">Kas tidak dihitung saat serah terima.</p>' : `<div class="tot"><span>Kas seharusnya</span><b>${rp(d.expected)}</b></div><div class="tot"><span>Kas dihitung</span><b>${rp(d.counted)}</b></div><div class="tot big"><span>Selisih (${esc(d.from_name)})</span><span class="${d.diff === 0 ? 'good' : 'bad'}">${d.diff === 0 ? 'Pas' : rp(d.diff)}</span></div>`}
          <button class="btn primary block" style="margin-top:14px" onclick="closeModal()">OK</button>`);
      } catch (er) { toast(er.message, 1); }
    };
  };
}
/* ---- Pengeluaran toko: dicatat per shift, dengan sumber uangnya ---- */
const EXP_CATS = ['Bahan Baku', 'Gas / Listrik / Air', 'Operasional', 'Gaji / Upah', 'Lainnya'];
function expenseModal(done) {
  let src = 'kasir';
  const m = modal(`<h2>Catat Pengeluaran</h2><form id="xf">
    <label class="f"><span>Keterangan</span><input name="description" maxlength="100" placeholder="mis. Beli ikan 5 kg, gas elpiji" required autofocus></label>
    <div class="grid2"><label class="f"><span>Nominal (Rp)</span><input name="amount" inputmode="numeric" class="money" autocomplete="off" required></label>
    <label class="f"><span>Kategori</span><select name="category">${EXP_CATS.map(c => `<option>${esc(c)}</option>`).join('')}</select></label></div>
    <div class="f"><span>Uang yang dipakai berasal dari?</span><div class="seg" id="xs" style="margin-top:6px">
      <label data-s="kasir"><input type="radio" name="s"><br>Uang kasir<br><small>diambil dari laci</small></label>
      <label data-s="luar"><input type="radio" name="s"><br>Di luar kasir<br><small>uang pribadi / pemilik</small></label></div></div>
    <label class="f" id="pb" style="display:none"><span>Dibayar / ditalangi oleh (opsional)</span><input name="paid_by" maxlength="40" placeholder="mis. Ibu Rina"></label>
    <p class="muted" id="xh"></p><div class="err" id="xe"></div>
    <div class="row"><button class="btn primary grow">Simpan</button><button type="button" class="btn" onclick="closeModal()">Batal</button></div></form>`);
  const draw = () => {
    $$('#xs label', m).forEach(l => l.classList.toggle('on', l.dataset.s === src));
    $('#pb', m).style.display = src === 'luar' ? '' : 'none';
    $('#xh', m).textContent = src === 'kasir' ? 'Uang laci berkurang → "kas seharusnya" ikut berkurang, jadi tidak dihitung sebagai selisih.' : 'Tidak mengurangi uang laci. Hanya dicatat sebagai biaya toko (dan laporan menandai siapa yang menalangi).';
  };
  $$('#xs label', m).forEach(l => l.onclick = () => { src = l.dataset.s; draw(); }); draw();
  $('#xf', m).onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target);
    try { await api('/expenses', { method: 'POST', body: { description: f.get('description'), amount: +f.get('amount'), category: f.get('category'), source: src, paid_by: f.get('paid_by') } });
      closeModal(); toast('Pengeluaran tercatat'); done && done(); } catch (er) { $('#xe', m).textContent = er.message; }
  };
}

/* ---- Laporan shift: teks siap kirim ke grup WhatsApp ---- */
async function copyText(text, ta) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
  try { ta.focus(); ta.select(); return document.execCommand('copy'); } catch (e) { return false; }  // fallback untuk http (non-HTTPS)
}
async function showShiftReport(sid) {
  const load = async on => (await api('/shifts/' + sid + '/report?stok=' + (on ? 1 : 0))).text;
  let text;
  try { text = await load(true); } catch (er) { return toast(er.message, 1); }
  const m = modal(`<h2>Laporan Shift</h2><p class="muted" style="margin:0 0 8px">Teks boleh diedit dulu. Tekan <b>Kirim ke WhatsApp</b>, lalu pilih grup tujuan.</p>
    <label class="row" style="margin-bottom:8px;font-weight:600"><input type="checkbox" id="wst" checked> Sertakan stok harian</label>
    <textarea class="wa" id="wa" rows="18" spellcheck="false"></textarea>
    <div class="row" style="margin-top:12px"><button class="btn" id="wc">Salin</button><button class="btn primary grow" id="ww">Kirim ke WhatsApp</button><button class="btn" onclick="closeModal()">Tutup</button></div>`, true);
  const ta = $('#wa', m); ta.value = text;
  $('#wst', m).onchange = async e => { try { ta.value = await load(e.target.checked); } catch (er) { toast(er.message, 1); } };
  $('#wc', m).onclick = async () => toast((await copyText(ta.value, ta)) ? 'Laporan disalin — tempel di grup WhatsApp' : 'Gagal menyalin, blok teks lalu salin manual', 0);
  $('#ww', m).onclick = () => window.open('https://wa.me/?text=' + encodeURIComponent(ta.value), '_blank', 'noopener');
}
document.addEventListener('click', e => { const b = e.target.closest('[data-rep]'); if (b) showShiftReport(+b.dataset.rep); });
function shiftTable(h) {
  return `<div class="scroll" style="max-height:60vh"><table><thead><tr><th>Tanggal</th><th>Kasir pemegang</th><th>Shift</th><th>Masuk–Pulang</th><th class="right">Penjualan</th><th class="right">Selisih kas</th><th></th></tr></thead><tbody>${h.map(s => {
    const diff = s.clock_out ? s.closing_cash - s.expected_cash : null;
    return `<tr><td>${esc(s.clock_in.slice(0, 10))}</td><td><b>${esc(s.holder_chain || s.holder || s.user_name)}</b></td><td>${esc(s.shift_name)}</td><td>${esc(s.clock_in.slice(11, 16))} – ${s.clock_out ? esc(s.clock_out.slice(11, 16)) : '<span class="chip ok">aktif</span>'}</td>
    <td class="right num">${rp(s.sales)} <span class="muted">(${s.n_orders})</span></td><td class="right">${diff === null ? '-' : diff === 0 ? '<span class="good">pas</span>' : `<span class="${diff < 0 ? 'bad' : 'good'}">${diff > 0 ? '+' : ''}${rp(diff)}</span>`}</td><td class="right">${s.clock_out ? `<button class="btn sm" data-rep="${s.id}" title="Laporan shift untuk WhatsApp">Laporan</button>` : '<span class="muted" title="Laporan tersedia setelah shift ditutup">-</span>'}</td></tr>`;
  }).join('') || '<tr><td colspan="7" class="empty">Belum ada data</td></tr>'}</tbody></table></div>`;
}
async function karyawanTab() {
  const d = await api('/attendance/today');
  $('#abs').innerHTML = `<div class="card"><h3>Absensi Karyawan — ${esc(d.date)}</h3><p class="muted">Setiap karyawan absen sendiri dengan PIN pribadinya (termasuk yang tidak memegang kasir).</p>
    <table><thead><tr><th>Nama</th><th>Posisi</th><th>Status</th><th>Masuk</th><th>Pulang</th><th>Durasi</th><th></th></tr></thead><tbody>${d.employees.map(e => {
    const r = e.record, open = r && !r.clock_out;
    return `<tr><td><b>${esc(e.name)}</b></td><td>${esc(e.position)}</td><td>${open ? '<span class="chip ok">sedang bekerja</span>' : r && r.clock_in.slice(0, 10) === d.date ? '<span class="chip">sudah pulang</span>' : '<span class="chip batal">belum hadir</span>'}</td>
      <td>${r ? esc(r.clock_in.slice(11, 16)) : '-'}</td><td>${r && r.clock_out ? esc(r.clock_out.slice(11, 16)) : '-'}</td><td>${r ? hrs(r.clock_in, r.clock_out || '') : '-'}</td>
      <td class="right">${open ? `<button class="btn sm" data-out="${e.id}">Absen Pulang</button>` : `<button class="btn primary sm" data-in="${e.id}">Absen Masuk</button>`}</td></tr>`;
  }).join('')}</tbody></table></div>`;
  const names = String(S.set.shift_names || 'Pagi,Siang,Malam').split(',').map(x => x.trim()).filter(Boolean);
  const ask = (e, kind) => {
    const m = modal(`<h2>Absen ${kind === 'in' ? 'Masuk' : 'Pulang'} — ${esc(e.name)}</h2><form id="af">
      ${kind === 'in' ? `<label class="f"><span>Shift</span><select name="shift_name">${names.map(n => `<option>${esc(n)}</option>`).join('')}</select></label>` : ''}
      <label class="f"><span>PIN ${esc(e.name)}</span><input name="pin" type="password" inputmode="numeric" required autofocus></label>
      <div class="row"><button class="btn primary grow">Konfirmasi</button><button type="button" class="btn" onclick="closeModal()">Batal</button></div></form>`);
    $('[name=pin]', m).focus();
    $('#af', m).onsubmit = async ev => {
      ev.preventDefault(); const f = new FormData(ev.target);
      try { await api('/attendance/' + kind, { method: 'POST', body: { employee_id: e.id, pin: f.get('pin'), shift_name: f.get('shift_name') } }); closeModal(); toast(`${e.name}: absen ${kind === 'in' ? 'masuk' : 'pulang'} tercatat`); karyawanTab(); }
      catch (er) { toast(er.message, 1); }
    };
  };
  $$('[data-in]').forEach(b => b.onclick = () => ask(d.employees.find(x => x.id == b.dataset.in), 'in'));
  $$('[data-out]').forEach(b => b.onclick = () => ask(d.employees.find(x => x.id == b.dataset.out), 'out'));
}

/* ================= STOK HARIAN ================= */
const fnum = n => Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 3 });
const qnum = v => { const x = parseFloat(String(v ?? '').trim().replace(',', '.')); return Number.isFinite(x) && x > 0 ? x : 0; };


async function viewStok() {
  const v = $('#view'); v.innerHTML = '<div class="card">Memuat…</div>';
  let d; try { d = await api('/stock/day'); } catch (er) { v.innerHTML = `<div class="card bad">${esc(er.message)}</div>`; return; }
  const vals = {}; d.items.forEach(i => vals[i.id] = { m: i.masuk ? String(i.masuk).replace('.', ',') : '', k: i.keluar ? String(i.keluar).replace('.', ',') : '' });
  const cats = ['Semua', ...new Set(d.items.map(i => i.category))];
  let cat = 'Semua', q = '';
  const akhir = i => Math.round((i.opening + qnum(vals[i.id].m) - qnum(vals[i.id].k)) * 1000) / 1000;
  const akhirCell = i => { const a = akhir(i), low = i.min_stock && a <= i.min_stock && a >= 0;
    return `<b class="${a < 0 ? 'bad' : ''}">${fnum(a)}</b>${a < 0 ? ' <span class="chip batal">minus</span>' : low ? ' <span class="chip debit">menipis</span>' : ''}`; };
  const sum = () => { const n = d.items.filter(i => qnum(vals[i.id].m) || qnum(vals[i.id].k)).length; $('#ssum').textContent = `${d.items.length} barang · ${n} berubah`; };
  v.innerHTML = `<div class="row" style="justify-content:space-between;align-items:flex-start;margin-bottom:12px">
    <div><h2 style="font-size:20px">Stok Harian · ${esc(d.label)}</h2><p class="muted" style="margin:4px 0 0;max-width:640px"></p></div>
    <div class="row"><span class="chip ${d.saved ? 'ok' : ''}" id="sst">${d.saved ? 'Tersimpan' + (d.by ? ' · ' + esc(d.by) : '') : 'Belum disimpan'}</span><button class="btn primary" id="ssv">Simpan Stok</button></div></div>
    <div class="card"><div class="row"><div class="tabs" id="stabs" style="margin:0"></div><input id="sq" placeholder="Cari barang…" style="max-width:220px;margin-left:auto"><span class="muted" id="ssum"></span></div>
    <div class="scroll" style="margin-top:12px"><table><thead><tr><th>Barang</th><th class="right">Awal</th><th class="right">Masuk</th><th class="right">Keluar</th><th class="right">Akhir</th><th>Satuan</th></tr></thead><tbody id="srows"></tbody></table></div></div>`;
  const draw = () => {
    $('#stabs').innerHTML = cats.map(c => `<button data-c="${esc(c)}" class="${c === cat ? 'on' : ''}">${esc(c)}</button>`).join('');
    $$('#stabs button').forEach(b => b.onclick = () => { cat = b.dataset.c; draw(); });
    const list = d.items.filter(i => (cat === 'Semua' || i.category === cat) && i.name.toLowerCase().includes(q));
    $('#srows').innerHTML = list.map(i => `<tr data-r="${i.id}" class="${qnum(vals[i.id].m) || qnum(vals[i.id].k) ? 'chg' : ''}"><td><b>${esc(i.name)}</b><br><small class="muted">${esc(i.category)}</small></td>
      <td class="right num">${fnum(i.opening)}</td>
      <td class="right"><input class="stk" inputmode="decimal" autocomplete="off" placeholder="0" data-id="${i.id}" data-f="m" value="${esc(vals[i.id].m)}"></td>
      <td class="right"><input class="stk" inputmode="decimal" autocomplete="off" placeholder="0" data-id="${i.id}" data-f="k" value="${esc(vals[i.id].k)}"></td>
      <td class="right num" id="a${i.id}">${akhirCell(i)}</td><td>${esc(i.unit)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Tidak ada barang</td></tr>';
    $$('#srows input').forEach(inp => inp.oninput = () => {
      const i = d.items.find(x => x.id == inp.dataset.id); vals[i.id][inp.dataset.f] = inp.value;
      $('#a' + i.id).innerHTML = akhirCell(i); inp.closest('tr').classList.toggle('chg', !!(qnum(vals[i.id].m) || qnum(vals[i.id].k)));
      $('#sst').className = 'chip'; $('#sst').textContent = 'Belum disimpan'; sum();
    });
    sum();
  };
  $('#sq').oninput = e => { q = e.target.value.toLowerCase(); draw(); };
  $('#ssv').onclick = async () => {
    const neg = d.items.filter(i => akhir(i) < -0.0005);
    if (neg.length) return toast('Keluar melebihi stok: ' + neg.map(i => i.name).join(', '), 1);
    try { await api('/stock/day', { method: 'PUT', body: { items: d.items.map(i => ({ id: i.id, masuk: qnum(vals[i.id].m), keluar: qnum(vals[i.id].k) })) } });
      toast('Stok harian tersimpan'); viewStok(); } catch (er) { toast(er.message, 1); }
  };
  draw();
}

/* Back Office: HANYA LIHAT hasil stok harian (tanpa input / tombol ubah) */
async function boStok() {
  const w = $('#bo'); w.innerHTML = '<div class="card">Memuat…</div>';
  const days = await api('/stock/days');
  const sel = days.find(x => x.day === S.stkDay) ? S.stkDay : (days.find(x => x.saved) || days[0] || {}).day;
  if (!sel) { w.innerHTML = '<div class="card empty">Belum ada data stok.</div>'; return; }
  S.stkDay = sel;
  const det = await api('/stock/day?date=' + sel);
  const tglId = s => { const [y, m, d] = s.split('-'); return `${+d}/${+m}/${y}`; };
  const left = days.map(x => `<tr data-d="${x.day}" class="${x.day === sel ? 'sel' : ''}"><td><b>${tglId(x.day)}</b>${x.by ? `<br><small class="muted">${esc(x.by)}</small>` : ''}</td>
    <td class="right">${x.saved ? `<span class="chip ok">${x.used} bergerak</span>` : `<span class="chip ${x.missed ? 'batal' : ''}">belum diisi</span>`}</td></tr>`).join('');
  w.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:12px"><div><h2 style="font-size:20px">Hasil Stok Harian <span class="chip"></span></h2>
    <p class="muted" style="margin:4px 0 0"></p></div>
    <a class="btn" href="/api/stock/export?from=${days[days.length - 1].day}&to=${days[0].day}">Ekspor CSV</a></div>
    <div class="stkgrid"><div class="card"><div class="scroll" style="max-height:70vh"><table><tbody>${left}</tbody></table></div></div>
    <div class="card"><b>${esc(det.label)}</b> <span class="muted">· ${det.saved ? 'diisi ' + esc(det.by || '-') : 'belum diisi'}</span>
    <div class="scroll" style="margin-top:10px;max-height:70vh"><table><thead><tr><th>Barang</th><th class="right">Awal</th><th class="right">Masuk</th><th class="right">Keluar</th><th class="right">Akhir</th><th>Satuan</th></tr></thead><tbody>
    ${det.items.map(i => `<tr class="${i.masuk || i.keluar ? 'chg' : ''}"><td><b>${esc(i.name)}</b></td><td class="right num">${fnum(i.opening)}</td><td class="right num">${i.masuk ? '+' + fnum(i.masuk) : '0'}</td><td class="right num">${fnum(i.keluar)}</td>
    <td class="right num"><b>${fnum(i.closing)}</b>${i.low ? ' <span class="chip debit">menipis</span>' : ''}</td><td>${esc(i.unit)}</td></tr>`).join('')}</tbody></table></div></div></div>`;
  $$('tr[data-d]', w).forEach(r => r.onclick = () => { S.stkDay = r.dataset.d; boStok(); });
}

/* Back Office: daftar bahan/barang yang dicatat (master data) */
async function boBahan() {
  const w = $('#bo'); const items = await api('/stock/items');
  w.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h3 style="margin:0">Daftar Bahan &amp; Barang Stok</h3><button class="btn primary" id="ba">+ Tambah</button></div>
    <p class="muted"></p>
    <div class="scroll"><table><thead><tr><th>Nama</th><th>Kategori</th><th>Satuan</th><th class="right">Stok awal</th><th class="right">Stok minimum</th><th>Status</th><th></th></tr></thead><tbody>
    ${items.map(i => `<tr><td><b>${esc(i.name)}</b></td><td>${esc(i.category)}</td><td>${esc(i.unit)}</td><td class="right num">${fnum(i.initial)}</td><td class="right num">${fnum(i.min_stock)}</td>
    <td>${i.active ? '<span class="chip ok">aktif</span>' : '<span class="chip">nonaktif</span>'}</td><td class="right"><button class="btn sm" data-e="${i.id}">Ubah</button></td></tr>`).join('')}</tbody></table></div></div>`;
  const form = it => {
    const m = modal(`<h2>${it ? 'Ubah' : 'Tambah'} Barang Stok</h2><form id="bf">
      <label class="f"><span>Nama</span><input name="name" required maxlength="60" value="${esc(it?.name || '')}"></label>
      <div class="grid2"><label class="f"><span>Satuan (KG, LITER, PCS…)</span><input name="unit" required maxlength="12" value="${esc(it?.unit || '')}"></label>
      <label class="f"><span>Kategori</span><input name="category" list="bcats" maxlength="30" value="${esc(it?.category || 'Bahan')}"><datalist id="bcats"><option>Bahan</option><option>Kemasan</option><option>Kebersihan</option></datalist></label></div>
      <div class="grid2"><label class="f"><span>Stok awal</span><input name="initial" inputmode="decimal" value="${it ? String(it.initial).replace('.', ',') : '0'}"></label>
      <label class="f"><span>Stok minimum (peringatan menipis)</span><input name="min_stock" inputmode="decimal" value="${it ? String(it.min_stock).replace('.', ',') : '0'}"></label></div>
      <label class="row" style="margin-bottom:12px"><input type="checkbox" name="active" ${!it || it.active ? 'checked' : ''}> Aktif (tampil di halaman Kasir)</label>
      <div class="row"><button class="btn primary">Simpan</button><button type="button" class="btn" onclick="closeModal()">Batal</button></div></form>`);
    $('#bf', m).onsubmit = async e => {
      e.preventDefault(); const f = new FormData(e.target);
      const body = { name: f.get('name'), unit: f.get('unit'), category: f.get('category'), initial: f.get('initial'), min_stock: f.get('min_stock'), active: f.get('active') === 'on' };
      try { await api('/stock/items' + (it ? '/' + it.id : ''), { method: it ? 'PUT' : 'POST', body }); closeModal(); toast('Tersimpan'); boBahan(); } catch (er) { toast(er.message, 1); }
    };
  };
  $('#ba').onclick = () => form();
  $$('[data-e]', w).forEach(b => b.onclick = () => form(items.find(x => x.id == b.dataset.e)));
}

/* ================= BACK OFFICE ================= */
const BO = [['dashboard', 'Dashboard'], ['tampilan', 'Tampilan Aplikasi'], ['menu', 'Kelola Menu'], ['fp', 'Analisis FP-Growth'], ['karyawan', 'Karyawan'], ['absen', 'Rekap Kasir & Absensi'], ['pengeluaran', 'Pengeluaran'], ['stok', 'Hasil Stok Harian'], ['bahan', 'Daftar Bahan'], ['users', 'Akun Login'], ['data', 'Data']];
function viewBO() {
  $('#view').innerHTML = `<div class="bo"><nav class="side">${BO.map(([k, l]) => `<button data-k="${k}" class="${S.bo === k ? 'on' : ''}">${l}</button>`).join('')}</nav><div id="bo"></div></div>`;
  $$('.side button').forEach(b => b.onclick = () => { S.bo = b.dataset.k; viewBO(); });
  ({ dashboard: boDash, tampilan: boTampilan, menu: boMenu, fp: boFP, karyawan: boKaryawan, absen: boAbsen, pengeluaran: boPengeluaran, stok: boStok, bahan: boBahan, users: boUsers, data: boData }[S.bo])();
}

async function boDash() {
  const w = $('#bo'); w.innerHTML = '<div class="card">Memuat…</div>';
  const first = await api('/reports/summary');
  const end = first.range.b || today();
  const ranges = { '7 hari terakhir': 6, '30 hari terakhir': 29, 'Semua': 9999 };
  const load = async days => {
    const from = days > 9000 ? '' : new Date(new Date(end).getTime() - days * 864e5).toISOString().slice(0, 10);
    const d = await api(`/reports/summary?from=${from}&to=${end}`);
    const max = Math.max(1, ...d.daily.map(x => x.total));
    $('#dd').innerHTML = `<div class="stats"><div class="stat"><small>Pendapatan</small><b>${rp(d.revenue)}</b></div><div class="stat"><small>Jumlah transaksi</small><b>${d.orders.toLocaleString('id-ID')}</b></div><div class="stat"><small>Rata-rata / transaksi</small><b>${rp(d.avg)}</b></div></div>
    <div class="grid2"><div class="card"><h3>Penjualan harian</h3><div class="bars">${d.daily.map(x => `<i title="${x.d}: ${rp(x.total)} (${x.n} trx)" style="height:${x.total / max * 100}%"></i>`).join('')}</div></div>
    <div class="card"><h3>Metode pembayaran</h3>${['tunai', 'qris', 'debit'].map(k => { const m = d.by_method.find(x => x.m === k) || { n: 0, total: 0 }; return `<div style="margin-bottom:10px"><div class="tot"><span><span class="chip ${k}">${mlabel(k)}</span> ${m.n} trx</span><b>${rp(m.total)}</b></div><div class="hbar"><i style="width:${d.revenue ? m.total / d.revenue * 100 : 0}%"></i></div></div>`; }).join('')}</div></div>
    <div class="card" style="margin-top:14px"><h3>Menu terlaris</h3><table><tbody>${d.top.map((t, i) => `<tr><td>${i + 1}</td><td>${esc(t.name)}</td><td class="right num">${t.qty} porsi</td><td class="right num">${rp(t.revenue)}</td></tr>`).join('')}</tbody></table></div>`;
  };
  w.innerHTML = `<div class="row" style="margin-bottom:12px"><h2 class="grow">Dashboard</h2><select id="dr" style="width:auto">${Object.keys(ranges).map(k => `<option>${k}</option>`).join('')}</select></div><div id="dd"></div>`;
  $('#dr').value = '30 hari terakhir'; $('#dr').onchange = e => load(ranges[e.target.value]); load(29);
}

/* ---- Tampilan: back office yang mengatur tampilan aplikasi kasir ---- */
function boTampilan() {
  const s = { ...S.set, pay_methods: JSON.parse(JSON.stringify(S.set.pay_methods)) }; const w = $('#bo');
  const tg = (k, l, d) => `<div class="toggle"><span>${l}${d ? `<br><small class="muted" style="font-weight:400">${d}</small>` : ''}</span><label class="sw"><input type="checkbox" data-k="${k}" ${s[k] ? 'checked' : ''}><span></span></label></div>`;
  const sw = ['#c2410c', '#b91c1c', '#d97706', '#15803d', '#0f766e', '#1d4ed8', '#7c3aed', '#be185d'];
  w.innerHTML = `<div class="grid2" style="align-items:start"><div class="card"><h3>Pengaturan Tampilan Aplikasi Kasir</h3>
    <label class="f"><span>Nama usaha</span><input data-k="store_name" value="${esc(s.store_name)}"></label>
    <label class="f"><span>Tagline</span><input data-k="tagline" value="${esc(s.tagline)}"></label>
    <label class="f"><span>Alamat (tampil di struk)</span><input data-k="store_address" value="${esc(s.store_address)}"></label>
    <label class="f"><span>Warna utama</span><div class="swatches"><input type="color" data-k="primary_color" value="${s.primary_color}">${sw.map(c => `<b data-c="${c}" style="background:${c}"></b>`).join('')}</div></label>
    <div class="grid2"><label class="f"><span>Tema</span><select data-k="theme"><option value="light">Terang</option><option value="dark">Gelap</option></select></label>
    <label class="f"><span>Tata letak menu</span><select data-k="menu_layout"><option value="grid">Kartu (grid)</option><option value="list">Daftar (list)</option></select></label></div>
    <label class="f"><span>Jumlah kolom menu (layout kartu)</span><select data-k="menu_columns">${[2, 3, 4, 5, 6].map(n => `<option>${n}</option>`).join('')}</select></label>
    ${tg('show_price', 'Tampilkan harga di kartu menu')}${tg('show_category_tabs', 'Tampilkan tab kategori')}
    ${tg('show_recommendation', 'Tampilkan rekomendasi FP-Growth di kasir', 'Saran produk "sering dibeli bersamaan" saat pesanan dibuat')}
    <label class="f" style="margin-top:12px"><span>Maks. jumlah rekomendasi</span><select data-k="rec_max">${[1, 2, 3, 4, 5, 6].map(n => `<option>${n}</option>`).join('')}</select></label>
    <div class="grid2"><label class="f"><span>Pajak (%)</span><input type="number" min="0" max="30" step="0.5" data-k="tax_percent" value="${s.tax_percent}"></label>
    <label class="f"><span>Nama shift (pisahkan koma)</span><input data-k="shift_names" value="${esc(s.shift_names)}"></label></div>
    <label class="f"><span>Teks footer struk</span><input data-k="receipt_footer" value="${esc(s.receipt_footer)}"></label>
    <h3 style="margin-top:16px">Metode pembayaran</h3><p class="muted" style="margin:0 0 8px">Aktifkan atau nonaktifkan metode yang tampil di kasir, dan ubah namanya.</p>
    ${Object.keys(METHOD_DEF).map(k => `<div class="row" style="align-items:center;margin-bottom:8px"><input class="grow" data-pm="${k}" value="${esc(s.pay_methods[k].label)}" maxlength="20"><label class="sw"><input type="checkbox" data-pe="${k}" ${s.pay_methods[k].enabled ? 'checked' : ''}><span></span></label></div>`).join('')}
    <h3 style="margin-top:16px">Struk dapur & order checker</h3>
    ${tg('print_checker', 'Cetak order checker otomatis', 'Memuat seluruh pesanan. Keluar saat bill disimpan atau pesanan dibayar')}
    ${tg('print_kitchen', 'Cetak struk dapur otomatis', 'Hanya memuat menu dari kategori dapur dan hanya item yang belum pernah dikirim')}
    <p class="muted" style="margin:10px 0 6px">Kategori yang diproses di dapur:</p>
    <div class="row" style="flex-wrap:wrap">${[...new Set(S.products.map(p => p.category))].map(c => `<label style="display:flex;align-items:center;gap:6px;margin-right:14px"><input type="checkbox" data-kc="${esc(c)}" ${(s.kitchen_categories || []).includes(c) ? 'checked' : ''}>${esc(c)}</label>`).join('')}</div>
    <button class="btn primary block" id="sv" style="margin-top:12px">Simpan & Terapkan</button></div>
    <div class="card" style="position:sticky;top:72px"><h3>Pratinjau</h3><div class="preview" id="pv"></div><p class="muted">Perubahan diterapkan ke seluruh aplikasi (login, kasir, struk) setelah disimpan.</p></div></div>`;
  $$('[data-k]', w).forEach(el => {
    if (el.tagName === 'SELECT') el.value = s[el.dataset.k];
    const h = () => { s[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? +el.value : (el.tagName === 'SELECT' && /^\d+$/.test(el.value) ? +el.value : el.value); pv(); };
    el.oninput = h; el.onchange = h;
  });
  $$('.swatches b', w).forEach(b => b.onclick = () => { s.primary_color = b.dataset.c; $('[data-k=primary_color]', w).value = b.dataset.c; pv(); });
  function pv() {
    const demo = [['Ayam Serundeng', 18000], ['Pempek Kapal Selam', 15000], ['Es Lumut', 8000], ['Jus Mangga', 12000]];
    $('#pv').style.setProperty('--primary', s.primary_color);
    $('#pv').dataset.theme = s.theme;
    $('#pv').style.background = s.theme === 'dark' ? '#17130f' : '#faf6f0'; $('#pv').style.color = s.theme === 'dark' ? '#f4ece2' : '#2b2118';
    const cols = Math.min(s.menu_columns, 3);
    $('#pv').innerHTML = `<div class="brand" style="margin-bottom:10px"><span class="logo">${esc((s.store_name || 'D').trim().charAt(0).toUpperCase())}</span><div>${esc(s.store_name)}<small>${esc(s.tagline)}</small></div></div>
      ${s.show_category_tabs ? `<div class="tabs" style="margin:0 0 10px"><button class="on" style="background:${s.primary_color};border-color:${s.primary_color};color:#fff">Semua</button><button style="background:transparent">Makanan</button></div>` : ''}
      <div class="menu ${s.menu_layout === 'list' ? 'list' : ''}" style="grid-template-columns:repeat(${cols},1fr)">${demo.map(d => `<div class="prod" style="background:${s.theme === 'dark' ? '#221c16' : '#fff'};border-color:${s.theme === 'dark' ? '#3a3027' : '#eadfd2'}"><b>${d[0]}</b>${s.show_price ? `<span class="pr" style="color:${s.primary_color}">${rp(d[1])}</span>` : ''}</div>`).join('')}</div>
      ${s.show_recommendation ? `<div class="rec" style="margin-top:10px;background:color-mix(in srgb,${s.primary_color} 14%,transparent)"><h4 style="color:${s.primary_color}">Sering dibeli bersamaan</h4><small>Es Lumut — 50% pembeli pempek juga membeli ini</small></div>` : ''}`;
  }
  $$('[data-kc]').forEach(i => i.onchange = () => { const set = new Set(s.kitchen_categories || []); i.checked ? set.add(i.dataset.kc) : set.delete(i.dataset.kc); s.kitchen_categories = [...set]; });
  $$('[data-pm]').forEach(i => i.oninput = () => { s.pay_methods[i.dataset.pm].label = i.value; });
  $$('[data-pe]').forEach(i => i.onchange = () => { s.pay_methods[i.dataset.pe].enabled = i.checked; });
  pv();
  $('#sv').onclick = async () => {
    try {
      const d = await api('/settings', { method: 'PUT', body: s }); S.set = d.settings; applySettings(); toast('Tampilan disimpan'); renderShell(); go('bo');
    } catch (e) { toast(e.message, 1); }
  };
}

/* ---- Kelola Menu ---- */
async function boMenu() {
  const prods = await api('/products?all=1');
  $('#bo').innerHTML = `<div class="card"><div class="row" style="margin-bottom:12px"><h3 class="grow" style="margin:0">Kelola Menu (${prods.length})</h3><button class="btn primary" id="np">+ Tambah Menu</button></div>
    <div class="scroll"><table><thead><tr><th></th><th>Nama</th><th>Kategori</th><th class="right">Harga</th><th>Status</th><th></th></tr></thead><tbody>${prods.map(p => `<tr><td></td><td><b>${esc(p.name)}</b></td><td>${esc(p.category)}</td><td class="right num">${rp(p.price)}</td>
    <td>${p.active ? '<span class="chip ok">aktif</span>' : '<span class="chip">nonaktif</span>'}</td><td class="right"><button class="btn sm" data-e="${p.id}">Ubah</button> <button class="btn sm danger" data-d="${p.id}">Hapus</button></td></tr>`).join('')}</tbody></table></div></div>`;
  const form = p => {
    const m = modal(`<h2>${p ? 'Ubah' : 'Tambah'} Menu</h2><form id="pf"><label class="f"><span>Nama menu</span><input name="name" required value="${esc(p?.name)}"></label>
      <div class="grid2"><label class="f"><span>Kategori</span><input name="category" list="cats" required value="${esc(p?.category || 'Makanan')}"><datalist id="cats">${[...new Set(prods.map(x => x.category))].map(c => `<option>${esc(c)}`).join('')}</datalist></label>
      <label class="f"><span>Harga (Rp)</span><input name="price" inputmode="numeric" class="money" autocomplete="off" required value="${fmtMoney(p?.price ?? '')}"></label></div>
      <div class="toggle"><span>Tampil di kasir</span><label class="sw"><input type="checkbox" name="active" ${p?.active !== 0 ? 'checked' : ''}><span></span></label></div>
      <div class="row" style="margin-top:14px"><button class="btn primary grow">Simpan</button><button type="button" class="btn" onclick="closeModal()">Batal</button></div></form>`);
    $('#pf', m).onsubmit = async e => {
      e.preventDefault(); const f = new FormData(e.target);
      try { await api(p ? '/products/' + p.id : '/products', { method: p ? 'PUT' : 'POST', body: { name: f.get('name'), category: f.get('category'), price: f.get('price'), active: f.get('active') === 'on' } });
        closeModal(); S.products = await api('/products'); boMenu(); toast('Menu disimpan'); } catch (er) { toast(er.message, 1); }
    };
  };
  $('#np').onclick = () => form();
  $$('[data-e]').forEach(b => b.onclick = () => form(prods.find(p => p.id == b.dataset.e)));
  $$('[data-d]').forEach(b => b.onclick = async () => {
    if (!confirm('Hapus menu ini? (menu yang sudah punya riwayat hanya dinonaktifkan)')) return;
    const r = await api('/products/' + b.dataset.d, { method: 'DELETE' }); S.products = await api('/products'); toast(r.archived ? 'Menu dinonaktifkan (punya riwayat)' : 'Menu dihapus'); boMenu();
  });
}

/* ---- Analisis FP-Growth ---- */
let FPR = null;
function boFP() {
  const s = S.set;
  $('#bo').innerHTML = `<div class="card"><h3>Analisis Pola Transaksi — Algoritma FP-Growth</h3>
    <div class="row" style="align-items:flex-end">
    <label class="f" style="margin:0"><span>Dari tanggal</span><input type="date" id="ff" value="${esc(s.fp_date_from)}"></label>
    <label class="f" style="margin:0"><span>Sampai</span><input type="date" id="ft" value="${esc(s.fp_date_to)}"></label>
    <label class="f" style="margin:0;width:120px"><span>Min. Support (%)</span><input id="fs" type="number" step="0.1" min="0.05" value="${+(s.min_support * 100).toFixed(2)}"></label>
    <label class="f" style="margin:0;width:130px"><span>Min. Confidence (%)</span><input id="fc" type="number" step="1" min="0" max="100" value="${+(s.min_confidence * 100).toFixed(1)}"></label>
    <label class="f" style="margin:0;width:100px"><span>Min. Lift</span><input id="fl" type="number" step="0.1" min="0" value="${s.min_lift}"></label>
    <button class="btn primary" id="fr">▶ Jalankan</button><button class="btn" id="fsv" title="Dipakai untuk rekomendasi di layar kasir">Simpan sebagai parameter kasir</button></div>
    <p class="muted" style="margin:10px 0 0"></p></div><div id="fo" style="margin-top:14px"></div>`;
  const q = () => new URLSearchParams({ from: $('#ff').value, to: $('#ft').value, min_support: $('#fs').value / 100, min_confidence: $('#fc').value / 100, min_lift: $('#fl').value });
  $('#fr').onclick = async () => {
    $('#fo').innerHTML = '<div class="card">Menghitung…</div>';
    try { FPR = await api('/fpgrowth?' + q()); drawFP('rules'); } catch (e) { $('#fo').innerHTML = `<div class="card bad">${esc(e.message)}</div>`; }
  };
  $('#fsv').onclick = async () => {
    const d = await api('/settings', { method: 'PUT', body: { fp_date_from: $('#ff').value, fp_date_to: $('#ft').value, min_support: $('#fs').value / 100, min_confidence: $('#fc').value / 100, min_lift: +$('#fl').value } });
    S.set = d.settings; toast('Parameter disimpan — rekomendasi kasir diperbarui');
  };
  $('#fr').click();
}
function drawFP(tab) {
  const r = FPR, nm = a => a.map(esc).join(' + ');
  const liftTxt = l => l > 1 ? '<span class="good">positif</span>' : l < 1 ? '<span class="bad">negatif</span>' : 'independen';
  const tabs = [['rules', `Aturan Asosiasi (${r.n_rules})`], ['bundle', 'Rekomendasi Bundling'], ['items', 'Frekuensi Item'], ['sets', `Frequent Itemset (${r.n_itemsets})`], ['calc', 'Perhitungan & FP-Tree'], ['val', 'Validasi']];
  const body = {
    rules: () => `<div class="row" style="margin-bottom:8px"><span class="muted grow"></span><a class="btn sm" href="/api/fpgrowth/export?${new URLSearchParams(r.params)}">Ekspor CSV</a></div>
      <div class="scroll"><table><thead><tr><th>Jika membeli (A)</th><th>Maka membeli (B)</th><th class="right">Jumlah</th><th class="right">Support</th><th class="right">Confidence</th><th class="right">Lift</th><th>Korelasi</th></tr></thead><tbody>${r.rules.map(x => `<tr><td>${nm(x.antecedent)}</td><td><b>${nm(x.consequent)}</b></td><td class="right num">${x.count}</td><td class="right num">${pct(x.support, 2)}</td><td class="right num">${pct(x.confidence, 1)}</td><td class="right num"><b>${fx(x.lift, 3)}</b></td><td>${liftTxt(x.lift)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Tidak ada aturan yang memenuhi parameter. Turunkan Min. Support/Confidence.</td></tr>'}</tbody></table></div>`,
    bundle: () => `<p class="muted">Kombinasi produk dengan Lift &gt; 1 (dibeli bersamaan lebih sering dari kebetulan). Harga paket = harga normal dikurangi diskon bundling ${S.set.bundle_discount}% (pembulatan Rp500) — hanya usulan.</p>
      <div class="scroll"><table><thead><tr><th>Paket usulan</th><th class="right">Muncul</th><th class="right">Support</th><th class="right">Confidence</th><th class="right">Lift</th><th class="right">Harga normal</th><th class="right">Harga paket</th></tr></thead><tbody>${r.bundles.map(b => `<tr><td><b>${nm(b.items)}</b></td><td class="right num">${b.count}×</td><td class="right num">${pct(b.support, 2)}</td><td class="right num">${pct(b.confidence, 1)}</td><td class="right num">${fx(b.lift)}</td><td class="right num">${rp(b.normal_price)}</td><td class="right num"><b>${rp(b.bundle_price)}</b></td></tr>`).join('') || '<tr><td colspan="7" class="empty">Belum ada kombinasi</td></tr>'}</tbody></table></div>`,
    items: () => `<div class="scroll"><table><thead><tr><th>#</th><th>Produk</th><th class="right">Frekuensi transaksi</th><th class="right">Support</th></tr></thead><tbody>${r.freq_items.map((x, i) => `<tr><td>${i + 1}</td><td>${esc(x.item)}</td><td class="right num">${x.count}</td><td class="right num">${pct(x.support, 2)}</td></tr>`).join('')}</tbody></table></div><p class="muted">Hanya item dengan frekuensi ≥ ${r.min_count} transaksi (Min. Support).</p>`,
    sets: () => `<div class="scroll"><table><thead><tr><th>Itemset</th><th class="right">Ukuran</th><th class="right">Frekuensi</th><th class="right">Support</th></tr></thead><tbody>${r.itemsets.map(x => `<tr><td>${nm(x.items)}</td><td class="right">${x.size}</td><td class="right num">${x.count}</td><td class="right num">${pct(x.support, 2)}</td></tr>`).join('')}</tbody></table></div><p class="muted">Itemset berukuran ≥ 2 yang memenuhi Min. Support (maks. ukuran 4).</p>`,
    calc: () => `<p class="muted">Bahan untuk perhitungan manual (Bab IV): <b>Min. count = ⌈ ${pct(r.params.min_support, 2)} × ${r.n} ⌉ = ${r.min_count}</b> transaksi. Contoh 15 transaksi pertama setelah item diurutkan menurut frekuensi:</p>
      <div class="scroll" style="max-height:230px"><table><thead><tr><th>No</th><th>Item (urut frekuensi menurun, item di bawah min. support tetap tampil sebelum dibuang)</th></tr></thead><tbody>${r.sample.map(x => `<tr><td>${x.no}</td><td>${nm(x.items)}</td></tr>`).join('')}</tbody></table></div>
      <h3 style="margin:16px 0 6px">FP-Tree (3 level teratas)</h3><div class="tree">${treeHTML(r.tree, true)}</div>`,
    val: () => `<p>Bandingkan hasil FP-Growth dengan penghitungan manual brute-force (menghitung semua kombinasi item langsung dari data) — bukti validasi keluaran sistem.</p><button class="btn primary" id="vb">Jalankan Validasi</button><div id="vo" style="margin-top:12px"></div>`,
  };
  $('#fo').innerHTML = `<div class="stats"><div class="stat"><small>Jumlah transaksi</small><b>${r.n.toLocaleString('id-ID')}</b></div><div class="stat"><small>Min. count</small><b>${r.min_count}</b></div><div class="stat"><small>Frequent itemset</small><b>${r.n_itemsets}</b></div><div class="stat"><small>Aturan asosiasi</small><b>${r.n_rules}</b></div></div>
    <div class="card"><div class="tabs" style="margin-top:0">${tabs.map(([k, l]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div>${body[tab]()}</div>`;
  $$('#fo .tabs button').forEach(b => b.onclick = () => drawFP(b.dataset.t));
  if ($('#vb')) $('#vb').onclick = async () => {
    $('#vo').textContent = 'Menghitung…';
    const v = await api('/fpgrowth/validate?' + new URLSearchParams({ from: r.params.from, to: r.params.to, min_support: r.params.min_support }));
    $('#vo').innerHTML = `<div class="stats"><div class="stat"><small>Itemset FP-Growth</small><b>${v.fpgrowth_itemsets}</b></div><div class="stat"><small>Itemset hitung manual</small><b>${v.manual_itemsets}</b></div><div class="stat"><small>Hasil</small><b class="${v.identical ? 'good' : 'bad'}">${v.identical ? 'Identik 100%' : 'Ada selisih'}</b></div></div>
      ${v.identical ? '<p>Seluruh itemset dan nilai frekuensinya sama persis pada kedua metode.</p>' : `<table><tbody>${v.mismatches.map(m => `<tr><td>${nm(m.items)}</td><td>FP: ${m.fpgrowth}</td><td>Manual: ${m.manual}</td></tr>`).join('')}</tbody></table>`}`;
  };
}
function treeHTML(nodes, root) {
  if (!nodes?.length) return root ? '<span class="muted">Tidak ada data</span>' : '';
  return `<ul class="${root ? 'root' : ''}">${nodes.map(n => `<li><b>${esc(n.item)}</b> <span class="pill">${n.count}</span>${treeHTML(n.children)}</li>`).join('')}</ul>`;
}

/* ---- Rekap Absensi & Kasir ---- */
async function boAbsen() {
  S.rekap = S.rekap || 'kasir';
  const emps = await api('/employees?all=1');
  $('#bo').innerHTML = `<div class="card"><h3>Rekap Kasir & Absensi</h3>
    <div class="tabs" style="margin-top:0"><button data-r="kasir">Ringkasan per Kasir</button><button data-r="shift">Shift Kasir</button><button data-r="karyawan">Absensi Karyawan</button></div>
    <div class="row" style="margin-bottom:10px"><label class="f" style="margin:0"><span>Dari</span><input type="date" id="af"></label><label class="f" style="margin:0"><span>Sampai</span><input type="date" id="at"></label>
    <label class="f ${S.rekap === 'karyawan' ? '' : 'hide'}" style="margin:0"><span>Karyawan</span><select id="ae"><option value="">Semua</option>${emps.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select></label>
    <button class="btn primary ${S.rekap === 'karyawan' ? '' : 'hide'}" id="am" style="margin-top:14px">+ Input Manual</button></div><div id="at2"></div></div>`;
  $$('[data-r]').forEach(b => { b.classList.toggle('on', b.dataset.r === S.rekap); b.onclick = () => { S.rekap = b.dataset.r; boAbsen(); }; });
  const q = () => ({ from: $('#af').value, to: $('#at').value });
  const load = async () => {
    const p = new URLSearchParams(q());
    if (S.rekap === 'shift') $('#at2').innerHTML = shiftTable(await api('/shifts?' + p));
    else if (S.rekap === 'kasir') {
      const d = await api('/reports/cashiers?' + p);
      $('#at2').innerHTML = `<p class="muted">Setiap transaksi, void, dan selisih kas melekat pada <b>kasir pemegang</b> saat shift berlangsung. Urut dari selisih kas paling minus.</p><div class="scroll"><table><thead><tr><th>Kasir</th><th class="right">Shift</th><th class="right">Transaksi</th><th class="right">Penjualan</th><th class="right">Void</th><th class="right">Nilai void</th><th class="right">Shift minus</th><th class="right">Total selisih kas</th></tr></thead><tbody>${d.map(x => `<tr><td><b>${esc(x.name)}</b></td><td class="right">${x.shifts}</td><td class="right num">${x.orders}</td><td class="right num">${rp(x.sales)}</td><td class="right">${x.voids}</td><td class="right num">${rp(x.void_value)}</td><td class="right ${x.minus_shifts ? 'bad' : ''}">${x.minus_shifts}</td><td class="right num"><b class="${x.cash_diff < 0 ? 'bad' : x.cash_diff > 0 ? 'good' : ''}">${x.cash_diff > 0 ? '+' : ''}${rp(x.cash_diff)}</b></td></tr>`).join('') || '<tr><td colspan="8" class="empty">Belum ada data</td></tr>'}</tbody></table></div>`;
    } else {
      p.set('employee_id', $('#ae').value); if (!$('#ae').value) p.delete('employee_id');
      const d = await api('/attendance?' + p); const ts = v => (v || '').slice(0, 16).replace(' ', 'T');
      $('#at2').innerHTML = `<div class="scroll"><table><thead><tr><th>Tanggal</th><th>Karyawan</th><th>Shift</th><th>Masuk</th><th>Pulang</th><th>Durasi</th><th>Catatan</th><th></th></tr></thead><tbody>${d.map(a => `<tr><td>${esc(a.clock_in.slice(0, 10))}</td><td><b>${esc(a.name)}</b><br><span class="muted">${esc(a.position)}</span></td><td>${esc(a.shift_name || '')}</td><td>${esc(a.clock_in.slice(11, 16))}</td><td>${a.clock_out ? esc(a.clock_out.slice(11, 16)) : '<span class="chip ok">belum pulang</span>'}</td><td>${hrs(a.clock_in, a.clock_out)}</td><td class="muted">${esc(a.note || '')}</td><td class="right"><button class="btn sm" data-e="${a.id}">Ubah</button> <button class="btn sm danger" data-x="${a.id}">Hapus</button></td></tr>`).join('') || '<tr><td colspan="8" class="empty">Belum ada data</td></tr>'}</tbody></table></div>`;
      const form = (a) => {
        const m = modal(`<h2>${a ? 'Ubah' : 'Input Manual'} Absensi</h2><form id="mf">
          ${a ? `<p><b>${esc(a.name)}</b></p>` : `<label class="f"><span>Karyawan</span><select name="employee_id">${emps.filter(e => e.active).map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select></label>`}
          <div class="grid2"><label class="f"><span>Jam masuk</span><input type="datetime-local" name="clock_in" required value="${a ? ts(a.clock_in) : ''}"></label><label class="f"><span>Jam pulang</span><input type="datetime-local" name="clock_out" value="${a ? ts(a.clock_out) : ''}"></label></div>
          <label class="f"><span>Catatan / alasan koreksi</span><input name="note" maxlength="150" value="${a ? esc(a.note) : ''}"></label>
          <div class="row"><button class="btn primary grow">Simpan</button><button type="button" class="btn" onclick="closeModal()">Batal</button></div></form>`);
        $('#mf', m).onsubmit = async ev => {
          ev.preventDefault(); const f = new FormData(ev.target);
          try { await api(a ? '/attendance/' + a.id : '/attendance', { method: a ? 'PUT' : 'POST', body: { employee_id: +f.get('employee_id'), clock_in: f.get('clock_in'), clock_out: f.get('clock_out'), note: f.get('note') } }); closeModal(); toast('Tersimpan'); load(); }
          catch (er) { toast(er.message, 1); }
        };
      };
      $$('[data-e]').forEach(b => b.onclick = () => form(d.find(x => x.id == b.dataset.e)));
      $$('[data-x]').forEach(b => b.onclick = async () => { if (confirm('Hapus data absensi ini?')) { await api('/attendance/' + b.dataset.x, { method: 'DELETE' }); load(); } });
      $('#am').onclick = () => form();
    }
  };
  ['af', 'at', 'ae'].forEach(i => $('#' + i).onchange = load); load();
}

/* ---- Pengeluaran (admin) ---- */
async function boPengeluaran() {
  const d0 = today().slice(0, 8) + '01';
  $('#bo').innerHTML = `<div class="card"><h3>Pengeluaran Toko</h3>
    <div class="row" style="margin-bottom:10px"><label class="f" style="margin:0"><span>Dari</span><input type="date" id="xf" value="${d0}"></label><label class="f" style="margin:0"><span>Sampai</span><input type="date" id="xt" value="${today()}"></label></div><div id="xo"></div></div>`;
  const load = async () => {
    const d = await api('/expenses?' + new URLSearchParams({ from: $('#xf').value, to: $('#xt').value }));
    $('#xo').innerHTML = `<div class="stats"><div class="stat"><small>Dari uang kasir</small><b>${rp(d.kasir)}</b></div><div class="stat"><small>Dari luar kasir</small><b>${rp(d.luar)}</b></div><div class="stat"><small>Total pengeluaran</small><b>${rp(d.kasir + d.luar)}</b></div></div>
      <div class="scroll"><table><thead><tr><th>Waktu</th><th>Keterangan</th><th>Kategori</th><th>Sumber uang</th><th>Dicatat oleh</th><th class="right">Nominal</th><th></th></tr></thead><tbody>${d.items.map(x => `<tr><td>${esc(x.created_at.slice(0, 16))}</td><td>${esc(x.description)}</td><td>${esc(x.category)}</td>
      <td><span class="chip ${x.source === 'kasir' ? 'batal' : 'ok'}">${x.source === 'kasir' ? 'uang kasir' : 'luar kasir'}</span>${x.paid_by ? ` <small class="muted">${esc(x.paid_by)}</small>` : ''}</td><td>${esc(x.cashier || '-')} <small class="muted">${esc(x.shift_name || '')}</small></td>
      <td class="right num"><b>${rp(x.amount)}</b></td><td class="right"><button class="btn sm danger" data-xd="${x.id}">Hapus</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">Tidak ada pengeluaran pada periode ini</td></tr>'}</tbody></table></div>
      <p class="muted">Pengeluaran dari <b>uang kasir</b> mengurangi kas laci yang seharusnya. Pengeluaran <b>luar kasir</b> hanya dicatat sebagai biaya.</p>`;
    $$('[data-xd]').forEach(b => b.onclick = async () => { if (!confirm('Hapus pengeluaran ini? Kas seharusnya pada shift terkait akan dihitung ulang di laporan.')) return;
      try { await api('/expenses/' + b.dataset.xd, { method: 'DELETE' }); toast('Dihapus'); load(); } catch (er) { toast(er.message, 1); } });
  };
  ['xf', 'xt'].forEach(i => $('#' + i).onchange = load); load();
}

/* ---- Karyawan ---- */
async function boKaryawan() {
  const es = await api('/employees?all=1');
  $('#bo').innerHTML = `<div class="card"><div class="row" style="margin-bottom:12px"><h3 class="grow" style="margin:0">Data Karyawan</h3><button class="btn primary" id="ne">+ Tambah Karyawan</button></div>
    <p class="muted">Karyawan berbeda dari akun login. Karyawan dipilih saat mulai shift (jika berperan kasir) dan untuk absensi, dengan PIN pribadi 4–6 digit.</p>
    <table><thead><tr><th>Nama</th><th>Posisi</th><th>Pegang kasir</th><th>Status</th><th></th></tr></thead><tbody>${es.map(e => `<tr><td><b>${esc(e.name)}</b></td><td>${esc(e.position)}</td><td>${e.is_cashier ? 'ya' : '-'}</td><td>${e.active ? '<span class="chip ok">aktif</span>' : '<span class="chip">nonaktif</span>'}</td><td class="right"><button class="btn sm" data-e="${e.id}">Ubah</button></td></tr>`).join('')}</tbody></table></div>`;
  const form = e => {
    const m = modal(`<h2>${e ? 'Ubah' : 'Tambah'} Karyawan</h2><form id="ef">
      <label class="f"><span>Nama</span><input name="name" required value="${esc(e?.name)}"></label>
      <label class="f"><span>Posisi</span><input name="position" list="pos" value="${esc(e?.position || 'Kasir')}"><datalist id="pos"><option>Kasir<option>Koki<option>Pelayan<option>Admin<option>Lainnya</datalist></label>
      <div class="toggle"><span>Boleh memegang kasir</span><label class="sw"><input type="checkbox" name="is_cashier" ${e ? (e.is_cashier ? 'checked' : '') : 'checked'}><span></span></label></div>
      <label class="f" style="margin-top:12px"><span>${e ? 'PIN baru (kosongkan jika tidak diganti)' : 'PIN (4–6 digit angka)'}</span><input name="pin" inputmode="numeric" maxlength="6" ${e ? '' : 'required'} autocomplete="off"></label>
      ${e ? `<div class="toggle"><span>Aktif</span><label class="sw"><input type="checkbox" name="active" ${e.active ? 'checked' : ''}><span></span></label></div>` : ''}
      <div class="row" style="margin-top:14px"><button class="btn primary grow">Simpan</button><button type="button" class="btn" onclick="closeModal()">Batal</button></div></form>`);
    $('#ef', m).onsubmit = async ev => {
      ev.preventDefault(); const f = new FormData(ev.target);
      const b = { name: f.get('name'), position: f.get('position'), is_cashier: f.get('is_cashier') === 'on', pin: f.get('pin'), active: e ? f.get('active') === 'on' : true };
      try { await api(e ? '/employees/' + e.id : '/employees', { method: e ? 'PUT' : 'POST', body: b }); closeModal(); toast('Tersimpan'); boKaryawan(); } catch (er) { toast(er.message, 1); }
    };
  };
  $('#ne').onclick = () => form();
  $$('[data-e]').forEach(b => b.onclick = () => form(es.find(x => x.id == b.dataset.e)));
}

/* ---- Pengguna ---- */
async function boUsers() {
  const us = await api('/users');
  $('#bo').innerHTML = `<div class="card"><div class="row" style="margin-bottom:12px"><h3 class="grow" style="margin:0">Pengguna</h3><button class="btn primary" id="nu">+ Tambah Pengguna</button></div>
    <table><thead><tr><th>Nama</th><th>Username</th><th>Peran</th><th>Status</th><th></th></tr></thead><tbody>${us.map(u => `<tr><td><b>${esc(u.name)}</b></td><td>${esc(u.username)}</td><td>${u.role}</td><td>${u.active ? '<span class="chip ok">aktif</span>' : '<span class="chip">nonaktif</span>'}</td><td class="right"><button class="btn sm" data-e="${u.id}">Ubah</button></td></tr>`).join('')}</tbody></table></div>`;
  const form = u => {
    const m = modal(`<h2>${u ? 'Ubah' : 'Tambah'} Pengguna</h2><form id="uf"><label class="f"><span>Nama</span><input name="name" required value="${esc(u?.name)}"></label>
      ${u ? '' : '<label class="f"><span>Username</span><input name="username" required></label>'}
      <label class="f"><span>Peran</span><select name="role"><option value="kasir">Kasir</option><option value="admin">Admin</option></select></label>
      <label class="f"><span>${u ? 'Password baru (kosongkan jika tidak diganti)' : 'Password (min. 6 karakter)'}</span><input name="password" type="password" ${u ? '' : 'required'} minlength="6"></label>
      ${u ? `<div class="toggle"><span>Aktif</span><label class="sw"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}><span></span></label></div>` : ''}
      <div class="row" style="margin-top:14px"><button class="btn primary grow">Simpan</button><button type="button" class="btn" onclick="closeModal()">Batal</button></div></form>`);
    if (u) $('[name=role]', m).value = u.role;
    $('#uf', m).onsubmit = async e => {
      e.preventDefault(); const f = new FormData(e.target);
      const b = { name: f.get('name'), role: f.get('role'), password: f.get('password'), username: f.get('username'), active: u ? f.get('active') === 'on' : true };
      try { await api(u ? '/users/' + u.id : '/users', { method: u ? 'PUT' : 'POST', body: b }); closeModal(); toast('Tersimpan'); boUsers(); } catch (er) { toast(er.message, 1); }
    };
  };
  $('#nu').onclick = () => form();
  $$('[data-e]').forEach(b => b.onclick = () => form(us.find(u => u.id == b.dataset.e)));
}

/* ---- Data ---- */
function boData() {
  $('#bo').innerHTML = `<div class="card"><h3>Data Transaksi</h3><p>Database saat ini berisi <b>data simulasi</b> (1 Agu – 30 Sep 2026) agar analisis FP-Growth bisa langsung dicoba.
    Untuk memakai data asli DapuQite, kosongkan data transaksi & absensi lalu catat penjualan lewat menu Kasir. Menu, pengguna, dan pengaturan tampilan tetap tersimpan.</p>
    <button class="btn danger" id="rs">Kosongkan semua transaksi & absensi</button></div>`;
  $('#rs').onclick = async () => {
    if (prompt('Ini menghapus SEMUA transaksi dan absensi. Ketik HAPUS untuk melanjutkan:') !== 'HAPUS') return;
    await api('/reset-demo', { method: 'POST' }); toast('Data transaksi dikosongkan');
  };
}

/* ---------- start ---------- */
(async function boot() {
  try {
    const d = await api('/me'); S.set = d.settings; applySettings();
    if (d.user) { S.me = d.user; await loadAll(); if (d.user.role === 'admin') S.view = 'bo'; renderShell(); } else renderLogin();
  } catch (e) { $('#app').innerHTML = '<p style="padding:30px">Gagal memuat aplikasi: ' + esc(e.message) + '</p>'; }
})();

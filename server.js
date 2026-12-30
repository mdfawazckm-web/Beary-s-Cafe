// TableTap server: zero dependencies (Node 18+). Run: STAFF_PIN=4821 node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const PIN = String(process.env.STAFF_PIN || '1234');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'state.json');
const TAX = 0.05;
const TIMEZONE = process.env.TIMEZONE || 'Asia/Kolkata';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ---------- state ----------
function seed() {
  const m = (id, name, desc, price, cat, emoji) => ({ id, name, desc, price, cat, emoji, on: true, stock: null });
  return {
    menu: [
      m('burger', 'Beef Burger', 'Smash patty, cheddar', 890, 'Mains', '🍔'),
      m('karahi', 'Chicken Karahi', 'Half portion', 1450, 'Mains', '🍛'),
      m('biryani', 'Biryani', 'Slow-cooked, raita on the side', 780, 'Mains', '🍚'),
      m('pizza', 'Pizza Fajita', 'Thin crust, 10 inch', 1190, 'Mains', '🍕'),
      m('seekh', 'Seekh Roll', 'Chutney, crisp onions', 590, 'Rolls', '🌯'),
      m('paratha', 'Chicken Paratha Roll', 'Garlic mayo, pickled chilli', 540, 'Rolls', '🥙'),
      m('lemonade', 'Mint Lemonade', 'Fresh and chilled', 290, 'Drinks', '🍹'),
      m('lassi', 'Sweet Lassi', 'Thick, served cold', 320, 'Drinks', '🥛'),
      m('cooler', 'Peach Cooler', 'Iced tea, peach, lime', 260, 'Drinks', '🧃'),
      m('jamun', 'Gulab Jamun', 'Two pieces, warm', 350, 'Sweet', '🍮'),
    ],
    orders: [], calls: [], pays: [], reviews: [], customers: {}, inventory: [],
    settings: { name: 'My Restaurant', wifiName: 'Guest_Dining', wifiPass: 'welcome2table', googleUrl: '', staff: 5, tables: 10, upi: '', upiName: '', qrImage: '', ownerPhone: '' },
    nextOrder: 1,
  };
}
let S;
// Load saved data. If the file exists but cannot be read, keep it aside (never overwrite it) and start fresh.
try { S = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
catch (e) {
  if (e.code === 'ENOENT') S = seed();
  else {
    const kept = DATA_FILE + '.unreadable-' + Date.now();
    try { fs.renameSync(DATA_FILE, kept); } catch {}
    console.error('Saved data could not be read. Kept a copy at ' + kept);
    S = seed();
  }
}
if (!S.customers) S.customers = {};
if (!S.inventory) S.inventory = [];
if (S.settings.ownerPhone === undefined) S.settings.ownerPhone = '';
let saveTimer = null, lastBackup = 0, lastSavedAt = 0;
try { lastSavedAt = fs.statSync(DATA_FILE).mtimeMs; } catch {}
function writeNow() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(S));
  fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
  lastSavedAt = Date.now();
}
// Render restarts or redeploys send SIGTERM: write the latest changes before exiting
['SIGTERM', 'SIGINT'].forEach(sig => process.on(sig, () => {
  clearTimeout(saveTimer);
  try { writeNow(); console.log('Saved data before ' + sig); } catch (e) { console.error('save on exit failed', e.message); }
  process.exit(0);
}));
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      // keep one backup copy of the previous data, refreshed at most once an hour
      if (Date.now() - lastBackup > 3600000 && fs.existsSync(DATA_FILE)) {
        try { fs.copyFileSync(DATA_FILE, DATA_FILE + '.bak'); lastBackup = Date.now(); } catch {}
      }
      writeNow();
    } catch (e) { console.error('save failed', e.message); }
  }, 150);
}

// ---------- views ----------
// ---------- stamp card (one stamp per paid bill; 7 stamps = one free item up to Rs 200) ----------
const GOAL = 7, REWARD_MAX = 200, REWARD_DAYS = 60;
const custKey = p => String(p || '').replace(/\D/g, '').slice(-10);
function addStamp(cust) {
  const k = custKey(cust.phone);
  if (k.length !== 10) return;
  const c = S.customers[k] || (S.customers[k] = { phone: k, name: '', stamps: 0, rewards: [] });
  c.name = cust.name || c.name;
  c.lastVisit = Date.now();
  c.stamps += 1;
  if (c.stamps >= GOAL) {
    c.stamps -= GOAL;
    c.rewards.push({ id: uid(), earnedAt: Date.now(), expiresAt: Date.now() + REWARD_DAYS * 864e5, status: 'available', usedAt: null });
  }
}
function stampInfo(phone) {
  const c = S.customers[custKey(phone)];
  const now = Date.now();
  const avail = c ? c.rewards.filter(r => r.status === 'available' && r.expiresAt > now).length : 0;
  return { stamps: c ? c.stamps : 0, goal: GOAL, available: avail };
}
function viewFor(staff, table, phone) {
  const st = S.settings;
  if (staff) return { role: 'staff', ...S, savedAt: lastSavedAt };
  const pub = { name: st.name, wifiName: st.wifiName, wifiPass: st.wifiPass, googleUrl: st.googleUrl, tables: st.tables, upi: st.upi, upiName: st.upiName, qrImage: st.qrImage };
  return {
    role: 'guest', menu: S.menu, settings: pub,
    orders: S.orders.filter(o => o.table === table && (table !== 0 || custKey(o.customer && o.customer.phone) === custKey(phone))).map(({ customer, ...rest }) => rest),
    calls: S.calls.filter(c => c.table === table),
    pays: S.pays.filter(p => p.table === table && (table !== 0 || custKey(p.customer && p.customer.phone) === custKey(phone))).map(({ customer, orderIds, ...rest }) => rest),
    stamps: stampInfo(phone),
    reviews: [],
  };
}

// ---------- actions ----------
// table 0 is takeaway: every takeaway order is its own bill, paid when collected
const clampTable = t => { t = parseInt(t, 10); if (t === 0) return 0; return t >= 1 && t <= S.settings.tables ? t : null; };
const str = (v, n) => String(v == null ? '' : v).slice(0, n);
const r3 = n => Math.round(n * 1000) / 1000;
const billFor = t => {
  const sub = S.orders.filter(o => o.table === t && !o.paid && o.status !== 'cancelled').reduce((a, o) => a + o.items.reduce((x, i) => x + i.qty * i.price, 0), 0);
  return sub + Math.round(sub * TAX);
};
const GUEST = new Set(['place', 'call', 'pay', 'review']);

function act(b, staff) {
  // (stamp and reward actions are handled in the switch below)
  const type = b.type;
  if (!staff && !GUEST.has(type)) throw [401, 'Staff PIN required'];
  switch (type) {
    case 'place': {
      const table = clampTable(b.table); if (table === null) throw [400, 'Bad table'];
      if (!Array.isArray(b.items)) throw [400, 'No items'];
      const items = [];
      for (const it of b.items.slice(0, 40)) {
        const m = S.menu.find(x => x.id === it.id);
        const qty = Math.min(20, parseInt(it.qty, 10) || 0);
        if (m && m.on && qty > 0) items.push({ id: m.id, name: m.name, price: m.price, qty });
      }
      if (!items.length) throw [400, 'Nothing available to order'];
      const c = b.customer || {};
      const cname = str(c.name, 60).trim(), cphone = str(c.phone, 20).trim(), cdob = str(c.dob, 10).trim();
      if (cname.length < 2) throw [400, 'Please enter your name'];
      if (!/^\d{10,13}$/.test(cphone.replace(/[\s()+-]/g, ''))) throw [400, 'Please enter a valid mobile number'];
      if (cdob && !/^\d{4}-\d{2}-\d{2}$/.test(cdob)) throw [400, 'Date of birth must be a date'];
      // check stock for every line first, so an order is never half taken
      for (const it of items) {
        const m = S.menu.find(x => x.id === it.id);
        if (m.stock != null && it.qty > m.stock) throw [409, m.stock > 0 ? `Only ${m.stock} ${m.name} left` : `${m.name} is sold out`];
      }
      for (const it of items) {
        const m = S.menu.find(x => x.id === it.id);
        if (m.stock != null) m.stock -= it.qty;
      }
      const orderId = S.nextOrder++;
      S.orders.push({ id: orderId, table, items, status: 'new', t: Date.now(), paid: false, paidAt: null, payMethod: null, customer: { name: cname, phone: cphone, dob: cdob } });
      if (table === 0) {
        // takeaway: this order is its own bill, paid when the customer collects it
        const sub = items.reduce((a, i) => a + i.qty * i.price, 0);
        S.pays.push({ id: uid(), table: 0, method: 'counter', amount: sub + Math.round(sub * TAX), status: 'pending', t: Date.now(), orderIds: [orderId], customer: { name: cname, phone: cphone } });
      }
      break;
    }
    case 'call': {
      const table = clampTable(b.table); if (table === null) throw [400, 'Bad table'];
      if (!S.calls.some(c => c.table === table && !c.done)) S.calls.push({ id: uid(), table, type: 'waiter', t: Date.now(), done: false });
      break;
    }
    case 'pay': {
      const table = clampTable(b.table); if (table === null) throw [400, 'Bad table'];
      if (table === 0) {
        // takeaway: the customer's own unpaid takeaway orders become one bill, paid at pickup
        const k = custKey(b.phone);
        const ords = S.orders.filter(o => o.table === 0 && !o.paid && o.status !== 'cancelled' && k && custKey(o.customer && o.customer.phone) === k);
        if (!ords.length) throw [400, 'Nothing to pay'];
        const method = ['upi', 'online', 'cash', 'counter'].includes(b.method) ? b.method : 'counter';
        const sub = ords.reduce((a, o) => a + o.items.reduce((x, i) => x + i.qty * i.price, 0), 0);
        const amount = sub + Math.round(sub * TAX);
        const cu = { name: ords[0].customer.name, phone: ords[0].customer.phone };
        const mine = S.pays.filter(p => p.table === 0 && p.status === 'pending' && custKey(p.customer && p.customer.phone) === k);
        if (mine.length) {
          Object.assign(mine[0], { method, amount, orderIds: ords.map(o => o.id), customer: cu });
          S.pays = S.pays.filter(p => p === mine[0] || !mine.includes(p));
        } else {
          S.pays.push({ id: uid(), table: 0, method, amount, status: 'pending', t: Date.now(), orderIds: ords.map(o => o.id), customer: cu });
        }
        break;
      }
      const amount = billFor(table); if (!amount) throw [400, 'Nothing to pay'];
      const method = ['upi', 'online', 'cash', 'counter'].includes(b.method) ? b.method : 'counter';
      if (!S.pays.some(p => p.table === table && p.status === 'pending')) S.pays.push({ id: uid(), table, method, amount, status: 'pending', t: Date.now() });
      break;
    }
    case 'review': {
      const table = clampTable(b.table); const stars = parseInt(b.stars, 10);
      if (!table || !(stars >= 1 && stars <= 5)) throw [400, 'Bad review'];
      S.reviews.push({ id: uid(), table, stars, tags: (Array.isArray(b.tags) ? b.tags : []).slice(0, 4).map(t => str(t, 30)), text: str(b.text, 400), t: Date.now() });
      break;
    }
    case 'advance': { const o = S.orders.find(o => o.id == b.id); if (o) o.status = { new: 'cooking', cooking: 'ready', ready: 'served' }[o.status] || o.status; break; }
    case 'callDone': { const c = S.calls.find(c => c.id === b.id); if (c) c.done = true; S.calls = S.calls.filter(c => !c.done || Date.now() - c.t < 3600e3); break; }
    case 'toggle': { const i = S.menu.find(i => i.id === b.id); if (i) i.on = !i.on; break; }
    case 'del': S.menu = S.menu.filter(i => i.id !== b.id); break;
    case 'setEmoji': { const m = S.menu.find(i => i.id === b.id); if (m) m.emoji = str(b.emoji, 8).trim() || '🍽️'; break; }
    case 'addItem': {
      const name = str(b.name, 60).trim(), price = Number(b.price);
      if (!name || !(price >= 0)) throw [400, 'Name and price needed'];
      S.menu.push({ id: uid(), name, desc: str(b.desc, 80), price, cat: str(b.cat, 30) || 'Mains', emoji: str(b.emoji, 8).trim() || '🍽️', on: true, stock: null });
      break;
    }
    case 'staff': S.settings.staff = Math.max(0, S.settings.staff + (parseInt(b.delta, 10) || 0)); break;
    case 'markpaid': {
      const p = S.pays.find(p => p.id === b.id);
      if (p) {
        p.status = 'paid';
        p.paidAt = Date.now();
        const open = S.orders.filter(o => (p.table === 0 ? (p.orderIds || []).includes(o.id) : o.table === p.table) && !o.paid && o.status !== 'cancelled');
        const who = open.find(o => o.customer && o.customer.phone);
        p.orderIds = open.map(o => o.id);
        p.customer = who ? { name: who.customer.name, phone: who.customer.phone } : null;
        S.orders.forEach(o => { if (open.includes(o)) { o.paid = true; o.paidAt = p.paidAt; o.payMethod = p.method; } });
        if (who && !p.stamped) { p.stamped = true; addStamp(who.customer); }
      }
      break;
    }
    case 'setting': {
      const k = b.key, st = S.settings;
      if (k === 'tables') st.tables = Math.max(1, Math.min(60, parseInt(b.value, 10) || 1));
      else if (k === 'upi') st[k] = str(b.value, 200).replace(/\s+/g, '');
      else if (['name', 'wifiName', 'wifiPass', 'googleUrl', 'upiName'].includes(k)) st[k] = str(b.value, 200);
      else if (k === 'ownerPhone') st.ownerPhone = str(b.value, 20);
      break;
    }
    case 'cancel': {
      // orders are never deleted; a cancelled order stays in the record and its stock goes back
      const o = S.orders.find(o => o.id == b.id);
      if (o && !o.paid && o.status !== 'cancelled' && o.status !== 'served') {
        o.status = 'cancelled';
        o.items.forEach(i => { const m = S.menu.find(x => x.id === i.id); if (m && m.stock != null) m.stock += i.qty; });
      }
      break;
    }
    case 'setStock': {
      const m = S.menu.find(i => i.id === b.id); if (!m) break;
      if (b.stock === null || b.stock === '') m.stock = null;
      else {
        const n = parseInt(b.stock, 10);
        if (!(n >= 0)) throw [400, 'Stock must be 0 or more'];
        m.stock = Math.min(9999, n);
      }
      break;
    }
    case 'restock': {
      const m = S.menu.find(i => i.id === b.id); if (!m) break;
      m.stock = Math.max(0, (m.stock == null ? 0 : m.stock) + (parseInt(b.delta, 10) || 0));
      break;
    }
    case 'redeem': {
      const k = custKey(b.phone), c = S.customers[k];
      const r = c && c.rewards.find(r => r.id === b.rewardId && r.status === 'available');
      if (!r) throw [404, 'Reward not found'];
      if (r.expiresAt < Date.now()) throw [400, 'This free item has expired'];
      const m = S.menu.find(i => i.id === b.itemId);
      if (!m) throw [400, 'Choose a menu item'];
      if (m.price > REWARD_MAX) throw [400, `Choose an item of Rs ${REWARD_MAX} or less`];
      const o = S.orders.filter(o => !o.paid && o.status !== 'cancelled' && o.customer && custKey(o.customer.phone) === k).pop();
      if (!o) throw [400, 'No open bill for this customer. Ask them to order first.'];
      if (m.stock != null) {
        if (m.stock < 1) throw [409, `${m.name} is sold out`];
        m.stock -= 1;
      }
      o.items.push({ id: m.id, name: 'FREE: ' + m.name, price: 0, qty: 1 });
      r.status = 'used'; r.usedAt = Date.now(); r.usedOn = o.id;
      break;
    }
    case 'invAdd': {
      const name = str(b.name, 40).trim(), qty = Number(b.qty), low = Number(b.low || 0);
      if (name.length < 2) throw [400, 'Enter the item name'];
      if (b.qty === '' || !(qty >= 0) || qty > 999999 || !(low >= 0) || low > 999999) throw [400, 'Quantity and alert level must be 0 or more'];
      S.inventory.push({ id: uid(), name, unit: str(b.unit, 12).trim() || 'pcs', qty: r3(qty), low: r3(low), t: Date.now() });
      break;
    }
    case 'invSet': {
      const i = S.inventory.find(i => i.id === b.id); if (!i) break;
      const n = Number(b.qty);
      if (b.qty === '' || !(n >= 0) || n > 999999) throw [400, 'Quantity must be 0 or more'];
      i.qty = r3(n);
      break;
    }
    case 'invAdjust': { const i = S.inventory.find(i => i.id === b.id); if (i) i.qty = r3(Math.max(0, i.qty + (Number(b.delta) || 0))); break; }
    case 'invLow': {
      const i = S.inventory.find(i => i.id === b.id); const n = Number(b.low);
      if (i && b.low !== '' && n >= 0 && n <= 999999) i.low = r3(n);
      break;
    }
    case 'invDel': S.inventory = S.inventory.filter(i => i.id !== b.id); break;
    case 'billSent': { const p = S.pays.find(p => p.id === b.id); if (p) p.billSent = true; break; }
    case 'setQR': {
      const img = String(b.image || '');
      if (!/^data:image\/(png|jpeg|gif|webp);base64,/.test(img) || img.length > 700000) throw [400, 'Please use a PNG or JPEG image under 400 KB'];
      S.settings.qrImage = img;
      break;
    }
    case 'qrRemove': S.settings.qrImage = ''; break;
    case 'reset': S = seed(); break;
    default: throw [400, 'Unknown action'];
  }
  save();
  broadcast();
}

// ---------- live updates (server-sent events) ----------
const clients = new Set();
function send(c) { c.res.write('data: ' + JSON.stringify(viewFor(c.staff, c.table, c.phone)) + '\n\n'); }
function broadcast() { clients.forEach(send); }
setInterval(() => clients.forEach(c => c.res.write(': ping\n\n')), 25000);

// ---------- http ----------
const hits = new Map();
setInterval(() => hits.clear(), 60000);
const limited = ip => { const n = (hits.get(ip) || 0) + 1; hits.set(ip, n); return n > 60; };
const isStaff = pin => typeof pin === 'string' && pin.length === PIN.length && pin === PIN;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

  if (url.pathname === '/api/state' && req.method === 'GET') {
    const staff = isStaff(url.searchParams.get('pin'));
    if (url.searchParams.get('pin') && !staff) return json(401, { error: 'Wrong PIN' });
    return json(200, viewFor(staff, clampTable(url.searchParams.get('table')), url.searchParams.get('phone') || ''));
  }
  if (url.pathname === '/api/events' && req.method === 'GET') {
    const pin = url.searchParams.get('pin');
    const c = { res, staff: isStaff(pin), table: clampTable(url.searchParams.get('table')), phone: url.searchParams.get('phone') || '' };
    if (pin && !c.staff) { res.writeHead(401); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    clients.add(c); send(c);
    req.on('close', () => clients.delete(c));
    return;
  }
  if (url.pathname === '/api/act' && req.method === 'POST') {
    if (limited(ip)) return json(429, { error: 'Too many requests, slow down' });
    let body = '';
    req.on('data', d => { body += d; if (body.length > 900000) req.destroy(); });
    req.on('end', () => {
      try {
        const b = JSON.parse(body || '{}');
        act(b, isStaff(b.pin));
        json(200, viewFor(isStaff(b.pin), clampTable(b.table), b.phone || ''));
      } catch (e) {
        if (Array.isArray(e)) json(e[0], { error: e[1] });
        else { console.error(e); json(400, { error: 'Bad request' }); }
      }
    });
    return;
  }
  // restore: replaces all data with a backup file (staff only; file must look like a TableTap backup)
  if (url.pathname === '/api/restore' && req.method === 'POST') {
    if (!isStaff(req.headers['x-staff-pin'])) return json(401, { error: 'Staff PIN required' });
    let body = '';
    req.on('data', d => { body += d; if (body.length > 30000000) req.destroy(); });
    req.on('end', () => {
      let d;
      try { d = JSON.parse(body); } catch { return json(400, { error: 'This file is not a TableTap backup' }); }
      const valid = d && typeof d === 'object' && Array.isArray(d.menu) && d.settings && typeof d.settings === 'object'
        && Array.isArray(d.orders) && Array.isArray(d.pays) && Array.isArray(d.calls) && Array.isArray(d.reviews) && typeof d.nextOrder === 'number';
      if (!valid) return json(400, { error: 'This file is not a TableTap backup' });
      S = d;
      if (!S.customers) S.customers = {};
      if (!S.inventory) S.inventory = [];
      if (S.settings.ownerPhone === undefined) S.settings.ownerPhone = '';
      save();
      broadcast();
      json(200, { ok: true, orders: S.orders.length });
    });
    return;
  }
  // full backup of all data as a file (staff only)
  if (url.pathname === '/api/backup.json' && req.method === 'GET') {
    if (!isStaff(url.searchParams.get('pin'))) return json(401, { error: 'Staff PIN required' });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="tabletap-backup-' + new Date().toISOString().slice(0, 10) + '.json"', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(S, null, 2));
  }
  if (url.pathname === '/api/orders.csv' && req.method === 'GET') {
    if (!isStaff(url.searchParams.get('pin'))) return json(401, { error: 'Staff PIN required' });
    const esc = v => { const s = String(v == null ? '' : v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const when = t => t ? new Date(t).toLocaleString('en-IN', { timeZone: TIMEZONE }) : '';
    const rows = [['Order', 'Placed', 'Table', 'Customer name', 'Mobile', 'Date of birth', 'Items', 'Subtotal', 'Tax', 'Total', 'Status', 'Paid', 'Paid at', 'Payment']];
    for (const o of S.orders) {
      const sub = o.items.reduce((a, i) => a + i.qty * i.price, 0);
      const tax = Math.round(sub * TAX);
      const cu = o.customer || {};
      rows.push([o.id, when(o.t), o.table, cu.name || '', cu.phone || '', cu.dob || '', o.items.map(i => i.qty + 'x ' + i.name).join('; '), sub, tax, sub + tax, o.status, o.paid ? 'Yes' : 'No', when(o.paidAt), o.payMethod || '']);
    }
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="orders.csv"', 'Cache-Control': 'no-store' });
    return res.end('﻿' + rows.map(r => r.map(esc).join(',')).join('\r\n'));
  }
  // static
  let p =url.pathname === '/' || !path.extname(url.pathname) ? '/index.html' : url.pathname;
  const file = path.join(__dirname, 'public', path.normalize(p).replace(/^(\.\.[\/\\])+/, ''));
  if (!file.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(PORT, () => {
  console.log('TableTap running on port ' + PORT);
  if (PIN === '1234') console.log('WARNING: using the default staff PIN 1234. Set STAFF_PIN before going live.');
});

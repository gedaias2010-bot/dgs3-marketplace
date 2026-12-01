'use strict';

/*
 * Opção B - Netlify Functions COMPLETO (best-effort, NÃO testado na sua conta Netlify).
 *
 * - Reimplementa a API REST do server.js como função serverless classic `exports.handler`.
 * - Persistência: Netlify Blobs (@netlify/blobs) com store único `db`; FALLBACK in-memory local.
 * - Seed recria demo se vazio. Pagamento SIMULADO. Sem fs persistente.
 *
 * Requer `npm install` (instala @netlify/blobs opcional) na Netlify.
 * Não conseguimos confirmar a API exata da versão de @netlify/blobs; usa try/catch + fallbacks.
 * Recomendação honesta: Opção A (host Node `node server.js`, testada) é mais simples.
 */

const crypto = require('crypto');

let getStoreFn = null;
try { ({ getStore: getStoreFn } = require('@netlify/blobs')); } catch { /* não instalado: fallback in-memory */ }

const BRAND = 'Dgs3';
const CATEGORIES = [
  { id: 'mulher', name: 'Mulher' },
  { id: 'homem', name: 'Homem' },
  { id: 'infantil', name: 'Infantil' },
  { id: 'calcados', name: 'Calçados' },
  { id: 'acessorios', name: 'Acessórios' },
  { id: 'outros', name: 'Outros' },
];
const CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id));
const CONDITIONS = ['novo', 'usado'];
const PAYMENT_METHODS = ['pix_simulado', 'cartao_simulado', 'boleto_simulado'];
const SHIPPING_METHODS = ['retirada', 'envio_padrao'];
const ORDER_STATUSES = ['confirmado', 'em_preparacao', 'enviado', 'entregue', 'cancelado'];
const ORDER_STATUS_LABELS = {
  confirmado: 'Confirmado (pagamento simulado)',
  em_preparacao: 'Em preparação',
  enviado: 'Enviado',
  entregue: 'Entregue',
  cancelado: 'Cancelado',
};

let memDb = null; // fallback quando Blobs indisponível (ex.: teste local)

// ---------------- persistência ----------------
function emptyDb() { return { users: [], products: [], orders: [], sessions: [] }; }

function resolveStore(context) {
  if (!getStoreFn) return null;
  try { return getStoreFn('dgs3'); } catch { /* try context */ }
  try { return getStoreFn({ name: 'dgs3', ...(context || {}) }); } catch { return null; }
}

async function loadDb(store) {
  if (store) {
    try { const raw = await store.get('db', { type: 'json' }); if (raw) return normalizeDb(raw); } catch { /* ignore */ }
  }
  if (memDb) return memDb;
  return emptyDb();
}

async function saveDb(store, db) {
  if (store) { try { await store.setJSON('db', db); return; } catch { /* fallthrough */ } }
  memDb = db;
}

function normalizeDb(p) {
  return {
    users: Array.isArray(p.users) ? p.users : [],
    products: Array.isArray(p.products) ? p.products : [],
    orders: Array.isArray(p.orders) ? p.orders : [],
    sessions: Array.isArray(p.sessions) ? p.sessions : [],
  };
}

// ---------------- helpers ----------------
function formatBRL(cents) { return ((Number(cents) || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }); }
function isEmail(v) { return typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()); }
function cleanString(v, max) { if (typeof v !== 'string') return ''; return v.trim().slice(0, max); }

function parsePriceCents(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value === 'string') {
    let s = value.trim().replace(/\s/g, '').replace(/^R\$/i, '');
    if (s === '') return null;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    return Math.round(n * 100);
  }
  return null;
}
function parseIntNonNegative(v) { const n = typeof v === 'number' ? v : Number(String(v).trim()); if (!Number.isFinite(n) || n < 0) return null; return Math.floor(n); }

function hashPassword(password, salt) { return crypto.scryptSync(password, salt, 64).toString('hex'); }
function verifyPassword(password, user) {
  const a = Buffer.from(hashPassword(password, user.salt), 'hex');
  const b = Buffer.from(user.passwordHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sellerName(db, sellerId) { const u = db.users.find((x) => x.id === sellerId); if (!u) return 'Vendedor'; return (u.seller && u.seller.storeName) || u.name; }
function sellerContact(db, sellerId) { const u = db.users.find((x) => x.id === sellerId); return (u && u.seller && u.seller.contact) || ''; }

function publicUser(u) {
  if (!u) return null;
  return { id: u.id, name: u.name, email: u.email, createdAt: u.createdAt, isAdmin: !!u.isAdmin, seller: u.seller ? { storeName: u.seller.storeName, description: u.seller.description, since: u.seller.since, contact: u.seller.contact || '' } : null };
}
function publicProduct(db, p) {
  return {
    id: p.id, sellerId: p.sellerId, sellerName: sellerName(db, p.sellerId), sellerContact: sellerContact(db, p.sellerId),
    title: p.title, description: p.description, price: p.price, priceFormatted: formatBRL(p.price),
    category: p.category, stock: p.stock, imageUrl: p.imageUrl || '', condition: p.condition,
    colors: Array.isArray(p.colors) ? p.colors : [],
    colorImages: p.colorImages && typeof p.colorImages === 'object' && !Array.isArray(p.colorImages) ? p.colorImages : {},
    createdAt: p.createdAt, updatedAt: p.updatedAt,
  };
}

function normalizeColors(value) {
  let arr = [];
  if (Array.isArray(value)) arr = value; else if (typeof value === 'string') arr = value.split(',');
  const seen = new Set(); const out = [];
  for (const item of arr) { const c = cleanString(item, 60); if (!c) continue; const k = c.toLowerCase(); if (seen.has(k)) continue; seen.add(k); out.push(c); if (out.length >= 20) break; }
  return out;
}
function normalizeColorImages(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, val] of Object.entries(value)) { const color = cleanString(key, 60); const url = cleanString(val, 1000); if (!color || !url) continue; if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) continue; out[color] = url; }
  return out;
}

// ---------------- seed ----------------
function seedIfEmpty(db) {
  db._seeded = false;
  if (db.users.length === 0 && db.products.length === 0) {
    db._seeded = true;
    const salt = crypto.randomBytes(16).toString('hex');
    const sellerId = 'seller-demo-dgs3';
    db.users.push({ id: sellerId, name: 'Loja Demo', email: 'vendedor@dgs3.local', salt, passwordHash: hashPassword('demo1234', salt), createdAt: new Date().toISOString(), seller: { storeName: 'Loja Demo Dgs3', description: 'Conta de exemplo.', since: new Date().toISOString(), contact: '(11) 92563-3854' } });
    const adminSalt = crypto.randomBytes(16).toString('hex');
    db.users.push({ id: 'admin-dgs3', name: 'Admin', email: 'admin@dgs3.local', salt: adminSalt, passwordHash: hashPassword('demo1234', adminSalt), createdAt: new Date().toISOString(), seller: null, isAdmin: true });
    const now = new Date().toISOString();
    const samples = [
      { title: 'Moletom com capuz', description: 'Moletom felpado com capuz e bolso canguru.', price: 19999, category: 'infantil', stock: 20, imageUrl: '/img/moletom-capuz.jpeg' },
      { title: 'Moletom sem capuz', description: 'Moletom felpado sem capuz.', price: 17999, category: 'outros', stock: 10, imageUrl: '/img/moletom-sem-capuz.jpg' },
      { title: 'Camisetas com várias cores', description: 'Camiseta com várias cores.', price: 4990, category: 'outros', stock: 10, imageUrl: '/img/camiseta-varias-cores.jpeg' },
      { title: 'Camisetas Lacoste', description: 'Camiseta Lacoste.', price: 4990, category: 'outros', stock: 10, imageUrl: '/img/camiseta-lacoste-preta.png', colors: ['Preta', 'Branca'] },
      { title: 'Camisetas DGS3', description: 'Camiseta Dgs3.', price: 14999, category: 'outros', stock: 10, imageUrl: '/img/camiseta-dgs3-preta.jpg', colors: ['Preta', 'Azul', 'Cinza'], colorImages: { Preta: '/img/camiseta-dgs3-preta.jpg', Azul: '/img/camiseta-dgs3-azul.jpg', Cinza: '/img/camiseta-dgs3-cinza.jpg' } },
    ];
    samples.forEach((s, i) => db.products.push({ id: 'prod-demo-' + (i + 1), sellerId, title: s.title, description: s.description || '', price: s.price, category: s.category, stock: s.stock, imageUrl: s.imageUrl || '', condition: 'novo', colors: s.colors || [], colorImages: s.colorImages || {}, createdAt: now, updatedAt: now }));
  }
  return db;
}

// ---------------- auth ----------------
function getAuthToken(headers) {
  headers = headers || {};
  const h = headers.authorization || headers.Authorization || '';
  if (String(h).toLowerCase().startsWith('bearer ')) return String(h).slice(7).trim();
  const alt = headers['x-auth-token'] || headers['X-Auth-Token'];
  return alt ? String(alt).trim() : null;
}
function getAuthUser(db, token) { if (!token) return null; const s = db.sessions.find((x) => x.token === token); if (!s) return null; return db.users.find((u) => u.id === s.userId) || null; }

function isAdmin(u) { if (!u) return false; if (u.isAdmin) return true; const e = (process.env.DGS3_ADMIN_EMAIL || '').trim().toLowerCase(); return !!e && u.email === e; }

// ---------------- validação ----------------
function validateProductInput(body, { partial = false } = {}) {
  const errors = []; const out = {};
  if (!partial || body.title !== undefined) { const t = cleanString(body.title, 120); if (t.length < 3) errors.push('title: informe um título com pelo menos 3 caracteres.'); out.title = t; }
  if (!partial || body.description !== undefined) out.description = cleanString(body.description, 4000);
  if (!partial || body.price !== undefined || body.priceCents !== undefined) { const price = body.priceCents !== undefined ? parseIntNonNegative(body.priceCents) : parsePriceCents(body.price); if (price === null || price < 0) errors.push('price: informe um preço válido.'); out.price = price; }
  if (!partial || body.category !== undefined) { const c = cleanString(body.category, 40); if (!CATEGORY_IDS.has(c)) errors.push('category: categoria inválida.'); out.category = c; }
  if (!partial || body.stock !== undefined) { const stock = parseIntNonNegative(body.stock); if (stock === null) errors.push('stock: informe inteiro >= 0.'); out.stock = stock; }
  if (!partial || body.imageUrl !== undefined) { const u = cleanString(body.imageUrl, 1000); if (u && !/^https?:\/\//i.test(u) && !u.startsWith('/')) errors.push('imageUrl inválida.'); out.imageUrl = u; }
  if (!partial || body.condition !== undefined) { const c = cleanString(body.condition, 20) || 'novo'; if (!CONDITIONS.includes(c)) errors.push('condition inválida.'); out.condition = c; }
  if (!partial || body.colors !== undefined) out.colors = normalizeColors(body.colors);
  if (!partial || body.colorImages !== undefined) out.colorImages = normalizeColorImages(body.colorImages);
  return { errors, out };
}

// ---------------- resposta ----------------
function json(statusCode, body) { return { statusCode, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) }; }
function err(status, message, extra) { return json(status, { error: message, ...(extra || {}) }); }

// ---------------- handler ----------------
exports.handler = async (event, context) => {
  try {
    const method = event.httpMethod;
    const rawPath = event.path || '';
    const path = rawPath.replace(/^\/api/, '').replace(/^\/.netlify\/functions\/api/, '') || '/';
    const qs = event.queryStringParameters || {};

    let body = {};
    if (event.body) { try { const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body; body = JSON.parse(raw); if (!body || typeof body !== 'object') body = {}; } catch { return err(400, 'JSON inválido no corpo da requisição.'); } }

    // meta
    if (method === 'GET' && (path === '/health' || path === '/')) return json(200, { ok: true, brand: BRAND, runtime: 'netlify-functions' });
    if (method === 'GET' && path === '/config') return json(200, { brand: BRAND, categories: CATEGORIES, conditions: CONDITIONS, paymentMethods: PAYMENT_METHODS, shippingMethods: SHIPPING_METHODS, orderStatuses: ORDER_STATUSES, orderStatusLabels: ORDER_STATUS_LABELS, note: 'Pagamento simulado.' });

    const store = resolveStore(context);
    let db = seedIfEmpty(await loadDb(store));
    const user = getAuthUser(db, getAuthToken(event.headers));
    let dirty = db._seeded === true;
    if (dirty) delete db._seeded;
    const persist = async () => { if (dirty) await saveDb(store, db); };

    // ---- auth
    if (method === 'POST' && path === '/register') {
      const name = cleanString(body.name, 120); const email = cleanString(body.email, 200).toLowerCase(); const password = typeof body.password === 'string' ? body.password : '';
      if (name.length < 2) return err(400, 'Informe seu nome (mínimo 2 caracteres).');
      if (!isEmail(email)) return err(400, 'Informe um e-mail válido.');
      if (password.length < 6) return err(400, 'A senha precisa ter pelo menos 6 caracteres.');
      if (db.users.some((u) => u.email === email)) return err(409, 'Já existe uma conta com esse e-mail.');
      const salt = crypto.randomBytes(16).toString('hex');
      const u = { id: crypto.randomUUID(), name, email, salt, passwordHash: hashPassword(password, salt), createdAt: new Date().toISOString(), seller: null };
      db.users.push(u); const token = crypto.randomBytes(32).toString('hex'); db.sessions.push({ token, userId: u.id, createdAt: new Date().toISOString() }); dirty = true; await persist();
      return json(201, { token, user: publicUser(u) });
    }
    if (method === 'POST' && path === '/login') {
      const email = cleanString(body.email, 200).toLowerCase(); const password = typeof body.password === 'string' ? body.password : '';
      const u = db.users.find((x) => x.email === email);
      if (!u || !verifyPassword(password, u)) return err(401, 'E-mail ou senha incorretos.');
      const token = crypto.randomBytes(32).toString('hex'); db.sessions.push({ token, userId: u.id, createdAt: new Date().toISOString() }); dirty = true; await persist();
      return json(200, { token, user: publicUser(u) });
    }
    if (method === 'POST' && path === '/logout') { const t = getAuthToken(event.headers); const n = db.sessions.length; db.sessions = db.sessions.filter((s) => s.token !== t); if (db.sessions.length !== n) { dirty = true; await persist(); } return json(200, { ok: true }); }
    if (method === 'GET' && path === '/me') { if (!user) return err(401, 'Não autenticado.'); return json(200, { user: publicUser(user) }); }
    if (method === 'POST' && path === '/me/seller') {
      if (!user) return err(401, 'Faça login para vender.');
      const storeName = cleanString(body.storeName, 120); const description = cleanString(body.description, 2000); const contact = cleanString(body.contact, 200);
      if (storeName.length < 2) return err(400, 'Informe o nome da sua loja.');
      user.seller = { storeName, description, since: new Date().toISOString(), contact }; dirty = true; await persist(); return json(200, { user: publicUser(user) });
    }

    // ---- produtos
    if (method === 'GET' && path === '/products') {
      const q = (qs.q || '').trim().toLowerCase(); const category = (qs.category || '').trim(); const seller = (qs.seller || '').trim(); const sort = (qs.sort || 'recentes').trim();
      let list = db.products.slice();
      if (q) list = list.filter((p) => p.title.toLowerCase().includes(q) || (p.description || '').toLowerCase().includes(q) || sellerName(db, p.sellerId).toLowerCase().includes(q));
      if (category && CATEGORY_IDS.has(category)) list = list.filter((p) => p.category === category);
      if (seller) list = list.filter((p) => p.sellerId === seller);
      if (sort === 'preco_asc') list.sort((a, b) => a.price - b.price);
      else if (sort === 'preco_desc') list.sort((a, b) => b.price - a.price);
      else if (sort === 'titulo') list.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
      else list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      // persiste seed se criado
      await persist(); // dirty pode estar true por seedIfEmpty... (seed não marca dirty; marcamos abaixo)
      return json(200, { products: list.map((p) => publicProduct(db, p)), total: list.length });
    }

    const pm = path.match(/^\/products\/([^/]+)$/);
    if (pm) {
      const id = decodeURIComponent(pm[1]); const product = db.products.find((p) => p.id === id);
      if (method === 'GET') { if (!product) return err(404, 'Produto não encontrado.'); return json(200, { product: publicProduct(db, product) }); }
      if (method === 'PUT') {
        if (!user || !user.seller) return err(403, 'Apenas vendedores podem editar anúncios.');
        if (!product) return err(404, 'Produto não encontrado.');
        if (product.sellerId !== user.id) return err(403, 'Você só pode editar seus próprios anúncios.');
        const { errors, out } = validateProductInput(body, { partial: true }); if (errors.length) return err(400, 'Dados inválidos.', { details: errors });
        Object.assign(product, out, { updatedAt: new Date().toISOString() }); dirty = true; await persist(); return json(200, { product: publicProduct(db, product) });
      }
      if (method === 'DELETE') {
        if (!user || !user.seller) return err(403, 'Apenas vendedores podem remover anúncios.');
        if (!product) return err(404, 'Produto não encontrado.');
        if (product.sellerId !== user.id) return err(403, 'Você só pode remover seus próprios anúncios.');
        db.products = db.products.filter((p) => p.id !== product.id); dirty = true; await persist(); return json(200, { ok: true });
      }
    }
    if (method === 'POST' && path === '/products') {
      if (!user) return err(401, 'Faça login para anunciar.'); if (!user.seller) return err(403, 'Crie sua loja de vendedor primeiro.');
      const { errors, out } = validateProductInput(body, { partial: false }); if (errors.length) return err(400, 'Dados inválidos.', { details: errors });
      const now = new Date().toISOString(); const product = { id: crypto.randomUUID(), sellerId: user.id, createdAt: now, updatedAt: now, colors: [], colorImages: {}, ...out };
      db.products.push(product); dirty = true; await persist(); return json(201, { product: publicProduct(db, product) });
    }
    if (method === 'GET' && path === '/my/products') { if (!user || !user.seller) return err(403, 'Apenas vendedores.'); return json(200, { products: db.products.filter((p) => p.sellerId === user.id).map((p) => publicProduct(db, p)) }); }

    const sm = path.match(/^\/sellers\/([^/]+)$/);
    if (method === 'GET' && sm) { const id = decodeURIComponent(sm[1]); const s = db.users.find((u) => u.id === id && u.seller); if (!s) return err(404, 'Vendedor não encontrado.'); return json(200, { seller: { id, name: s.name, ...publicUser(s).seller }, products: db.products.filter((p) => p.sellerId === id).map((p) => publicProduct(db, p)) }); }

    // ---- pedidos
    if (method === 'POST' && path === '/orders') {
      if (!user) return err(401, 'Faça login para finalizar o pedido.');
      const buyerName = cleanString(body.buyerName, 120) || user.name || '';
      const buyerEmail = cleanString(body.buyerEmail, 200).toLowerCase() || user.email || '';
      const buyerPhone = cleanString(body.buyerPhone, 40); const shippingAddress = cleanString(body.shippingAddress, 500); const note = cleanString(body.note, 500);
      const paymentMethod = cleanString(body.paymentMethod, 40); const shippingMethod = cleanString(body.shippingMethod, 40);
      if (buyerName.length < 2) return err(400, 'Informe o nome de quem está comprando.');
      if (!isEmail(buyerEmail)) return err(400, 'Informe um e-mail válido.');
      if (!PAYMENT_METHODS.includes(paymentMethod)) return err(400, 'Forma de pagamento inválida.');
      if (!SHIPPING_METHODS.includes(shippingMethod)) return err(400, 'Forma de entrega inválida.');
      if (shippingMethod === 'envio_padrao' && shippingAddress.length < 5) return err(400, 'Informe o endereço de entrega.');
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (rawItems.length === 0) return err(400, 'O pedido precisa ter pelo menos 1 item.');
      const items = []; const errors = []; const lines = []; const stockNeed = new Map();
      for (const raw of rawItems) { const pid = cleanString(raw && raw.productId, 100); const qty = parseIntNonNegative(raw && raw.qty); const color = cleanString(raw && raw.color, 60); if (!pid || qty === null || qty < 1) { errors.push('Item inválido.'); continue; } lines.push({ pid, qty, color }); stockNeed.set(pid, (stockNeed.get(pid) || 0) + qty); }
      const productById = new Map();
      for (const [pid, qty] of stockNeed.entries()) { const product = db.products.find((p) => p.id === pid); if (!product) { errors.push(`Produto ${pid} não encontrado.`); continue; } if (product.stock < qty) { errors.push(`Estoque insuficiente para "${product.title}".`); continue; } productById.set(pid, product); }
      for (const line of lines) { const product = productById.get(line.pid); if (!product) continue; const colors = Array.isArray(product.colors) ? product.colors : []; if (colors.length > 0) { if (!line.color) { errors.push(`Escolha uma cor para "${product.title}".`); continue; } if (!colors.includes(line.color)) { errors.push(`Cor "${line.color}" indisponível.`); continue; } } items.push({ productId: product.id, title: product.title, price: product.price, qty: line.qty, color: line.color || '', sellerId: product.sellerId, sellerName: sellerName(db, product.sellerId), category: product.category }); }
      if (errors.length) return err(400, 'Não foi possível criar o pedido.', { details: errors });
      if (items.length === 0) return err(400, 'Nenhum item válido.');
      for (const [pid, qty] of stockNeed.entries()) { const product = productById.get(pid); if (!product) continue; product.stock -= qty; product.updatedAt = new Date().toISOString(); }
      const total = items.reduce((s, i) => s + i.price * i.qty, 0);
      const order = { id: crypto.randomUUID(), orderNumber: 'DGS3-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(3).toString('hex').toUpperCase(), createdAt: new Date().toISOString(), buyerUserId: user.id, buyerName, buyerEmail, buyerPhone, shippingAddress: shippingMethod === 'envio_padrao' ? shippingAddress : '', shippingMethod, paymentMethod, paymentStatus: 'simulado', note, items, total, totalFormatted: formatBRL(total), status: 'confirmado' };
      db.orders.push(order); dirty = true; await persist(); return json(201, { order });
    }
    if (method === 'GET' && path === '/my/orders') { if (!user) return err(401, 'Não autenticado.'); return json(200, { orders: db.orders.filter((o) => o.buyerUserId === user.id || o.buyerEmail === user.email).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)) }); }
    if (method === 'GET' && path === '/my/sales') { if (!user || !user.seller) return err(403, 'Apenas vendedores.'); const list = db.orders.filter((o) => o.items.some((i) => i.sellerId === user.id)).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map((o) => ({ ...o, items: o.items.filter((i) => i.sellerId === user.id) })); return json(200, { orders: list, statusLabels: ORDER_STATUS_LABELS }); }

    const om = path.match(/^\/orders\/([^/]+)$/);
    if (om && method === 'GET') { const id = decodeURIComponent(om[1]); const order = db.orders.find((o) => o.id === id || o.orderNumber === id); if (!order) return err(404, 'Pedido não encontrado.'); const isBuyer = user && (order.buyerUserId === user.id || order.buyerEmail === user.email); const isSeller = user && order.items.some((i) => i.sellerId === user.id); if (!isBuyer && !isSeller) return err(403, 'Sem acesso.'); return json(200, { order }); }

    const osm = path.match(/^\/orders\/([^/]+)\/status$/);
    if (osm && method === 'PUT') { if (!user || (!user.seller && !isAdmin(user))) return err(403, 'Apenas vendedores ou admin.'); const id = decodeURIComponent(osm[1]); const order = db.orders.find((o) => o.id === id || o.orderNumber === id); if (!order) return err(404, 'Pedido não encontrado.'); if (!isAdmin(user) && !order.items.some((i) => i.sellerId === user.id)) return err(403, 'Você não vende itens neste pedido.'); const status = cleanString(body.status, 40); if (!ORDER_STATUSES.includes(status)) return err(400, 'Status inválido.'); order.status = status; order.updatedAt = new Date().toISOString(); dirty = true; await persist(); return json(200, { order }); }

    // garante seed persistida mesmo sem escrita explícita
    if (db.users.length && db.products.length) { /* noop */ }

    // ---- admin
    if (path.startsWith('/admin/')) {
      if (!isAdmin(user)) return err(403, 'Acesso de admin necessário.');
      if (method === 'GET' && path === '/admin/me') return json(200, { user: publicUser(user), isAdmin: true });
      if (method === 'GET' && path === '/admin/orders') return json(200, { orders: db.orders.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)), statusLabels: ORDER_STATUS_LABELS });
      if (method === 'GET' && path === '/admin/users') return json(200, { users: db.users.map(publicUser) });
      if (method === 'GET' && path === '/admin/sellers') return json(200, { sellers: db.users.filter((u) => u.seller).map(publicUser) });
      if (method === 'POST' && path === '/admin/promote') { const email = cleanString(body.email, 200).toLowerCase(); const target = db.users.find((u) => u.email === email); if (!target) return err(404, 'Usuário não encontrado.'); target.isAdmin = true; dirty = true; await persist(); return json(200, { user: publicUser(target) }); }
    }

    return err(404, 'Rota da API não encontrada.', { path });
  } catch (e) {
    return err(500, String((e && e.message) || e));
  }
};

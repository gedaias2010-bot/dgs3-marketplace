'use strict';

/*
 * Dgs3 - Marketplace de roupas (MVP)
 * Servidor HTTP puro em Node.js, sem dependências externas.
 * - Front-end estático em ./public
 * - API REST em /api/*
 * - Persistência simples em JSON em ./data/db.json
 * - Pagamento SIMULADO (nenhuma transação financeira real acontece).
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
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

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

// ---------------------------------------------------------------------------
// Banco de dados em JSON
// ---------------------------------------------------------------------------

let db = { users: [], products: [], orders: [], sessions: [] };

function loadDb() {
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    db = {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      products: Array.isArray(parsed.products) ? parsed.products : [],
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
    };
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Aviso: não foi possível ler db.json, começando vazio.', err.message);
    }
    db = { users: [], products: [], orders: [], sessions: [] };
  }
}

function saveDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

// ---------------------------------------------------------------------------
// Senhas (scrypt) e sessões
// ---------------------------------------------------------------------------

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password, user) {
  const candidate = Buffer.from(hashPassword(password, user.salt), 'hex');
  const stored = Buffer.from(user.passwordHash, 'hex');
  if (candidate.length !== stored.length) return false;
  return crypto.timingSafeEqual(candidate, stored);
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions.push({ token, userId, createdAt: new Date().toISOString() });
  saveDb();
  return token;
}

function destroySession(token) {
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((s) => s.token !== token);
  if (db.sessions.length !== before) saveDb();
}

function getAuthToken(req) {
  const header = req.headers['authorization'] || '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  const alt = req.headers['x-auth-token'];
  if (alt) return String(alt).trim();
  return null;
}

function getAuthUser(req) {
  const token = getAuthToken(req);
  if (!token) return null;
  const session = db.sessions.find((s) => s.token === token);
  if (!session) return null;
  return db.users.find((u) => u.id === session.userId) || null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt,
    isAdmin: !!user.isAdmin,
    seller: user.seller
      ? { storeName: user.seller.storeName, description: user.seller.description, since: user.seller.since, contact: user.seller.contact || '' }
      : null,
  };
}

function sellerName(sellerId) {
  const u = db.users.find((x) => x.id === sellerId);
  if (!u) return 'Vendedor';
  return (u.seller && u.seller.storeName) || u.name;
}

function sellerContact(sellerId) {
  const u = db.users.find((x) => x.id === sellerId);
  return (u && u.seller && u.seller.contact) || '';
}

function isAdminUser(u) {
  if (!u) return false;
  if (u.isAdmin) return true;
  const adminEmail = (process.env.DGS3_ADMIN_EMAIL || '').trim().toLowerCase();
  return !!adminEmail && u.email === adminEmail;
}

function publicProduct(p) {
  return {
    id: p.id,
    sellerId: p.sellerId,
    sellerName: sellerName(p.sellerId),
    sellerContact: sellerContact(p.sellerId),
    title: p.title,
    description: p.description,
    price: p.price, // em centavos
    priceFormatted: formatBRL(p.price),
    category: p.category,
    stock: p.stock,
    imageUrl: p.imageUrl || '',
    condition: p.condition,
    colors: Array.isArray(p.colors) ? p.colors : [],
    colorImages: p.colorImages && typeof p.colorImages === 'object' && !Array.isArray(p.colorImages) ? p.colorImages : {},
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

function formatBRL(cents) {
  const value = (Number(cents) || 0) / 100;
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function isEmail(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function cleanString(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function parsePriceCents(value) {
  // Aceita número em centavos (inteiro) ou string em reais "123,45" / "123.45".
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(value);
  }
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

function parseIntNonNegative(value) {
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, status, message, extra) {
  sendJson(res, status, { error: message, ...(extra || {}) });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new Error('INVALID_JSON');
  }
}

// ---------------------------------------------------------------------------
// Seed de dados de exemplo
// ---------------------------------------------------------------------------

function seedIfEmpty() {
  if (db.users.length === 0 && db.products.length === 0) {
    const salt = crypto.randomBytes(16).toString('hex');
    const sellerId = 'seller-demo-dgs3';
    const seller = {
      id: sellerId,
      name: 'Loja Demo',
      email: 'vendedor@dgs3.local',
      salt,
      passwordHash: hashPassword('demo1234', salt),
      createdAt: new Date().toISOString(),
      seller: {
        storeName: 'Loja Demo Dgs3',
        description: 'Conta de exemplo criada automaticamente para demonstrar o marketplace.',
        contact: '(11) 92563-3854',
        since: new Date().toISOString(),
      },
    };
    db.users.push(seller);

    // admin do dono da loja
    const adminSalt = crypto.randomBytes(16).toString('hex');
    db.users.push({
      id: 'admin-dgs3',
      name: 'Admin',
      email: 'admin@dgs3.local',
      salt: adminSalt,
      passwordHash: hashPassword('demo1234', adminSalt),
      createdAt: new Date().toISOString(),
      seller: null,
      isAdmin: true,
    });

    const now = new Date().toISOString();
    const samples = [
      { title: 'Moletom com capuz', description: 'Moletom felpado com capuz e bolso canguru. Infantil, tamanhos 2 ao 14.', price: 19999, category: 'infantil', stock: 20, condition: 'novo', imageUrl: '/img/moletom-capuz.jpeg' },
      { title: 'Moletom sem capuz', description: 'Moletom felpado sem capuz.', price: 17999, category: 'outros', stock: 10, condition: 'novo', imageUrl: '/img/moletom-sem-capuz.jpg' },
      { title: 'Camisetas com várias cores', description: 'Camiseta com várias cores.', price: 4990, category: 'outros', stock: 10, condition: 'novo', imageUrl: '/img/camiseta-varias-cores.jpeg' },
      { title: 'Camisetas Lacoste', description: 'Camiseta Lacoste.', price: 4990, category: 'outros', stock: 10, condition: 'novo', imageUrl: '/img/camiseta-lacoste-preta.png', colors: ['Preta', 'Branca'] },
      { title: 'Camisetas DGS3', description: 'Camiseta Dgs3.', price: 14999, category: 'outros', stock: 10, condition: 'novo', imageUrl: '/img/camiseta-dgs3-preta.jpg', colors: ['Preta', 'Azul', 'Cinza'], colorImages: { Preta: '/img/camiseta-dgs3-preta.jpg', Azul: '/img/camiseta-dgs3-azul.jpg', Cinza: '/img/camiseta-dgs3-cinza.jpg' } },
    ];
    samples.forEach((s, i) => {
      db.products.push({
        id: 'prod-demo-' + (i + 1),
        sellerId,
        title: s.title,
        description: s.description,
        price: s.price,
        category: s.category,
        stock: s.stock,
        imageUrl: s.imageUrl || '',
        condition: s.condition,
        colors: s.colors || [],
        colorImages: s.colorImages || {},
        createdAt: now,
        updatedAt: now,
      });
    });
    saveDb();
    console.log('Dados de exemplo criados. Vendedor demo: vendedor@dgs3.local / demo1234');
  }
}

// ---------------------------------------------------------------------------
// Validação de produto
// ---------------------------------------------------------------------------

function validateProductInput(body, { partial = false } = {}) {
  const errors = [];
  const out = {};

  if (!partial || body.title !== undefined) {
    const title = cleanString(body.title, 120);
    if (title.length < 3) errors.push('title: informe um título com pelo menos 3 caracteres.');
    out.title = title;
  }
  if (!partial || body.description !== undefined) {
    out.description = cleanString(body.description, 4000);
  }
  if (!partial || body.price !== undefined || body.priceCents !== undefined) {
    const price = body.priceCents !== undefined ? parseIntNonNegative(body.priceCents) : parsePriceCents(body.price);
    if (price === null || price < 0) errors.push('price: informe um preço válido (ex.: 59,90).');
    out.price = price;
  }
  if (!partial || body.category !== undefined) {
    const category = cleanString(body.category, 40);
    if (!CATEGORY_IDS.has(category)) errors.push('category: categoria inválida.');
    out.category = category;
  }
  if (!partial || body.stock !== undefined) {
    const stock = parseIntNonNegative(body.stock);
    if (stock === null) errors.push('stock: informe uma quantidade inteira >= 0.');
    out.stock = stock;
  }
  if (!partial || body.imageUrl !== undefined) {
    const imageUrl = cleanString(body.imageUrl, 1000);
    if (imageUrl && !/^https?:\/\//i.test(imageUrl) && !imageUrl.startsWith('/')) errors.push('imageUrl: use uma URL http(s) ou um caminho local "/...".');
    out.imageUrl = imageUrl;
  }
  if (!partial || body.condition !== undefined) {
    const condition = cleanString(body.condition, 20) || 'novo';
    if (!CONDITIONS.includes(condition)) errors.push('condition: use "novo" ou "usado".');
    out.condition = condition;
  }
  if (!partial || body.colors !== undefined) {
    out.colors = normalizeColors(body.colors);
  }
  if (!partial || body.colorImages !== undefined) {
    out.colorImages = normalizeColorImages(body.colorImages);
  }

  return { errors, out };
}

function normalizeColors(value) {
  let arr = [];
  if (Array.isArray(value)) arr = value;
  else if (typeof value === 'string') arr = value.split(',');
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const c = cleanString(item, 60);
    if (!c) continue;
    const key = c.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
    if (out.length >= 20) break;
  }
  return out;
}

function normalizeColorImages(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    const color = cleanString(key, 60);
    const url = cleanString(val, 1000);
    if (!color || !url) continue;
    if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) continue;
    out[color] = url;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rotas da API
// ---------------------------------------------------------------------------

async function handleApi(req, res, url) {
  const method = req.method;
  const pathname = url.pathname;

  // ---- meta
  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, brand: BRAND });
  }
  if (method === 'GET' && pathname === '/api/config') {
    return sendJson(res, 200, {
      brand: BRAND,
      categories: CATEGORIES,
      conditions: CONDITIONS,
      paymentMethods: PAYMENT_METHODS,
      shippingMethods: SHIPPING_METHODS,
      orderStatuses: ORDER_STATUSES,
      orderStatusLabels: ORDER_STATUS_LABELS,
      note: 'Pagamento simulado: nenhuma transação financeira real.',
    });
  }

  // ---- auth
  if (method === 'POST' && pathname === '/api/register') {
    const body = await readJsonBody(req);
    const name = cleanString(body.name, 120);
    const email = cleanString(body.email, 200).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';

    if (name.length < 2) return sendError(res, 400, 'Informe seu nome (mínimo 2 caracteres).');
    if (!isEmail(email)) return sendError(res, 400, 'Informe um e-mail válido.');
    if (password.length < 6) return sendError(res, 400, 'A senha precisa ter pelo menos 6 caracteres.');
    if (db.users.some((u) => u.email === email)) return sendError(res, 409, 'Já existe uma conta com esse e-mail.');

    const salt = crypto.randomBytes(16).toString('hex');
    const user = {
      id: crypto.randomUUID(),
      name,
      email,
      salt,
      passwordHash: hashPassword(password, salt),
      createdAt: new Date().toISOString(),
      seller: null,
    };
    db.users.push(user);
    saveDb();
    const token = createSession(user.id);
    return sendJson(res, 201, { token, user: publicUser(user) });
  }

  if (method === 'POST' && pathname === '/api/login') {
    const body = await readJsonBody(req);
    const email = cleanString(body.email, 200).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const user = db.users.find((u) => u.email === email);
    if (!user || !verifyPassword(password, user)) return sendError(res, 401, 'E-mail ou senha incorretos.');
    const token = createSession(user.id);
    return sendJson(res, 200, { token, user: publicUser(user) });
  }

  if (method === 'POST' && pathname === '/api/logout') {
    const token = getAuthToken(req);
    if (token) destroySession(token);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'GET' && pathname === '/api/me') {
    const user = getAuthUser(req);
    if (!user) return sendError(res, 401, 'Não autenticado.');
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (method === 'POST' && pathname === '/api/me/seller') {
    const user = getAuthUser(req);
    if (!user) return sendError(res, 401, 'Faça login para vender.');
    const body = await readJsonBody(req);
    const storeName = cleanString(body.storeName, 120);
    const description = cleanString(body.description, 2000);
    if (storeName.length < 2) return sendError(res, 400, 'Informe o nome da sua loja (mínimo 2 caracteres).');
    const contact = cleanString(body.contact, 200);
    user.seller = { storeName, description, since: new Date().toISOString(), contact };
    saveDb();
    return sendJson(res, 200, { user: publicUser(user) });
  }

  // ---- produtos
  if (method === 'GET' && pathname === '/api/products') {
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const category = (url.searchParams.get('category') || '').trim();
    const seller = (url.searchParams.get('seller') || '').trim();
    const sort = (url.searchParams.get('sort') || 'recentes').trim();

    let list = db.products.slice();
    if (q) {
      list = list.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          sellerName(p.sellerId).toLowerCase().includes(q)
      );
    }
    if (category && CATEGORY_IDS.has(category)) list = list.filter((p) => p.category === category);
    if (seller) list = list.filter((p) => p.sellerId === seller);

    if (sort === 'preco_asc') list.sort((a, b) => a.price - b.price);
    else if (sort === 'preco_desc') list.sort((a, b) => b.price - a.price);
    else if (sort === 'titulo') list.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
    else list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return sendJson(res, 200, { products: list.map(publicProduct), total: list.length });
  }

  const productMatch = pathname.match(/^\/api\/products\/([^/]+)$/);
  if (productMatch) {
    const id = decodeURIComponent(productMatch[1]);
    const product = db.products.find((p) => p.id === id);

    if (method === 'GET') {
      if (!product) return sendError(res, 404, 'Produto não encontrado.');
      return sendJson(res, 200, { product: publicProduct(product) });
    }

    if (method === 'PUT') {
      const user = getAuthUser(req);
      if (!user || !user.seller) return sendError(res, 403, 'Apenas vendedores podem editar anúncios.');
      if (!product) return sendError(res, 404, 'Produto não encontrado.');
      if (product.sellerId !== user.id) return sendError(res, 403, 'Você só pode editar seus próprios anúncios.');
      const body = await readJsonBody(req);
      const { errors, out } = validateProductInput(body, { partial: true });
      if (errors.length) return sendError(res, 400, 'Dados inválidos.', { details: errors });
      Object.assign(product, out, { updatedAt: new Date().toISOString() });
      saveDb();
      return sendJson(res, 200, { product: publicProduct(product) });
    }

    if (method === 'DELETE') {
      const user = getAuthUser(req);
      if (!user || !user.seller) return sendError(res, 403, 'Apenas vendedores podem remover anúncios.');
      if (!product) return sendError(res, 404, 'Produto não encontrado.');
      if (product.sellerId !== user.id) return sendError(res, 403, 'Você só pode remover seus próprios anúncios.');
      db.products = db.products.filter((p) => p.id !== product.id);
      saveDb();
      return sendJson(res, 200, { ok: true });
    }
  }

  if (method === 'POST' && pathname === '/api/products') {
    const user = getAuthUser(req);
    if (!user) return sendError(res, 401, 'Faça login para anunciar.');
    if (!user.seller) return sendError(res, 403, 'Crie sua loja de vendedor primeiro.');
    const body = await readJsonBody(req);
    const { errors, out } = validateProductInput(body, { partial: false });
    if (errors.length) return sendError(res, 400, 'Dados inválidos.', { details: errors });
    const now = new Date().toISOString();
    const product = { id: crypto.randomUUID(), sellerId: user.id, createdAt: now, updatedAt: now, ...out };
    db.products.push(product);
    saveDb();
    return sendJson(res, 201, { product: publicProduct(product) });
  }

  if (method === 'GET' && pathname === '/api/my/products') {
    const user = getAuthUser(req);
    if (!user || !user.seller) return sendError(res, 403, 'Apenas vendedores.');
    const list = db.products.filter((p) => p.sellerId === user.id);
    return sendJson(res, 200, { products: list.map(publicProduct) });
  }

  // ---- vendedor público
  const sellerMatch = pathname.match(/^\/api\/sellers\/([^/]+)$/);
  if (method === 'GET' && sellerMatch) {
    const id = decodeURIComponent(sellerMatch[1]);
    const seller = db.users.find((u) => u.id === id && u.seller);
    if (!seller) return sendError(res, 404, 'Vendedor não encontrado.');
    const products = db.products.filter((p) => p.sellerId === id).map(publicProduct);
    return sendJson(res, 200, {
      seller: { id, name: seller.name, ...publicUser(seller).seller },
      products,
    });
  }

  // ---- pedidos
  if (method === 'POST' && pathname === '/api/orders') {
    const user = getAuthUser(req);
    if (!user) return sendError(res, 401, 'Faça login para finalizar o pedido.');
    const body = await readJsonBody(req);

    const buyerName = cleanString(body.buyerName, 120) || user.name || '';
    const buyerEmail = (cleanString(body.buyerEmail, 200).toLowerCase() || user.email || '');
    const buyerPhone = cleanString(body.buyerPhone, 40);
    const shippingAddress = cleanString(body.shippingAddress, 500);
    const note = cleanString(body.note, 500);
    const paymentMethod = cleanString(body.paymentMethod, 40);
    const shippingMethod = cleanString(body.shippingMethod, 40);

    if (buyerName.length < 2) return sendError(res, 400, 'Informe o nome de quem está comprando.');
    if (!isEmail(buyerEmail)) return sendError(res, 400, 'Informe um e-mail válido para contato.');
    if (!PAYMENT_METHODS.includes(paymentMethod)) return sendError(res, 400, 'Forma de pagamento inválida.');
    if (!SHIPPING_METHODS.includes(shippingMethod)) return sendError(res, 400, 'Forma de entrega inválida.');
    if (shippingMethod === 'envio_padrao' && shippingAddress.length < 5) {
      return sendError(res, 400, 'Informe o endereço de entrega.');
    }

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) return sendError(res, 400, 'O pedido precisa ter pelo menos 1 item.');
    if (rawItems.length > 100) return sendError(res, 400, 'Pedido com itens demais.');

    const items = [];
    const errors = [];
    const lines = []; // { pid, qty, color }
    const stockNeed = new Map(); // pid -> quantidade total pedida (somando cores)

    for (const raw of rawItems) {
      const pid = cleanString(raw && raw.productId, 100);
      const qty = parseIntNonNegative(raw && raw.qty);
      const color = cleanString(raw && raw.color, 60);
      if (!pid || qty === null || qty < 1) {
        errors.push('Item inválido no pedido.');
        continue;
      }
      lines.push({ pid, qty, color });
      stockNeed.set(pid, (stockNeed.get(pid) || 0) + qty);
    }

    // Valida produto + estoque (estoque é por produto, não por cor).
    const productById = new Map();
    for (const [pid, qty] of stockNeed.entries()) {
      const product = db.products.find((p) => p.id === pid);
      if (!product) {
        errors.push(`Produto ${pid} não encontrado.`);
        continue;
      }
      if (product.stock < qty) {
        errors.push(`Estoque insuficiente para "${product.title}" (disponível: ${product.stock}).`);
        continue;
      }
      productById.set(pid, product);
    }

    // Valida cor + monta itens por produto+cor.
    for (const line of lines) {
      const product = productById.get(line.pid);
      if (!product) continue;
      const colors = Array.isArray(product.colors) ? product.colors : [];
      if (colors.length > 0) {
        if (!line.color) { errors.push(`Escolha uma cor para "${product.title}".`); continue; }
        if (!colors.includes(line.color)) { errors.push(`Cor "${line.color}" indisponível para "${product.title}".`); continue; }
      }
      items.push({
        productId: product.id,
        title: product.title,
        price: product.price,
        qty: line.qty,
        color: line.color || '',
        sellerId: product.sellerId,
        sellerName: sellerName(product.sellerId),
        category: product.category,
      });
    }

    if (errors.length) return sendError(res, 400, 'Não foi possível criar o pedido.', { details: errors });
    if (items.length === 0) return sendError(res, 400, 'Nenhum item válido no pedido.');

    // Baixa estoque (por produto, somando todas as cores).
    for (const [pid, qty] of stockNeed.entries()) {
      const product = productById.get(pid);
      if (!product) continue;
      product.stock -= qty;
      product.updatedAt = new Date().toISOString();
    }

    const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);
    const order = {
      id: crypto.randomUUID(),
      orderNumber: 'DGS3-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
      createdAt: new Date().toISOString(),
      buyerUserId: user.id,
      buyerName,
      buyerEmail,
      buyerPhone,
      shippingAddress: shippingMethod === 'envio_padrao' ? shippingAddress : '',
      shippingMethod,
      paymentMethod,
      paymentStatus: 'simulado', // nenhuma transação financeira real
      note,
      items,
      total,
      totalFormatted: formatBRL(total),
      status: 'confirmado',
    };
    db.orders.push(order);
    saveDb();
    return sendJson(res, 201, { order });
  }

  if (method === 'GET' && pathname === '/api/my/orders') {
    const user = getAuthUser(req);
    if (!user) return sendError(res, 401, 'Não autenticado.');
    const list = db.orders
      .filter((o) => o.buyerUserId === user.id || o.buyerEmail === user.email)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return sendJson(res, 200, { orders: list });
  }

  if (method === 'GET' && pathname === '/api/my/sales') {
    const user = getAuthUser(req);
    if (!user || !user.seller) return sendError(res, 403, 'Apenas vendedores.');
    const list = db.orders
      .filter((o) => o.items.some((i) => i.sellerId === user.id))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map((o) => ({ ...o, items: o.items.filter((i) => i.sellerId === user.id) }));
    return sendJson(res, 200, { orders: list, statusLabels: ORDER_STATUS_LABELS });
  }

  const orderMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
  if (orderMatch) {
    const id = decodeURIComponent(orderMatch[1]);
    const order = db.orders.find((o) => o.id === id || o.orderNumber === id);
    if (!order) return sendError(res, 404, 'Pedido não encontrado.');

    if (method === 'GET') {
      const user = getAuthUser(req);
      const isBuyer = user && (order.buyerUserId === user.id || order.buyerEmail === user.email);
      const isSeller = user && order.items.some((i) => i.sellerId === user.id);
      if (!isBuyer && !isSeller) return sendError(res, 403, 'Sem acesso a este pedido.');
      return sendJson(res, 200, { order });
    }
  }

  const orderStatusMatch = pathname.match(/^\/api\/orders\/([^/]+)\/status$/);
  if (method === 'PUT' && orderStatusMatch) {
    const user = getAuthUser(req);
    if (!user || (!user.seller && !isAdminUser(user))) return sendError(res, 403, 'Apenas vendedores ou admin atualizam o status.');
    const id = decodeURIComponent(orderStatusMatch[1]);
    const order = db.orders.find((o) => o.id === id || o.orderNumber === id);
    if (!order) return sendError(res, 404, 'Pedido não encontrado.');
    if (!isAdminUser(user) && !order.items.some((i) => i.sellerId === user.id)) return sendError(res, 403, 'Você não vende itens neste pedido.');
    const body = await readJsonBody(req);
    const status = cleanString(body.status, 40);
    if (!ORDER_STATUSES.includes(status)) return sendError(res, 400, 'Status inválido.');
    order.status = status;
    order.updatedAt = new Date().toISOString();
    saveDb();
    return sendJson(res, 200, { order });
  }

  // ---- admin (dono da loja)
  if (pathname.startsWith('/api/admin/')) {
    const user = getAuthUser(req);
    if (!isAdminUser(user)) return sendError(res, 403, 'Acesso de admin necessário.');

    if (method === 'GET' && pathname === '/api/admin/me') {
      return sendJson(res, 200, { user: publicUser(user), isAdmin: true });
    }
    if (method === 'GET' && pathname === '/api/admin/orders') {
      const list = db.orders.slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return sendJson(res, 200, { orders: list, statusLabels: ORDER_STATUS_LABELS });
    }
    if (method === 'GET' && pathname === '/api/admin/users') {
      return sendJson(res, 200, { users: db.users.map(publicUser) });
    }
    if (method === 'GET' && pathname === '/api/admin/sellers') {
      return sendJson(res, 200, { sellers: db.users.filter((u) => u.seller).map(publicUser) });
    }
    if (method === 'POST' && pathname === '/api/admin/promote') {
      const body = await readJsonBody(req);
      const email = cleanString(body.email, 200).toLowerCase();
      const target = db.users.find((u) => u.email === email);
      if (!target) return sendError(res, 404, 'Usuário não encontrado.');
      target.isAdmin = true;
      saveDb();
      return sendJson(res, 200, { user: publicUser(target) });
    }
  }

  return sendError(res, 404, 'Rota da API não encontrada.');
}

// ---------------------------------------------------------------------------
// Servidor estático + API
// ---------------------------------------------------------------------------

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function serveStatic(req, res, url) {
  let pathname = url.pathname;
  if (pathname === '/') pathname = '/index.html';

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400).end('Bad Request');
    return;
  }

  const filePath = path.normalize(path.join(PUBLIC_DIR, decoded));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else if (req.method === 'GET') {
      serveStatic(req, res, url);
    } else {
      res.writeHead(405).end('Method Not Allowed');
    }
  } catch (err) {
    if (err.message === 'INVALID_JSON') return sendError(res, 400, 'JSON inválido no corpo da requisição.');
    if (err.message === 'BODY_TOO_LARGE') return sendError(res, 413, 'Corpo da requisição muito grande.');
    console.error('Erro interno:', err);
    sendError(res, 500, 'Erro interno do servidor.');
  }
});

// ---------------------------------------------------------------------------

loadDb();
seedIfEmpty();

server.listen(PORT, HOST, () => {
  console.log(`\n  ${BRAND} marketplace de roupas rodando!`);
  console.log(`  Abra no navegador: http://localhost:${PORT}`);
  console.log(`  Dados em: ${DB_FILE}`);
  console.log(`  Pagamento SIMULADO - nenhuma transação financeira real.\n`);
});

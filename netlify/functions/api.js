'use strict';

/*
 * SCAFFOLD Opção B (Netlify Functions) - NÃO testado sem conta Netlify.
 *
 * O app original (server.js) é um servidor Node longo com persistência em JSON (db.json).
 * Em serverless (Netlify Functions) NÃO há processo persistente nem disco persistente.
 *
 * Para ficar funcional você PRECISA:
 *   1) persistência externa: Netlify Blobs (@netlify/blobs) ou banco (Postgres etc.);
 *   2) reescrever/adaptar a lógica de db.json + saveDb (server.js) para store assíncrono;
 *   3) reaproveitar validação/pedidos/auth do server.js (hoje tudo no servidor longo).
 *
 * Requer: `npm install @netlify/blobs` (build na Netlify instala; npm local aqui está bloqueado).
 *
 * Recomendação honesta: prefira a Opção A (host Node grátis: Render/Railway/Fly.io/Vercel-functions
 * com banco externo) com `node server.js`, `render.yaml`, `Dockerfile`, já preparados no repo.
 */

let getStore = null;
try {
  // eslint-disable-next-line global-require
  ({ getStore } = require('@netlify/blobs'));
} catch {
  // @netlify/blobs não instalado: scaffold ainda não funcional.
}

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body),
});

// --- persistência via Netlify Blobs (exemplo mínimo; adapte ao schema do server.js) ---
async function loadDb() {
  if (!getStore) throw new Error('@netlify/blobs não instalado');
  const store = getStore('dgs3');
  const raw = await store.get('db.json', { type: 'json' });
  return raw || { users: [], products: [], orders: [], sessions: [] };
}

async function saveDb(db) {
  const store = getStore('dgs3');
  await store.setJSON('db.json', db);
}

const CATEGORIES = [
  { id: 'mulher', name: 'Mulher' },
  { id: 'homem', name: 'Homem' },
  { id: 'infantil', name: 'Infantil' },
  { id: 'calcados', name: 'Calçados' },
  { id: 'acessorios', name: 'Acessórios' },
  { id: 'outros', name: 'Outros' },
];

exports.handler = async (event) => {
  try {
    const method = event.httpMethod;
    // /api/* é reescrito para /.netlify/functions/api; a rota real vem após o prefixo.
    const path = (event.path || '').replace(/^\/api/, '').replace(/^\/.netlify\/functions\/api/, '') || '/';

    if (method === 'GET' && (path === '/health' || path === '/api/health')) {
      return json(200, { ok: true, brand: 'Dgs3', runtime: 'netlify-functions', note: 'scaffold' });
    }
    if (method === 'GET' && path === '/config') {
      return json(200, { brand: 'Dgs3', categories: CATEGORIES, note: 'Pagamento simulado.' });
    }

    // Exemplo de leitura/escrita via Netlify Blobs (restante da API a portar do server.js).
    if (method === 'GET' && path === '/products') {
      const db = await loadDb();
      return json(200, { products: db.products || [], total: (db.products || []).length });
    }

    return json(501, {
      error: 'Rota não implementada neste scaffold.',
      hint: 'Porte a lógica de server.js para Netlify Functions + persistência externa (Netlify Blobs/Postgres).',
      path,
    });
  } catch (err) {
    return json(500, { error: String((err && err.message) || err) });
  }
};

# Opção B — Netlify Functions (scaffold, NÃO testado)

Para ativar nesta conta Netlify:

1. **Site Netlify separado** (não reuse o site do gerador de Gmail com `_redirects → gerador_gmail_web.html`).
2. Conecte o repo `gedaias2010-bot/dgs3-marketplace`, publish `public`, `netlify.toml` na raiz de `dgs3`.
3. **`npm install @netlify/blobs`** (ou use banco externo/Postgres). O app local continua **zero-dependência**; esta dep é só para este caminho.
4. **Porte `server.js`:** hoje tudo é servidor longo + `db.json`. Em serverless, carregue/salve por request no store assíncrono (Netlify Blobs `getStore('dgs3')` / `store.get('db.json')` / `store.setJSON(...)`), sem `fs` persistente.
5. **Persistência:** não há disco persistente; sessões/`data/db.json` exigem store externo. Considera **Netlify Blobs** (grátis) ou **Postgres**.
6. **Pagamento continua simulado.** Nada foi testado em produção.

Recomendação honesta: prefira **Opção A** (host Node grátis) com `render.yaml`/`Dockerfile` + `node server.js`.

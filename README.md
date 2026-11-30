# Dgs3 — Marketplace de roupas (MVP)

Marketplace estilo Mercado Livre com a marca **Dgs3**, onde **vários vendedores**
anunciam roupas e compradores compram. Versão **MVP funcional** em Node.js puro,
**sem nenhuma dependência externa** (não precisa de `npm install`).

> ⚠️ **Pagamento simulado.** Nenhuma transação financeira real acontece.
> É uma demonstração do fluxo de marketplace, não uma loja pronta para produção.

## Como rodar

Requer **Node.js 18+** (testado em Node 24).

```bash
node server.js
```

Depois abra no navegador: **http://localhost:3000**

Porta customizada:

```bash
PORT=8080 node server.js
```

No Windows PowerShell também funciona: `$env:PORT=8080; node server.js`.

> Nota: neste ambiente o `npm` está bloqueado pela política de execução do
> PowerShell, por isso rodamos `node server.js` diretamente. Não há dependências
> para instalar. (`npm start` também funcionaria se o npm estiver liberado.)

## Primeira execução

- Na primeira vez, o servidor cria `dgs3/data/db.json` e popula com
  **produtos de exemplo** de uma loja demo.
- Conta de vendedor demo criada automaticamente:
  - **e-mail:** `vendedor@dgs3.local`
  - **senha:** `demo1234`
- Para começar do zero, pare o servidor e apague `dgs3/data/db.json`.

## O que já funciona

- **Marketplace com vários vendedores:** qualquer usuário cria conta, vira
  vendedor (nome da loja + descrição) e anuncia.
- **Produtos de roupa:** título, descrição, **categoria**
  (Mulher, Homem, Infantil, Calçados, Acessórios, Outros), condição
  (novo/usado), preço em reais, estoque, imagem por URL opcional.
- **Comprador:** busca por texto, filtro por categoria, ordenação
  (mais recentes / menor preço / maior preço / A–Z), página de produto,
  carrinho (persistido no navegador), checkout, histórico "Meus pedidos".
  Checkout pode ser feito **como visitante** ou logado.
- **Checkout simulado:** nome, e-mail, telefone, entrega
  (retirada / envio com endereço), forma de pagamento simulada
  (Pix/Cartão/Boleto — nada é cobrado), observação.
- **Pedidos:** preço e estoque são recalculados no servidor a partir dos
  anúncios reais; estoque é baixado ao confirmar; número de pedido único.
- **Painel do vendedor (`/vender.html`):** criar loja, anunciar, listar,
  editar e remover próprios anúncios, ver pedidos recebidos e atualizar
  status (`confirmado`, `em_preparacao`, `enviado`, `entregue`, `cancelado`).
- **Marca Dgs3:** layout próprio + sua **logo** (`public/logo.png`, também
  usada como favicon). O original não é alterado; foi copiado.
- **Persistência** em JSON (`data/db.json`), escrita atômica.

## Estrutura

```
dgs3/
  server.js          # servidor HTTP + API REST + servir estáticos (Node puro)
  package.json
  README.md
  data/db.json       # criado automaticamente (não versionar)
  public/
    index.html       # home: busca, categorias, grade de produtos
    produto.html     # página de produto
    carrinho.html    # carrinho + checkout simulado
    entrar.html      # login / cadastro
    vender.html      # área do vendedor
    meus-pedidos.html# histórico do comprador
    app.js           # helpers compartilhados (api, auth, carrinho, navbar)
    styles.css       # identidade visual Dgs3
    logo.png         # sua logo
```

## API (resumo)

Base: `http://localhost:3000`. Auth: `Authorization: Bearer <token>`.

- `GET /api/health` · `GET /api/config`
- `POST /api/register` `{name,email,password}` → `{token,user}`
- `POST /api/login` `{email,password}` → `{token,user}` · `POST /api/logout`
- `GET /api/me` · `POST /api/me/seller` `{storeName,description}`
- `GET /api/products?q=&category=&seller=&sort=` · `GET /api/products/:id`
- `POST /api/products` (vendedor) · `PUT /api/products/:id` · `DELETE /api/products/:id`
- `GET /api/my/products` · `GET /api/my/sales`
- `GET /api/sellers/:id`
- `POST /api/orders` `{buyerName,buyerEmail,buyerPhone?,shippingMethod,shippingAddress?,paymentMethod,note?,items:[{productId,qty}]}`
- `GET /api/my/orders` · `GET /api/my/sales` · `GET /api/orders/:id`
- `PUT /api/orders/:id/status` `{status}` (vendedor do pedido)

Preços são enviados/recebidos em **centavos** (inteiro) pela API
(`price`/`priceCents`); na criação de anúncio também aceita reais em string
(`"59,90"`). Respostas incluem `priceFormatted` em R$.

## Sobre a logo

Sua imagem `dgs3.png` foi **copiada** para `public/logo.png` (original intacto)
e usada na navegação e como favicon. Como não consigo visualizar imagens,
confira como ficou ao abrir o site; se a logo for só um ícone sem texto,
posso adicionar o nome "Dgs3" ao lado, e ajustar tamanho/cor no CSS
(`.brand-logo`).

## O que NÃO está incluído (para virar produção)

- Pagamento real (Mercado Pago/Pix/cartão) e split de comissão;
- Upload/hospedagem de imagens (hoje usa URL externa ou placeholder);
- E-mails/notificações, chat entre comprador e vendedor;
- Página pública detalhada do vendedor, avaliações/favoritos;
- Painel admin, moderação, frete real, nota fiscal;
- Banco de dados robusto (hoje é JSON) e HTTPS/deploy.

Estes são os próximos passos naturais de um MVP funcional.

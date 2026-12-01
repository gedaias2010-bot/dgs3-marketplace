/* Dgs3 - helpers compartilhados */
(function () {
  'use strict';

  const BRAND = 'Dgs3';
  const TOKEN_KEY = 'dgs3.token';
  const USER_KEY = 'dgs3.user';
  const CART_KEY = 'dgs3.cart';

  // ---------------- util ----------------
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBRL(cents) {
    return (Number(cents) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function initials(text) {
    const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  const CAT_CLASS = {
    mulher: 'cat-mulher',
    homem: 'cat-homem',
    infantil: 'cat-infantil',
    calcados: 'cat-calcados',
    acessorios: 'cat-acessorios',
    outros: 'cat-outros',
  };

  function mediaHtml(item, cls) {
    const inner = item && item.imageUrl
      ? '<img src="' + escapeHtml(item.imageUrl) + '" alt="' + escapeHtml(item.title || '') + '" loading="lazy">'
      : '<div class="thumb-placeholder ' + (CAT_CLASS[item && item.category] || 'cat-outros') + '">' + escapeHtml(initials(item && item.title)) + '</div>';
    return '<div class="' + (cls || 'card-media') + '">' + inner + '</div>';
  }

  // ---------------- auth ----------------
  function getToken() { return localStorage.getItem(TOKEN_KEY) || null; }
  function setToken(token) { if (token) localStorage.setItem(TOKEN_KEY, token); else localStorage.removeItem(TOKEN_KEY); }
  function getUser() { try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch { return null; } }
  function setUser(user) { if (user) localStorage.setItem(USER_KEY, JSON.stringify(user)); else localStorage.removeItem(USER_KEY); }
  function isLoggedIn() { return !!getToken(); }
  function logout() {
    const token = getToken();
    if (token) api('/api/logout', { method: 'POST' }).catch(function () {});
    setToken(null); setUser(null); renderNavbar(); updateCartCount();
  }

  // ---------------- api ----------------
  async function api(path, options) {
    options = options || {};
    const headers = {};
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    const token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    let res;
    try {
      res = await fetch(path, {
        method: options.method || 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch (err) {
      throw new Error('Falha de conexão com o servidor. Ele está rodando?');
    }
    let data = null;
    const text = await res.text();
    if (text) { try { data = JSON.parse(text); } catch { data = null; } }
    if (!res.ok) {
      const msg = (data && data.error) || ('Erro ' + res.status);
      const details = data && data.details ? ' ' + (Array.isArray(data.details) ? data.details.join(' ') : data.details) : '';
      const err = new Error(msg + details);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ---------------- cart ----------------
  function getCart() { try { const c = JSON.parse(localStorage.getItem(CART_KEY) || '[]'); return Array.isArray(c) ? c : []; } catch { return []; } }
  function setCart(cart) { localStorage.setItem(CART_KEY, JSON.stringify(cart)); updateCartCount(); }
  function cartCount() { return getCart().reduce(function (n, i) { return n + i.qty; }, 0); }
  function cartTotal() { return getCart().reduce(function (n, i) { return n + i.price * i.qty; }, 0); }

  function cartKey(productId, color) { return productId + '|' + (color || ''); }

  function addToCart(product, qty, color) {
    qty = Math.max(1, parseInt(qty, 10) || 1);
    color = color || '';
    const key = cartKey(product.id, color);
    const cart = getCart();
    const existing = cart.find(function (i) { return (i.key || cartKey(i.productId, i.color)) === key; });
    if (existing) existing.qty += qty;
    else cart.push({
      key: key,
      productId: product.id,
      color: color,
      title: product.title,
      price: product.price,
      qty: qty,
      imageUrl: product.imageUrl || '',
      category: product.category,
      sellerId: product.sellerId,
      sellerName: product.sellerName || '',
      stock: product.stock,
    });
    setCart(cart);
  }
  function setCartQty(key, qty) {
    const cart = getCart();
    const item = cart.find(function (i) { return (i.key || cartKey(i.productId, i.color)) === key; });
    if (!item) return;
    item.qty = Math.max(1, parseInt(qty, 10) || 1);
    setCart(cart);
  }
  function removeFromCart(key) { setCart(getCart().filter(function (i) { return (i.key || cartKey(i.productId, i.color)) !== key; })); }
  function clearCart() { setCart([]); }

  function updateCartCount() {
    const el = document.getElementById('cart-count');
    if (el) el.textContent = String(cartCount());
  }

  // ---------------- toast ----------------
  let toastTimer = null;
  function toast(message) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; document.body.appendChild(el); }
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  // ---------------- navbar ----------------
  function renderNavbar() {
    const mount = document.getElementById('navbar');
    if (!mount) return;
    const user = getUser();
    const logged = !!getToken() && !!user;
    const authBtn = logged
      ? '<button class="btn btn-outline btn-sm" style="color:#fff;border-color:rgba(255,255,255,0.4)" onclick="Dgs3.logout()">Sair</button>'
      : '<a class="btn btn-accent btn-sm" href="/entrar.html">Entrar</a>';
    const account = logged
      ? '<span class="nav-link" title="' + escapeHtml(user.email || '') + '">Olá, ' + escapeHtml((user.name || '').split(' ')[0]) + '</span>'
      : '';
    const currentQ = (new URLSearchParams(location.search).get('q') || '').replace(/"/g, '&quot;');

    mount.innerHTML =
      '<nav class="navbar"><div class="navbar-inner">' +
        '<a class="brand" href="/"><img class="brand-logo" src="/logo.jpg" alt="' + BRAND + '"></a>' +
        '<form class="nav-search" id="nav-search-form">' +
          '<input type="text" name="q" placeholder="Buscar roupas, marcas e mais..." value="' + currentQ + '" aria-label="Buscar">' +
          '<button type="submit">Buscar</button>' +
        '</form>' +
        '<div class="nav-actions">' +
          account +
          '<a class="nav-link" href="/carrinho.html">Carrinho<span class="badge" id="cart-count">0</span></a>' +
          '<a class="nav-link" href="/meus-pedidos.html">Meus pedidos</a>' +
          authBtn +
        '</div>' +
      '</div></nav>';

    document.getElementById('nav-search-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      const q = ev.target.q.value.trim();
      location.href = '/?q=' + encodeURIComponent(q);
    });
    updateCartCount();
  }

  function renderFooter() {
    const mount = document.getElementById('footer');
    if (!mount) return;
    mount.innerHTML =
      '<footer class="site-footer"><div class="inner footer-flex">' +
        '<div>' +
          '<span class="footer-brand">' + BRAND + '</span> — marketplace de roupas.<br>' +
          'Versão de demonstração (MVP): <strong>pagamento simulado</strong>, nenhuma transação financeira real acontece.' +
        '</div>' +
        '<div class="contacts-corner">' +
          '<strong>Contatos</strong><br>' +
          '📞 <a href="tel:+551192533854">(11) 9253-3854</a><br>' +
          '<a class="ig-link" href="https://www.instagram.com/dgs3_modas?fqnt=bWhlb2MxOXA0bjJ6" target="_blank" rel="noopener noreferrer">' +
            '<img src="/img/instagram-icon.png" alt="Instagram" width="18" height="18">Instagram @dgs3_modas</a>' +
        '</div>' +
      '</div></footer>';
  }

  document.addEventListener('DOMContentLoaded', function () { renderNavbar(); renderFooter(); });

  // ---------------- expose ----------------
  window.Dgs3 = {
    BRAND, escapeHtml, formatBRL, initials, mediaHtml,
    getToken, setToken, getUser, setUser, isLoggedIn, logout,
    api,
    getCart, setCart, addToCart, setCartQty, removeFromCart, clearCart, cartCount, cartTotal, updateCartCount,
    toast, renderNavbar,
  };
})();

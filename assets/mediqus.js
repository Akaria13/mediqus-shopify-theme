(function () {
  function readBootConfig() {
    if (window.MEDIQUS_BOOT) return window.MEDIQUS_BOOT;
    const el = document.getElementById('mediqus-boot-data');
    if (el && el.textContent) {
      try {
        const parsed = JSON.parse(el.textContent);
        window.MEDIQUS_BOOT = parsed;
        return parsed;
      } catch (e) {}
    }
    return {};
  }

  const BOOT = readBootConfig();
  if (BOOT.routes) { try { Object.freeze(BOOT.routes); } catch (e) {} }
  const MAX_QTY = BOOT.maxQtyPerSku || 5;
  const DUO_DISC = BOOT.duoDiscountInr || 199;

  let cartState = BOOT.cart || { items: [], item_count: 0, total_price: 0, total_discount: 0 };
  let pdpQty = 1;
  let slideIdx = 0;
  let touchStartX = 0;
  let touchStartY = 0;
  let toastTimer = null;
  let lastRemoved = null;
  let returnFocusEl = null;
  let isSyncing = false;
  let syncingVariantId = null;
  let cartQueue = Promise.resolve();

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function safeRoutePath(path, fallback) {
    var p = String(path || fallback || '');
    return /^\/(?!\/)[a-zA-Z0-9_\/.\-]+$/.test(p) ? p : fallback;
  }

  function safeImageUrl(url) {
    var s = String(url || '').trim();
    if (!s) return '';
    if (s.startsWith('//')) s = 'https:' + s;
    if (/^\/(?!\/)/.test(s) || /^https:\/\//i.test(s)) return s;
    return '';
  }

  function fmtINR(paise) {
    const rupees = Math.round(Number(paise || 0) / 100);
    return '₹' + rupees.toLocaleString('en-IN');
  }

  function fmtPhone(raw) {
    let d = String(raw || '').replace(/\D/g, '');
    if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
    if (d.length > 10 && d.startsWith('0')) d = d.slice(1);
    d = d.slice(0, 10);
    return d.length > 5 ? d.slice(0, 5) + ' ' + d.slice(5) : d;
  }

  function normalizePhone(raw) {
    let d = String(raw || '').replace(/\D/g, '');
    if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
    if (d.length > 10 && d.startsWith('0')) d = d.slice(1);
    return /^[6-9][0-9]{9}$/.test(d) ? d : '';
  }

  function trapFocus(container, e) {
    if (e.key !== 'Tab' || !container) return;
    const focusables = Array.from(
      container.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
    ).filter(function (el) { return el.offsetParent !== null; });
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  document.addEventListener('input', function (e) {
    const t = e.target;
    if (!t || !t.getAttribute) return;
    const kind = t.getAttribute('data-fmt');
    if (kind === 'phone') t.value = fmtPhone(t.value);
    else if (kind === 'pin') t.value = t.value.replace(/\D/g, '').slice(0, 6);
  });

  /* Group Shopify cart lines by variant_id so BXGY discount splits render as 1 consolidated SKU row */
  function groupCartItems(items) {
    const map = new Map();
    (items || []).forEach(function (item) {
      const vid = Number(item.variant_id);
      if (!map.has(vid)) {
        map.set(vid, {
          variant_id: vid,
          handle: item.handle,
          product_title: item.product_title,
          variant_title: item.variant_title,
          image: item.image,
          quantity: 0,
          original_line_price: 0,
          final_line_price: 0,
          lines: []
        });
      }
      const g = map.get(vid);
      g.quantity += Number(item.quantity || 0);
      g.original_line_price += Number(item.original_line_price || 0);
      g.final_line_price += Number(item.final_line_price || 0);
      g.lines.push({ key: item.key, quantity: Number(item.quantity || 0) });
    });
    return Array.from(map.values());
  }

  function getVariantQty(variantId) {
    const vid = Number(variantId);
    return (cartState.items || []).reduce(function (sum, item) {
      return Number(item.variant_id) === vid ? sum + Number(item.quantity || 0) : sum;
    }, 0);
  }

  function updatePdpCrossSell() {
    const card = document.getElementById('pdp-duo-card');
    if (!card || !BOOT.products) return;
    const sun = BOOT.products.sunscreen;
    const cln = BOOT.products.cleanser;
    if (!sun || !cln) return;
    const hasSun = getVariantQty(sun.variantId) > 0;
    const hasCln = getVariantQty(cln.variantId) > 0;
    const isSunPdp = BOOT.productHandle === 'daily-shield';
    const curProd = isSunPdp ? sun : cln;
    const otherProd = isSunPdp ? cln : sun;
    const hasCur = isSunPdp ? hasSun : hasCln;
    const hasOther = isSunPdp ? hasCln : hasSun;
    const eyebrow = document.getElementById('pdp-duo-eyebrow');
    const titleEl = document.getElementById('pdp-duo-title');
    const descEl = document.getElementById('pdp-duo-desc');
    const btn = document.getElementById('pdp-duo-btn');
    if (!btn) return;
    const duoPaise = Math.max(0, (sun.pricePaise || 129900) + (cln.pricePaise || 99900) - DUO_DISC * 100);
    const otherAddon = Math.max(0, (otherProd.pricePaise || 99900) - DUO_DISC * 100);

    if (hasSun && hasCln) {
      if (eyebrow) { eyebrow.textContent = '[✓] DAILY DUO IN BAG'; eyebrow.classList.add('text-brass'); }
      if (titleEl) titleEl.textContent = 'Both AM Shield & PM Reset are in your bag';
      if (descEl) descEl.textContent = '₹' + DUO_DISC + ' duo discount + free express shipping apply automatically at checkout.';
      btn.textContent = 'OPEN APOTHECARY BAG →';
      btn.setAttribute('data-mq-action', 'open-cart');
      btn.removeAttribute('data-variant-id');
    } else if (hasCur && !hasOther) {
      if (eyebrow) { eyebrow.textContent = curProd.title.toUpperCase() + ' IN BAG // SAVE ₹' + DUO_DISC; eyebrow.classList.add('text-brass'); }
      if (titleEl) titleEl.textContent = 'Add ' + otherProd.title + ' to complete your duo';
      if (descEl) descEl.textContent = 'Pay ' + fmtINR(otherAddon) + ' (instead of ' + fmtINR(otherProd.pricePaise) + ') for ' + otherProd.title + ' and unlock ₹' + DUO_DISC + ' savings.';
      btn.textContent = '+ ADD ' + otherProd.title.toUpperCase() + ' — ' + fmtINR(otherAddon);
      btn.setAttribute('data-mq-action', 'add-sku');
      btn.setAttribute('data-variant-id', String(otherProd.variantId));
    } else {
      if (eyebrow) { eyebrow.textContent = 'COMPLETE SYSTEM // SAVE ₹' + DUO_DISC; eyebrow.classList.add('text-brass'); }
      if (titleEl) titleEl.textContent = 'Pair with ' + otherProd.title;
      if (descEl) descEl.textContent = 'Add ' + otherProd.title + ' for ' + fmtINR(otherAddon) + ' (instead of ' + fmtINR(otherProd.pricePaise) + '). Unlocks The Daily Duo + automatic checkout savings.';
      btn.textContent = '+ COMPLETE THE DAILY DUO — ' + fmtINR(duoPaise) + ' TOTAL';
      btn.setAttribute('data-mq-action', 'add-duo');
      btn.removeAttribute('data-variant-id');
    }

    const stickyQty = document.getElementById('sticky-cro-bag-qty');
    if (stickyQty && curProd) {
      const curBagQty = getVariantQty(curProd.variantId);
      stickyQty.textContent = curBagQty > 0 ? ' · IN BAG: ' + curBagQty : '';
    }
  }

  function updateBadges() {
    const count = cartState.item_count || 0;
    ['nav-bag-count', 'mobile-bag-count'].forEach(function (id) {
      const el = document.getElementById(id);
      if (!el) return;
      const next = '[' + count + ']';
      if (el.textContent !== next) {
        el.textContent = next;
        el.classList.remove('bag-tick');
        void el.offsetWidth;
        el.classList.add('bag-tick');
      }
    });
    ['nav-bag-btn', 'mobile-bag-btn'].forEach(function (btnId) {
      const btn = document.getElementById(btnId);
      if (!btn) return;
      btn.classList.toggle('bg-ink', count > 0);
      btn.classList.toggle('text-parchment', count > 0);
      btn.classList.toggle('hover:bg-amberpharma', count > 0);
      btn.classList.toggle('hover:text-purewhite', count > 0);
      btn.classList.toggle('bg-parchment', count === 0);
      btn.classList.toggle('text-ink', count === 0);
      btn.classList.toggle('hover:bg-ink', count === 0);
      btn.classList.toggle('hover:text-parchment', count === 0);
    });
    const dot = document.getElementById('nav-bag-dot');
    if (dot) {
      dot.classList.toggle('bg-brass', count > 0);
      dot.classList.toggle('bg-ink/30', count === 0);
    }
    updatePdpCrossSell();
  }

  async function refreshCart() {
    const cartBase = safeRoutePath(BOOT.routes && BOOT.routes.cart, '/cart');
    const res = await fetch(cartBase + '.js', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    });
    if (res.ok) {
      cartState = await res.json();
      updateBadges();
    }
    return cartState;
  }

  function enqueueCartOp(fn) {
    cartQueue = cartQueue.then(fn, fn);
    return cartQueue;
  }

  function renderDrawer() {
    const titleEl = document.getElementById('drawer-title');
    const contentEl = document.getElementById('drawer-content');
    const footerEl = document.getElementById('drawer-footer');
    if (!titleEl || !contentEl || !footerEl) return;

    const count = cartState.item_count || 0;
    const sunProd = BOOT.products && BOOT.products.sunscreen ? BOOT.products.sunscreen : {};
    const clnProd = BOOT.products && BOOT.products.cleanser ? BOOT.products.cleanser : {};
    const duoPricePaise = Math.max(0, (sunProd.pricePaise || 129900) + (clnProd.pricePaise || 99900) - DUO_DISC * 100);

    titleEl.textContent = isSyncing ? 'APOTHECARY BAG · SYNCING' : ('APOTHECARY BAG [' + count + ']');

    if (count === 0) {
      contentEl.innerHTML =
        '<div class="min-h-full flex flex-col"><div class="p-8 text-center flex flex-col items-center justify-center flex-1">' +
        '<div class="font-mono text-xs tracking-[0.14em] text-graphite mb-3">YOUR BAG IS EMPTY</div>' +
        '<p class="font-condensed font-bold text-4xl uppercase mb-6">BEGIN WITH THE ESSENTIAL TWO</p>' +
        '<button type="button" data-cart-action="add-duo" class="btn-primary px-6 py-4 text-xs font-semibold mb-3 w-full">ADD THE DAILY DUO — ' + fmtINR(duoPricePaise) + '</button>' +
        '<button type="button" data-cart-action="close" class="btn-secondary px-6 py-3 text-xs w-full">CONTINUE EXPLORING</button>' +
        '</div></div>';
      footerEl.innerHTML = isSyncing ? '<div class="sync-bar" aria-hidden="true"></div>' : '';
      return;
    }

    const grouped = groupCartItems(cartState.items);
    const hasSun = grouped.some(function (g) { return g.handle === 'daily-shield'; });
    const hasCln = grouped.some(function (g) { return g.handle === 'balancing-cleanser'; });
    const bothInStock = Boolean(sunProd.available && clnProd.available);
    const duoUnlocked = hasSun && hasCln;

    let upsellHTML = '';
    if (bothInStock && hasSun && !hasCln && clnProd.variantId) {
      const addonPaise = Math.max(0, (clnProd.pricePaise || 99900) - DUO_DISC * 100);
      const clnThumb = safeImageUrl(clnProd.thumb || '');
      upsellHTML =
        '<div class="mx-5 mt-4 p-4 border border-ink bg-purewhite">' +
        '<div class="flex items-center gap-3 mb-3">' +
        (clnThumb ? '<div class="w-12 h-12 bg-parchment border border-ink shrink-0 overflow-hidden"><img src="' + esc(clnThumb) + '" width="200" height="200" alt="MEDIQUS Balancing Cleanser" class="w-full h-full object-cover"></div>' : '') +
        '<div class="min-w-0">' +
        '<div class="font-mono text-[10px] bg-amberpharma text-purewhite font-bold inline-block px-1.5 py-0.5 tracking-wider mb-1">PAIR STEP 02 // SAVE ₹' + DUO_DISC + '</div>' +
        '<div class="text-sm font-bold truncate">Balancing Cleanser (150 ml)</div>' +
        '<div class="text-xs text-graphite mt-0.5">Completes The Daily Duo (' + fmtINR(duoPricePaise) + ' total)</div>' +
        '</div></div>' +
        '<button type="button" data-cart-action="add-sku" data-variant-id="' + clnProd.variantId + '" class="w-full btn-secondary py-2.5 text-xs font-bold">+ ADD FOR ' + fmtINR(addonPaise) + ' (MRP ' + fmtINR(clnProd.pricePaise) + ')</button>' +
        '</div>';
    } else if (bothInStock && hasCln && !hasSun && sunProd.variantId) {
      const addonPaise = Math.max(0, (sunProd.pricePaise || 129900) - DUO_DISC * 100);
      const sunThumb = safeImageUrl(sunProd.thumb || '');
      upsellHTML =
        '<div class="mx-5 mt-4 p-4 border border-ink bg-purewhite">' +
        '<div class="flex items-center gap-3 mb-3">' +
        (sunThumb ? '<div class="w-12 h-12 bg-parchment border border-ink shrink-0 overflow-hidden"><img src="' + esc(sunThumb) + '" width="200" height="200" alt="MEDIQUS Daily Shield SPF 50+" class="w-full h-full object-cover"></div>' : '') +
        '<div class="min-w-0">' +
        '<div class="font-mono text-[10px] bg-amberpharma text-purewhite font-bold inline-block px-1.5 py-0.5 tracking-wider mb-1">PAIR STEP 01 // SAVE ₹' + DUO_DISC + '</div>' +
        '<div class="text-sm font-bold truncate">Daily Shield SPF 50+ (50 ml)</div>' +
        '<div class="text-xs text-graphite mt-0.5">Completes The Daily Duo (' + fmtINR(duoPricePaise) + ' total)</div>' +
        '</div></div>' +
        '<button type="button" data-cart-action="add-sku" data-variant-id="' + sunProd.variantId + '" class="w-full btn-secondary py-2.5 text-xs font-bold">+ ADD FOR ' + fmtINR(addonPaise) + ' (MRP ' + fmtINR(sunProd.pricePaise) + ')</button>' +
        '</div>';
    }

    const subtotalOriginal = grouped.reduce(function (s, g) { return s + (g.original_line_price || g.final_line_price); }, 0);
    const itemsHTML = grouped.map(function (group) {
      const isSun = group.handle === 'daily-shield';
      const meta = isSun ? sunProd : clnProd;
      const thumb = safeImageUrl(meta.thumb || group.image || '');
      const stepTag = meta.stepTag || '';
      const fmt = meta.format || (group.variant_title || '');
      const atMax = group.quantity >= MAX_QTY;
      const rowBusy = syncingVariantId === group.variant_id;
      const displayLine = group.original_line_price || group.final_line_price;
      return (
        '<div class="p-5 flex gap-4 transition-opacity duration-150 ' + (rowBusy ? 'opacity-60 pointer-events-none' : '') + '">' +
        '<div class="w-16 h-16 bg-linen border border-hairline flex items-center justify-center shrink-0 overflow-hidden">' +
        (thumb ? '<img src="' + esc(thumb) + '" width="200" height="200" alt="' + esc(group.product_title) + '" class="w-full h-full object-cover">' : '') +
        '</div>' +
        '<div class="flex-1 min-w-0">' +
        '<div class="flex justify-between items-start gap-2">' +
        '<div class="min-w-0">' +
        (stepTag ? '<div class="font-mono text-[10px] bg-ink text-parchment inline-block px-1.5 py-0.5 mb-1 font-bold">' + esc(stepTag) + '</div>' : '') +
        '<div class="text-sm font-semibold truncate">' + esc(group.product_title) + '</div>' +
        '<div class="font-mono text-xs text-graphite">' + esc(fmt) + '</div>' +
        '</div>' +
        '<button type="button" data-cart-action="remove" data-variant-id="' + group.variant_id + '" ' + (isSyncing ? 'disabled' : '') + ' class="font-mono text-[11px] text-graphite hover:text-ink underline underline-offset-4 inline-flex items-center justify-center min-h-[36px] px-1 -mr-1">REMOVE</button>' +
        '</div>' +
        '<div class="flex items-center justify-between mt-3">' +
        '<div class="inline-flex items-center border border-ink font-mono text-xs">' +
        '<button type="button" data-cart-action="dec" data-variant-id="' + group.variant_id + '" ' + (isSyncing ? 'disabled' : '') + ' class="min-w-[40px] min-h-[40px] hover:bg-linen" aria-label="Decrease quantity">−</button>' +
        '<span class="min-w-[2.25rem] min-h-[40px] inline-flex items-center justify-center border-x border-ink">' + (rowBusy ? '<span class="sync-dots">···</span>' : group.quantity) + '</span>' +
        '<button type="button" data-cart-action="inc" data-variant-id="' + group.variant_id + '" ' + (isSyncing || atMax ? 'disabled' : '') + ' title="' + (atMax ? 'Maximum ' + MAX_QTY + ' units per product' : 'Increase quantity') + '" class="min-w-[40px] min-h-[40px] hover:bg-linen" aria-label="Increase quantity">+</button>' +
        '</div>' +
        '<div class="price-nums text-right text-sm font-semibold text-ink">' + fmtINR(displayLine) + '</div>' +
        '</div></div></div>'
      );
    }).join('');

    const totalDiscount = cartState.total_discount || 0;
    contentEl.innerHTML =
      '<div class="px-5 py-3.5 border-b border-hairline bg-linen/50">' +
      '<div class="grid grid-cols-2 gap-2 font-mono text-[11px] mb-2">' +
      '<div class="px-2.5 py-1.5 border text-center ' + (hasSun ? 'border-ink bg-ink text-parchment font-semibold' : 'border-hairline bg-parchment text-graphite') + '">01 SHIELD ' + (hasSun ? '✓' : '') + '</div>' +
      '<div class="px-2.5 py-1.5 border text-center ' + (hasCln ? 'border-ink bg-ink text-parchment font-semibold' : 'border-hairline bg-parchment text-graphite') + '">02 WASH ' + (hasCln ? '✓' : '') + '</div>' +
      '</div>' +
      '<div class="font-mono text-[11px] ' + (duoUnlocked ? 'text-olive font-semibold' : 'text-graphite') + '">' +
      (duoUnlocked ? '[✓] DAILY SYSTEM COMPLETE' : 'Add Step ' + (hasSun ? '02 Balancing Cleanser' : '01 Daily Shield') + ' to unlock ₹' + DUO_DISC + ' Duo savings') +
      '</div></div>' +
      '<div class="divide-y divide-hairline">' + itemsHTML + '</div>' +
      upsellHTML +
      '<div class="m-5 p-4 border border-hairline bg-linen/50 space-y-2 font-mono text-xs">' +
      '<div class="flex justify-between text-graphite"><span>SUBTOTAL</span><span>' + fmtINR(subtotalOriginal) + '</span></div>' +
      (totalDiscount > 0 ? '<div class="flex justify-between text-olive font-semibold"><span>DAILY DUO SAVINGS</span><span>−' + fmtINR(totalDiscount) + '</span></div>' : '') +
      '<div class="flex justify-between text-graphite"><span>EXPRESS SHIPPING</span><span class="text-olive">FREE</span></div>' +
      '</div>';

    const cartActionPath = safeRoutePath(BOOT.routes && BOOT.routes.cart, '/cart');
    footerEl.innerHTML =
      (isSyncing ? '<div class="sync-bar" aria-hidden="true"></div>' : '') +
      '<div class="flex justify-between items-baseline font-mono mb-3.5">' +
      '<span class="text-xs tracking-wider text-ink font-semibold">TOTAL</span>' +
      '<span class="price-nums text-base font-semibold text-ink">' + (isSyncing ? '<span class="sync-dots">···</span>' : fmtINR(cartState.total_price)) + '</span>' +
      '</div>' +
      '<form action="' + esc(cartActionPath) + '" method="post" novalidate class="m-0">' +
      '<button type="submit" name="checkout" data-cart-action="checkout" ' + (isSyncing ? 'disabled' : '') + ' class="w-full btn-checkout gokwik-checkout py-4 text-xs font-semibold text-center block ' + (isSyncing ? 'pointer-events-none opacity-60' : '') + '">' + (isSyncing ? 'UPDATING BAG...' : 'PROCEED TO CHECKOUT') + '</button>' +
      '</form>' +
      '<div class="mt-2.5 text-center font-mono text-[11px] text-graphite">UPI, Cards &amp; NetBanking · Dispatches within 24 hrs</div>';
  }

  window.mqOpenCart = async function () {
    const drawer = document.getElementById('cart-drawer');
    const backdrop = document.getElementById('cart-backdrop');
    if (!drawer || !backdrop) return;
    returnFocusEl = document.activeElement;
    drawer.inert = false;
    backdrop.classList.remove('opacity-0', 'pointer-events-none');
    drawer.classList.remove('translate-x-full');
    document.documentElement.classList.add('drawer-open');
    document.body.style.overflow = 'hidden';
    isSyncing = true;
    renderDrawer();
    drawer.focus();
    try { await refreshCart(); } finally {
      isSyncing = false;
      renderDrawer();
    }
  };

  window.mqCloseCart = function () {
    const drawer = document.getElementById('cart-drawer');
    const backdrop = document.getElementById('cart-backdrop');
    if (!drawer || !backdrop) return;
    backdrop.classList.add('opacity-0', 'pointer-events-none');
    drawer.classList.add('translate-x-full');
    document.documentElement.classList.remove('drawer-open');
    document.body.style.overflow = '';
    drawer.inert = true;
    if (returnFocusEl && returnFocusEl.focus) returnFocusEl.focus();
  };

  async function postCart(path, body) {
    const safePath = safeRoutePath(path, '/cart/change.js');
    const res = await fetch(safePath, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error('Cart request failed');
    return res.json();
  }

  window.mqStepPdpQty = function (delta) {
    const next = pdpQty + Number(delta || 0);
    if (next > MAX_QTY) {
      window.mqShowToast('MAX ' + MAX_QTY + ' UNITS PER PRODUCT');
      return pdpQty;
    }
    pdpQty = Math.max(1, Math.min(MAX_QTY, next));
    const el = document.getElementById('pdp-qty-val');
    if (el) el.textContent = String(pdpQty);
    return pdpQty;
  };

  window.mqAddPdpToCart = function (variantId, btn) {
    return window.mqAddToCart(variantId, pdpQty, btn);
  };

  window.mqAddToCart = function (variantId, qty, btn) {
    const vid = Number(variantId);
    if (!vid) { window.mqShowToast('PRODUCT UNAVAILABLE'); return; }
    const orig = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.textContent = 'ADDING...'; }
    return enqueueCartOp(async function () {
      try {
        await refreshCart();
        const curQty = getVariantQty(vid);
        if (curQty >= MAX_QTY) {
          window.mqShowToast('MAX ' + MAX_QTY + ' UNITS PER PRODUCT');
          await window.mqOpenCart();
          return;
        }
        const addQty = Math.min(qty || 1, MAX_QTY - curQty);
        await postCart(safeRoutePath(BOOT.routes && BOOT.routes.cartAdd, '/cart/add') + '.js', {
          items: [{ id: vid, quantity: addQty }]
        });
        await refreshCart();
        await window.mqOpenCart();
      } catch (e) {
        window.mqShowToast('COULD NOT ADD TO BAG');
      } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = orig; }
      }
    });
  };

  window.mqAddDailyDuo = function (btn) {
    const sun = BOOT.products && BOOT.products.sunscreen;
    const cln = BOOT.products && BOOT.products.cleanser;
    if (!sun || !cln) return;
    if (!sun.available && !cln.available) { window.mqOpenWaitlist('daily-duo'); return; }
    if (!sun.available && cln.available) return window.mqAddToCart(cln.variantId, 1, btn);
    if (!cln.available && sun.available) return window.mqAddToCart(sun.variantId, 1, btn);

    const orig = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.textContent = 'ADDING DUO...'; }
    return enqueueCartOp(async function () {
      try {
        await refreshCart();
        const toAdd = [];
        if (getVariantQty(sun.variantId) === 0) toAdd.push({ id: sun.variantId, quantity: 1 });
        if (getVariantQty(cln.variantId) === 0) toAdd.push({ id: cln.variantId, quantity: 1 });
        if (toAdd.length > 0) {
          await postCart(safeRoutePath(BOOT.routes && BOOT.routes.cartAdd, '/cart/add') + '.js', { items: toAdd });
          await refreshCart();
        } else {
          window.mqShowToast('THE DAILY DUO IS ALREADY IN YOUR BAG');
        }
        await window.mqOpenCart();
      } catch (e) {
        window.mqShowToast('COULD NOT ADD DAILY DUO');
      } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = orig; }
      }
    });
  };

  function stepSkuQty(variantId, delta) {
    const vid = Number(variantId);
    return enqueueCartOp(async function () {
      const grouped = groupCartItems(cartState.items);
      const group = grouped.find(function (g) { return g.variant_id === vid; });
      if (!group) return;
      if (delta > 0 && group.quantity >= MAX_QTY) {
        window.mqShowToast('MAX ' + MAX_QTY + ' UNITS PER PRODUCT');
        return;
      }

      isSyncing = true;
      syncingVariantId = vid;
      renderDrawer();

      try {
        if (group.quantity + delta <= 0) {
          await removeSku(vid);
          return;
        }
        const targetLine = delta < 0 ? group.lines[group.lines.length - 1] : group.lines[0];
        cartState = await postCart(safeRoutePath(BOOT.routes && BOOT.routes.cartChange, '/cart/change') + '.js', {
          id: targetLine.key,
          quantity: Math.max(0, targetLine.quantity + delta)
        });
        updateBadges();
      } catch (e) {
        window.mqShowToast('COULD NOT UPDATE YOUR BAG');
        await refreshCart();
      } finally {
        isSyncing = false;
        syncingVariantId = null;
        renderDrawer();
      }
    });
  }

  async function removeSku(vid) {
    const grouped = groupCartItems(cartState.items);
    const group = grouped.find(function (g) { return g.variant_id === vid; });
    if (!group) return;
    const updates = {};
    group.lines.forEach(function (l) { updates[l.key] = 0; });
    cartState = await postCart(safeRoutePath(BOOT.routes && BOOT.routes.cartUpdate, '/cart/update') + '.js', { updates: updates });
    updateBadges();
    lastRemoved = { variantId: vid, qty: group.quantity, title: group.product_title };
    window.mqShowToast('REMOVED ' + group.product_title.toUpperCase(), {
      actionLabel: '[UNDO]',
      onAction: function () {
        if (!lastRemoved) return;
        const r = lastRemoved;
        lastRemoved = null;
        window.mqAddToCart(r.variantId, r.qty);
      }
    });
  }

  function handleDrawerClick(e) {
    const target = e.target.closest('[data-cart-action]');
    if (!target) return;
    const action = target.getAttribute('data-cart-action');
    const vid = Number(target.getAttribute('data-variant-id'));
    if (action === 'close') { window.mqCloseCart(); }
    else if (action === 'add-duo') { window.mqAddDailyDuo(target); }
    else if (action === 'add-sku' && vid) { window.mqAddToCart(vid, 1, target); }
    else if (action === 'inc' && vid) { stepSkuQty(vid, 1); }
    else if (action === 'dec' && vid) { stepSkuQty(vid, -1); }
    else if (action === 'remove' && vid) {
      enqueueCartOp(async function () {
        isSyncing = true;
        syncingVariantId = vid;
        renderDrawer();
        try { await removeSku(vid); } catch (err) {
          window.mqShowToast('COULD NOT REMOVE ITEM');
          await refreshCart();
        } finally {
          isSyncing = false;
          syncingVariantId = null;
          renderDrawer();
        }
      });
    } else if (action === 'checkout') {
      if (isSyncing) { e.preventDefault(); return; }
      const origText = target.textContent;
      target.textContent = 'OPENING CHECKOUT...';
      const footer = document.getElementById('drawer-footer');
      if (footer && !footer.querySelector('.sync-bar')) {
        footer.insertAdjacentHTML('afterbegin', '<div class="sync-bar" aria-hidden="true"></div>');
      }
      if (window.gokwikSdk && typeof window.gokwikSdk.initCheckout === 'function' && window.merchantInfo) {
        e.preventDefault();
        try {
          window.gokwikSdk.initCheckout(window.merchantInfo);
        } catch (err) {
          window.location.assign('/checkout');
        }
      }
      setTimeout(function () {
        if (target && target.isConnected) target.textContent = origText;
        const bar = footer && footer.querySelector('.sync-bar');
        if (bar && !isSyncing) bar.remove();
      }, 2500);
    }
  }

  window.mqToggleMobileMenu = function () {
    const menu = document.getElementById('mobile-menu');
    if (menu) menu.classList.toggle('hidden');
  };

  window.mqShowToast = function (msg, opts) {
    const toast = document.getElementById('toast');
    const msgEl = document.getElementById('toast-msg');
    const actEl = document.getElementById('toast-action');
    if (!toast || !msgEl || !actEl) return;
    msgEl.textContent = msg;
    if (opts && opts.actionLabel && typeof opts.onAction === 'function') {
      actEl.textContent = opts.actionLabel;
      actEl.classList.remove('hidden');
      actEl.onclick = function () { toast.classList.add('opacity-0', 'pointer-events-none'); opts.onAction(); };
    } else {
      actEl.classList.add('hidden');
      actEl.onclick = null;
    }
    toast.classList.remove('opacity-0', 'pointer-events-none');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.add('opacity-0', 'pointer-events-none'); }, 3800);
  };

  /* PDP Mobile Carousel */
  const SLIDE_META = [
    { tag: 'FIG 01 / THE VESSEL', slot: 'fig-01', bg: 'bg-parchment' },
    { tag: 'FIG 02 / TEXTURE ARCHITECTURE', slot: 'fig-02', bg: 'bg-linen' },
    { tag: 'FIG 03 / REAL-SKIN & CLIMATE PROOF', slot: 'fig-03', bg: 'bg-parchment' },
    { tag: 'FIG 04 / CLINICAL VERIFICATION DOSSIER', slot: 'fig-04', bg: 'bg-linen' }
  ];

  window.mqSetSlide = function (val, isDelta) {
    slideIdx = isDelta ? (slideIdx + val + 4) % 4 : (val + 4) % 4;
    const frame = document.getElementById('pdp-mobile-frame');
    const tag = document.getElementById('pdp-mobile-tag');
    const counter = document.getElementById('pdp-mobile-counter');
    const meta = SLIDE_META[slideIdx];
    if (frame) {
      frame.setAttribute('data-shopify-media-slot', meta.slot);
      frame.classList.remove('bg-parchment', 'bg-linen');
      frame.classList.add(meta.bg);
    }
    if (tag) tag.textContent = meta.tag;
    if (counter) counter.textContent = '0' + (slideIdx + 1) + ' / 04';
    document.querySelectorAll('[data-pdp-slide]').forEach(function (el) {
      el.classList.toggle('hidden', Number(el.getAttribute('data-pdp-slide')) !== slideIdx);
    });
    document.querySelectorAll('[data-pdp-dot]').forEach(function (el) {
      const active = Number(el.getAttribute('data-pdp-dot')) === slideIdx;
      el.classList.toggle('bg-ink', active);
      el.classList.toggle('bg-hairline', !active);
    });
  };

  window.mqGalleryTouchStart = function (e) {
    if (!e.touches || e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  };
  window.mqGalleryTouchEnd = function (e) {
    if (!e.changedTouches || !e.changedTouches.length) return;
    const dx = e.changedTouches[0].clientX - touchStartX;
    const dy = e.changedTouches[0].clientY - touchStartY;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) {
      window.mqSetSlide(dx < 0 ? 1 : -1, true);
    }
  };

  window.mqToggleAccordion = function (btn) {
    const group = btn.closest('[data-mq-accordion-group]');
    const body = btn.nextElementSibling;
    const isOpen = btn.getAttribute('aria-expanded') === 'true';
    if (group) {
      group.querySelectorAll('button[aria-expanded]').forEach(function (b) {
        b.setAttribute('aria-expanded', 'false');
        const ic = b.querySelector('[data-acc-icon]');
        if (ic) ic.textContent = '[+]';
        if (b.nextElementSibling) b.nextElementSibling.classList.add('hidden');
      });
    }
    if (!isOpen && body) {
      btn.setAttribute('aria-expanded', 'true');
      const ic = btn.querySelector('[data-acc-icon]');
      if (ic) ic.textContent = '[−]';
      body.classList.remove('hidden');
    }
  };

  window.mqSetSkinTone = function (tone, btn) {
    const copy = {
      III: 'Fitzpatrick III (Light–Medium): Invisible satin-matte in 40 sec. Zero chalkiness around eyebrows or facial hair.',
      IV: 'Fitzpatrick IV (Olive–Wheat): True 0% grey cast in direct Indian sunlight & 38°C+ humidity. Zero pilling on reapplication.',
      V: 'Fitzpatrick V (Deep–Rich): Zero purple or ashy undertone in daylight or flash. Breathable, non-greasy finish.'
    };
    document.querySelectorAll('[data-tone-btn]').forEach(function (b) {
      const active = b === btn;
      b.classList.toggle('border-brass', active);
      b.classList.toggle('bg-[#24201C]', active);
      b.classList.toggle('border-parchment/30', !active);
      b.classList.toggle('bg-ink', !active);
      var lbl = b.querySelector('.font-bold');
      if (lbl) lbl.classList.toggle('text-brass', active);
    });
    const out = document.getElementById('skin-tone-verdict');
    if (out && copy[tone]) out.textContent = copy[tone];
  };

  window.mqCheckPincode = function (ev) {
    ev.preventDefault();
    const input = document.getElementById('pdp-pin');
    const out = document.getElementById('pin-result');
    if (!input || !out) return;
    const pin = input.value.replace(/\D/g, '');
    const span = out.querySelector('span') || out;
    if (!/^[1-9][0-9]{5}$/.test(pin)) {
      span.textContent = 'Enter a valid 6-digit pincode.';
      return;
    }
    try { localStorage.setItem('mdq_pin_v1', pin); } catch (e) {}
    const p2 = pin.slice(0, 2);
    let minD = 3, maxD = 5;
    if (['36', '37', '38', '39'].includes(p2)) { minD = 1; maxD = 2; }
    else if (['11', '12', '40', '41', '50', '56', '60', '70'].includes(p2)) { minD = 2; maxD = 4; }
    else if (['18', '19', '74', '78', '79'].includes(p2)) { minD = 5; maxD = 8; }

    function addWorkdays(d, n) {
      const x = new Date(d);
      while (n > 0) { x.setDate(x.getDate() + 1); if (x.getDay() !== 0) n--; }
      return x;
    }
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(now);
    const map = Object.fromEntries(parts.map(function (p) { return [p.type, Number(p.value)]; }));
    const istDate = new Date(map.year, map.month - 1, map.day);
    const sameDay = map.hour < 14 && istDate.getDay() !== 0;
    const dispatch = sameDay ? istDate : addWorkdays(istDate, 1);
    const fmt = function (d) { return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }); };
    span.innerHTML = '<strong class="text-ink">Free express delivery ' + fmt(addWorkdays(dispatch, minD)) + ' – ' + fmt(addWorkdays(dispatch, maxD)) + '</strong> to ' + esc(pin) + '. ' + (sameDay ? 'Order before 2 PM IST for same-day dispatch.' : 'Ships next working day.');
  };

  window.mqOpenLabModal = function () {
    const el = document.getElementById('lab-report-modal');
    if (el) { returnFocusEl = document.activeElement; el.classList.remove('hidden'); }
  };
  window.mqCloseLabModal = function () {
    const el = document.getElementById('lab-report-modal');
    if (el) { el.classList.add('hidden'); if (returnFocusEl && returnFocusEl.focus) returnFocusEl.focus(); }
  };
  window.mqOpenWaitlist = function (handle) {
    const wl = document.getElementById('waitlist-modal');
    if (!wl) return;
    returnFocusEl = document.activeElement;
    const itemInput = document.getElementById('wl-item');
    const bodyInput = document.getElementById('wl-body');
    const emailInput = document.getElementById('wl-email');
    if (itemInput) itemInput.value = handle;
    if (bodyInput) bodyInput.value = 'Restock alert requested for: ' + (handle || 'daily-duo');
    wl.classList.remove('hidden');
    if (emailInput) emailInput.focus();
  };
  window.mqCloseWaitlist = function () {
    const wl = document.getElementById('waitlist-modal');
    if (wl) { wl.classList.add('hidden'); if (returnFocusEl && returnFocusEl.focus) returnFocusEl.focus(); }
  };
  function syncShopifyPrivacyConsent(choice) {
    var allow = choice === 'all';
    var payload = {
      analytics: allow,
      marketing: allow,
      preferences: allow
    };
    try {
      document.dispatchEvent(new CustomEvent('mediqus:consent', {
        detail: { choice: choice, analytics: allow, marketing: allow, preferences: allow }
      }));
    } catch (e) {}

    if (!window.Shopify) return;
    function applyConsent() {
      if (window.Shopify && window.Shopify.customerPrivacy && typeof window.Shopify.customerPrivacy.setTrackingConsent === 'function') {
        window.Shopify.customerPrivacy.setTrackingConsent(payload, function () {});
      }
    }
    if (window.Shopify.customerPrivacy && typeof window.Shopify.customerPrivacy.setTrackingConsent === 'function') {
      applyConsent();
    } else if (typeof window.Shopify.loadFeatures === 'function') {
      window.Shopify.loadFeatures([{ name: 'consent-tracking-api', version: '0.1' }], function (err) {
        if (!err) applyConsent();
      });
    }
  }

  window.mqHasAnalyticsConsent = function () {
    try { return localStorage.getItem('mdq_cookie') === 'all'; } catch (e) { return false; }
  };
  window.mqShowCookieBanner = function () { const el = document.getElementById('cookie-banner'); if (el) el.classList.remove('hidden'); };
  window.mqSetCookieConsent = function (v) {
    var choice = v === 'all' ? 'all' : 'essential';
    try { localStorage.setItem('mdq_cookie', choice); } catch (e) {}
    syncShopifyPrivacyConsent(choice);
    const el = document.getElementById('cookie-banner');
    if (el) el.classList.add('hidden');
  };

  function handleScroll() {
    const chrome = document.getElementById('site-top-chrome');
    if (chrome) {
      if (window.scrollY > 48) chrome.classList.add('is-compact');
      else if (window.scrollY <= 12) chrome.classList.remove('is-compact');
    }
    const bar = document.getElementById('sticky-cro-bar');
    if (bar) {
      const stickyAt = window.innerWidth < 1024 ? 160 : 480;
      if (window.scrollY < stickyAt) bar.classList.add('translate-y-full', 'opacity-0', 'pointer-events-none');
      else bar.classList.remove('translate-y-full', 'opacity-0', 'pointer-events-none');
    }
  }
  window.addEventListener('scroll', handleScroll, { passive: true });
  document.addEventListener('keydown', function (e) {
    const lab = document.getElementById('lab-report-modal');
    const wl = document.getElementById('waitlist-modal');
    const drawer = document.getElementById('cart-drawer');
    if (e.key === 'Escape') { window.mqCloseLabModal(); window.mqCloseWaitlist(); window.mqCloseCart(); return; }
    if (lab && !lab.classList.contains('hidden')) trapFocus(lab, e);
    else if (wl && !wl.classList.contains('hidden')) trapFocus(wl, e);
    else if (drawer && !drawer.inert) trapFocus(drawer, e);
  });

  document.addEventListener('click', function (e) {
    const backdropEl = e.target.closest('[data-mq-backdrop]');
    if (backdropEl && e.target === backdropEl) {
      const kind = backdropEl.getAttribute('data-mq-backdrop');
      if (kind === 'waitlist') window.mqCloseWaitlist();
      else if (kind === 'lab') window.mqCloseLabModal();
      return;
    }

    const trigger = e.target.closest('[data-mq-action]');
    if (!trigger) return;
    const action = trigger.getAttribute('data-mq-action');
    if (action === 'add-duo') { window.mqAddDailyDuo(trigger); }
    else if (action === 'add-sku') { window.mqAddToCart(Number(trigger.getAttribute('data-variant-id')), Number(trigger.getAttribute('data-qty') || 1), trigger); }
    else if (action === 'add-pdp') { window.mqAddPdpToCart(Number(trigger.getAttribute('data-variant-id')), trigger); }
    else if (action === 'step-pdp-qty') { window.mqStepPdpQty(Number(trigger.getAttribute('data-delta'))); }
    else if (action === 'open-cart') { window.mqOpenCart(); }
    else if (action === 'close-cart') { window.mqCloseCart(); }
    else if (action === 'toggle-menu') { window.mqToggleMobileMenu(); }
    else if (action === 'open-lab') { window.mqOpenLabModal(); }
    else if (action === 'close-lab') { window.mqCloseLabModal(); }
    else if (action === 'open-waitlist') { window.mqOpenWaitlist(trigger.getAttribute('data-handle') || ''); }
    else if (action === 'close-waitlist') { window.mqCloseWaitlist(); }
    else if (action === 'show-cookie') { window.mqShowCookieBanner(); }
    else if (action === 'cookie-consent') { window.mqSetCookieConsent(trigger.getAttribute('data-consent')); }
    else if (action === 'slide-step') { window.mqSetSlide(Number(trigger.getAttribute('data-delta')), true); }
    else if (action === 'slide-to') { window.mqSetSlide(Number(trigger.getAttribute('data-slide-idx')), false); }
    else if (action === 'toggle-acc') { window.mqToggleAccordion(trigger); }
    else if (action === 'set-tone') { window.mqSetSkinTone(trigger.getAttribute('data-tone-btn'), trigger); }
    else if (action === 'cycle-reel') { window.mqCycleMediaReel(trigger); }
    else if (action === 'showcase-step') { window.mqSetShowcaseStep(Number(trigger.getAttribute('data-step'))); }
    else if (action === 'toggle-recover') { window.mqToggleRecover(trigger.getAttribute('data-recover-show') === 'true'); }
    else if (action === 'toggle-new-address') { const p = document.getElementById('address-new-panel'); if (p) p.classList.toggle('hidden'); }
    else if (action === 'toggle-edit-address') { const p = document.getElementById('address-edit-' + trigger.getAttribute('data-address-id')); if (p) p.classList.toggle('hidden'); }
  });

  document.addEventListener('submit', function (e) {
    const form = e.target.closest('[data-mq-submit]');
    if (!form) return;
    const kind = form.getAttribute('data-mq-submit');
    if (kind === 'pincode') window.mqCheckPincode(e);
  });

  function setReelBeat(stage, beatIdx) {
    if (!stage) return;
    stage.setAttribute('data-reel-idx', String(beatIdx));
    const cap = stage.querySelector('[data-reel-caption]');
    if (cap) cap.textContent = stage.getAttribute('data-caption-' + beatIdx) || '';
    const prog = stage.querySelector('[data-reel-progress]');
    if (prog) prog.style.width = beatIdx === 0 ? '0%' : (beatIdx === 1 ? '50%' : '100%');
    stage.querySelectorAll('[data-reel-frame]').forEach(function (img) {
      const match = Number(img.getAttribute('data-reel-frame')) === beatIdx;
      img.classList.toggle('opacity-100', match);
      img.classList.toggle('opacity-0', !match);
      img.classList.toggle('is-current', match);
    });
  }

  function startMediaReel(stage) {
    if (!stage || stage._mqTimer) return;
    const vid = stage.querySelector('[data-reel-video]');
    if (vid && vid.querySelector('source')) {
      vid.classList.remove('opacity-0');
      vid.classList.add('opacity-100');
      vid.play().catch(function () {});
      return;
    }
    stage.classList.add('is-playing');
    setReelBeat(stage, 1);
    stage._mqTimer = setInterval(function () {
      const cur = Number(stage.getAttribute('data-reel-idx') || '0');
      setReelBeat(stage, cur === 1 ? 2 : 1);
    }, 2300);
  }

  function stopMediaReel(stage) {
    if (!stage) return;
    if (stage._mqTimer) {
      clearInterval(stage._mqTimer);
      stage._mqTimer = null;
    }
    stage.classList.remove('is-playing');
    const vid = stage.querySelector('[data-reel-video]');
    if (vid) {
      vid.pause();
      vid.classList.remove('opacity-100');
      vid.classList.add('opacity-0');
    }
    setReelBeat(stage, 0);
  }

  window.mqCycleMediaReel = function (btn) {
    const stage = btn && btn.closest('[data-mq-reel]');
    if (!stage) return;
    if (stage._mqTimer) {
      clearInterval(stage._mqTimer);
      stage._mqTimer = null;
    }
    const next = (Number(stage.getAttribute('data-reel-idx') || '0') + 1) % 3;
    stage._mqManual = next > 0;
    stage.classList.toggle('is-playing', next > 0);
    setReelBeat(stage, next);
  };

  function initMediaReels() {
    document.querySelectorAll('[data-mq-reel]').forEach(function (stage) {
      const link = stage.querySelector('a');
      if (link) {
        link.addEventListener('pointerenter', function (e) {
          if (e.pointerType !== 'touch' && window.matchMedia('(hover: hover)').matches) {
            stage._mqManual = false;
            startMediaReel(stage);
          }
        });
      }
      stage.addEventListener('mouseleave', function () {
        if (!stage._mqManual) stopMediaReel(stage);
      });
    });
  }

  window.mqSetShowcaseStep = function (stepIdx) {
    document.querySelectorAll('[data-mq-action="showcase-step"]').forEach(function (btn) {
      const active = Number(btn.getAttribute('data-step')) === stepIdx;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('bg-parchment', active);
      btn.classList.toggle('text-ink', active);
      btn.classList.toggle('font-bold', active);
      btn.classList.toggle('bg-ink', !active);
      btn.classList.toggle('text-parchment/85', !active);
    });
    document.querySelectorAll('[data-showcase-card]').forEach(function (card) {
      const active = Number(card.getAttribute('data-showcase-card')) === stepIdx;
      card.classList.toggle('hidden', !active);
      card.classList.toggle('flex', active);
    });
  };

  function bindVideoReveal(vid) {
    if (!vid || vid._mqRevealBound) return;
    vid._mqRevealBound = true;
    const reveal = function () {
      if (vid.readyState >= 2) {
        vid.classList.remove('opacity-0');
        vid.classList.add('opacity-100');
      }
    };
    vid.addEventListener('playing', reveal);
    vid.addEventListener('canplay', reveal);
    vid.addEventListener('error', function () {
      vid.classList.remove('opacity-100');
      vid.classList.add('opacity-0');
    });
  }

  function setAutoTab(wrap, idx) {
    const tabs = wrap.querySelectorAll('[data-mq-tab]');
    const frames = wrap.querySelectorAll('[data-tab-frame]');
    tabs.forEach(function (t) {
      const active = Number(t.getAttribute('data-mq-tab')) === idx;
      t.classList.toggle('is-active', active);
      const bar = t.querySelector('[data-tab-bar]');
      if (bar && active) {
        bar.style.animation = 'none';
        void bar.offsetWidth;
        bar.style.animation = '';
      }
    });
    frames.forEach(function (f) {
      const match = Number(f.getAttribute('data-tab-frame')) === idx;
      f.classList.toggle('opacity-100', match);
      f.classList.toggle('opacity-0', !match);
      f.classList.toggle('pointer-events-none', !match);
      const vid = f.tagName === 'VIDEO' ? f : f.querySelector('video');
      if (vid) {
        bindVideoReveal(vid);
        if (match) {
          if (vid.readyState === 0) vid.load();
          vid.play().catch(function () {});
        } else {
          vid.pause();
        }
      }
    });
    wrap.setAttribute('data-tab-current', String(idx));
  }

  function initAutoTabs() {
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.querySelectorAll('[data-mq-auto-tabs]').forEach(function (wrap) {
      const tabs = wrap.querySelectorAll('[data-mq-tab]');
      if (!tabs.length) return;
      const ms = Number(wrap.getAttribute('data-tab-interval')) || 4500;
      let timer = null;
      const startLoop = function () {
        if (reduced || timer) return;
        timer = setInterval(function () {
          const cur = Number(wrap.getAttribute('data-tab-current') || '0');
          setAutoTab(wrap, (cur + 1) % tabs.length);
        }, ms);
      };
      tabs.forEach(function (tab) {
        tab.addEventListener('click', function () {
          if (timer) { clearInterval(timer); timer = null; }
          setAutoTab(wrap, Number(tab.getAttribute('data-mq-tab')));
          startLoop();
        });
      });
      setAutoTab(wrap, 0);
      startLoop();
    });
  }

  window.mqToggleRecover = function (show) {
    const login = document.getElementById('customer-login-panel');
    const recover = document.getElementById('customer-recover-panel');
    if (login) login.classList.toggle('hidden', show);
    if (recover) recover.classList.toggle('hidden', !show);
  };

  document.addEventListener('DOMContentLoaded', function () {
    const gfonts = document.getElementById('mq-gfonts-css');
    if (gfonts && gfonts.media !== 'all') gfonts.media = 'all';
    initMediaReels();
    initAutoTabs();
    if (window.location.hash === '#recover') window.mqToggleRecover(true);
    const drawer = document.getElementById('cart-drawer');
    if (drawer) drawer.addEventListener('click', handleDrawerClick);
    document.querySelectorAll('[data-mq-touch-gallery]').forEach(function (stage) {
      stage.addEventListener('touchstart', window.mqGalleryTouchStart, { passive: true });
      stage.addEventListener('touchend', window.mqGalleryTouchEnd, { passive: true });
    });
    const policySelect = document.getElementById('policy-select');
    if (policySelect) {
      policySelect.addEventListener('change', function () {
        if (/^\/pages\/[a-z0-9-]+$/.test(this.value)) window.location.assign(this.value);
      });
    }
    updateBadges();
    handleScroll();
    if (window.location.search.indexOf('contact_posted=true') !== -1) {
      window.mqShowToast('RESTOCK NOTIFICATION REGISTERED');
    }
    try {
      const consent = localStorage.getItem('mdq_cookie');
      if (consent === 'all' || consent === 'essential') {
        syncShopifyPrivacyConsent(consent);
      } else {
        window.mqShowCookieBanner();
      }
      const savedPin = localStorage.getItem('mdq_pin_v1');
      const pinEl = document.getElementById('pdp-pin');
      if (savedPin && /^[1-9][0-9]{5}$/.test(savedPin) && pinEl) pinEl.value = savedPin;
    } catch (e) {}
  });
})();

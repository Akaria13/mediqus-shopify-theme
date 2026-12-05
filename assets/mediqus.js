(function () {
  const BOOT = window.MEDIQUS_BOOT || {};
  const MAX_QTY = BOOT.maxQtyPerSku || 5;
  const DUO_DISC = BOOT.duoDiscountInr || 199;

  let cartState = BOOT.cart || { items: [], item_count: 0, total_price: 0, total_discount: 0 };
  let slideIdx = 0;
  let touchStartX = 0;
  let touchStartY = 0;
  let toastTimer = null;
  let lastRemoved = null;
  let returnFocusEl = null;

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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

  document.addEventListener('input', function (e) {
    const t = e.target;
    if (!t || !t.getAttribute) return;
    const kind = t.getAttribute('data-fmt');
    if (kind === 'phone') t.value = fmtPhone(t.value);
    else if (kind === 'pin') t.value = t.value.replace(/\D/g, '').slice(0, 6);
  });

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
  }

  async function refreshCart() {
    const res = await fetch((BOOT.routes && BOOT.routes.cart ? BOOT.routes.cart : '/cart') + '.js', {
      headers: { Accept: 'application/json' }
    });
    if (res.ok) {
      cartState = await res.json();
      updateBadges();
    }
    return cartState;
  }

  function renderDrawer() {
    const titleEl = document.getElementById('drawer-title');
    const badgeEl = document.getElementById('drawer-step-badge');
    const contentEl = document.getElementById('drawer-content');
    const footerEl = document.getElementById('drawer-footer');
    if (!titleEl || !contentEl || !footerEl) return;

    const count = cartState.item_count || 0;
    titleEl.textContent = 'APOTHECARY BAG [' + count + ']';
    if (badgeEl) badgeEl.textContent = count > 0 ? 'READY FOR CHECKOUT' : 'EMPTY';

    if (count === 0) {
      contentEl.innerHTML =
        '<div class="min-h-full flex flex-col"><div class="p-8 text-center flex flex-col items-center justify-center flex-1">' +
        '<div class="font-mono text-xs tracking-widest text-graphite mb-3">YOUR APOTHECARY BAG IS EMPTY</div>' +
        '<p class="font-serif text-3xl mb-6">Begin with The Essential Two.</p>' +
        '<button type="button" onclick="mqAddDailyDuo(this)" class="btn-primary px-6 py-4 text-xs font-semibold mb-3 w-full">ADD THE DAILY DUO — ₹2,099</button>' +
        '<button type="button" onclick="mqCloseCart()" class="btn-secondary px-6 py-3 text-xs w-full">CONTINUE EXPLORING</button>' +
        '</div></div>';
      footerEl.innerHTML = '';
      return;
    }

    const items = cartState.items || [];
    const sunProd = BOOT.products && BOOT.products.sunscreen ? BOOT.products.sunscreen : {};
    const clnProd = BOOT.products && BOOT.products.cleanser ? BOOT.products.cleanser : {};
    const hasSun = items.some(function (i) { return i.handle === 'daily-shield'; });
    const hasCln = items.some(function (i) { return i.handle === 'balancing-cleanser'; });
    const duoUnlocked = hasSun && hasCln;

    let upsellHTML = '';
    if (hasSun && !hasCln && clnProd.variantId && clnProd.available) {
      upsellHTML =
        '<div class="mx-5 mt-4 p-4 border border-ink bg-linen">' +
        '<div class="font-mono text-xs text-amberpharma font-semibold tracking-wider mb-1">GOES WELL WITH · SAVE EXTRA ₹' + DUO_DISC + '</div>' +
        '<div class="text-sm font-semibold">Add full-size Balancing Cleanser (150 ml)</div>' +
        '<div class="text-xs text-graphite mt-1 mb-3">Unlocks Daily Duo pricing (₹2,099 total) automatically.</div>' +
        '<button type="button" onclick="mqAddToCart(' + clnProd.variantId + ', 1, this)" class="w-full btn-primary py-2.5 text-xs font-semibold">+ ADD BALANCING CLEANSER — ₹800 (INSTEAD OF ₹999)</button>' +
        '</div>';
    } else if (hasCln && !hasSun && sunProd.variantId && sunProd.available) {
      upsellHTML =
        '<div class="mx-5 mt-4 p-4 border border-ink bg-linen">' +
        '<div class="font-mono text-xs text-amberpharma font-semibold tracking-wider mb-1">GOES WELL WITH · SAVE EXTRA ₹' + DUO_DISC + '</div>' +
        '<div class="text-sm font-semibold">Add full-size Daily Shield SPF 50+ (50 ml)</div>' +
        '<div class="text-xs text-graphite mt-1 mb-3">Unlocks Daily Duo pricing (₹2,099 total) automatically.</div>' +
        '<button type="button" onclick="mqAddToCart(' + sunProd.variantId + ', 1, this)" class="w-full btn-primary py-2.5 text-xs font-semibold">+ ADD DAILY SHIELD — ₹1,100 (INSTEAD OF ₹1,299)</button>' +
        '</div>';
    }

    let itemsHTML = items.map(function (item) {
      const isSun = item.handle === 'daily-shield';
      const meta = isSun ? sunProd : clnProd;
      const thumb = meta.thumb || item.image || '';
      const stepTag = meta.stepTag || '';
      const fmt = meta.format || (item.variant_title || '');
      const atMax = item.quantity >= MAX_QTY;
      return (
        '<div class="p-5 flex gap-4">' +
        '<div class="w-16 h-16 bg-linen border border-hairline flex items-center justify-center shrink-0 overflow-hidden">' +
        (thumb ? '<img src="' + esc(thumb) + '" width="200" height="200" alt="' + esc(item.product_title) + '" class="w-full h-full object-cover">' : '') +
        '</div>' +
        '<div class="flex-1 min-w-0">' +
        '<div class="flex justify-between items-start gap-2">' +
        '<div>' +
        (stepTag ? '<div class="font-mono text-xs text-amberpharma">' + esc(stepTag) + '</div>' : '') +
        '<div class="text-sm font-semibold truncate">' + esc(item.product_title) + '</div>' +
        '<div class="font-mono text-xs text-graphite">' + esc(fmt) + '</div>' +
        '</div>' +
        '<button type="button" onclick="mqChangeLine(\'' + esc(item.key) + '\', 0, ' + item.variant_id + ', ' + item.quantity + ', \'' + esc(item.product_title) + '\')" class="font-mono text-xs text-graphite hover:text-ink underline inline-flex items-center justify-center min-h-[44px] min-w-[44px] -m-2">REMOVE</button>' +
        '</div>' +
        '<div class="flex items-center justify-between mt-3">' +
        '<div class="inline-flex items-center border border-ink font-mono text-xs">' +
        '<button type="button" onclick="mqChangeLine(\'' + esc(item.key) + '\', ' + (item.quantity - 1) + ', ' + item.variant_id + ', ' + item.quantity + ', \'' + esc(item.product_title) + '\')" class="min-w-[44px] min-h-[44px] hover:bg-linen" aria-label="Decrease quantity">−</button>' +
        '<span class="min-w-[2.4rem] min-h-[44px] inline-flex items-center justify-center border-x border-ink">' + item.quantity + '</span>' +
        '<button type="button" ' + (atMax ? 'disabled' : '') + ' onclick="mqChangeLine(\'' + esc(item.key) + '\', ' + (item.quantity + 1) + ', ' + item.variant_id + ', ' + item.quantity + ', \'' + esc(item.product_title) + '\')" class="min-w-[44px] min-h-[44px] hover:bg-linen" aria-label="Increase quantity">+</button>' +
        '</div>' +
        '<div class="font-mono text-right">' +
        (item.original_line_price > item.final_line_price ? '<span class="text-xs text-graphite line-through mr-1.5">' + fmtINR(item.original_line_price) + '</span>' : '') +
        '<span class="text-xs font-semibold">' + fmtINR(item.final_line_price) + '</span>' +
        '</div></div></div></div>'
      );
    }).join('');

    const totalDiscount = cartState.total_discount || 0;
    contentEl.innerHTML =
      '<div class="px-5 py-3.5 border-b border-hairline bg-parchment">' +
      '<div class="grid grid-cols-2 gap-2 font-mono text-xs mb-2">' +
      '<div class="px-2.5 py-1.5 border border-ink text-center ' + (hasSun ? 'bg-ink text-parchment font-semibold' : 'bg-parchment text-graphite') + '">01 SHIELD ' + (hasSun ? '✓' : '') + '</div>' +
      '<div class="px-2.5 py-1.5 border border-ink text-center ' + (hasCln ? 'bg-ink text-parchment font-semibold' : 'bg-parchment text-graphite') + '">02 WASH ' + (hasCln ? '✓' : '') + '</div>' +
      '</div>' +
      '<div class="font-mono text-xs text-olive font-semibold">' +
      (duoUnlocked ? '[✓] DAILY SYSTEM COMPLETE · ₹' + DUO_DISC + ' DUO SAVINGS' : 'ROUTINE 50% COMPLETE · ADD STEP ' + (hasSun ? '02' : '01') + ' TO SAVE ₹' + DUO_DISC) +
      '</div></div>' +
      '<div class="divide-y divide-hairline">' + itemsHTML + '</div>' +
      upsellHTML +
      '<div class="m-5 p-4 border border-hairline bg-parchment space-y-2 font-mono text-xs">' +
      (totalDiscount > 0 ? '<div class="flex justify-between text-olive"><span>AUTOMATIC DUO SAVINGS</span><span>−' + fmtINR(totalDiscount) + '</span></div>' : '') +
      '<div class="flex justify-between text-olive"><span>LAUNCH EXPRESS SHIPPING</span><span>FREE</span></div>' +
      '</div>';

    footerEl.innerHTML =
      '<div class="flex items-center justify-between font-mono text-xs text-olive mb-1.5">' +
      '<span>[✓] FREE EXPRESS SHIPPING · 2–5 DAYS</span>' +
      (totalDiscount > 0 ? '<span>SAVING ' + fmtINR(totalDiscount) + '</span>' : '') +
      '</div>' +
      '<div class="flex justify-between font-mono text-sm font-semibold mb-3"><span>TOTAL</span><span>' + fmtINR(cartState.total_price) + '</span></div>' +
      '<a href="/checkout" class="w-full btn-checkout py-3.5 text-xs font-semibold text-center block">CHECKOUT →</a>' +
      '<div class="mt-2.5 text-center font-mono text-[11px] text-graphite">Prepaid express checkout · Free launch shipping across India</div>';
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
    renderDrawer();
    await refreshCart();
    renderDrawer();
    drawer.focus();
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
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error('Cart request failed');
    return res.json();
  }

  window.mqAddToCart = async function (variantId, qty, btn) {
    if (!variantId) { window.mqShowToast('PRODUCT UNAVAILABLE'); return; }
    const orig = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = 'ADDING...'; }
    try {
      await postCart((BOOT.routes && BOOT.routes.cartAdd ? BOOT.routes.cartAdd : '/cart/add') + '.js', {
        items: [{ id: Number(variantId), quantity: qty || 1 }]
      });
      await refreshCart();
      window.mqOpenCart();
    } catch (e) {
      window.mqShowToast('COULD NOT ADD TO BAG');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = orig; }
    }
  };

  window.mqAddDailyDuo = async function (btn) {
    const sun = BOOT.products && BOOT.products.sunscreen;
    const cln = BOOT.products && BOOT.products.cleanser;
    if (!sun || !cln || !sun.variantId || !cln.variantId) return;
    const orig = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = 'ADDING DUO...'; }
    try {
      await refreshCart();
      const items = cartState.items || [];
      const toAdd = [];
      if (!items.some(function (i) { return i.variant_id === sun.variantId; })) toAdd.push({ id: sun.variantId, quantity: 1 });
      if (!items.some(function (i) { return i.variant_id === cln.variantId; })) toAdd.push({ id: cln.variantId, quantity: 1 });
      if (toAdd.length > 0) {
        await postCart((BOOT.routes && BOOT.routes.cartAdd ? BOOT.routes.cartAdd : '/cart/add') + '.js', { items: toAdd });
        await refreshCart();
      } else {
        window.mqShowToast('THE DAILY DUO IS ALREADY IN YOUR BAG');
      }
      window.mqOpenCart();
    } catch (e) {
      window.mqShowToast('COULD NOT ADD DAILY DUO');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = orig; }
    }
  };

  window.mqChangeLine = async function (key, qty, variantId, prevQty, title) {
    const clamped = Math.max(0, Math.min(MAX_QTY, qty));
    try {
      cartState = await postCart((BOOT.routes && BOOT.routes.cartChange ? BOOT.routes.cartChange : '/cart/change') + '.js', {
        id: key,
        quantity: clamped
      });
      updateBadges();
      renderDrawer();
      if (clamped === 0) {
        lastRemoved = { variantId: variantId, qty: prevQty || 1, title: title || 'ITEM' };
        window.mqShowToast('REMOVED ' + lastRemoved.title.toUpperCase(), {
          actionLabel: '[UNDO]',
          onAction: async function () {
            if (!lastRemoved) return;
            const r = lastRemoved;
            lastRemoved = null;
            await window.mqAddToCart(r.variantId, r.qty);
          }
        });
      }
    } catch (e) {
      window.mqShowToast('COULD NOT UPDATE YOUR BAG');
    }
  };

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
    toastTimer = setTimeout(function () { toast.classList.add('opacity-0', 'pointer-events-none'); }, 3200);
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

  /* Accordions & Skin Tone */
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
      b.classList.toggle('border-ink', active);
      b.classList.toggle('bg-linen', active);
      b.classList.toggle('border-hairline', !active);
      b.classList.toggle('bg-parchment', !active);
    });
    const out = document.getElementById('skin-tone-verdict');
    if (out && copy[tone]) out.textContent = copy[tone];
  };

  /* Pincode Delivery Estimator */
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

  /* Modals & Cookies */
  window.mqOpenLabModal = function () { const el = document.getElementById('lab-report-modal'); if (el) el.classList.remove('hidden'); };
  window.mqCloseLabModal = function () { const el = document.getElementById('lab-report-modal'); if (el) el.classList.add('hidden'); };
  window.mqOpenWaitlist = function (handle) {
    const wl = document.getElementById('waitlist-modal');
    if (!wl) return;
    document.getElementById('wl-item').value = handle;
    wl.classList.remove('hidden');
    document.getElementById('wl-phone').focus();
  };
  window.mqCloseWaitlist = function () { const wl = document.getElementById('waitlist-modal'); if (wl) wl.classList.add('hidden'); };
  window.mqSubmitWaitlist = function (e) {
    e.preventDefault();
    const phone = normalizePhone(document.getElementById('wl-phone').value);
    if (!phone) { window.mqShowToast('ENTER A VALID 10-DIGIT MOBILE'); return; }
    window.mqCloseWaitlist();
    window.mqShowToast('WE WILL MESSAGE +91 ' + fmtPhone(phone) + ' WHEN IT IS BACK');
  };
  window.mqShowCookieBanner = function () { const el = document.getElementById('cookie-banner'); if (el) el.classList.remove('hidden'); };
  window.mqSetCookieConsent = function (v) {
    try { localStorage.setItem('mdq_cookie', v); } catch (e) {}
    const el = document.getElementById('cookie-banner');
    if (el) el.classList.add('hidden');
  };

  /* Scroll Behavior: Top Chrome & Sticky PDP CRO Bar */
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
    if (e.key === 'Escape') { window.mqCloseLabModal(); window.mqCloseWaitlist(); window.mqCloseCart(); }
  });

  document.addEventListener('DOMContentLoaded', function () {
    updateBadges();
    handleScroll();
    try {
      if (!localStorage.getItem('mdq_cookie')) window.mqShowCookieBanner();
      const savedPin = localStorage.getItem('mdq_pin_v1');
      const pinEl = document.getElementById('pdp-pin');
      if (savedPin && pinEl) { pinEl.value = savedPin; }
    } catch (e) {}
  });
})();

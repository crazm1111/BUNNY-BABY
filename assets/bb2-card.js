/**
 * Bunny Baby product card (<bb2-card>) + quick-add sheet.
 *
 * - Colour swatches: change the photo, price, saving, tag, spec line, links and button of that card
 *   only. Fast clicking is safe: only the latest choice is ever shown.
 * - Desktop: the 2nd photo fades in on hover (loaded on first hover). Touch grids: swipe photos.
 * - Wishlist hearts: saved in this browser (localStorage), kept in sync across cards and tabs.
 * - Add to cart: posts the shown variant and fires the theme's cart event so the cart drawer and
 *   bubble update. Without JavaScript the form posts normally.
 * - "Choose options" / "+N": quick-add sheet driven by the card's own variant data.
 * Cards rendered later (filters, pagination, recommendations) set themselves up as they connect.
 */
import { CartLinesUpdateEvent, CartErrorEvent } from '@shopify/events';

const routes = () => (window.Theme && window.Theme.routes) || {};
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const norm = (s) => String(s ?? '').trim().toLowerCase();
const handle = (s) =>
  norm(s)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');

/** "pink" is in "bottle-pink-front" but "red" is not in "colored". */
const hasWord = (text, word) => Boolean(text && word) && `-${text}-`.includes(`-${word}-`);

/* ---------------------------------------------------------------- price helpers */

/** What to show for a set of candidate variants: one price (with sale info) or "From". */
function priceFor(variants) {
  if (!variants.length) return null;
  const first = variants[0];
  const same = variants.every((v) => v.pn === first.pn && v.c === first.c);
  if (same) return { now: first.p, was: first.c, save: first.s, pct: first.c ? first.pct : 0, from: false };
  const min = variants.reduce((a, b) => (b.pn < a.pn ? b : a));
  return { now: min.p, was: null, save: null, pct: variants.every((v) => v.pct === first.pct) ? first.pct || 0 : 0, from: true };
}

/* ---------------------------------------------------------------- photos on white */

/** Photos shot on a white background get multiply so the white melts into the ivory tile. */
const whiteCache = new Map();
function markIfOnWhite(img) {
  if (!img || img.dataset.bb2White) return;
  const src = img.currentSrc || img.src;
  if (!src || src.startsWith('data:')) return;
  img.dataset.bb2White = '1';
  const key = src.replace(/([?&])width=\d+/, '');
  // 'white': melts into the tile. 'full': a room or close-up photo, which would sit there as a box, so it
  // fills the tile instead (only when near square, so little is cropped). '': cut-outs and the rest.
  const apply = (kind) => {
    const ratio = img.naturalWidth / img.naturalHeight;
    img.classList.toggle('is-on-white', kind === 'white');
    img.classList.toggle('is-full', kind === 'full' && ratio > 0.74 && ratio < 1.36);
  };
  if (whiteCache.has(key)) return whiteCache.get(key).then(apply);
  const probe = new Promise((resolve) => {
    const tiny = new Image();
    tiny.crossOrigin = 'anonymous';
    tiny.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 16;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(tiny, 0, 0, 16, 16);
        const px = [
          [0, 0],
          [15, 0],
          [0, 15],
          [15, 15],
        ].map(([x, y]) => ctx.getImageData(x, y, 1, 1).data);
        const white = px.every((d) => d[3] > 250 && d[0] > 242 && d[1] > 242 && d[2] > 242);
        resolve(white ? 'white' : px.every((d) => d[3] > 250) ? 'full' : '');
      } catch (e) {
        resolve('');
      }
    };
    tiny.onerror = () => resolve('');
    tiny.src = /[?&]width=\d+/.test(src) ? src.replace(/([?&])width=\d+/, '$1width=32') : `${src}${src.includes('?') ? '&' : '?'}width=32`;
  });
  whiteCache.set(key, probe);
  return probe.then(apply);
}

function watchWhite(img) {
  if (!img || img.tagName !== 'IMG') return;
  if (img.complete && img.naturalWidth) markIfOnWhite(img);
  else img.addEventListener('load', () => markIfOnWhite(img), { once: true });
}

/* ---------------------------------------------------------------- wishlist */

const WISH_KEY = 'bb2:wishlist';
const wishlist = {
  read() {
    try {
      return new Set(JSON.parse(localStorage.getItem(WISH_KEY) || '[]').map(String));
    } catch (e) {
      return new Set();
    }
  },
  toggle(id) {
    const set = this.read();
    const on = !set.has(id);
    if (on) set.add(id);
    else set.delete(id);
    try {
      localStorage.setItem(WISH_KEY, JSON.stringify([...set]));
    } catch (e) {
      /* private mode: state still shows for this page */
    }
    document.dispatchEvent(new CustomEvent('bb2:wishlist', { detail: { id, on, ids: [...set] } }));
    return on;
  },
};

function paintWish(button, on) {
  button.setAttribute('aria-pressed', String(on));
  const label = on ? button.dataset.labelRemove : button.dataset.labelAdd;
  if (label) button.setAttribute('aria-label', label);
}

function syncAllWishes() {
  const set = wishlist.read();
  document.querySelectorAll('[data-bb2-wish]').forEach((b) => paintWish(b, set.has(b.dataset.bb2Wish)));
}

document.addEventListener('click', (event) => {
  const button = event.target instanceof Element && event.target.closest('[data-bb2-wish]');
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  const id = button.dataset.bb2Wish;
  const on = wishlist.toggle(id);
  document.querySelectorAll(`[data-bb2-wish="${CSS.escape(id)}"]`).forEach((b) => paintWish(b, on));
  if (on && !reduceMotion()) {
    button.classList.remove('is-popping');
    void button.offsetWidth;
    button.classList.add('is-popping');
  }
});
window.addEventListener('storage', (e) => e.key === WISH_KEY && syncAllWishes());

/* ---------------------------------------------------------------- add to cart */

/**
 * Adds a variant and fires the theme's cart event (cart drawer, bubble, analytics).
 * @returns {Promise<void>} rejects with an Error whose message is safe to show.
 */
async function addToCart({ id, quantity = 1, source, productId }) {
  const formData = new FormData();
  formData.append('id', String(id));
  formData.append('quantity', String(quantity));
  const sectionIds = [...document.querySelectorAll('cart-items-component')]
    .map((el) => el instanceof HTMLElement && el.dataset.sectionId)
    .filter(Boolean);
  if (sectionIds.length) formData.append('sections', sectionIds.join(','));

  const deferred = CartLinesUpdateEvent.createPromise();
  source.dispatchEvent(
    new CartLinesUpdateEvent({
      action: 'add',
      context: 'product',
      lines: [{ merchandiseId: String(id), quantity }],
      promise: deferred.promise,
    })
  );

  try {
    const response = await fetch(routes().cart_add_url || '/cart/add', {
      method: 'POST',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: formData,
    }).then((r) => r.json());
    if (response.status) throw new Error(response.description || response.message || '');

    const cart = await fetch(`${routes().cart_url || '/cart'}.js`, { headers: { Accept: 'application/json' } }).then((r) =>
      r.json()
    );
    deferred.resolve({
      cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
      detail: {
        items: cart.items,
        source: 'bb2-product-card',
        sourceId: String(productId),
        itemCount: quantity,
        productId: String(productId),
        sections: response.sections,
        didError: false,
      },
    });
  } catch (error) {
    deferred.reject(error);
    source.dispatchEvent(new CartErrorEvent({ error: String(error), code: 'INVALID' }));
    throw error;
  }
}

const I18N = () => document.getElementById('bb2-quick-add')?.dataset || {};

function setBusy(button, busy) {
  if (busy) {
    button.setAttribute('aria-busy', 'true');
    button.disabled = true;
    if (!button.querySelector('.bb2-spinner')) button.insertAdjacentHTML('afterbegin', '<span class="bb2-spinner" aria-hidden="true"></span>');
  } else {
    button.removeAttribute('aria-busy');
    button.querySelector('.bb2-spinner')?.remove();
  }
}

/** Card forms (also the plain no-JS fallback). */
document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.matches('[data-bb2-atc]')) return;
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  const label = form.querySelector('[data-bb2-atc-label]');
  const card = form.closest('bb2-card');
  const error = card?.querySelector('[data-bb2-error]');
  const id = form.querySelector('[name="id"]')?.value;
  if (!button || !id || button.getAttribute('aria-busy') === 'true') return;

  const t = I18N();
  const restore = label?.textContent || '';
  if (error) error.hidden = true;
  setBusy(button, true);
  if (label) label.textContent = t.adding || restore;
  try {
    await addToCart({ id, quantity: 1, source: form, productId: form.dataset.productId });
    setBusy(button, false);
    if (label) label.textContent = t.added || restore;
    setTimeout(() => {
      if (label) label.textContent = restore;
      button.disabled = false;
    }, 1600);
  } catch (e) {
    setBusy(button, false);
    button.disabled = false;
    if (label) label.textContent = restore;
    if (error) {
      error.textContent = e.message || t.error || '';
      error.hidden = false;
    }
  }
});

/* ---------------------------------------------------------------- card */

class Bb2Card extends HTMLElement {
  connectedCallback() {
    if (this._ready) return;
    this._ready = true;
    this._token = 0;

    const raw = this.querySelector('script[data-bb2-card-data]');
    try {
      this.data = raw ? JSON.parse(raw.textContent) : null;
    } catch (e) {
      this.data = null;
    }
    this.ci = Number(this.dataset.colorIndex ?? -1);
    this.selected = {};

    this.media = this.querySelector('[data-bb2-media]');
    this.track = this.querySelector('[data-bb2-track-imgs]');
    this.sizes = this.querySelector('[data-bb2-primary]')?.getAttribute('sizes') || '';

    this.addEventListener('click', this);
    this.addEventListener('pointerover', this);
    this.addEventListener('focusin', this);
    this.media?.addEventListener('pointerenter', () => this.hydrate(1), { passive: true });
    this.track?.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.track?.addEventListener('touchstart', () => this.hydrate(9), { passive: true, once: true });

    watchWhite(this.querySelector('[data-bb2-primary]'));
    const wish = this.querySelector('[data-bb2-wish]');
    if (wish) paintWish(wish, wishlist.read().has(wish.dataset.bb2Wish));

    const pre = this.dataset.preColor;
    if (pre && this.data && this.ci > -1) {
      const value = this.data.opts[this.ci].v.find((v) => norm(v) === norm(pre));
      if (value) this.selectColor(value);
    }
  }

  handleEvent(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (event.type === 'click') {
      const swatch = target.closest('[data-bb2-swatch]');
      if (swatch) {
        event.preventDefault();
        this.selectColor(swatch.dataset.bb2Swatch);
        return;
      }
      const choose = target.closest('[data-bb2-choose]');
      if (choose && this.data) {
        event.preventDefault();
        QuickAdd.open(this, choose);
      }
    } else {
      // Warm the photo for a colour the shopper is about to pick.
      const swatch = target.closest('[data-bb2-swatch]');
      if (swatch) this.preload(swatch.dataset.bb2Swatch);
    }
  }

  /* --- data lookups --- */
  candidates(sel = this.selected) {
    return this.data.v.filter((v) => Object.entries(sel).every(([i, val]) => v.o[i] === val));
  }

  resolve(sel = this.selected) {
    const list = this.candidates(sel);
    if (Object.keys(sel).length === this.data.opts.length || list.length === 1) {
      return list.length === 1 ? list[0] : null;
    }
    return null;
  }

  imageById(id) {
    return this.data.imgs.find((m) => m.id === id) || null;
  }

  /** Photos for a colour: its variant photo, then photos whose alt names the colour. */
  galleryFor(color, variant) {
    const key = handle(color);
    const list = this.candidates({ [this.ci]: color });
    const primary =
      (variant && this.imageById(variant.m)) ||
      list.map((v) => this.imageById(v.m)).find(Boolean) ||
      this.data.imgs.find((m) => hasWord(m.k, key)) ||
      this.data.imgs.find((m) => !m.t) ||
      null;
    const extra = this.data.imgs.filter((m) => m !== primary && hasWord(m.k, key));
    return primary ? [primary, ...extra].slice(0, 4) : [];
  }

  preload(color) {
    if (!this.data || this.ci < 0) return;
    const [img] = this.galleryFor(color, null);
    if (!img || img._warm) return;
    img._warm = true;
    const pre = new Image();
    pre.sizes = this.sizes;
    pre.srcset = img.s;
  }

  /* --- colour selection --- */
  selectColor(color) {
    if (!this.data || this.ci < 0) return;
    this.selected = { ...this.selected, [this.ci]: color };
    this.querySelectorAll('[data-bb2-swatch]').forEach((s) =>
      s.setAttribute('aria-pressed', String(s.dataset.bb2Swatch === color))
    );
    this.render();
    const variant = this.resolve();
    this.showGallery(this.galleryFor(color, variant));
  }

  render() {
    const variant = this.resolve();
    const list = variant ? [variant] : this.candidates();
    const price = priceFor(list);
    const $ = (s) => this.querySelector(s);

    if (price) {
      const now = $('[data-bb2-now]');
      const tpl = $('[data-bb2-price]')?.dataset.fromTpl || '%P';
      now.textContent = price.from ? tpl.replace('%P', price.now) : price.now;
      const was = $('[data-bb2-was]');
      was.hidden = !price.was;
      $('[data-bb2-was-v]').textContent = price.was || '';
      $('[data-bb2-save]').textContent = price.save || '';
      const badge = $('[data-bb2-badge]');
      badge.hidden = !(price.pct >= 1);
      if (price.pct >= 1) {
        $('[data-bb2-pct]').textContent = (badge.dataset.tpl || '%N').replace('%N', price.pct);
        $('[data-bb2-pct-sr]').textContent = (badge.dataset.tplSr || '%N').replace('%N', price.pct);
      }
    }

    const spec = $('[data-bb2-spec]');
    if (spec) {
      const text = (variant && variant.sp) || spec.dataset.default || '';
      spec.textContent = text;
      spec.hidden = !text;
    }

    const url = variant?.u || list[0]?.u || this.data.url;
    this.querySelectorAll('[data-bb2-link]').forEach((a) => a.setAttribute('href', url));

    const form = $('[data-bb2-atc]');
    const choose = $('.bb2-card__action > [data-bb2-choose]');
    const submit = form.querySelector('button');
    const label = form.querySelector('[data-bb2-atc-label]');
    const t = I18N();
    $('[data-bb2-error]').hidden = true;
    if (variant) {
      form.hidden = false;
      choose.hidden = true;
      form.querySelector('[data-bb2-id]').value = variant.id;
      submit.disabled = !variant.a;
      label.textContent = variant.a ? t.addToCart : t.soldOut;
    } else if (!list.some((v) => v.a)) {
      form.hidden = false;
      choose.hidden = true;
      form.querySelector('[data-bb2-id]').value = '';
      submit.disabled = true;
      label.textContent = t.soldOut;
    } else {
      form.hidden = true;
      choose.hidden = false;
    }
  }

  /* --- photos --- */
  makeImg(img, eager) {
    const el = document.createElement('img');
    el.className = 'bb2-card__img';
    el.alt = '';
    el.sizes = this.sizes;
    if (eager) {
      el.srcset = img.s;
      el.src = img.u;
    } else {
      el.dataset.srcset = img.s;
      el.dataset.src = img.u;
    }
    return el;
  }

  showGallery(images) {
    if (!this.track || !images.length) return;
    const token = ++this._token;
    const [first, ...rest] = images;
    const firstSlide = this.track.firstElementChild;
    const current = firstSlide?.querySelector('img:last-of-type');

    // Secondary slides: replaced right away (lazy until hover / swipe).
    [...this.track.children].slice(1).forEach((s) => s.remove());
    const isRow = this.classList.contains('bb2-card--row');
    rest.slice(0, isRow ? 1 : 3).forEach((img) => {
      const slide = document.createElement('span');
      slide.className = 'bb2-card__slide';
      slide.append(this.makeImg(img, false));
      this.track.append(slide);
    });
    this.track.scrollTo({ left: 0 });
    this.updateDots(rest.length);

    if (!current || current.getAttribute('srcset') === first.s) return;

    const next = this.makeImg(first, true);
    next.setAttribute('data-bb2-primary', '');
    const swap = () => {
      if (token !== this._token) return; // a newer colour was picked meanwhile
      firstSlide.querySelectorAll('img').forEach((el) => el !== current && el.remove());
      watchWhite(next);
      current.replaceWith(next); // straight swap: a fade would show both photos at once
    };
    if (next.decode) next.decode().then(swap, swap);
    else next.addEventListener('load', swap, { once: true });
  }

  hydrate(count) {
    if (!this.track) return;
    [...this.track.children].slice(1, 1 + count).forEach((slide) => {
      const img = slide.querySelector('img[data-srcset]');
      if (!img) return;
      img.srcset = img.dataset.srcset;
      img.src = img.dataset.src;
      img.removeAttribute('data-srcset');
      const ready = () => {
        // Shown only once its white background is dealt with, so no white box flashes.
        Promise.resolve(markIfOnWhite(img)).then(() => slide.classList.add('is-ready'));
      };
      if (img.complete && img.naturalWidth) ready();
      else img.addEventListener('load', ready, { once: true });
    });
  }

  onScroll() {
    if (!this.track) return;
    this.hydrate(9);
    const i = Math.round(Math.abs(this.track.scrollLeft) / Math.max(1, this.track.clientWidth));
    this.querySelectorAll('[data-bb2-dots] span').forEach((d, n) => d.classList.toggle('is-active', n === i));
  }

  updateDots(extra) {
    const dots = this.querySelector('[data-bb2-dots]');
    if (!dots) return;
    dots.hidden = extra < 1;
    dots.innerHTML = Array.from({ length: extra + 1 }, (_, n) => `<span${n ? '' : ' class="is-active"'}></span>`).join('');
  }
}

if (!customElements.get('bb2-card')) customElements.define('bb2-card', Bb2Card);

/* ---------------------------------------------------------------- quick-add sheet */

const QuickAdd = {
  dialog: null,
  card: null,
  trigger: null,
  sel: {},
  qty: 1,

  el() {
    if (this.dialog) return this.dialog;
    const d = document.getElementById('bb2-quick-add');
    if (!d) return null;
    document.body.append(d);
    this.dialog = d;
    d.addEventListener('click', (e) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (t === d || t.closest('[data-bb2-qa-close]')) return this.close();
      const opt = t.closest('[data-qa-opt]');
      if (opt) {
        const i = opt.dataset.qaOpt;
        const sel = { ...this.sel, [i]: opt.dataset.value };
        // Keep earlier choices that still exist with the new one; clear the rest so we ask again.
        Object.keys(sel).forEach((j) => {
          if (j !== i && !this.card.candidates(sel).length) delete sel[j];
        });
        this.sel = sel;
        this.update(true);
        return;
      }
      const step = t.closest('[data-qa-step]');
      if (step) {
        this.qty = Math.min(99, Math.max(1, this.qty + Number(step.dataset.qaStep)));
        this.update(false);
      }
    });
    d.addEventListener('keydown', (e) => {
      const opt = e.target instanceof Element && e.target.closest('[data-qa-opt]');
      if (!opt || !['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
      const group = [...opt.parentElement.querySelectorAll('[data-qa-opt]')];
      const rtl = document.dir === 'rtl';
      const fwd = e.key === 'ArrowDown' || e.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
      const next = group[(group.indexOf(opt) + (fwd ? 1 : -1) + group.length) % group.length];
      e.preventDefault();
      next.focus();
      next.click();
    });
    d.querySelector('[data-qa-qty]')?.addEventListener('change', (e) => {
      const n = parseInt(e.target.value, 10);
      this.qty = Number.isFinite(n) ? Math.min(99, Math.max(1, n)) : 1;
      this.update(false);
    });
    d.querySelector('[data-qa-form]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.add();
    });
    d.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });
    return d;
  },

  open(card, trigger) {
    const d = this.el();
    if (!d || !card.data) return;
    this.card = card;
    this.trigger = trigger;
    this.qty = 1;
    this.sel = { ...card.selected };
    // Options with a single value are not a choice: select them.
    card.data.opts.forEach((o, i) => {
      if (o.v.length === 1) this.sel[i] = o.v[0];
    });

    const data = card.data;
    d.querySelector('[data-qa-vendor]').textContent = data.vendor || '';
    d.querySelector('[data-qa-title]').textContent = data.title || '';
    const swatchStyle = {};
    const colorOpt = data.opts[card.ci];
    if (colorOpt?.sw) colorOpt.v.forEach((val, n) => (swatchStyle[val] = colorOpt.sw[n] ? `--sw: ${colorOpt.sw[n]}` : ''));

    const optsWrap = d.querySelector('[data-qa-options]');
    optsWrap.innerHTML = '';
    data.opts.forEach((o, i) => {
      if (o.v.length < 2) return;
      const isColor = i === card.ci;
      const fs = document.createElement('fieldset');
      fs.className = 'bb2-qa__opt';
      const legend = document.createElement('legend');
      legend.className = 'bb2-qa__legend';
      legend.innerHTML = `<b></b><span></span>`;
      legend.querySelector('b').textContent = o.n;
      fs.append(legend);
      const group = document.createElement('div');
      group.className = isColor ? 'bb2-qa__swatches' : 'bb2-qa__pills';
      group.setAttribute('role', 'radiogroup');
      group.setAttribute('aria-label', o.n);
      o.v.forEach((val) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.dataset.qaOpt = String(i);
        b.dataset.value = val;
        if (isColor) {
          b.className = 'bb2-swatch';
          b.dataset.tip = val;
          b.setAttribute('aria-label', val);
          const dot = document.createElement('span');
          dot.className = 'bb2-swatch__dot';
          const style = swatchStyle[val];
          if (style) dot.setAttribute('style', style);
          else b.classList.add('bb2-swatch--none');
          b.append(dot);
        } else {
          b.className = 'bb2-qa__pill';
          b.textContent = val;
        }
        group.append(b);
      });
      fs.append(group);
      optsWrap.append(fs);
    });

    const qty = d.querySelector('[data-qa-qty]');
    if (qty) qty.value = '1';
    d.querySelector('[data-qa-error]').hidden = true;
    const img = d.querySelector('[data-qa-img]');
    img.removeAttribute('srcset');
    img.removeAttribute('src');
    this.update(true);

    document.documentElement.classList.add('bb2-qa-lock');
    d.showModal();
    requestAnimationFrame(() => d.classList.add('is-open'));
    const firstChoice =
      d.querySelector('[data-qa-opt][aria-checked="true"]') ? null : d.querySelector('[data-qa-opt]');
    (firstChoice || d.querySelector('.bb2-qa__add:not(:disabled)') || d.querySelector('[data-bb2-qa-close]'))?.focus();
  },

  close() {
    const d = this.dialog;
    if (!d?.open) return;
    d.classList.remove('is-open');
    const done = () => {
      d.close();
      document.documentElement.classList.remove('bb2-qa-lock');
      this.trigger?.isConnected ? this.trigger.focus() : this.card?.querySelector('.bb2-card__title a')?.focus();
    };
    if (reduceMotion()) done();
    else setTimeout(done, 200);
  },

  update(withImage) {
    const d = this.dialog;
    const card = this.card;
    const data = card.data;
    const t = I18N();
    const variant = card.resolve(this.sel);
    // Only one variant fits the choices so far: show its remaining options as chosen.
    if (variant) variant.o.forEach((val, i) => (this.sel[i] = val));
    const list = variant ? [variant] : card.candidates(this.sel);
    const allChosen = data.opts.every((_, i) => this.sel[i] !== undefined);

    // Option buttons: checked + unavailable (no in-stock variant with the other choices).
    d.querySelectorAll('[data-qa-opt]').forEach((b) => {
      const i = Number(b.dataset.qaOpt);
      const val = b.dataset.value;
      b.setAttribute('aria-checked', String(this.sel[i] === val));
      b.tabIndex = this.sel[i] === val || (this.sel[i] === undefined && b === b.parentElement.firstElementChild) ? 0 : -1;
      const others = { ...this.sel, [i]: val };
      const ok = card.candidates(others).some((v) => v.a);
      b.classList.toggle('is-unavailable', !ok);
    });
    d.querySelectorAll('.bb2-qa__opt').forEach((fs) => {
      const b = fs.querySelector('[data-qa-opt]');
      const i = Number(b.dataset.qaOpt);
      fs.querySelector('legend span').textContent = this.sel[i] !== undefined ? `: ${this.sel[i]}` : '';
    });

    // Price.
    const price = priceFor(list.length ? list : data.v);
    if (price) {
      const tpl = card.querySelector('[data-bb2-price]')?.dataset.fromTpl || '%P';
      d.querySelector('[data-qa-now]').textContent = price.from ? tpl.replace('%P', price.now) : price.now;
      const was = d.querySelector('[data-qa-was]');
      was.hidden = !price.was;
      was.textContent = price.was || '';
      const pct = d.querySelector('[data-qa-pct]');
      pct.hidden = !(price.pct >= 1);
      const badgeTpl = card.querySelector('[data-bb2-badge]')?.dataset.tpl || '%N';
      pct.textContent = badgeTpl.replace('%N', price.pct);
      const save = d.querySelector('[data-qa-save]');
      save.hidden = !price.save;
      save.textContent = price.save || '';
    }

    // Photo.
    if (withImage) {
      let photo = variant ? card.imageById(variant.m) : null;
      if (!photo && card.ci > -1 && this.sel[card.ci] !== undefined) photo = card.galleryFor(this.sel[card.ci], null)[0];
      if (!photo) photo = list.map((v) => card.imageById(v.m)).find(Boolean) || card.data.imgs[0];
      const img = d.querySelector('[data-qa-img]');
      if (photo && img.getAttribute('srcset') !== photo.s) {
        img.style.opacity = img.getAttribute('src') && !reduceMotion() ? '0' : '1';
        const show = () => {
          img.srcset = photo.s;
          img.src = photo.u;
          img.dataset.bb2White = '';
          watchWhite(img);
          requestAnimationFrame(() => (img.style.opacity = '1'));
        };
        img.getAttribute('src') && !reduceMotion() ? setTimeout(show, 120) : show();
      }
    }

    // Button + hint.
    const add = d.querySelector('.bb2-qa__add');
    const addLabel = add.querySelector('[data-qa-add-label]');
    const hint = d.querySelector('[data-qa-hint]');
    hint.textContent = '';
    if (!allChosen) {
      const missing = data.opts.find((o, i) => this.sel[i] === undefined);
      add.disabled = true;
      addLabel.textContent = t.addToCart;
      hint.textContent = (t.select || '%O').replace('%O', missing.n);
    } else if (!variant) {
      add.disabled = true;
      addLabel.textContent = t.addToCart;
      hint.textContent = t.unavailable || '';
    } else if (!variant.a) {
      add.disabled = true;
      addLabel.textContent = t.soldOut;
    } else {
      add.disabled = add.getAttribute('aria-busy') === 'true';
      addLabel.textContent = t.addToCart;
    }

    d.querySelector('[data-qa-details]').href = variant?.u || list[0]?.u || data.url;
    const qty = d.querySelector('[data-qa-qty]');
    if (qty) qty.value = String(this.qty);
    d.querySelector('[data-qa-step="-1"]').disabled = this.qty <= 1;
    d.querySelector('[data-qa-step="1"]').disabled = this.qty >= 99;
  },

  async add() {
    const d = this.dialog;
    const card = this.card;
    const variant = card.resolve(this.sel);
    if (!variant || !variant.a) return;
    const add = d.querySelector('.bb2-qa__add');
    const label = add.querySelector('[data-qa-add-label]');
    const error = d.querySelector('[data-qa-error]');
    const t = I18N();
    error.hidden = true;
    setBusy(add, true);
    label.textContent = t.adding || label.textContent;
    try {
      await addToCart({ id: variant.id, quantity: this.qty, source: d, productId: card.dataset.productId });
      setBusy(add, false);
      label.textContent = t.added || '';
      // Keep the card on the colour that was just bought.
      if (card.ci > -1 && this.sel[card.ci] !== undefined && card.selected[card.ci] !== this.sel[card.ci]) {
        card.selectColor(this.sel[card.ci]);
      }
      setTimeout(() => {
        this.close();
        add.disabled = false;
      }, 700);
    } catch (e) {
      setBusy(add, false);
      add.disabled = false;
      label.textContent = t.addToCart;
      error.textContent = e.message || t.error || '';
      error.hidden = false;
    }
  },
};

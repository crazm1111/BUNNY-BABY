/**
 * Bunny Baby homepage behaviour.
 *  - Add to cart from bb2 product cards, reusing the theme's cart event so the cart drawer
 *    and bubble update (falls back to a normal form post without JS).
 *  - Previous / next buttons for horizontal product rows.
 */
import { CartLinesUpdateEvent, CartErrorEvent } from '@shopify/events';

const routes = () => (window.Theme && window.Theme.routes) || {};

document.addEventListener('submit', async (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.matches('[data-bb2-atc]')) return;
  event.preventDefault();

  const button = form.querySelector('button[type="submit"]');
  const label = form.querySelector('[data-bb2-atc-label]');
  if (!button || button.getAttribute('aria-busy') === 'true') return;

  const setLabel = (text) => {
    if (label) label.textContent = text;
  };
  button.setAttribute('aria-busy', 'true');
  setLabel(button.dataset.adding || '');

  const formData = new FormData(form);
  const sectionIds = [...document.querySelectorAll('cart-items-component')]
    .map((el) => el instanceof HTMLElement && el.dataset.sectionId)
    .filter(Boolean);
  if (sectionIds.length) formData.append('sections', sectionIds.join(','));

  const deferred = CartLinesUpdateEvent.createPromise();
  form.dispatchEvent(
    new CartLinesUpdateEvent({
      action: 'add',
      context: 'product',
      lines: [{ merchandiseId: String(formData.get('id')), quantity: 1 }],
      promise: deferred.promise,
    })
  );

  try {
    const response = await fetch(routes().cart_add_url || '/cart/add', {
      method: 'POST',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: formData,
    }).then((r) => r.json());

    if (response.status) throw new Error(response.description || response.message || 'add failed');

    const cart = await fetch(`${routes().cart_url || '/cart'}.js`, { headers: { Accept: 'application/json' } }).then((r) =>
      r.json()
    );
    deferred.resolve({
      cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
      detail: {
        items: cart.items,
        source: 'bb2-product-card',
        sourceId: form.dataset.productId,
        itemCount: 1,
        productId: form.dataset.productId,
        sections: response.sections,
        didError: false,
      },
    });
    setLabel(button.dataset.added || '');
    setTimeout(() => setLabel(button.dataset.label || ''), 2000);
  } catch (error) {
    deferred.reject(error);
    form.dispatchEvent(new CartErrorEvent({ error: String(error), code: 'INVALID' }));
    setLabel(button.dataset.error || '');
    setTimeout(() => setLabel(button.dataset.label || ''), 3000);
  } finally {
    button.removeAttribute('aria-busy');
  }
});

class Bb2Row extends HTMLElement {
  connectedCallback() {
    this.track = this.querySelector('[data-bb2-track]');
    this.prev = this.querySelector('[data-bb2-prev]');
    this.next = this.querySelector('[data-bb2-next]');
    if (!this.track) return;
    this.prev?.addEventListener('click', () => this.#scroll(-1));
    this.next?.addEventListener('click', () => this.#scroll(1));
    this.track.addEventListener('scroll', this.#update, { passive: true });
    this.resizeObserver = new ResizeObserver(this.#update);
    this.resizeObserver.observe(this.track);
    this.#update();
  }

  disconnectedCallback() {
    this.resizeObserver?.disconnect();
  }

  /** @param {number} dir 1 = forward (reading direction) */
  #scroll(dir) {
    const rtl = getComputedStyle(this.track).direction === 'rtl';
    const amount = this.track.clientWidth * 0.9 * dir * (rtl ? -1 : 1);
    this.track.scrollBy({ left: amount, behavior: 'smooth' });
  }

  #update = () => {
    const { scrollWidth, clientWidth } = this.track;
    const pos = Math.abs(this.track.scrollLeft);
    const overflow = scrollWidth - clientWidth > 4;
    this.toggleAttribute('data-overflow', overflow);
    if (this.prev) this.prev.disabled = pos < 4;
    if (this.next) this.next.disabled = pos > scrollWidth - clientWidth - 4;
  };
}

if (!customElements.get('bb2-row')) customElements.define('bb2-row', Bb2Row);

/* Peek-in: elements with [data-bb2-peek] get .is-peeking once they are well into view */
(() => {
  const items = document.querySelectorAll('[data-bb2-peek]:not(.is-peeking)');
  if (!items.length) return;
  if (!('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    items.forEach((el) => el.classList.add('is-peeking'));
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-peeking');
        io.unobserve(entry.target);
      }
    },
    { rootMargin: '0px 0px -20% 0px', threshold: 0.6 }
  );
  items.forEach((el) => io.observe(el));
})();

/* ---------------------------------------------------------------------------
   Stage doors: the arch opens into a full-screen wash of its colour, the bunny
   glides to the centre, then we navigate. The next page picks the same colour
   up (see the inline script in layout/theme.liquid) and lifts it away.
   --------------------------------------------------------------------------- */
(() => {
  if (window.__bb2Doors) return;
  window.__bb2Doors = true;

  const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const EASE = 'cubic-bezier(0.76, 0, 0.24, 1)';
  const DURATION = 700;

  const prefetch = (href) => {
    if (document.querySelector(`link[rel="prefetch"][href="${CSS.escape(href)}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = href;
    document.head.append(link);
  };

  document.addEventListener('pointerdown', (event) => {
    const door = event.target instanceof Element && event.target.closest('[data-bb2-door]');
    if (door instanceof HTMLAnchorElement) prefetch(door.href);
  });

  document.addEventListener('click', (event) => {
    const door = event.target instanceof Element && event.target.closest('[data-bb2-door]');
    if (!(door instanceof HTMLAnchorElement)) return;
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (door.target && door.target !== '_self') return;
    if (reduce() || !('animate' in Element.prototype)) return;

    const arch = door.querySelector('.bb2-stages__arch');
    const art = door.querySelector('.bb2-stages__art');
    if (!arch) return;
    event.preventDefault();

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const r = arch.getBoundingClientRect();
    const color = getComputedStyle(arch).backgroundColor;
    const top = r.width / 2;

    const fx = document.createElement('div');
    fx.className = 'bb2-door-fx';
    fx.style.background = color;
    fx.setAttribute('aria-hidden', 'true');

    let artTarget = null;
    if (art instanceof HTMLImageElement) {
      const a = art.getBoundingClientRect();
      const scale = Math.min(2, (vh * 0.34) / a.height, (vw * 0.6) / a.width);
      const clone = art.cloneNode(true);
      clone.removeAttribute('srcset');
      clone.removeAttribute('loading');
      clone.className = 'bb2-door-fx__art';
      Object.assign(clone.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px` });
      fx.append(clone);
      const dx = vw / 2 - (a.left + a.width / 2);
      const dy = vh / 2 - (a.top + a.height / 2);
      clone.animate(
        [{ transform: 'translate(0, 0) scale(1)' }, { transform: `translate(${dx}px, ${dy}px) scale(${scale})` }],
        { duration: DURATION, easing: EASE, fill: 'forwards' }
      );
      artTarget = { src: art.currentSrc || art.src, w: a.width * scale, h: a.height * scale };
    }

    document.body.append(fx);
    door.classList.add('is-opening');

    const from = `inset(${r.top}px ${vw - r.right}px ${vh - r.bottom}px ${r.left}px round ${top}px ${top}px 18px 18px)`;
    const to = 'inset(0px 0px 0px 0px round 0px 0px 0px 0px)';
    const anim = fx.animate([{ clipPath: from }, { clipPath: to }], { duration: DURATION, easing: EASE, fill: 'forwards' });

    try {
      sessionStorage.setItem('bb2-door', JSON.stringify({ c: color, t: Date.now(), art: artTarget }));
    } catch (e) {}

    let gone = false;
    const go = () => {
      if (gone) return;
      gone = true;
      fx.classList.add('is-waiting');
      window.location.assign(door.href);
    };
    anim.finished.then(go, go);
    setTimeout(go, DURATION + 300);
  });

  // Coming back with the browser's back button: clear the old wash.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    document.querySelectorAll('.bb2-door-fx').forEach((el) => el.remove());
    document.querySelectorAll('[data-bb2-door].is-opening').forEach((el) => el.classList.remove('is-opening'));
  });
})();

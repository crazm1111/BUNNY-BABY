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

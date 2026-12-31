/**
 * Bunny Friday header behaviour:
 *  - <bb-header-search>: visible desktop search field that hands off to the predictive search modal.
 *  - <bb-mega-nav>: desktop tabs + Quick Directory (hover intent, click, Escape, outside click, aria-expanded).
 *  - <bb-drawer>: mobile accordion drawer (dialog, scroll lock, one category group open at a time).
 */

/* ------------------------------------------------------------------ */
/* Visible search field                                                */
/* ------------------------------------------------------------------ */
class BbHeaderSearch extends HTMLElement {
  connectedCallback() {
    this.input = this.querySelector('input[type="search"]');
    if (!this.input) return;
    this.input.addEventListener('input', this.#handOff);
    this.input.addEventListener('click', this.#handOff);
  }

  disconnectedCallback() {
    this.input?.removeEventListener('input', this.#handOff);
    this.input?.removeEventListener('click', this.#handOff);
  }

  #handOff = () => {
    const modal = /** @type {any} */ (document.getElementById('search-modal'));
    if (!modal || typeof modal.showDialog !== 'function') return; // fall back to plain form submit

    const value = this.input.value;
    modal.showDialog();

    requestAnimationFrame(() => {
      const modalInput = /** @type {HTMLInputElement|null} */ (modal.querySelector('input[type="search"]'));
      if (!modalInput) return;
      modalInput.value = value;
      modalInput.focus();
      modalInput.setSelectionRange?.(value.length, value.length);
      if (value) modalInput.dispatchEvent(new Event('input', { bubbles: true }));
      this.input.value = '';
    });
  };
}

/* ------------------------------------------------------------------ */
/* Desktop navigation + Quick Directory                               */
/* ------------------------------------------------------------------ */
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

class BbMegaNav extends HTMLElement {
  /** @type {HTMLElement|null} */
  #openItem = null;
  #openTimer = 0;
  #closeTimer = 0;
  #hideTimer = 0;

  connectedCallback() {
    this.items = [...this.querySelectorAll('[data-bb-nav-item]')];
    for (const item of this.items) {
      const trigger = item.querySelector('[data-bb-nav-trigger]');
      const panel = item.querySelector('[data-bb-nav-panel]');
      if (!trigger || !panel) continue;

      trigger.addEventListener('click', () => (this.#openItem === item ? this.close() : this.open(item)));

      // Hover intent: a short delay before opening, a grace period before closing so the
      // cursor can travel from the tab to the directory without it snapping shut.
      for (const el of [trigger, panel.firstElementChild]) {
        el?.addEventListener('pointerenter', (event) => {
          if (/** @type {PointerEvent} */ (event).pointerType !== 'mouse') return;
          clearTimeout(this.#closeTimer);
          clearTimeout(this.#openTimer);
          if (this.#openItem !== item) this.#openTimer = window.setTimeout(() => this.open(item), 140);
        });
        el?.addEventListener('pointerleave', (event) => {
          if (/** @type {PointerEvent} */ (event).pointerType !== 'mouse') return;
          clearTimeout(this.#openTimer);
          this.#closeTimer = window.setTimeout(() => {
            if (this.#openItem === item && !item.contains(document.activeElement)) this.close();
          }, 260);
        });
      }

      item.addEventListener('focusout', (event) => {
        const next = /** @type {Node|null} */ (/** @type {FocusEvent} */ (event).relatedTarget);
        if (this.#openItem === item && next && !item.contains(next)) this.close();
      });

      trigger.addEventListener('keydown', (event) => {
        if (/** @type {KeyboardEvent} */ (event).key === 'ArrowDown') {
          event.preventDefault();
          this.open(item);
          /** @type {HTMLElement|null} */ (panel.querySelector('a'))?.focus();
        }
      });

      // Selecting a destination closes the directory.
      panel.addEventListener('click', (event) => {
        if (/** @type {HTMLElement} */ (event.target).closest('a')) this.close();
      });
    }

    this.addEventListener('keydown', this.#onKeydown);
    document.addEventListener('click', this.#onDocumentClick);
  }

  disconnectedCallback() {
    this.removeEventListener('keydown', this.#onKeydown);
    document.removeEventListener('click', this.#onDocumentClick);
    document.documentElement.classList.remove('bbh-dir-open');
  }

  /** @param {HTMLElement} item */
  open(item) {
    if (this.#openItem && this.#openItem !== item) this.close();
    const trigger = item.querySelector('[data-bb-nav-trigger]');
    const panel = /** @type {HTMLElement|null} */ (item.querySelector('[data-bb-nav-panel]'));
    if (!trigger || !panel) return;
    clearTimeout(this.#hideTimer);
    panel.hidden = false;
    // Next frame, so the fade + drop transition starts from the closed state.
    requestAnimationFrame(() => requestAnimationFrame(() => panel.classList.add('is-visible')));
    trigger.setAttribute('aria-expanded', 'true');
    item.classList.add('is-open');
    document.documentElement.classList.add('bbh-dir-open');
    this.#openItem = item;
  }

  close({ focusTrigger = false } = {}) {
    const item = this.#openItem;
    if (!item) return;
    const trigger = /** @type {HTMLElement|null} */ (item.querySelector('[data-bb-nav-trigger]'));
    const panel = /** @type {HTMLElement|null} */ (item.querySelector('[data-bb-nav-panel]'));
    if (panel) {
      panel.classList.remove('is-visible');
      this.#hideTimer = window.setTimeout(() => {
        if (!panel.classList.contains('is-visible')) panel.hidden = true;
      }, reducedMotion() ? 0 : 200);
    }
    trigger?.setAttribute('aria-expanded', 'false');
    item.classList.remove('is-open');
    document.documentElement.classList.remove('bbh-dir-open');
    this.#openItem = null;
    if (focusTrigger) trigger?.focus();
  }

  /** @param {KeyboardEvent} event */
  #onKeydown = (event) => {
    if (event.key === 'Escape' && this.#openItem) {
      event.stopPropagation();
      this.close({ focusTrigger: true });
    }
  };

  /** @param {MouseEvent} event */
  #onDocumentClick = (event) => {
    if (this.#openItem && !this.#openItem.contains(/** @type {Node} */ (event.target))) this.close();
  };
}

/* ------------------------------------------------------------------ */
/* Mobile accordion drawer                                             */
/* ------------------------------------------------------------------ */
class BbDrawer extends HTMLElement {
  connectedCallback() {
    this.dialog = /** @type {HTMLDialogElement|null} */ (this.querySelector('dialog'));
    this.openButton = /** @type {HTMLElement|null} */ (this.querySelector('[data-bb-drawer-open]'));
    if (!this.dialog || !this.openButton) return;

    // The dialog lives inside the sticky header; move it to <body> so it is never clipped
    // or re-rendered by header morphing.
    document.body.append(this.dialog);

    this.openButton.addEventListener('click', this.open);
    this.dialog.addEventListener('click', this.#onDialogClick);
    this.dialog.addEventListener('close', this.#onClose);
    this.dialog.addEventListener('cancel', this.#onCancel);
  }

  disconnectedCallback() {
    this.openButton?.removeEventListener('click', this.open);
    this.dialog?.remove();
  }

  open = () => {
    const dialog = this.dialog;
    if (!dialog || dialog.open) return;
    // Every visit starts the same way: Shop by Category open, all six groups closed.
    const main = dialog.querySelector('.bbh-acc--main');
    if (main instanceof HTMLDetailsElement) main.open = true;
    for (const group of dialog.querySelectorAll('.bbh-acc--group')) {
      if (group instanceof HTMLDetailsElement) group.open = false;
    }
    dialog.showModal();
    /** @type {HTMLElement|null} */ (dialog.querySelector('.bbh-drawer__scroll'))?.scrollTo(0, 0);
    requestAnimationFrame(() => dialog.classList.add('is-open'));
    this.openButton?.setAttribute('aria-expanded', 'true');
    document.documentElement.classList.add('bb-scroll-lock');
  };

  close = () => {
    const dialog = this.dialog;
    if (!dialog?.open) return;
    dialog.classList.remove('is-open');
    if (reducedMotion()) {
      dialog.close();
    } else {
      window.setTimeout(() => dialog.close(), 220);
    }
  };

  /** @param {Event} event */
  #onCancel = (event) => {
    event.preventDefault();
    this.close();
  };

  #onClose = () => {
    this.dialog?.classList.remove('is-open');
    this.openButton?.setAttribute('aria-expanded', 'false');
    document.documentElement.classList.remove('bb-scroll-lock');
    this.openButton?.focus();
  };

  /** @param {MouseEvent} event */
  #onDialogClick = (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (target === this.dialog || target.closest('[data-bb-drawer-close]')) this.close();
  };
}

if (!customElements.get('bb-header-search')) customElements.define('bb-header-search', BbHeaderSearch);
if (!customElements.get('bb-mega-nav')) customElements.define('bb-mega-nav', BbMegaNav);
if (!customElements.get('bb-drawer')) customElements.define('bb-drawer', BbDrawer);


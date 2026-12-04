// SafetyCatch website: the mobile menu and the language picker. Apache-2.0.
'use strict';

// ---- mobile menu ------------------------------------------------------------
const toggle = document.querySelector('.nav__toggle');
const list = document.getElementById('nav-list');

if (toggle && list) {
  const set = (open) => {
    toggle.setAttribute('aria-expanded', String(open));
    list.classList.toggle('is-open', open);
  };
  toggle.addEventListener('click', () => set(toggle.getAttribute('aria-expanded') !== 'true'));
  list.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('a')) set(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      set(false);
      toggle.focus();
    }
  });
}

// ---- language picker ----------------------------------------------------------
// Shows the scam checker in the language the visitor's browser asks for (the
// app itself does the same), English otherwise. Nothing is stored or sent:
// the choice comes from navigator.languages and lives only on this page.
const shot = document.getElementById('lang-shot');
const buttons = [...document.querySelectorAll('.langs__btn')];

if (shot instanceof HTMLImageElement && buttons.length > 0) {
  const byLang = new Map(buttons.map((b) => [b.dataset.lang, b]));
  let wanted = '';

  const show = (button, animate) => {
    const src = button.dataset.src;
    const alt = button.dataset.alt;
    if (!src || !alt) return;
    for (const b of buttons) b.setAttribute('aria-pressed', String(b === button));
    if (shot.getAttribute('src') === src) return;
    wanted = src;
    if (!animate) {
      shot.src = src;
      shot.alt = alt;
      return;
    }
    // Load the new picture first, then swap, so the phone never shows a blank screen.
    shot.classList.add('is-swapping');
    const next = new Image();
    next.src = src;
    const swap = () => {
      if (wanted !== src) return; // a later click won
      shot.src = src;
      shot.alt = alt;
      shot.classList.remove('is-swapping');
    };
    next.decode().then(swap, swap);
  };

  const preferred = (navigator.languages && navigator.languages.length > 0 ? navigator.languages : [navigator.language || 'en'])
    .map((tag) => String(tag).toLowerCase().split('-')[0])
    .find((code) => byLang.has(code));
  const first = (preferred && byLang.get(preferred)) || byLang.get('en') || buttons[0];
  show(first, false);

  for (const b of buttons) b.addEventListener('click', () => show(b, true));
}

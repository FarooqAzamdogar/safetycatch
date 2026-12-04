// Copyright 2026 The SafetyCatch Authors
// SPDX-License-Identifier: Apache-2.0

// Checks the built site (dist/) in headless Chrome:
// - at five screen widths: no sideways scrolling, fonts and images load, no
//   console errors, no Content Security Policy violations, and no request to
//   any other server;
// - every in-page link has a target, outside links use https;
// - the mobile menu opens, closes with Escape and gives focus back;
// - an accessibility audit with axe-core (WCAG 2.1 A and AA rules plus best
//   practices) finds no violations.
// SHOTS=<folder> saves full-page screenshots for review (default: .shots/).
// SITE_URL=<address> checks a published copy instead of dist/.
//   node scripts/build.ts && node scripts/check.ts

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser, type Page } from './chrome.ts';
import { serve } from './serve.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.resolve(ROOT, process.env['SHOTS'] ?? '.shots');
mkdirSync(SHOTS, { recursive: true });

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = ''): void => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const VIEWPORTS: ReadonlyArray<readonly [string, number, number, boolean]> = [
  ['desktop-1440', 1440, 900, false],
  ['laptop-1024', 1024, 768, false],
  ['tablet-768', 768, 1024, true],
  ['phone-390', 390, 844, true],
  ['small-320', 320, 640, true],
];

// SITE_URL=https://safetycatch.github.io/safetycatch/ checks the live site instead of dist/.
const SITE_URL = process.env['SITE_URL'];
const server = SITE_URL ? { url: SITE_URL.endsWith('/') ? SITE_URL : `${SITE_URL}/`, close: async () => undefined } : await serve(path.join(ROOT, 'dist'));
const browser = await Browser.launch();

async function load(p: Page, url: string): Promise<void> {
  await p.goto(url);
  await p.evaluate(`document.fonts.ready.then(() => true)`);
  // load the lazy images too
  await p.evaluate(`(async () => { for (const img of document.images) img.loading = 'eager'; await Promise.all([...document.images].map((i) => i.decode().catch(() => null))); return true; })()`);
  // let the entrance animations finish before measuring or taking pictures
  await new Promise((r) => setTimeout(r, 1300));
}

try {
  // ---- 1. Every screen width ------------------------------------------------
  for (const [name, width, height, mobile] of VIEWPORTS) {
    const p = await browser.page();
    await p.viewport(width, height, mobile ? 2 : 1, mobile);
    await load(p, server.url);
    const layout = await p.evaluate<{ scroll: number; inner: number; wide: string[] }>(`(() => {
      const inner = document.documentElement.clientWidth;
      const wide = [...document.querySelectorAll('body *')].filter((el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.right > inner + 1 && s.position !== 'fixed' && !el.closest('.code, .term, .hero__stage, .card--feature');
      }).slice(0, 5).map((el) => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''));
      return { scroll: document.documentElement.scrollWidth, inner, wide };
    })()`);
    check(`${name}: no sideways scrolling`, layout.scroll <= layout.inner && layout.wide.length === 0, `page ${layout.scroll}px, screen ${layout.inner}px ${layout.wide.join(' ')}`);
    const headerTop = await p.evaluate<number>(`Math.round(document.querySelector('body > header').getBoundingClientRect().top)`);
    check(`${name}: the header starts at the top of the page`, headerTop === 0, `header at ${headerTop}px`);
    const fontsOk = await p.evaluate<boolean>(`document.fonts.check('600 20px "Geist Variable"') && document.fonts.check('italic 400 20px "Instrument Serif"') && [...document.fonts].some((f) => f.family.includes('Geist') && f.status === 'loaded')`);
    check(`${name}: the site's own fonts are used`, fontsOk);
    const broken = await p.evaluate<string[]>(`[...document.images].filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute('src'))`);
    check(`${name}: every image loads`, broken.length === 0, broken.join(', '));
    const shot = await p.screenshot('png', 0, true);
    writeFileSync(path.join(SHOTS, `${name}.png`), shot);
  }

  // ---- 2. Requests, errors, links, structure ----------------------------------
  const p = await browser.page();
  await p.viewport(1280, 800);
  await load(p, server.url);
  await p.evaluate(`window.scrollTo(0, document.body.scrollHeight)`);
  await new Promise((r) => setTimeout(r, 500));
  const requests = p.events.filter((e) => e.method === 'Network.requestWillBeSent').map((e) => String((e.params['request'] as Record<string, unknown>)['url']));
  const foreign = requests.filter((u) => !u.startsWith(server.url) && !u.startsWith('data:'));
  check('no request to any other server', foreign.length === 0, foreign.slice(0, 3).join(', '));
  const failed = p.events.filter((e) => e.method === 'Network.loadingFailed').map((e) => String(e.params['errorText']));
  check('no failed request', failed.length === 0, failed.join(', '));
  const errors = p.events
    .filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Log.entryAdded' && ['error', 'warning'].includes(String((e.params['entry'] as Record<string, unknown>)['level']))) || (e.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(String(e.params['type']))))
    .map((e) => JSON.stringify(e.params).slice(0, 300));
  check('no console errors, warnings or policy violations', errors.length === 0, errors.join(' | '));

  const links = await p.evaluate<{ missing: string[]; insecure: string[]; noRel: string[]; h1: number; skipped: string[]; noAlt: number; total: number }>(`(() => {
    const a = [...document.querySelectorAll('a[href]')];
    const missing = a.map((x) => x.getAttribute('href')).filter((h) => h.startsWith('#') && h.length > 1 && !document.getElementById(h.slice(1)));
    const ext = a.filter((x) => /^[a-z]+:/i.test(x.getAttribute('href')));
    const insecure = ext.map((x) => x.getAttribute('href')).filter((h) => !h.startsWith('https://'));
    const noRel = ext.filter((x) => !x.href.startsWith('https://safetycatch.github.io/') && !(x.rel || '').includes('noopener')).map((x) => x.getAttribute('href'));
    const levels = [...document.querySelectorAll('h1, h2, h3, h4')].map((h) => Number(h.tagName[1]));
    const skipped = [];
    levels.forEach((l, i) => { if (i > 0 && l > levels[i - 1] + 1) skipped.push('h' + levels[i - 1] + '->h' + l); });
    return { missing, insecure, noRel, h1: document.querySelectorAll('h1').length, skipped, noAlt: [...document.images].filter((i) => !i.hasAttribute('alt')).length, total: a.length };
  })()`);
  check('every in-page link has a target', links.missing.length === 0, links.missing.join(', '));
  check('outside links use https and rel="noopener"', links.insecure.length === 0 && links.noRel.length === 0, [...links.insecure, ...links.noRel].join(', '));
  check('one h1, and headings do not skip a level', links.h1 === 1 && links.skipped.length === 0, links.skipped.join(', '));
  check('every image has alt text', links.noAlt === 0);

  // ---- 3. Mobile menu --------------------------------------------------------------
  const m = await browser.page();
  await m.viewport(390, 844, 2, true);
  await load(m, server.url);
  const closed = await m.evaluate<boolean>(`getComputedStyle(document.getElementById('nav-list')).display === 'none'`);
  await m.evaluate(`document.querySelector('.nav__toggle').click()`);
  const opened = await m.evaluate<boolean>(`getComputedStyle(document.getElementById('nav-list')).display !== 'none' && document.querySelector('.nav__toggle').getAttribute('aria-expanded') === 'true'`);
  await m.evaluate(`document.querySelector('#nav-list a').focus()`);
  await m.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await m.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  const escaped = await m.evaluate<boolean>(`getComputedStyle(document.getElementById('nav-list')).display === 'none' && document.activeElement === document.querySelector('.nav__toggle')`);
  check('mobile menu opens, and Escape closes it and returns focus', closed && opened && escaped, `closed ${closed}, opened ${opened}, escape ${escaped}`);

  // ---- 4. Language picker ----------------------------------------------------------------
  // English by default; the browser's own language when the app has it; a click
  // switches the picture; every picture the buttons point to exists.
  const pressed = `document.querySelector('.langs__btn[aria-pressed="true"]')?.dataset.lang + ' ' + document.getElementById('lang-shot').getAttribute('src')`;
  const en = await browser.page();
  await en.send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (site check)', acceptLanguage: 'en-GB,en' });
  await en.viewport(1280, 800);
  await load(en, server.url);
  const enState = await en.evaluate<string>(pressed);
  await en.evaluate(`document.querySelector('.langs__btn[data-lang="fr"]').click()`);
  const clicked = await en.waitFor(`document.getElementById('lang-shot').getAttribute('src').endsWith('app-lang-fr.webp') && document.getElementById('lang-shot').complete && document.getElementById('lang-shot').naturalWidth > 0 && !document.getElementById('lang-shot').classList.contains('is-swapping')`, 8000);
  const missing = await en.evaluate<string[]>(`Promise.all([...document.querySelectorAll('.langs__btn')].map((b) => new Promise((done) => { const i = new Image(); i.onload = () => done(i.naturalWidth > 0 ? '' : b.dataset.src); i.onerror = () => done(b.dataset.src); i.src = b.dataset.src; }))).then((a) => a.filter(Boolean))`);
  const es = await browser.page();
  await es.send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (site check)', acceptLanguage: 'es-MX,es' });
  await es.viewport(1280, 800);
  await load(es, server.url);
  const esState = await es.evaluate<string>(pressed);
  const de = await browser.page();
  await de.send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (site check)', acceptLanguage: 'de-DE,de' });
  await de.viewport(1280, 800);
  await load(de, server.url);
  const deState = await de.evaluate<string>(pressed);
  check(
    'language picker: English by default, the browser language when the app has it, a click switches the picture',
    enState === 'en ./img/app-lang-en.webp' && esState === 'es ./img/app-lang-es.webp' && deState === 'en ./img/app-lang-en.webp' && clicked && missing.length === 0,
    `en-GB: ${enState}; es-MX: ${esState}; de-DE: ${deState}; click: ${clicked}; missing: ${missing.join(', ')}`,
  );

  // ---- 5. Accessibility audit (axe-core) ----------------------------------------------
  for (const [name, width, height, mobile] of [VIEWPORTS[0], VIEWPORTS[3]] as const) {
    const a = await browser.page();
    await a.send('Page.setBypassCSP', { enabled: true });
    await a.viewport(width, height, mobile ? 2 : 1, mobile);
    await load(a, server.url);
    await a.evaluate(readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8'));
    const report = await a.evaluate<{ violations: { id: string; impact: string; nodes: number; target: string }[]; incomplete: number }>(`axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } }).then((r) => ({
      violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, target: String(v.nodes[0]?.target ?? '') })),
      incomplete: r.incomplete.length,
    }))`);
    check(`${name}: accessibility audit (axe-core) finds no violations`, report.violations.length === 0, report.violations.map((v) => `${v.id} (${v.impact}, ${v.nodes}x, e.g. ${v.target})`).join('; ') || `${report.incomplete} rules need a person to check (contrast over glass and images)`);
  }
} finally {
  await browser.close();
  await server.close();
}

const failedCount = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failedCount}/${results.length} site checks passed. Screenshots: ${SHOTS}`);
if (failedCount > 0) process.exitCode = 1;

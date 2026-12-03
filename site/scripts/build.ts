// Copyright 2026 The SafetyCatch Authors
// SPDX-License-Identifier: Apache-2.0

// Builds the website into dist/:
// - Font Awesome icons named in the HTML (`#i-<style>-<name>`) are inlined as an
//   SVG sprite, so no icon font and no third-party request is needed. A missing
//   icon name stops the build.
// - Only the Latin and Latin Extended font files are copied, with an @font-face
//   file whose addresses point at them.
// - Images are copied only if a page or the stylesheet uses them.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const MODULES = path.join(ROOT, 'node_modules');
const FA = path.join(MODULES, '@fortawesome/fontawesome-free/svgs');

rmSync(DIST, { recursive: true, force: true });
mkdirSync(path.join(DIST, 'img'), { recursive: true });
mkdirSync(path.join(DIST, 'fonts'), { recursive: true });

// ---- icons ---------------------------------------------------------------
function sprite(html: string): string {
  const ids = [...new Set([...html.matchAll(/#i-(solid|regular|brands)-([a-z0-9-]+)/g)].map((m) => `${m[1]}/${m[2]}`))].sort();
  const symbols = ids.map((id) => {
    const file = path.join(FA, `${id}.svg`);
    if (!existsSync(file)) throw new Error(`Unknown Font Awesome icon: ${id}`);
    const svg = readFileSync(file, 'utf8');
    const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1];
    const paths = [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => `<path d="${m[1]}"/>`).join('');
    if (!viewBox || !paths) throw new Error(`Could not read icon ${id}`);
    return `<symbol id="i-${id.replace('/', '-')}" viewBox="${viewBox}">${paths}</symbol>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" class="sprite" width="0" height="0" aria-hidden="true" focusable="false"><!-- Font Awesome Free ${faVersion()} by @fontawesome, https://fontawesome.com, icons CC BY 4.0 --><defs>${symbols.join('')}</defs></svg>`;
}

function faVersion(): string {
  return (JSON.parse(readFileSync(path.join(MODULES, '@fortawesome/fontawesome-free/package.json'), 'utf8')) as { version: string }).version;
}

// ---- fonts ---------------------------------------------------------------
const FONT_CSS: ReadonlyArray<readonly [string, string]> = [
  ['@fontsource-variable/geist', 'wght.css'],
  ['@fontsource-variable/geist-mono', 'wght.css'],
  ['@fontsource/instrument-serif', '400.css'],
  ['@fontsource/instrument-serif', '400-italic.css'],
];
const KEEP_SUBSETS = /^(latin|latin-ext)$/;

function fonts(): void {
  const out: string[] = ['/* Self-hosted fonts (SIL Open Font License): Geist and Geist Mono by Vercel, Instrument Serif by Instrument. */'];
  for (const [pkg, file] of FONT_CSS) {
    const dir = path.join(MODULES, pkg);
    const css = readFileSync(path.join(dir, file), 'utf8');
    for (const block of css.split(/(?=\/\* )/)) {
      // Each block starts with a comment such as "/* geist-latin-ext-wght-normal */".
      const subset = /^\/\* [a-z-]*?-(latin(?:-ext)?)-(?:wght|400)-[a-z]+ \*\//.exec(block)?.[1];
      if (!subset || !KEEP_SUBSETS.test(subset)) continue;
      const face = block.replace(/url\(\.\/files\/([^)]+)\)/g, (_m, name: string) => {
        if (name.endsWith('.woff2')) copyFileSync(path.join(dir, 'files', name), path.join(DIST, 'fonts', name));
        return `url(./${name})`;
      });
      // keep only the woff2 source
      out.push(face.replace(/,\s*url\([^)]+\.woff\)\s*format\('woff'\)/g, '').trim());
    }
  }
  writeFileSync(path.join(DIST, 'fonts', 'fonts.css'), `${out.join('\n\n')}\n`);
}

// ---- pages, styles, images ----------------------------------------------
const pages = readdirSync(SRC).filter((f) => f.endsWith('.html'));
let used = '';
for (const page of pages) {
  let html = readFileSync(path.join(SRC, page), 'utf8');
  if (html.includes('<!-- ICONS -->')) html = html.replace('<!-- ICONS -->', sprite(html));
  writeFileSync(path.join(DIST, page), html);
  used += html;
}
const css = readFileSync(path.join(SRC, 'styles.css'), 'utf8');
writeFileSync(path.join(DIST, 'styles.css'), css);
used += css;
copyFileSync(path.join(SRC, 'main.js'), path.join(DIST, 'main.js'));
copyFileSync(path.join(SRC, 'favicon.svg'), path.join(DIST, 'favicon.svg'));
let images = 0;
for (const img of readdirSync(path.join(SRC, 'img'))) {
  if (img === 'og.png' || used.includes(`img/${img}`)) {
    copyFileSync(path.join(SRC, 'img', img), path.join(DIST, 'img', img));
    images++;
  }
}
fonts();
writeFileSync(path.join(DIST, 'robots.txt'), 'User-agent: *\nAllow: /\n');
writeFileSync(path.join(DIST, '.nojekyll'), '');

const fontFiles = readdirSync(path.join(DIST, 'fonts')).filter((f) => f.endsWith('.woff2'));
console.log(`Built ${pages.length} pages, ${images} images, ${fontFiles.length} font files into dist/.`);

// Copyright 2026 The SafetyCatch Authors
// SPDX-License-Identifier: Apache-2.0

// Makes src/img/og.png, the 1200 x 630 picture shown when the site is shared,
// from the top of the built page. Run after a build, then build again:
//   node scripts/build.ts && node scripts/og.ts && node scripts/build.ts

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser } from './chrome.ts';
import { serve } from './serve.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = await serve(path.join(ROOT, 'dist'));
const browser = await Browser.launch();
try {
  const p = await browser.page();
  await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await p.viewport(1200, 630, 1);
  await p.goto(server.url);
  await p.evaluate(`document.fonts.ready.then(() => true)`);
  // no header bar in the picture, and the hero lifted a little
  await p.evaluate(`(() => { document.querySelector('body > header').style.display = 'none'; window.scrollTo(0, 24); return true; })()`);
  await new Promise((r) => setTimeout(r, 600));
  writeFileSync(path.join(ROOT, 'src/img/og.png'), await p.screenshot('png'));
  console.log('Wrote src/img/og.png (1200 x 630).');
} finally {
  await browser.close();
  await server.close();
}

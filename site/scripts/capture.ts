// Copyright 2026 The SafetyCatch Authors
// SPDX-License-Identifier: Apache-2.0

// Takes the phone screenshots shown on the website from the REAL scam checker
// (its built dist/ folder next to this repository), so the site never shows a
// made-up screen. Synthetic test messages only (.example addresses).
// Run locally when the app's look changes:
//   (in ../safetycatch-scam-checker)  pnpm run build
//   (here)                             node scripts/capture.ts
// Writes src/img/app-*.webp (390 x 844 CSS pixels at 2x).

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng } from '../../safetycatch-scam-checker/scripts/png.ts';
import { encodeQr, renderQr } from '../../safetycatch-scam-checker/test/helpers/qr-encode.ts';
import { Browser } from './chrome.ts';
import { serve } from './serve.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '../../safetycatch-scam-checker/dist');
const OUT = path.resolve(HERE, '../src/img');

const PARCEL = 'Your parcel is on hold. Pay the customs fee of 2.99 within 24 hours or it will be returned: http://post-delivery-fee.example/pay';
// The same bank scam in each language of the app, for the website's language
// picker (app-lang-<code>.webp). Made-up numbers from test or unused ranges.
const BANK_SCAM: Readonly<Record<string, string>> = {
  en: 'Your bank account has been blocked. Send your ATM card number and PIN to this number right away: 07700 900123',
  es: 'Su cuenta bancaria ha sido bloqueada. Envíe de inmediato el número de su tarjeta y su PIN a este número: 600 000 123',
  fr: 'Votre compte bancaire a été bloqué. Envoyez immédiatement le numéro de votre carte bancaire et votre code PIN à ce numéro : 06 00 00 01 23',
  pt: 'Sua conta bancária foi bloqueada. Envie imediatamente o número do seu cartão e a sua senha para este número: 11 90000-0123',
  ar: 'تم إيقاف حسابك البنكي. أرسل رقم بطاقة الصراف الآلي والرقم السري فوراً إلى هذا الرقم 0500000123',
  hi: 'आपका बैंक खाता बंद कर दिया गया है। अपना एटीएम कार्ड नंबर और पिन तुरंत इस नंबर पर भेजें 9000000123',
  ur: 'آپ کا بینک اکاؤنٹ بند کر دیا گیا ہے۔ اپنا اے ٹی ایم کارڈ نمبر اور پن کوڈ فوری طور پر اس نمبر پر بھیجیں 03001234567',
  id: 'Rekening bank Anda telah diblokir. Segera kirim nomor kartu ATM dan PIN Anda ke nomor ini: 0812 0000 0123',
};
// The shape of a WhatsApp "link a device" code (made-up key material).
const B64 = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3ODk=';
const WHATSAPP = `2@${B64.slice(0, 40)},${B64.slice(0, 44)},${B64.slice(4, 48)},${B64.slice(0, 24)}`;

const work = mkdtempSync(path.join(tmpdir(), 'safetycatch-capture-'));
const qrFile = path.join(work, 'qr.png');
const pic = renderQr(encodeQr(WHATSAPP), { scale: 8 });
writeFileSync(qrFile, encodePng(pic.width, pic.height, pic.data));

const server = await serve(APP);
const browser = await Browser.launch();
try {
  const p = await browser.page();
  await p.viewport(390, 844, 2, true);
  await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  const js = (v: unknown): string => JSON.stringify(v);
  const shot = async (name: string): Promise<void> => {
    await p.evaluate(`window.scrollTo(0, 0)`);
    await new Promise((r) => setTimeout(r, 400));
    writeFileSync(path.join(OUT, `${name}.webp`), await p.screenshot('webp', 82));
    console.log(`wrote ${name}.webp`);
  };
  const route = async (hash: string, ready: string): Promise<void> => {
    await p.evaluate(`location.hash = ${js(hash)}`);
    await p.waitFor(`document.querySelector(${js(ready)})`, 8000);
  };
  const typeAndCheck = async (text: string): Promise<void> => {
    await route('check', '#check-input');
    await p.evaluate(`(() => { const i = document.querySelector('#check-input'); i.value = ${js(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  };
  const submit = async (): Promise<void> => {
    await p.evaluate(`document.querySelector('#check-submit').click()`);
    if (!(await p.waitFor(`document.querySelector('section.result') && location.hash === '#result'`, 30000))) throw new Error('no result');
  };

  await p.goto(server.url);
  await p.waitFor(`document.querySelector('#view-title')?.textContent === 'Check a message or link'`, 20000);
  await p.waitFor(`document.documentElement.dataset.offlineReady === 'true'`, 30000);

  await typeAndCheck(PARCEL);
  await shot('app-check');
  await submit();
  await shot('app-result');

  await route('scan', '#scan-file');
  const { root } = (await p.send('DOM.getDocument')) as { root: { nodeId: number } };
  const { nodeId } = (await p.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#scan-file' })) as { nodeId: number };
  await p.send('DOM.setFileInputFiles', { nodeId, files: [qrFile] });
  if (!(await p.waitFor(`document.querySelector('section.result') && location.hash === '#result'`, 30000))) throw new Error('no QR result');
  await shot('app-qr');

  await route('call', 'main');
  await new Promise((r) => setTimeout(r, 500));
  await shot('app-call');

  for (const [lang, text] of Object.entries(BANK_SCAM)) {
    await route('more', '#language');
    await p.evaluate(`(() => { const s = document.querySelector('#language'); s.value = ${js(lang)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    if (!(await p.waitFor(`document.documentElement.lang === ${js(lang)}`, 5000))) throw new Error(`app did not switch to ${lang}`);
    await typeAndCheck(text);
    await submit();
    const level = await p.evaluate<string>(`document.querySelector('section.result')?.dataset.level ?? document.querySelector('section.result')?.className ?? ''`);
    console.log(`${lang}: ${level}`);
    await shot(`app-lang-${lang}`);
  }
  // Leave the app in English for the next run.
  await route('more', '#language');
  await p.evaluate(`(() => { const s = document.querySelector('#language'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
} finally {
  await browser.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
}

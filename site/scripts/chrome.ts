// Copyright 2026 The SafetyCatch Authors
// SPDX-License-Identifier: Apache-2.0

// A small headless Chrome driver over the DevTools protocol, for the site's
// screenshots and checks. No dependencies: Node's own WebSocket and child_process.
// The temporary browser profile is deleted when the browser is closed.

import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

type Json = Record<string, unknown>;
export interface CdpEvent {
  method: string;
  params: Json;
  sessionId?: string;
}

const CANDIDATES = [
  process.env['CHROME_PATH'],
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

export function findChrome(): string {
  for (const c of CANDIDATES) if (c && existsSync(c)) return c;
  throw new Error('No Chrome or Edge found. Set CHROME_PATH.');
}

export class Browser {
  readonly events: CdpEvent[] = [];
  #ws: WebSocket;
  #proc: ChildProcess;
  #profile: string;
  #id = 0;
  #pending = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>();

  private constructor(ws: WebSocket, proc: ChildProcess, profile: string) {
    this.#ws = ws;
    this.#proc = proc;
    this.#profile = profile;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data)) as { id?: number; result?: Json; error?: { message: string }; method?: string; params?: Json; sessionId?: string };
      if (msg.id !== undefined) {
        const p = this.#pending.get(msg.id);
        this.#pending.delete(msg.id);
        if (msg.error) p?.reject(new Error(msg.error.message));
        else p?.resolve(msg.result ?? {});
      } else if (msg.method) {
        this.events.push({ method: msg.method, params: msg.params ?? {}, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) });
      }
    });
  }

  static async launch(extraArgs: readonly string[] = []): Promise<Browser> {
    const profile = mkdtempSync(path.join(tmpdir(), 'safetycatch-site-'));
    const proc = spawn(
      findChrome(),
      ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-color-profile=srgb', '--disable-extensions', ...extraArgs, 'about:blank'],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('Chrome did not start')), 30000);
      proc.stderr?.on('data', (d: Buffer) => {
        buf += d.toString();
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
        if (m?.[1]) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      proc.on('exit', () => reject(new Error(`Chrome exited early: ${buf.slice(0, 500)}`)));
    });
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', () => reject(new Error('DevTools connection failed')));
    });
    return new Browser(ws, proc, profile);
  }

  send(method: string, params: Json = {}, sessionId?: string): Promise<Json> {
    const id = ++this.#id;
    this.#ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject }));
  }

  /** Open a new tab and return helpers bound to it. */
  async page(): Promise<Page> {
    const { targetId } = (await this.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await this.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    const p = new Page(this, sessionId);
    for (const d of ['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable']) await p.send(d);
    return p;
  }

  async close(): Promise<void> {
    await this.send('Browser.close').catch(() => undefined);
    this.#ws.close();
    await new Promise<void>((resolve) => {
      if (this.#proc.exitCode !== null) resolve();
      else {
        this.#proc.on('exit', () => resolve());
        setTimeout(() => {
          this.#proc.kill();
          resolve();
        }, 5000);
      }
    });
    rmSync(this.#profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

export class Page {
  readonly browser: Browser;
  readonly sessionId: string;
  constructor(browser: Browser, sessionId: string) {
    this.browser = browser;
    this.sessionId = sessionId;
  }
  send(method: string, params: Json = {}): Promise<Json> {
    return this.browser.send(method, params, this.sessionId);
  }
  get events(): CdpEvent[] {
    return this.browser.events.filter((e) => e.sessionId === this.sessionId);
  }
  async evaluate<T>(expression: string): Promise<T> {
    const r = (await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })) as { result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } };
    if (r.exceptionDetails) throw new Error(`evaluate failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  }
  async waitFor(expression: string, timeoutMs = 15000): Promise<boolean> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await this.evaluate<boolean>(`Boolean(${expression})`).catch(() => false)) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }
  async goto(url: string): Promise<void> {
    await this.send('Page.navigate', { url });
    await this.waitFor(`document.readyState === 'complete' && location.href !== 'about:blank'`, 20000);
  }
  #size: { width: number; height: number; scale: number; mobile: boolean } | undefined;
  async viewport(width: number, height: number, scale = 1, mobile = false): Promise<void> {
    this.#size = { width, height, scale, mobile };
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
  }
  async screenshot(format: 'png' | 'webp', quality = 85, fullPage = false): Promise<Buffer> {
    // For a full page, make the screen as tall as the page, so sticky and fixed
    // parts are drawn once and nothing is repeated; then put the size back.
    let restore: { width: number; height: number; scale: number; mobile: boolean } | undefined;
    if (fullPage) {
      restore = this.#size ?? { width: 1280, height: 800, scale: 1, mobile: false };
      const height = await this.evaluate<number>(`Math.ceil(document.documentElement.scrollHeight)`);
      await this.send('Emulation.setDeviceMetricsOverride', { width: restore!.width, height, deviceScaleFactor: restore!.scale, mobile: restore!.mobile });
      await new Promise((r) => setTimeout(r, 400));
    }
    const shot = (await this.send('Page.captureScreenshot', { format, ...(format === 'webp' ? { quality } : {}) })) as { data: string };
    if (restore) await this.send('Emulation.setDeviceMetricsOverride', { width: restore.width, height: restore.height, deviceScaleFactor: restore.scale, mobile: restore.mobile });
    return Buffer.from(shot.data, 'base64');
  }
}

// MathMath: math on paper, in the browser.
// Copyright (C) 2026 Pelican Labs, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero
// General Public License as published by the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the
// implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero General Public
// License for more details.
//
// You should have received a copy of the GNU Affero General Public License along with this program. If not,
// see <https://www.gnu.org/licenses/>.

// Drives the production build in headless Chromium with real input events. Everything here is
// invented: corpus checks live in src/cli. Pass a folder to keep screenshots outside the repository.
import { execSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import puppeteer, { KnownDevices, type Page } from 'puppeteer-core';
import { CSP } from '../../vite.config.js';
import { emptyWorksheet, saveWorksheet } from '../../src/format/native.js';
import { writeCmp } from '../../src/engine/colormaps.js';
import { fileKey } from '../../src/engine/files.js';
import { readTex } from '../../src/latex/latex.js';
import { readRegion } from '../../src/latex/region.js';
import { autoAxis } from '../../src/model/ast.js';
import { buildAll } from '../../examples/index.js';

const shots = process.argv[2];
execSync('npx vite build --logLevel error', { stdio: 'inherit' });
const mime: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const url = decodeURIComponent(req.url!.split('?')[0]!);
  const path = join('dist', url === '/' ? 'index.html' : url);
  if (!existsSync(path) || !statSync(path).isFile()) return void res.writeHead(404).end();
  // A header, as a real server sends: a <meta> policy doesn't reach workers.
  res.writeHead(200, { 'content-type': mime[extname(path)] ?? 'application/octet-stream', 'content-security-policy': CSP });
  createReadStream(path).pipe(res);
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'], defaultViewport: { width: 1000, height: 1200 },
});

const PT = 96 / 72;
const problems: string[] = [];
let passed = 0;
let failed = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SHIFTED: Record<string, string> = {
  ':': 'Semicolon', '^': 'Digit6', '(': 'Digit9', ')': 'Digit0', '*': 'Digit8', '+': 'Equal', '{': 'BracketLeft', '}': 'BracketRight', '"': 'Quote',
  '&': 'Digit7', '?': 'Slash', '%': 'Digit5',
};
const PLAIN: Record<string, string> = {
  '/': 'Slash', '=': 'Equal', '-': 'Minus', '.': 'Period', ';': 'Semicolon', '[': 'BracketLeft', ']': 'BracketRight', ',': 'Comma', ' ': 'Space',
};

async function fresh(withSplash = false): Promise<Page> {
  const page = await browser.newPage();
  page.on('pageerror', (e) => problems.push(`page error: ${String((e as Error).stack ?? e).slice(0, 300)}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text().slice(0, 200)}`);
  });
  page.on('dialog', (d) => void d.accept());
  await page.evaluateOnNewDocument('globalThis.__name = (f) => f;');
  // The service worker's downloads would run under every test: the offline test turns it on in a browser of its own.
  await page.evaluateOnNewDocument("try { localStorage.setItem('mathmath.offline', 'off') } catch {}");
  // The splash would cover the paper: tests of it open their own page.
  if (!withSplash) await page.evaluateOnNewDocument("try { localStorage.setItem('mathmath.splash', 'off') } catch {}");
  await page.goto(url);
  await page.waitForFunction('!!window.mathmath');
  await page.bringToFront();
  return page;
}

async function keys(page: Page, text: string): Promise<void> {
  for (const ch of text) {
    if (SHIFTED[ch]) {
      await page.keyboard.down('Shift');
      await page.keyboard.press(SHIFTED[ch] as never);
      await page.keyboard.up('Shift');
    } else if (PLAIN[ch]) await page.keyboard.press(PLAIN[ch] as never);
    else if (/[A-Z]/.test(ch)) {
      await page.keyboard.down('Shift');
      await page.keyboard.press(`Key${ch}` as never);
      await page.keyboard.up('Shift');
    } else await page.keyboard.press(ch as never);
    await sleep(25);
  }
}

const sheetBox = (page: Page) => page.evaluate(() => {
  const r = document.getElementById('sheet')!.getBoundingClientRect();
  return { x: r.left, y: r.top };
});

async function clickAt(page: Page, left: number, top: number): Promise<void> {
  const b = await sheetBox(page);
  await page.mouse.click(b.x + left * PT, b.y + top * PT);
  await sleep(120);
}

type Part = string | { press: string; ctrl?: boolean; shift?: boolean };

/** Clicks, types, and presses Esc to finish, which also stops a calculation still running. */
async function type(page: Page, left: number, top: number, ...parts: Part[]): Promise<void> {
  await clickAt(page, left, top);
  await send(page, parts);
  await page.keyboard.press('Escape');
  await sleep(50);
}

async function send(page: Page, parts: Part[]): Promise<void> {
  for (const p of parts) {
    if (typeof p === 'string') await keys(page, p);
    else {
      if (p.ctrl) await page.keyboard.down('Control');
      if (p.shift) await page.keyboard.down('Shift');
      await page.keyboard.press(p.press as never);
      if (p.shift) await page.keyboard.up('Shift');
      if (p.ctrl) await page.keyboard.up('Control');
    }
  }
}

const R = { press: 'ArrowRight' };
const G = { press: 'KeyG', ctrl: true };
const idle = (page: Page) => page.waitForFunction('!window.mathmath.doc.computing', { timeout: 15000 });
const shown = async (page: Page) => (await idle(page), page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region')].map((e) => (e.innerText ?? '').replace(/\s+/g, ' ').trim())));
const model = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify((window as any).mathmath.doc.ws)));

function check(name: string, ok: boolean, detail: unknown = ''): void {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '  ok ' : 'FAIL '} ${name}${ok ? '' : `  ${JSON.stringify(detail).slice(0, 300)}`}`);
}

// Click anywhere, type, and see the answer.
{
  const page = await fresh();
  await type(page, 72, 72, 'x:3');
  await type(page, 72, 108, 'x^2', R, '+1/2', R, '=');
  await type(page, 72, 144, 'f(y', R, ':y*2');
  await type(page, 72, 180, 'f(x', R, '=');
  await type(page, 72, 216, 'speed:5');
  await type(page, 72, 252, 'speed*2=');
  await type(page, 300, 72, 'sqrt(16', R, '=');
  await type(page, 300, 108, 'sin(0', R, '=');
  await type(page, 300, 144, '2x=');
  await type(page, 300, 180, 'alpha:1');
  await type(page, 300, 216, 'alpha+1=');
  const ws = await model(page);
  const out = (id: number): string => ws.regions[id]?.content?.k ?? '';
  check('every typed region was understood', ws.regions.every((r: any) => r.content.k !== 'draft'), ws.regions.map((r: any) => r.content.latex).filter(Boolean));
  void out;
  const text = (await shown(page)).join(' | ');
  for (const want of ['9.5', '= 6', '= 10', '= 4', '= 0']) check(`shows ${want}`, text.replace(/\s/g, '').includes(want.replace(/\s/g, '')), text);
  check('new regions sit on the snap grid', ws.regions.every((r: any) => r.alignX % 6 === 0 && r.alignY % 6 === 0));
  if (shots) await page.screenshot({ path: `${shots}/typing.png` as `${string}.png` });
  await page.close();
}

// A : typed with the caret still in a function's parentheses, or an index, defines the whole of it: := goes at the end.
{
  const page = await fresh();
  await type(page, 72, 72, 'g(x,y:x+y');
  await type(page, 72, 108, 'g(2,3', R, '=');
  await type(page, 72, 144, 'h(t', { press: 'ArrowLeft' }, ':t*10');
  await type(page, 72, 180, 'h(4', R, '=');
  await type(page, 72, 216, 'v[2:7');
  const ws = await model(page);
  const kinds = ws.regions.map((r: any) => [r.content.k, r.content.target?.k ?? null]);
  const text = (await shown(page)).join(' | ').replace(/\s/g, '');
  check('a : typed inside f(x) or an index puts := after it', JSON.stringify(kinds.map(([k]: string[]) => k)) === '["define","eval","define","eval","define"]'
    && text.includes('=5') && text.includes('=40'), { kinds, text });
  await page.close();
}

// = shows the value of the whole expression wherever the caret is, so it goes at the end; := defines the whole of it.
{
  const page = await fresh();
  const L = { press: 'ArrowLeft' };
  const H = { press: 'Home' };
  await type(page, 72, 72, '2/3=');
  await type(page, 72, 108, 'sqrt(16=');
  await type(page, 72, 144, '2+3', L, '=');
  await type(page, 72, 180, 'w:2/3=');
  await type(page, 72, 216, 'speed', L, L, ':4');
  await type(page, 72, 252, '5+3', H, ':v');
  await type(page, 72, 288, 'u5+3', L, L, L, ':');
  await type(page, 72, 324, 'v+speed+u=');
  await type(page, 72, 360, 'if(1=1,7,8)=');
  await type(page, 72, 396, 'if(2', { press: 'Equal', ctrl: true }, '3,7,8', R, '=');
  await type(page, 72, 432, 'strlen(concat("a=b","cdefgh"))=');
  await clickAt(page, 72, 468);
  await keys(page, 'q^2+1');
  await page.evaluate(() => (window as any).mathmath.paper.mathEditor.keyword('substitute', true));
  await keys(page, 'q=3');
  await page.keyboard.press('Escape');
  await sleep(50);
  const ws = await model(page);
  const kinds = ws.regions.map((r: any) => r.content.k);
  const text = (await shown(page)).join(' | ').replace(/\s/g, '');
  check('= typed in a denominator, f(x\'s brackets or mid-expression shows the value of all of it',
    JSON.stringify(kinds.slice(0, 3)) === '["eval","eval","eval"]' && text.includes('=0.667') && text.includes('=4') && text.includes('2+3=5'), { kinds, text });
  check('= after a definition shows the value defined', kinds[3] === 'define' && ws.regions[3].content.shown === true && text.split('0.667').length === 3, { kinds, text });
  check(': mid-name defines the name; at the start makes ■ := the math; after a name in front makes it the name', JSON.stringify(kinds.slice(4, 8)) === '["define","define","define","eval"]' && text.includes('=20'), { kinds, text });
  check('= in if\'s condition, or Ctrl+=, is an equality where the caret is', text.includes('=7') && text.includes('=8') && kinds.every((k: string) => k !== 'draft'), { kinds, text });
  check('= in a string, or in a symbolic keyword\'s argument, stays where it\'s typed', text.includes('=9') && kinds[11] === 'sym' && text.includes('→10'), { kinds, text });
  await page.close();
}

// = calculates at once, with the math still open: its answer shows beside it, and what's below that uses it too.
{
  const page = await fresh();
  const ghost = () => page.evaluate(() => {
    const g = document.querySelector<HTMLElement>('.ghost-answer')!;
    return { hidden: g.hidden, fresh: g.classList.contains('fresh'), error: g.classList.contains('error'), text: (g.innerText ?? '').replace(/[\s\u200b]/g, '') };
  });
  const open = () => page.evaluate(() => (window as any).mathmath.paper.mathEditor.isOpen as boolean);
  await type(page, 72, 72, 'x:4');
  await type(page, 72, 144, 'x+1=');
  await clickAt(page, 72, 108);
  await keys(page, 'x*3=');
  await idle(page);
  await sleep(60);
  let g = await ghost();
  check('= shows the answer at once, beside the math still being typed', await open() && !g.hidden && g.fresh && g.text === '12', g);
  await page.keyboard.press('Backspace');
  await keys(page, '+1');
  g = await ghost();
  check('typing more grays the answer', !g.fresh && g.text === '12', g);
  await keys(page, '=');
  await idle(page);
  await sleep(60);
  g = await ghost();
  check('= again shows the new answer', g.fresh && g.text === '13', g);
  await page.keyboard.press('Escape');
  await sleep(60);
  let text = (await shown(page)).join(' | ').replace(/\s/g, '');
  check('done, the answer is the one shown', text.includes('3+1=13'), text);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(60);
  check('one undo takes back both = and the edit', (await model(page)).regions.length === 2, (await model(page)).regions.length);
  // Changing a definition with = at its end: what's below that uses it calculates while it's still open.
  await clickAt(page, 72, 72);
  await page.keyboard.press('End');
  await page.keyboard.press('Backspace');
  await keys(page, '9=');
  await idle(page);
  await sleep(60);
  text = (await shown(page)).join(' | ').replace(/\s/g, '');
  check('what\'s below calculates with the new value, the math still open', await open() && text.includes('x+1=10'), text);
  // Put back as it was opened: the sheet goes back with it, though the editor sees no change.
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await keys(page, '4');
  await page.keyboard.press('Escape');
  await sleep(60);
  text = (await shown(page)).join(' | ').replace(/\s/g, '');
  const first = (await model(page)).regions[0].content;
  check('math put back as it was, after =, is the math kept and shown', first.shown === false && text.startsWith('x:=4|') && text.includes('x+1=5'), { text, first });
  // Math that can't be calculated says why, beside it.
  await clickAt(page, 72, 180);
  await keys(page, 'zz=');
  await idle(page);
  await sleep(60);
  g = await ghost();
  check('an error shows beside the math, in words', g.error && g.fresh && /zz/.test(g.text), g);
  await page.keyboard.press('Escape');
  await sleep(60);
  // Emptied after =, to start text there: the math goes, and a later undo doesn't bring it back.
  const before = (await model(page)).regions.map((r: any) => r.id).join();
  await clickAt(page, 72, 252);
  await keys(page, '2+3=');
  await idle(page);
  for (let n = 0; n < 6; n++) await page.keyboard.press('Backspace');
  await keys(page, '"');
  await page.keyboard.press('Escape');
  await sleep(60);
  await type(page, 72, 288, 'q:1');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(60);
  const after = (await model(page)).regions;
  check('math emptied after = to start text is gone, and undo doesn\'t bring it back', after.map((r: any) => r.id).join() === before,
    { before, after: after.map((r: any) => `${r.id}:${r.content.k}`) });
  await page.close();
}

// Ctrl+G turns the letter before the caret Greek, or back, as in Mathcad.
{
  const page = await fresh();
  await type(page, 72, 72, 'D', G, 'x:2');
  await type(page, 72, 108, 'q', G, ':3');
  await type(page, 72, 144, 'D', G, 'x*q', G, '=');
  await type(page, 72, 180, 'a', G, G, 'b:5');
  await type(page, 72, 216, 'ab=');
  const ws = await model(page);
  const names = ws.regions.map((r: any) => r.content.target?.name ?? r.content.expr?.k);
  check('Ctrl+G makes Δx and θ', names[0] === 'Δx' && names[1] === 'θ', names);
  check('a name can mix Greek and Latin letters', (await shown(page)).join(' | ').replace(/\s/g, '').includes('=6'), await shown(page));
  check('Ctrl+G twice turns the letter back', names[3] === 'ab' && (await shown(page)).join('').replace(/\s/g, '').includes('=5'), names);
  await page.close();
}

// Sums: $ over a range variable, and Mathcad's Ctrl+Shift+4 for one with limits.
{
  const page = await fresh();
  const T = { press: 'Tab' };
  await type(page, 72, 72, 'i:0;10');
  await type(page, 72, 108, '$', 'i', T, 'i^2', R, '=');
  await type(page, 72, 160, { press: 'Digit4', ctrl: true, shift: true }, 'n', T, '1', T, '4', T, 'n=');
  await type(page, 72, 212, '#', 'i', T, '(i+1', R, '=');
  const ws = await model(page);
  const kinds = ws.regions.map((r: any) => r.content.expr?.k ?? r.content.k);
  const text = (await shown(page)).join(' | ').replace(/\s/g, '');
  check('$ and # make a sum and product over a range variable', kinds[1] === 'bigop' && ws.regions[1].content.expr.lo === null && kinds[3] === 'bigop', ws.regions.map((r: any) => r.content));
  check('and they add up its values', text.includes('=385') && text.includes('=3.992×10'), text);
  check('Ctrl+Shift+4 makes a sum with limits', ws.regions[2]?.content.expr?.lo?.v === 1 && text.includes('=10'), ws.regions[2]?.content);
  await page.close();
}

// The nth derivative: Mathcad's Ctrl+Shift+/ (Ctrl+?), with the order typed above only, and under an arrow.
{
  const page = await fresh();
  const T = { press: 'Tab' };
  const nth = { press: 'Slash', ctrl: true, shift: true };
  await type(page, 72, 72, 'x:1');
  await type(page, 72, 120, nth, '2', T, 'x', T, 'x^3', R, '=');
  // Ctrl+. ends this one: type's Esc would stop the algebra engine's calculation.
  await clickAt(page, 72, 180);
  await send(page, [nth, '2', T, 'u', T, 'u^5', R, { press: 'Period', ctrl: true }]);
  await page.waitForFunction(() => /→\S/.test(document.querySelectorAll<HTMLElement>('.region')[2]?.innerText ?? ''), { timeout: 30000 }).catch(() => {});
  const ws = await model(page);
  const e = ws.regions[1]?.content.expr;
  const text = (await shown(page)).map((t) => t.replace(/\s/g, ''));
  check('Ctrl+? makes an nth derivative', e?.k === 'derivative' && e.degree?.v === 2 && e.varName === 'x', ws.regions[1]?.content);
  check('it is calculated, and its order shows below too', text[1]?.endsWith('=6') === true && (text[1].match(/2/g) ?? []).length >= 2, text[1]);
  check('and the algebra engine takes it too', /→20[·⋅]?u3$/.test(text[2] ?? ''), text[2]);
  await page.close();
}

// Matrices: Ctrl+M, and the Matrix menu's operators on what's before the caret.
{
  const page = await fresh();
  const T = { press: 'Tab' };
  const menu = (label: string) => page.evaluate((l) => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === l)!.click(), label);
  await type(page, 72, 72, 'A:', { press: 'KeyM', ctrl: true }, '1', T, '2', T, '3', T, '4');
  const typeWith = async (top: number, before: string, label: string, ...after: (string | { press: string })[]) => {
    await clickAt(page, 72, top);
    await keys(page, before);
    await menu(label);
    await sleep(60);
    for (const p of after) {
      if (typeof p === 'string') await keys(page, p);
      else await page.keyboard.press(p.press as never);
    }
    await page.keyboard.press('Escape');
    await sleep(60);
  };
  await typeWith(130, 'A', 'Transpose  Mᵀ', '=');
  await typeWith(180, 'A', 'Column  M⟨j⟩', '1', R, R, '=');
  await typeWith(230, '', 'Vectorize (element by element)', 'A*A', R, '=');
  await typeWith(280, '', 'Determinant or length  |M|', 'A', R, '=');
  await clickAt(page, 300, 72);
  await keys(page, 'B:');
  await menu('2 × 2 matrix');
  await keys(page, '1');
  await menu('Add row');
  await sleep(60);
  await page.keyboard.press('Escape');
  await sleep(60);
  const ws = await model(page);
  const text = (await shown(page)).join(' | ').replace(/\s/g, '');
  const ops = ws.regions.slice(1, 5).map((r: any) => r.content.expr?.op ?? r.content.expr?.k);
  check('Ctrl+M inserts a matrix, filled with Tab', ws.regions[0]?.content.value?.k === 'matrix' && ws.regions[0].content.value.rows === 2, ws.regions[0]?.content);
  check('the Matrix menu makes transpose, column, vectorize and |M|', JSON.stringify(ops) === JSON.stringify(['transpose', 'matcol', 'vectorize', 'absval']), ops);
  const at = (n: number) => ws.regions[n]?.id;
  const shownFor = async (n: number) => (await page.evaluate((id) => document.querySelector<HTMLElement>(`.region[data-id="${id}"]`)?.innerText ?? '', at(n))).replace(/[\s\u200b]/g, '');
  check('and they calculate: Aᵀ, A⟨1⟩, A·A element by element, and det A = −2',
    (await shownFor(1)).endsWith('(1234)') && (await shownFor(2)).endsWith('(24)') && (await shownFor(3)).endsWith('(19416)') && (await shownFor(4)).endsWith('=−2'),
    [await shownFor(1), await shownFor(2), await shownFor(3), await shownFor(4)]);
  check('Add row grows a matrix', ws.regions.find((r: any) => r.content.target?.name === 'B')?.content.value?.rows === 3, ws.regions.map((r: any) => r.content.value?.rows));
  await page.close();
}

// Recalculating only what changed: the worker remembers the sheet between calculations.
{
  const page = await fresh();
  await type(page, 72, 72, 'a:2*m');
  await type(page, 72, 108, 'b:a*3');
  await type(page, 72, 144, 'b=');
  await type(page, 72, 180, 'c:10');
  await type(page, 72, 216, 'c=');
  await idle(page);
  const ids = await page.evaluate(() => (window as any).mathmath.doc.ws.regions.map((r: any) => r.id));
  const ran = () => page.evaluate(() => (window as any).mathmath.doc.lastRan);
  await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    d.update(d.ws.regions[3], (c: any) => ({ ...c, value: { k: 'real', v: 20 } }));
  });
  await idle(page);
  check('changing c runs only c and what reads it', JSON.stringify(await ran()) === JSON.stringify([ids[3], ids[4]]), { ran: await ran(), ids });
  check('and the answers are right', (await shown(page)).join('|').replace(/[\s\u200b]/g, '').includes('c=20'), await shown(page));
  await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    d.update(d.ws.regions[2], (c: any) => ({ ...c, unit: { k: 'id', name: 'cm' } }));
  });
  await idle(page);
  check('a new display unit calculates nothing', JSON.stringify(await ran()) === '[]', await ran());
  await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    d.update(d.ws.regions[0], (c: any) => ({ ...c, value: { k: 'op', op: 'mult', args: [{ k: 'real', v: 5 }, { k: 'id', name: 'm' }] } }));
  });
  await idle(page);
  check('changing a reaches b below it, and leaves c alone', JSON.stringify(await ran()) === JSON.stringify([ids[0], ids[1], ids[2]]), await ran());
  check('with b = 15 m shown in its chosen unit', (await shown(page)).join('|').replace(/[\s\u200b]/g, '').includes('b=1.5×103cm'), await shown(page));
  await page.close();
}

// Editing above changes what's below.
{
  const page = await fresh();
  await type(page, 72, 72, 'x:3');
  await type(page, 72, 108, 'x+1=');
  check('computes', (await shown(page)).join('').replace(/\s/g, '').includes('=4'));
  await clickAt(page, 74, 70);
  // The click puts the caret by the x: End takes it to the 3.
  await page.keyboard.press('End');
  await page.keyboard.press('Backspace');
  await keys(page, '9');
  await page.keyboard.press('Escape');
  await sleep(60);
  const text = (await shown(page)).join('|').replace(/\s/g, '');
  check('editing a definition recomputes below it', text.includes('=10') || text.includes('x+1=10'), text);
  await page.close();
}

// Math with no = is for reading.
{
  const page = await fresh();
  await type(page, 72, 72, 'a+b');
  const ws = await model(page);
  check('math with no = shows no result and no error', ws.regions[0]?.content.k === 'show' && (await page.evaluate(() => document.querySelectorAll('.region.error').length)) === 0, ws.regions[0]?.content);
  await page.close();
}

// Top to bottom order.
{
  const page = await fresh();
  await type(page, 72, 72, 'y=');
  await type(page, 72, 108, 'y:4');
  const ws = await model(page);
  await idle(page);
  const errors = await page.evaluate(() => document.querySelectorAll('.region.error').length);
  check('a use above its definition is an error', errors === 1, ws.regions.length);
  await page.close();
}

// A typing mistake never loses anything.
{
  const page = await fresh();
  await type(page, 72, 72, '1+');
  const ws = await model(page);
  check('unreadable math is kept as typed', ws.regions[0]?.content.k === 'draft' && ws.regions[0].content.latex.includes('1+'), ws.regions[0]?.content);
  check('it shows as a draft', (await page.evaluate(() => document.querySelectorAll('.region.draft').length)) === 1);
  await page.close();
}

// An empty click leaves nothing behind.
{
  const page = await fresh();
  await clickAt(page, 100, 100);
  await page.keyboard.press('Escape');
  await clickAt(page, 200, 200);
  await page.keyboard.press('Escape');
  const ws = await model(page);
  check('clicking without typing adds no regions', ws.regions.length === 0, ws.regions);
  check('and does not mark the sheet as changed', !(await page.evaluate(() => (window as any).mathmath.doc.dirty)));
  await page.close();
}

// Programs, typed with keys.
{
  const page = await fresh();
  await type(page, 72, 72, 'f(n', R, ':]a{1', { press: 'ArrowDown' }, 'a+n');
  await type(page, 72, 144, 'f(2', R, '=');
  const ws = await model(page);
  const kinds = ws.regions.map((r: any) => (r.content.k === 'draft' ? `draft ${r.content.latex}` : r.content.k));
  const text = (await shown(page)).join('|').replace(/\s/g, '');
  check('a program typed with ] and { runs', text.includes('=3'), { kinds, text });
  await page.close();
}

// A click on math puts the caret where it was clicked, not at the end: on a long definition, a program's middle line,
// a plot's slot, math in a line of text, at another zoom, and on a second region just after a first.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  ws.regions = [
    { id: 'ca', left: 72, top: 72, alignX: 72, alignY: 80, disabled: false, content: readRegion('w\\coloneq 12345+67890') },
    { id: 'cb', left: 72, top: 120, alignX: 72, alignY: 128, disabled: false,
      content: readRegion('f\\left(n\\right)\\coloneq \\begin{array}{|l}a\\gets 1\\\\b\\gets 24680\\\\a+b+n\\end{array}') },
    { id: 'cc', left: 72, top: 220, alignX: 72, alignY: 228, disabled: false, content: readRegion('97531+\\placeholder{}+8642') },
    { id: 'cp', left: 300, top: 260, alignX: 300, alignY: 260, disabled: false,
      content: { k: 'plot', x: null, ys: [readTex('13579+w')], xAxis: autoAxis(), yAxis: autoAxis(), markers: false, width: 200, height: 140 } },
    { id: 'cm', left: 72, top: 460, alignX: 72, alignY: 468, disabled: false, inText: 'ct', content: readRegion('31415+w=') },
  ];
  ws.texts = [{ id: 'ct', left: 72, top: 460, width: 0, height: 0, text: 'So  here.', blocks: [{ runs: [{ t: 'So ' }, { t: '', math: 'cm' }, { t: ' here.' }] }] }];
  await page.evaluate((f) => (window as any).mathmath.load('caret.mathmath', f), saveWorksheet(ws));
  await idle(page);
  await sleep(200);
  // The middle of a digit in the math as drawn, found in its text: `nth` counts from 0 over the digits of `digits`.
  const glyph = (id: string, digits: string, nth: number, side = 0.75) => page.evaluate((i, d, n, f) => {
    const root = document.querySelector(`[data-id="${i}"]`)!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let t = walker.nextNode(); t; t = walker.nextNode()) nodes.push(t as Text);
    const all = nodes.map((t) => t.data).join('');
    const start = all.indexOf(d);
    if (start < 0) return null;
    let k = start + n;
    for (const t of nodes) {
      if (k < t.data.length) {
        const range = document.createRange();
        range.setStart(t, k);
        range.setEnd(t, k + 1);
        const r = range.getBoundingClientRect();
        return { x: r.left + r.width * f, y: r.top + r.height / 2 };
      }
      k -= t.data.length;
    }
    return null;
  }, id, digits, nth, side);
  const caret = () => page.evaluate(() => {
    const e = (window as any).mathmath.paper.mathEditor;
    const f = e.field;
    const [s, t] = f.selection.ranges[0];
    return { open: e.isOpen, before: e.aroundCaret().before as string, chosen: s !== t ? f.getValue(s, t, 'latex-unstyled') as string : '' };
  });
  const clickOn = async (id: string, digits: string, nth: number, side = 0.75) => {
    const p = await glyph(id, digits, nth, side);
    if (p) await page.mouse.click(p.x, p.y);
    await sleep(150);
    return { at: p, ...(await caret()) };
  };
  const tail = (s: string) => s.replace(/\s/g, '').slice(-6);
  const a = await clickOn('ca', '12345', 2);
  check('a click on a definition puts the caret where it was clicked', a.open && tail(a.before).endsWith('123'), a);
  await keys(page, '9');
  await page.keyboard.press('Escape');
  await sleep(100);
  const typed = (await model(page)).regions.find((r: any) => r.id === 'ca');
  check('and typing goes in there', JSON.stringify(typed.content).includes('1239'), typed.content);
  const left = await clickOn('ca', '1239', 0, 0.25);
  check('a click on the left of a digit puts the caret before it', left.open && /(coloneq|≔|:=)$/.test(left.before.replace(/\s/g, '')), left);
  await page.keyboard.press('Escape');
  const b = await clickOn('cb', '24680', 1);
  check('and in a program\'s middle line', b.open && tail(b.before).endsWith('24'), b);
  // Straight from one region to another, without Esc between.
  const a2 = await clickOn('ca', '67890', 3);
  check('and on another region clicked straight after', a2.open && tail(a2.before).endsWith('6789'), a2);
  await page.keyboard.press('Escape');
  const box = await glyph('cc', '\u00a0', 0);
  if (box) await page.mouse.click(box.x, box.y);
  await sleep(150);
  const c = await caret();
  check('a click on a blank ■ chooses it, so typing fills it', c.open && c.chosen.includes('placeholder'), { box, c });
  await page.keyboard.press('Escape');
  const p = await clickOn('cp', '13579', 1);
  check('and in a plot\'s slot', p.open && tail(p.before).endsWith('13'), p);
  await page.keyboard.press('Escape');
  const m = await clickOn('cm', '31415', 2);
  check('and in math in a line of text', m.open && tail(m.before).endsWith('314'), m);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === '+')!.click());
  await sleep(200);
  const z = await clickOn('ca', '67890', 2);
  check('at another zoom too', z.open && tail(z.before).endsWith('678'), z);
  await page.keyboard.press('Escape');
  // Past the end of the math, on its answer, the caret goes to the end, as it did.
  const end = await clickOn('cc', '8642', 3);
  await page.keyboard.press('Escape');
  const right = await page.evaluate(() => document.querySelector('[data-id="cc"]')!.getBoundingClientRect().right);
  await page.mouse.click(right - 2, (end.at?.y ?? 0));
  await sleep(150);
  const past = await caret();
  check('and past the end of the math, at its end', end.open && tail(end.before).endsWith('8642') && past.open && tail(past.before).endsWith('8642'), { end, past });
  await page.close();
}

// The caret goes by the glyph clicked when the same character comes again and again, after a string, and in math in
// text opened while its words are being typed.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  ws.regions = [
    { id: 'rx', left: 72, top: 72, alignX: 72, alignY: 80, disabled: false, content: readRegion('x\\coloneq 2') },
    { id: 'rf', left: 72, top: 110, alignX: 72, alignY: 118, disabled: false, content: readRegion('\\frac{x+x}{x+x}+x+x=') },
    { id: 'rp', left: 72, top: 170, alignX: 72, alignY: 178, disabled: false,
      content: readRegion('g\\left(x\\right)\\coloneq \\begin{array}{|l}a\\gets x\\\\b\\gets x+x\\\\a+b+x\\end{array}') },
    { id: 'rs', left: 72, top: 300, alignX: 72, alignY: 308, disabled: false, content: readRegion('s\\coloneq \\mathrm{concat}\\left(\\text{"a b c"},\\text{"d"}\\right)') },
    { id: 'ri', left: 72, top: 400, alignX: 72, alignY: 408, disabled: false, inText: 'rt', content: readRegion('x+x+x=') },
  ];
  ws.texts = [{ id: 'rt', left: 72, top: 400, width: 0, height: 0, text: 'Sum  here.', blocks: [{ runs: [{ t: 'Sum ' }, { t: '', math: 'ri' }, { t: ' here.' }] }] }];
  await page.evaluate((f) => (window as any).mathmath.load('again.mathmath', f), saveWorksheet(ws));
  await idle(page);
  await sleep(200);
  // Every `ch` drawn in a region's math, where it is on the page, from the left.
  const where = (id: string, ch: string) => page.evaluate((i, c) => {
    const out: { x: number; y: number; top: number; left: number }[] = [];
    for (const math of document.querySelectorAll(`[data-id="${i}"] .ML__latex`)) {
      const walker = document.createTreeWalker(math, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        for (let k = 0; k < t.data.length; k++) {
          if (t.data[k] !== c) continue;
          const range = document.createRange();
          range.setStart(t, k);
          range.setEnd(t, k + 1);
          const r = range.getBoundingClientRect();
          out.push({ x: r.left + r.width * 0.75, y: r.top + r.height / 2, top: Math.round(r.top), left: r.left });
        }
      }
    }
    return out.sort((a, b) => a.left - b.left);
  }, id, ch);
  const value = () => page.evaluate(() => (window as any).mathmath.paper.mathEditor.value().replace(/\s/g, '') as string);
  type Spot = { x: number; y: number; top: number; left: number };
  const edit = async (id: string, ch: string, pick: number | ((all: Spot[]) => Spot | undefined), typed: string) => {
    const all = await where(id, ch);
    const p = typeof pick === 'number' ? all[pick] : pick(all);
    if (p) await page.mouse.click(p.x, p.y);
    await sleep(150);
    await keys(page, typed);
    const v = await value();
    await page.keyboard.press('Escape');
    await sleep(120);
    return { p, v };
  };
  // The lowest x, and of those the first, is the first of the denominator.
  const lowest = (all: Spot[]) => all.filter((s) => s.top === Math.max(...all.map((a) => a.top)))[0];
  const den = await edit('rf', 'x', lowest, '7');
  check('a click on an x that comes again puts the caret by that x: the first of a denominator', den.v.startsWith('\\frac{x+x}{x7+x}+x+x='), den);
  const plus = await edit('rf', '+', (all) => all.at(-1), '5');
  check('and on the last of several +', plus.v.endsWith('+x+5x='), plus);
  // The x of the program's last line, a+b+x: the lowest.
  const last = await edit('rp', 'x', (all) => all.filter((s) => s.top === Math.max(...all.map((a) => a.top)))[0], '9');
  check('and on an x in a program\'s last line', /a\+b\+x9\\end/.test(last.v) && (last.v.match(/9/g) ?? []).length === 1, last);
  // A click in a string puts the caret in it, and the math opened next is still math, not words.
  const inString = await edit('rs', 'b', 0, '');
  check('a click in a string puts the caret in it', !!inString.p, inString);
  // The d of the second string, after the first with its spaces.
  const d = await edit('rs', 'd', 0, 'e');
  check('a click after a string with spaces in it finds its place', (d.v.includes("''de''") || d.v.includes('"de"')), d);
  // Math in text, opened while the words are being typed: a click on the words first, then on the math.
  const words = await page.evaluate(() => { const r = document.querySelector('[data-id="rt"]')!.getBoundingClientRect(); return { x: r.left + 4, y: r.top + r.height / 2 }; });
  await page.mouse.click(words.x, words.y);
  await sleep(200);
  const typing = await page.evaluate(() => !!document.querySelector('.region.text.editing'));
  const m = (await where('rt', 'x'))[1];
  if (m) await page.mouse.click(m.x, m.y);
  await sleep(150);
  const mb = await page.evaluate(() => ({ open: (window as any).mathmath.paper.mathEditor.isOpen, before: (window as any).mathmath.paper.mathEditor.aroundCaret().before.replace(/\s/g, '') }));
  check('and in math in text clicked while its words are being typed, after a string was edited', typing && !!m && mb.open && mb.before === 'x+x', { typing, m, mb });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.close();
}

// Mathcad's keys.
{
  const page = await fresh();
  await type(page, 72, 72, 'i:0;2');
  await type(page, 72, 108, 'v[i', R, ':i*2');
  await type(page, 72, 144, 'v[1', R, '=');
  await type(page, 72, 180, 'x.max:7');
  await type(page, 72, 216, 'x.max+1=');
  const ws = await model(page);
  const text = (await shown(page)).join('|').replace(/\s/g, '');
  check('; makes a range, and [ makes an index', text.includes('=2'), { text, regions: ws.regions.map((r: any) => r.content) });
  check('. starts a literal subscript', ws.regions[3]?.content.target?.name === 'x.max', ws.regions[3]?.content);
  check('which works as a name', text.includes('=8'), text);
  await page.close();
}

// Integrals, derivatives, sums and products, by key and by button.
{
  const T = { press: 'Tab' };
  const press = (p: Page, label: string) => p.evaluate((l) => {
    [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === l)!.click();
  }, label);
  const page = await fresh();
  await type(page, 72, 72, '&0', T, '3', T, 'x^2', R, T, 'x=');
  await type(page, 72, 120, 'a:2');
  await type(page, 72, 156, '?a', T, 'a^3', R, '=');
  await clickAt(page, 72, 204);
  await press(page, 'Σ');
  await keys(page, 'k');
  await page.keyboard.press('Tab');
  await keys(page, '1');
  await page.keyboard.press('Tab');
  await keys(page, '4');
  await page.keyboard.press('Tab');
  await keys(page, 'k=');
  await page.keyboard.press('Escape');
  await sleep(60);
  await clickAt(page, 72, 252);
  await press(page, 'Π');
  await keys(page, 'k');
  await page.keyboard.press('Tab');
  await keys(page, '1');
  await page.keyboard.press('Tab');
  await keys(page, '4');
  await page.keyboard.press('Tab');
  await keys(page, 'k=');
  await page.keyboard.press('Escape');
  await sleep(60);
  await idle(page);
  const ws = await model(page);
  const text = (await shown(page)).map((s) => s.replace(/\s/g, ''));
  const drafts = ws.regions.filter((r: any) => r.content.k === 'draft').map((r: any) => r.content.latex);
  check('none of them is left as a draft', drafts.length === 0, drafts);
  check('an integral from 0 to 3 of x^2 is 9', text[0]?.endsWith('=9') === true, text);
  check('the derivative of a^3 at 2 is 12', text[2]?.endsWith('=12') === true, text);
  check('the sum of 1 to 4 is 10', text[3]?.endsWith('=10') === true, text);
  check('the product of 1 to 4 is 24', text[4]?.endsWith('=24') === true, text);
  await page.close();
}

// Symbolic evaluation.
{
  const arrow = async (p: Page): Promise<void> => {
    await p.keyboard.down('Control');
    await p.keyboard.press('Period');
    await p.keyboard.up('Control');
    await sleep(60);
  };
  const keyword = (p: Page, name: string) => p.evaluate((n) => {
    [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === n)!.click();
  }, name);
  const sym = async (p: Page, left: number, top: number, ...parts: (string | { press: string })[]): Promise<void> => {
    await clickAt(p, left, top);
    for (const part of parts) {
      if (typeof part === 'string') await keys(p, part);
      else await p.keyboard.press(part.press as never);
    }
    await arrow(p);
  };
  const text = async (p: Page): Promise<string[]> => {
    await p.waitForFunction('!window.mathmath.doc.computing', { timeout: 30000 });
    await sleep(40);
    return (await shown(p)).map((s) => s.replace(/\s/g, ''));
  };


  const page = await fresh();
  await sym(page, 60, 60, '3*m+2*m');
  await type(page, 60, 96, 'c:1/3');
  await sym(page, 60, 132, 'c+1');
  await type(page, 60, 168, 'f(u', R, ':u^2');
  await sym(page, 60, 204, 'f(x+1', R);
  await sym(page, 60, 240, 'g(x', R);
  await sym(page, 60, 276, '1/0');
  await sym(page, 60, 312, 'sqrt(x+sin(x', R, R, { press: 'ArrowRight' });
  const shownSym = await text(page);
  check('units are symbols under an arrow', shownSym[0]?.endsWith('→5⋅m') === true || shownSym[0]?.includes('→5') === true, shownSym[0]);
  const exact = await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    return d.outcomes.get(d.ws.regions[2].id)?.value;
  });
  check('definitions substitute exactly', exact === '\\frac{4}{3}', exact);
  check('sheet functions inline', /→\(x\+1\)2$/.test(shownSym[4] ?? ''), shownSym[4]);
  check('undefined functions stay', shownSym[5]?.endsWith('→g(x)') === true, shownSym[5]);
  check('1/0 is an error', (await page.evaluate(() => document.querySelectorAll('.region.error').length)) === 1, await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region.error')].map((e) => e.title)));
  await page.close();

  const p2 = await fresh();
  await clickAt(p2, 60, 60);
  await keys(p2, 'h(x');
  await p2.keyboard.press('ArrowRight');
  await keys(p2, ':?x');
  await p2.keyboard.press('Tab');
  await keys(p2, 'x^3');
  await p2.keyboard.press('ArrowRight');
  await arrow(p2);
  await type(p2, 60, 108, 'h(2', R, '=');
  await clickAt(p2, 60, 156);
  await keys(p2, 'x^2+2x+1');
  await keyword(p2, 'factor');
  await sleep(80);
  await clickAt(p2, 60, 192);
  await keys(p2, '(x+1');
  await p2.keyboard.press('ArrowRight');
  await keys(p2, '^2');
  await p2.keyboard.press('ArrowRight');
  await keyword(p2, 'expand');
  await sleep(80);
  await clickAt(p2, 60, 228);
  await keys(p2, 'x^2');
  await p2.keyboard.press('ArrowRight');
  await keys(p2, '=9');
  await keyword(p2, 'solve');
  await sleep(40);
  await keys(p2, 'x');
  await p2.keyboard.press('Escape');
  await sleep(60);
  await clickAt(p2, 60, 264);
  await keys(p2, 'sqrt(y^2');
  await p2.keyboard.press('ArrowRight');
  await p2.keyboard.press('ArrowRight');
  await keyword(p2, 'assume');
  await sleep(40);
  await keys(p2, 'y>0');
  await p2.keyboard.press('Escape');
  await sleep(60);
  await sym(p2, 60, 300, 'sqrt(y^2', R, R);
  const after = await text(p2);
  const ws2 = await model(p2);
  check('an arrow on a definition defines the result', after[0]?.includes('→3') === true && after[1]?.endsWith('=12') === true, after.slice(0, 2));
  check('factor', after[2]?.includes('→(x+1)2') === true, after[2]);
  check('expand', after[3]?.includes('→') === true && !after[3]!.endsWith('→'), after[3]);
  check('solve finds both roots', after[4]?.includes('3') === true && after[4]!.includes('−3'), after[4]);
  check('assume applies', after[5]?.endsWith('→y') === true, { shown: after[5], c: ws2.regions[5]?.content });
  check('and does not leak into the next region', after[6]?.includes('∣y∣') === true || after[6]?.includes('|y|') === true, after[6]);
  await page.evaluate(() => 0).catch(() => 0);

  // A saved sheet keeps its arrows and works them out again.
  const savedSheet = await p2.evaluate(() => (window as any).mathmath.save());
  const p3 = await fresh();
  await p3.evaluate((t) => (window as any).mathmath.load('s.mathmath', t), savedSheet);
  const reopened = await text(p3);
  check('a reopened sheet recomputes its arrows', reopened[0]?.includes('→3') === true && reopened[1]?.endsWith('=12') === true, reopened.slice(0, 2));
  await p2.close();
  await p3.close();

  // Laplace and z-transforms, through the engine.
  const px = await fresh();
  const transform = async (top: number, expr: string, name: string, variable: string) => {
    await clickAt(px, 60, top);
    await keys(px, expr);
    await keyword(px, name);
    await sleep(40);
    await keys(px, variable);
    await px.keyboard.press('Escape');
    await sleep(60);
  };
  await transform(60, 'e^-2t', 'laplace', 't');
  await transform(110, '1/(s^2+4', 'invlaplace', 's');
  await transform(160, '2^n', 'ztrans', 'n');
  await transform(210, '1', 'invlaplace', 's');
  const xf = (await text(px)).map((x) => x.replace(/\s/g, ''));
  check('laplace, t gives a function of s', /→s\+21/.test(xf[0] ?? ''), xf[0]);
  check('invlaplace, s gives a function of t', /→.*sin\(2⋅?t\)/.test(xf[1] ?? ''), xf[1]);
  check('ztrans, n gives a function of z', /→z−2z/.test(xf[2] ?? ''), xf[2]);
  check('the inverse transform of 1 is Δ(t), as Mathcad writes it', /→Δ\(t\)$/.test(xf[3] ?? ''), xf[3]);
  await px.close();

  // No closed form must never look like an answer.
  const p4 = await fresh();
  await p4.evaluate(() => {
    const m = (window as any).mathmath;
    const body = { k: 'op', op: 'sqrt', args: [{ k: 'op', op: 'plus', args: [{ k: 'id', name: 'x' }, { k: 'call', fn: { k: 'id', name: 'sin' }, args: [{ k: 'id', name: 'x' }] }] }] };
    m.load('n.mathmath', JSON.stringify({
      format: 'mathmath', version: 1,
      worksheet: { ...m.doc.ws, regions: [{ id: '1', left: 60, top: 60, alignX: 60, alignY: 68, disabled: false, content: { k: 'sym', target: null, global: false, commands: [], stored: null, expr: { k: 'bigop', op: 'integral', varName: 'x', body, lo: null, hi: null } } }] },
    }));
  });
  const none = await text(p4);
  const state = await p4.evaluate(() => {
    const e = document.querySelector<HTMLElement>('.region')!;
    return { title: e.title, stale: e.classList.contains('stale') };
  });
  check('no closed form is shown as unanswered, not as an answer', none[0]?.endsWith('→') === true && state.stale && state.title.includes('closed form'), { none, state });
  await p4.close();

  // A ( in an integrand stays in the integrand.
  const p8 = await fresh();
  await clickAt(p8, 60, 60);
  await p8.evaluate(() => {
    [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === '∫ dx')!.click();
  });
  await sleep(50);
  await keys(p8, 'sin(x');
  await p8.keyboard.press('Tab');
  await keys(p8, 'x');
  await arrow(p8);
  const fence = await text(p8);
  check('an unclosed ( in an integrand does not swallow the dx', fence[0]?.endsWith('→−cos(x)') === true, { fence, c: (await model(p8)).regions[0]?.content });
  await clickAt(p8, 60, 120);
  await arrow(p8);
  await p8.keyboard.press('Escape');
  await sleep(60);
  check('an arrow on an empty region does nothing', (await model(p8)).regions.length === 1, (await model(p8)).regions.length);
  await p8.close();

  // A calculation that fails says so and doesn't hang.
  const p9 = await fresh();
  await p9.evaluate(() => {
    const w = window as any;
    const Real = w.Worker;
    w.Worker = function Stub(this: unknown, url: string | URL, options: WorkerOptions) {
      if (String(url).includes('/giac/')) return new Real(url, options);
      const fake: any = { onmessage: null, onerror: null, postMessage() { setTimeout(() => fake.onerror?.({ message: 'broken on purpose' }), 0); }, terminate() {} };
      return fake;
    };
  });
  await type(p9, 60, 60, 'x:1');
  await sleep(100);
  const said = await p9.evaluate(() => ({ busy: (window as any).mathmath.doc.computing, text: document.querySelector('.busy')?.textContent }));
  check('a failed calculation ends and reports itself', !said.busy && said.text?.includes('broken on purpose') === true, said);
  await p9.close();

  // Definitions apply to keyword variables, as in Mathcad.
  const p6 = await fresh();
  await type(p6, 60, 60, 'x:5');
  await clickAt(p6, 60, 96);
  await keys(p6, 'x^2');
  await p6.keyboard.press('ArrowRight');
  await keys(p6, '=9');
  await keyword(p6, 'solve');
  await sleep(40);
  await keys(p6, 'x');
  await p6.keyboard.press('Escape');
  await sleep(60);
  await clickAt(p6, 60, 132);
  await keys(p6, 'x^2');
  await p6.keyboard.press('ArrowRight');
  await keys(p6, '+2x');
  await keyword(p6, 'coeffs');
  await sleep(40);
  await keys(p6, 'x');
  await p6.keyboard.press('Escape');
  await sleep(60);
  const defined = await text(p6);
  const errors = await p6.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region.error')].map((e) => e.title));
  check('solving for a variable with a value is an error', errors.length === 1 && errors[0]!.includes('no value on the sheet'), errors);
  check('coeffs on a variable with a value gives the number', defined[2]?.endsWith('→35') === true, defined[2]);
  await p6.close();

  // A stuck engine call can be stopped, and doesn't block what comes next.
  const p7 = await fresh();
  await p7.evaluate(() => {
    const w = window as any;
    const Real = w.Worker;
    w.__terminated = 0;
    w.__Real = Real;
    w.Worker = function Stub(this: unknown, url: string | URL, options: WorkerOptions) {
      if (!String(url).includes('/giac/')) return new Real(url, options);
      const fake: any = { onmessage: null, onerror: null, postMessage() {}, terminate() { w.__terminated++; } };
      setTimeout(() => fake.onmessage?.({ data: { ready: true } }), 0);
      return fake;
    };
  });
  await sym(p7, 60, 60, 'x+x');
  await sleep(300);
  check('a stuck engine call shows as calculating', await p7.evaluate(() => (window as any).mathmath.doc.computing));
  await p7.keyboard.press('Escape');
  await sleep(150);
  const stopped = await p7.evaluate(() => ({ busy: (window as any).mathmath.doc.computing, killed: (window as any).__terminated }));
  check('Esc stops it, ending the engine call too', !stopped.busy && stopped.killed === 1, stopped);
  await p7.evaluate(() => {
    (window as any).Worker = (window as any).__Real;
  });
  await sym(p7, 60, 108, 'y+y');
  const recovered = await text(p7);
  check('and the next arrow works', recovered.some((t) => t.includes('→2')), recovered);
  await p7.close();

  // If the engine can't load, the region says so and nothing hangs.
  const p5 = await fresh();
  await p5.setRequestInterception(true);
  p5.on('request', (r) => (r.url().includes('/giac/') ? void r.abort() : void r.continue()));
  const before = problems.length;
  await sym(p5, 60, 60, 'x+x');
  await text(p5);
  const down = await p5.evaluate(() => {
    const e = document.querySelector<HTMLElement>('.region')!;
    return { error: e.classList.contains('error'), title: e.title };
  });
  check('a failed engine is reported on the region', down.error && down.title.includes('algebra engine'), down);
  problems.length = before;
  await p5.close();
}

// Plots.
{
  const plotAt = async (p: Page, left: number, top: number, ys: string, x: string): Promise<void> => {
    await clickAt(p, left, top);
    await keys(p, '@');
    await sleep(80);
    await keys(p, ys);
    await p.keyboard.press('Tab');
    await sleep(60);
    await keys(p, x);
    await p.keyboard.press('Escape');
    await sleep(80);
  };
  const plotInfo = (p: Page) => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region.plot')].map((el) => ({
    paths: [...el.querySelectorAll('path')].map((d) => (d.getAttribute('d')!.match(/[ML]/g) ?? []).length),
    dots: el.querySelectorAll('circle').length,
    ticks: [...el.querySelectorAll('text')].map((t) => t.textContent),
    problem: el.querySelector('.plot-problem')?.textContent ?? '',
    swatches: el.querySelectorAll('.ylabel svg').length,
    width: el.getBoundingClientRect().width,
  })));
  const idleP = (p: Page) => p.waitForFunction('!window.mathmath.doc.computing', { timeout: 20000 });

  const page = await fresh();
  await type(page, 60, 60, 'x:0;10');
  await plotAt(page, 60, 96, 'x^2', 'x');
  await idleP(page);
  let info = await plotInfo(page);
  let ws = await model(page);
  check('@ makes a plot from typed y and x', ws.regions[1]?.content.k === 'plot' && ws.regions[1].content.ys.length === 1 && ws.regions[1].content.x?.name === 'x', ws.regions[1]?.content);
  check('it draws one point per range value', info[0]?.paths[0] === 11, info[0]);
  const ends = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('.region.plot [data-slot]')].slice(0, 6).map((e) => [e.dataset.slot, e.textContent])));
  check('ticks are round numbers inside the axis', ['20', '40', '60', '80'].every((t) => info[0]?.ticks.includes(t)), info[0]?.ticks);
  check('and the ends show the limits, rounded out to cover the data', ends.ymin === '0' && ends.ymax === '100' && ends.xmin === '0' && ends.xmax === '10', ends);
  check('a single trace needs no legend swatch', info[0]?.swatches === 0);

  // Several traces, separated by commas, each with its own line in the legend.
  await type(page, 300, 60, 't:0,0.1;6');
  await plotAt(page, 300, 96, 'sin(t),cos(t)', 't');
  await idleP(page);
  info = await plotInfo(page);
  check('commas make several traces', info[1]?.paths.length === 2 && info[1].paths.every((n) => n === 61), info[1]);
  check('each trace is labelled with its own line style', info[1]?.swatches === 2);
  check('and the calculation did not fail', !(await page.evaluate(() => document.querySelector('.busy')?.textContent ?? '')).includes('failed'));

  // A limit typed on the axis replaces the automatic one.
  const lim = await page.evaluate(() => {
    const el = document.querySelectorAll<HTMLElement>('.region.plot')[0]!.querySelector<HTMLElement>('[data-slot="ymax"]')!;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(lim.x, lim.y);
  await sleep(120);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await keys(page, '50');
  await page.keyboard.press('Escape');
  await idleP(page);
  await sleep(60);
  ws = await model(page);
  info = await plotInfo(page);
  check('a typed limit sets the axis', ws.regions[1].content.yAxis.max?.v === 50 && !info[0]!.ticks.includes('100'), { max: ws.regions[1].content.yAxis.max, ticks: info[0]?.ticks });

  // Log axes, from the Plot menu.
  const box = await page.evaluate(() => {
    const r = document.querySelectorAll<HTMLElement>('.region.plot')[0]!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(box.x, box.y);
  await sleep(60);
  await page.evaluate(() => {
    [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === 'Log y axis')!.click();
  });
  await idleP(page);
  await sleep(60);
  info = await plotInfo(page);
  ws = await model(page);
  check('the Plot menu sets a log axis', ws.regions[1].content.yAxis.log === true, ws.regions[1].content.yAxis);
  check('a log axis has decade ticks and skips zero', info[0]!.ticks.includes('10') && info[0]!.paths[0] === 10, info[0]);

  // Resizing by the corner handle, which lands on the grid.
  const handle = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('.region.plot .handle')!.getBoundingClientRect();
    return { x: r.left + 4, y: r.top + 4 };
  });
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(handle.x + 60, handle.y + 30, { steps: 5 });
  await page.mouse.up();
  await sleep(80);
  ws = await model(page);
  check('dragging the handle resizes a plot, on the grid', ws.regions[1].content.width > 216 && ws.regions[1].content.width % 6 === 0, ws.regions[1].content.width);

  // A saved plot comes back.
  const saved = await page.evaluate(() => (window as any).mathmath.save());
  const again = await fresh();
  await again.evaluate((t) => (window as any).mathmath.load('p.mathmath', t), saved);
  await idleP(again);
  await sleep(80);
  check('a saved plot opens and redraws', (await plotInfo(again)).length === 2 && (await plotInfo(again))[1]!.paths.length === 2);

  // Printing keeps plots as vectors: their tick labels are text in the PDF.
  if (shots) {
    const pdf = await again.pdf({ preferCSSPageSize: true, printBackground: true });
    writeFileSync(`${shots}/plots.pdf`, pdf);
    const text = execSync(`pdftotext ${shots}/plots.pdf -`).toString();
    const images = execSync(`pdfimages -list ${shots}/plots.pdf`).toString().trim().split('\n').length - 2;
    check('printed plots are vector graphics, with real text', text.includes('10') && text.includes('0.5') && images === 0, { images });
    await again.screenshot({ path: `${shots}/plots.png` as `${string}.png` });
  }
  await again.close();

  // Undo removes a new plot.
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(60);
  check('undo reverses a resize', (await model(page)).regions[1].content.width === 216);
  await page.close();

  // Titles: off until Format turns them on, then typed in place as plain text.
  const pt = await fresh();
  await type(pt, 60, 60, 'x:0;10');
  await plotAt(pt, 60, 96, 'x^2', 'x');
  await idleP(pt);
  const areaWidth = () => pt.evaluate(() => Number(document.querySelector('.region.plot rect')!.getAttribute('width')));
  const before = await areaWidth();
  const plotBox = await pt.evaluate(() => {
    const r = document.querySelector<HTMLElement>('.region.plot')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  check('a new plot has no title slots', (await pt.evaluate(() => document.querySelectorAll('.region.plot [data-slot^="title"]').length)) === 0);
  await pt.mouse.click(plotBox.x, plotBox.y);
  await sleep(60);
  const menu = (label: string) => pt.evaluate((l) => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === l)!.click(), label);
  await menu('Axis titles');
  await menu('Plot title');
  await idleP(pt);
  await sleep(60);
  check('Format shows empty title slots, and the plot area makes room', (await pt.evaluate(() => document.querySelectorAll('.region.plot [data-slot^="title"].empty').length)) === 3 && (await areaWidth()) < before);
  const typeTitle = async (slot: string, text: string, end: string) => {
    const at = await pt.evaluate((s) => {
      const r = document.querySelector<HTMLElement>(`.region.plot [data-slot="${s}"]`)!.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, slot);
    await pt.mouse.click(at.x, at.y);
    await sleep(120);
    await pt.keyboard.type(text);
    await pt.keyboard.press('Backspace');
    await pt.keyboard.press(end as never);
    await sleep(80);
  };
  await typeTitle('titlex', 'Time, s!', 'Enter');
  await typeTitle('titley', 'Height (m)?', 'Escape');
  await typeTitle('title', 'A falling ball!', 'Tab');
  await idleP(pt);
  let pw = await model(pt);
  const pc = pw.regions[1]?.content;
  check('titles are typed in place, and Backspace edits them rather than deleting the plot', pc?.k === 'plot' && pc.xAxis.title === 'Time, s' && pc.yAxis.title === 'Height (m)' && pc.title === 'A falling ball', pc);
  check('and they show on the plot', (await pt.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region.plot [data-slot^="title"]')].map((e) => e.textContent).join('|'))) === 'A falling ball|Time, s|Height (m)');
  const savedTitles = await pt.evaluate(() => (window as any).mathmath.save());
  const reopened = await fresh();
  await reopened.evaluate((t) => (window as any).mathmath.load('p.mathmath', t), savedTitles);
  await sleep(150);
  check('titles survive saving', (await model(reopened)).regions[1]?.content.xAxis.title === 'Time, s');
  await reopened.close();
  await pt.mouse.click(plotBox.x, plotBox.y);
  await sleep(60);
  await menu('Axis titles');
  await sleep(80);
  pw = await model(pt);
  check('Format turns axis titles off again', pw.regions[1].content.xAxis.title === undefined && pw.regions[1].content.title === 'A falling ball' && !('title' in pw.regions[1].content.yAxis));
  await pt.close();

  // Units: each axis shows its default unit, and another can be chosen by clicking it.
  const pu = await fresh();
  await type(pu, 60, 60, 'd:0m,1m;10m');
  await plotAt(pu, 60, 96, 'd', 'd');
  await idleP(pu);
  const unitText = () => pu.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region.plot .axis-unit')].map((e) => `${e.dataset.slot}:${e.textContent}:${e.classList.contains('auto')}`));
  check('each axis shows its default unit, in gray', JSON.stringify(await unitText()) === JSON.stringify(['yunit:(m):true', 'xunit:(m):true']), {
    units: await unitText(),
    state: await pu.evaluate(() => { const d = (window as any).mathmath.doc; const r = d.ws.regions[1]; return { x: r?.content.x, ys: r?.content.ys?.length, labels: d.outcomes.get(r?.id)?.plot?.labels, ran: d.lastRan, computing: d.computing, behind: d.behind }; }),
  });
  const yu = await pu.evaluate(() => {
    const r = document.querySelector<HTMLElement>('.region.plot [data-slot="yunit"]')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await pu.mouse.click(yu.x, yu.y);
  await sleep(120);
  await keys(pu, 'cm');
  await pu.keyboard.press('Escape');
  await idleP(pu);
  await sleep(80);
  const uc = (await model(pu)).regions[1]?.content;
  const top = await pu.evaluate(() => document.querySelector<HTMLElement>('.region.plot [data-slot="ymax"]')!.textContent);
  check('a chosen unit converts the axis', uc?.yAxis.unit?.name === 'cm' && top === '1000' && (await unitText())[0] === 'yunit:(cm):false', { unit: uc?.yAxis.unit, top, labels: await unitText() });
  await pu.close();

  // Trace styles: a panel from Format, changing how a trace looks without recalculating.
  const ps = await fresh();
  await type(ps, 60, 60, 't:0,0.5;5');
  await plotAt(ps, 60, 96, 't,t^2', 't');
  await idleP(ps);
  const psBox = await ps.evaluate(() => {
    const r = document.querySelector<HTMLElement>('.region.plot')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await ps.mouse.click(psBox.x, psBox.y);
  await sleep(80);
  await ps.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === 'Trace styles…')!.click());
  await sleep(120);
  check('Format → Trace styles… opens a row per trace', (await ps.evaluate(() => document.querySelectorAll('#trace-panel:not([hidden]) .trace').length)) === 2);
  await ps.evaluate(() => {
    const row = document.querySelectorAll<HTMLElement>('#trace-panel .trace')[0]!;
    row.querySelectorAll<HTMLButtonElement>('.swatch')[1]!.click();
    const line = [...row.querySelectorAll<HTMLLabelElement>('label')].find((l) => l.textContent!.startsWith('Line'))!.querySelector('select')!;
    line.value = 'none';
    line.dispatchEvent(new Event('change'));
  });
  await idleP(ps);
  await sleep(80);
  const styled = await ps.evaluate(() => {
    const d = (window as any).mathmath.doc;
    const el = document.querySelector<HTMLElement>('.region.plot')!;
    return {
      traces: d.ws.regions[1].content.traces,
      ran: d.lastRan,
      paths: [...el.querySelectorAll('path')].map((p) => p.getAttribute('stroke')),
      points: el.querySelectorAll('.plot-svg circle').length,
    };
  });
  check('a trace can be given its own color and drawn as points', styled.traces?.[0]?.color === '#eb6834' && styled.traces[0].line === 'none' && styled.points === 11, styled);
  check('and restyling calculates nothing', JSON.stringify(styled.ran) === '[]', styled.ran);
  await ps.evaluate(() => document.querySelectorAll<HTMLElement>('#trace-panel .trace')[0]!.querySelector<HTMLButtonElement>('.controls button')!.click());
  await sleep(80);
  check('Default puts the trace back', (await ps.evaluate(() => (window as any).mathmath.doc.ws.regions[1].content.traces)) === undefined);
  // Bars: Format → Bars instead of lines turns every trace to bars, side by side, and the panel sets the gap.
  await ps.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === 'Bars instead of lines')!.click());
  await idleP(ps);
  await sleep(120);
  const barred = await ps.evaluate(() => {
    const d = (window as any).mathmath.doc;
    const el = document.querySelector<HTMLElement>('.region.plot')!;
    const rects = [...el.querySelectorAll<SVGRectElement>('.plot-svg g rect')];
    return {
      traces: d.ws.regions[1].content.traces, ran: d.lastRan, rects: rects.length,
      blue: rects.filter((r) => r.getAttribute('fill') === '#2a78d6').map((r) => +r.getAttribute('x')!),
      orange: rects.filter((r) => r.getAttribute('fill') === '#eb6834').map((r) => +r.getAttribute('x')!),
      gapRow: !!document.querySelector('#trace-panel .trace.bars select'),
      draw: [...document.querySelectorAll<HTMLLabelElement>('#trace-panel .trace label')].filter((l) => l.textContent!.startsWith('Draw')).map((l) => l.querySelector('select')!.value),
    };
  });
  check('Bars instead of lines draws each trace as bars, side by side, calculating nothing',
    JSON.stringify(barred.traces) === '[{"kind":"bars"},{"kind":"bars"}]' && barred.rects === 22 && barred.orange[0]! > barred.blue[0]! && JSON.stringify(barred.ran) === '[]', barred);
  check('the open panel shows bars and the gap between them', barred.gapRow && barred.draw.join() === 'bars,bars', barred);
  await ps.evaluate(() => {
    const gap = document.querySelector<HTMLSelectElement>('#trace-panel .trace.bars select')!;
    gap.value = '0';
    gap.dispatchEvent(new Event('change'));
  });
  await sleep(100);
  check('the gap is the plot\'s, and none makes bars touch', (await ps.evaluate(() => (window as any).mathmath.doc.ws.regions[1].content.barGap)) === 0);
  // Hovering anywhere in a bar's column reads that bar, even near the top of the plot, far above a short bar.
  const barHover = await ps.evaluate(() => {
    const r = [...document.querySelectorAll<SVGRectElement>('.region.plot .plot-svg g rect')].find((b) => b.getAttribute('fill') === '#2a78d6')!.getBoundingClientRect();
    const box = document.querySelector('.region.plot .plot-svg rect')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: box.top + 6 };
  });
  await ps.mouse.move(barHover.x, barHover.y);
  await sleep(60);
  const barRead = await ps.evaluate(() => document.querySelector<HTMLElement>('.region.plot .readout')!.textContent);
  check('hover in a bar\'s column reads that bar', barRead === 'trace 1: x = 0, y = 0', barRead);
  // A line over bars: the second trace back to a line, then a pointer on one of its points reads the line, and the
  // same column away from the line reads the bar.
  await ps.evaluate(() => {
    const draw = [...document.querySelectorAll<HTMLLabelElement>('#trace-panel .trace label')].filter((l) => l.textContent!.startsWith('Draw'))[1]!.querySelector('select')!;
    draw.value = '';
    draw.dispatchEvent(new Event('change'));
  });
  await sleep(120);
  const onLine = await ps.evaluate(() => {
    const svg = document.querySelector<SVGSVGElement>('.region.plot .plot-svg')!;
    const box = svg.getBoundingClientRect();
    const k = box.width / svg.viewBox.baseVal.width;
    const d = svg.querySelector('path[stroke="#eb6834"]')!.getAttribute('d')!;
    const [x, y] = [...d.matchAll(/[ML]([-\d.]+) ([-\d.]+)/g)].map((m) => [+m[1]!, +m[2]!])[4]!;
    const area = svg.querySelector('rect')!.getBBox();
    return { x: box.left + x! * k, y: box.top + y! * k, low: box.top + (area.y + area.height - 2) * k };
  });
  await ps.mouse.move(onLine.x, onLine.y);
  await sleep(60);
  const lineRead = await ps.evaluate(() => document.querySelector<HTMLElement>('.region.plot .readout')!.textContent);
  await ps.mouse.move(onLine.x, onLine.low);
  await sleep(60);
  const columnRead = await ps.evaluate(() => document.querySelector<HTMLElement>('.region.plot .readout')!.textContent);
  check('a line over bars is read at its points, and the bar elsewhere in its column',
    lineRead === 'trace 2: x = 2, y = 4' && columnRead === 'trace 1: x = 2, y = 2', { lineRead, columnRead });
  await ps.evaluate(() => {
    const draw = [...document.querySelectorAll<HTMLLabelElement>('#trace-panel .trace label')].filter((l) => l.textContent!.startsWith('Draw'))[1]!.querySelector('select')!;
    draw.value = 'bars';
    draw.dispatchEvent(new Event('change'));
  });
  await sleep(100);
  await ps.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === 'Bars instead of lines')!.click());
  await sleep(100);
  check('choosing it again goes back to lines', (await ps.evaluate(() => (window as any).mathmath.doc.ws.regions[1].content.traces)) === undefined);
  await ps.keyboard.press('Escape');
  await sleep(60);
  check('Esc closes the panel', await ps.evaluate(() => document.getElementById('trace-panel')!.hidden === true));
  await ps.close();

  // Polar, surface and contour views, chosen from Format.
  const pv = await fresh();
  const pick = (label: string) => pv.evaluate((l) => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === l)!.click(), label);
  const viewInfo = () => pv.evaluate((): { view?: string; view3d?: { azimuth: number; elevation: number }; ran: string[]; paths: number; d: string; problem: string; ranges: number } => {
    const d = (window as any).mathmath.doc;
    const r = d.ws.regions.find((x: any) => x.content.k === 'plot');
    const el = document.querySelector<HTMLElement>('.region.plot')!;
    return {
      view: r.content.view, view3d: r.content.view3d, ran: d.lastRan,
      paths: el.querySelectorAll('.plot-svg path').length,
      d: [...el.querySelectorAll('.plot-svg path')].slice(0, 3).map((p) => p.getAttribute('d')).join(),
      problem: el.querySelector('.plot-problem')?.textContent ?? '',
      ranges: el.querySelectorAll('.ranges').length,
    };
  });
  const selectPlot = async () => {
    const b = await pv.evaluate(() => {
      const r = document.querySelector<HTMLElement>('.region.plot')!.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 3 };
    });
    await pv.mouse.click(b.x, b.y);
    await sleep(80);
    return b;
  };
  await type(pv, 60, 60, 'q:0,0.1;6.3');
  await type(pv, 60, 96, 'f(x,y', R, ':x*y');
  await plotAt(pv, 60, 140, '1+cos(q', 'q');
  await idleP(pv);
  await selectPlot();
  await pick('Polar plot');
  await idleP(pv);
  await sleep(80);
  let vi = await viewInfo();
  check('Format → Polar plot draws the trace around a center, calculating nothing', vi.view === 'polar' && vi.paths >= 1 && !vi.problem && JSON.stringify(vi.ran) === '[]', vi);
  // A Smith chart reads its traces as reflection coefficients, so choosing it calculates.
  await selectPlot();
  await pick('Smith chart');
  await idleP(pv);
  await sleep(80);
  vi = await viewInfo();
  check('Format → Smith chart draws Γ on its grid, calculating the plot', vi.view === 'smith' && vi.paths >= 1 && !vi.problem && vi.ran.length === 1, vi);
  const centre = await pv.evaluate(() => {
    const c = [...document.querySelectorAll<SVGCircleElement>('.region.plot .plot-svg > circle')].at(-1)!.getBoundingClientRect();
    return { x: c.left + c.width / 2, y: c.top + c.height / 2 };
  });
  await pv.mouse.move(centre.x, centre.y);
  await sleep(60);
  const readout = await pv.evaluate(() => document.querySelector<HTMLElement>('.region.plot .readout')!.textContent ?? '');
  check('hovering at the centre of a Smith chart reads the swept value and the match there', /^x = 3\.1, Γ = 0\.00\d*∠[-\d.e]+°, z = 1(\.00\d*)? [+−] 0/.test(readout), readout);
  // The same plot, now of f, as a surface.
  await pv.evaluate(() => {
    const d = (window as any).mathmath.doc;
    const r = d.ws.regions.find((x: any) => x.content.k === 'plot');
    d.update(r, (c: any) => ({ ...c, x: null, ys: [{ k: 'id', name: 'f' }] }));
  });
  await idleP(pv);
  await pick('Surface plot (3-D)');
  await idleP(pv);
  await sleep(80);
  vi = await viewInfo();
  check('Format → Surface plot (3-D) draws a function of two variables', vi.view === 'surface' && vi.paths > 400 && !vi.problem && vi.ranges === 1, vi);
  const unturned = vi.d;
  const area = await pv.evaluate(() => {
    const r = document.querySelector('.region.plot .rotate-area')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await pv.mouse.move(area.x, area.y);
  await pv.mouse.down();
  for (let n = 1; n <= 5; n++) await pv.mouse.move(area.x + n * 12, area.y + n * 4);
  await pv.mouse.up();
  await idleP(pv);
  await sleep(80);
  vi = await viewInfo();
  check('dragging a surface turns it, calculating nothing', !!vi.view3d && vi.view3d.azimuth !== -55 && vi.view3d.elevation !== 28 && vi.d !== unturned && JSON.stringify(vi.ran) === '[]', vi);
  const saved3d = await pv.evaluate(() => (window as any).mathmath.save());
  await pick('Reset the 3-D view');
  await idleP(pv);
  await sleep(80);
  vi = await viewInfo();
  check('Format → Reset the 3-D view turns it back, calculating nothing', vi.view3d === undefined && vi.d === unturned && JSON.stringify(vi.ran) === '[]', vi);
  await pv.keyboard.down('Control');
  await pv.keyboard.press('KeyZ');
  await pv.keyboard.up('Control');
  await sleep(120);
  check('and undo turns it again', !!(await viewInfo()).view3d);
  const pdf3d = Buffer.from(await pv.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
  check('a 3-D plot prints as drawing, not a picture', !/\/Subtype\s*\/Image/.test(pdf3d));
  await pv.keyboard.press('Escape');
  await pv.keyboard.down('Control');
  await pv.keyboard.press('KeyZ');
  await pv.keyboard.up('Control');
  await sleep(120);
  vi = await viewInfo();
  check('one undo turns it back', vi.view3d === undefined && vi.d === unturned, vi);
  await selectPlot();
  await pick('Contour plot');
  await idleP(pv);
  await sleep(80);
  vi = await viewInfo();
  check('Format → Contour plot draws level lines, calculating nothing', vi.view === 'contour' && vi.paths >= 3 && !vi.problem && JSON.stringify(vi.ran) === '[]', vi);
  const pv2 = await fresh();
  await pv2.evaluate((t) => (window as any).mathmath.load('v.mathmath', t), saved3d);
  await idleP(pv2);
  const back = (await model(pv2)).regions.find((r: any) => r.content.k === 'plot')?.content;
  check('a saved surface keeps its view', back?.view === 'surface' && back.view3d?.azimuth === JSON.parse(saved3d).worksheet.regions.find((r: any) => r.content.k === 'plot').content.view3d.azimuth, back);
  check('and draws it again', (await pv2.evaluate(() => document.querySelectorAll('.region.plot .plot-svg path').length)) > 400);
  await pv2.close();
  // A matrix of heights has no sampling limits to show, and something that isn't a surface says so.
  await pv.evaluate(() => {
    const d = (window as any).mathmath.doc;
    const r = d.ws.regions.find((x: any) => x.content.k === 'plot');
    const row = (a: number[]) => a.map((v) => ({ k: 'real', v }));
    d.update(r, (c: any) => ({ ...c, view: 'surface', ys: [{ k: 'matrix', rows: 2, cols: 3, items: [...row([1, 2, 3]), ...row([4, 5, 6])] }] }));
  });
  await idleP(pv);
  await sleep(80);
  vi = await viewInfo();
  check('a matrix of heights draws as a surface, without x and y limits', vi.view3d === undefined && vi.paths >= 2 && vi.ranges === 0 && !vi.problem, vi);
  await pv.evaluate(() => {
    const d = (window as any).mathmath.doc;
    const r = d.ws.regions.find((x: any) => x.content.k === 'plot');
    d.update(r, (c: any) => ({ ...c, ys: [{ k: 'real', v: 3 }] }));
  });
  await idleP(pv);
  await sleep(80);
  vi = await viewInfo();
  check('a number says what a surface needs', vi.problem.includes('A surface needs'), vi);
  await pv.close();

  // Vectors with no x, and mismatched lengths.
  const p2 = await fresh();
  await p2.evaluate(() => {
    const m = (window as any).mathmath;
    const vec = (items: number[]) => ({ k: 'matrix', rows: items.length, cols: 1, items: items.map((v) => ({ k: 'real', v })) });
    const plot = (id: string, top: number, x: unknown, ys: unknown[]) => ({
      id, left: 60, top, alignX: 60, alignY: top, disabled: false,
      content: { k: 'plot', x, ys, xAxis: { min: null, max: null, log: false }, yAxis: { min: null, max: null, log: false }, markers: true, width: 200, height: 140 },
    });
    m.load('v.mathmath', JSON.stringify({
      format: 'mathmath', version: 1,
      worksheet: { ...m.doc.ws, regions: [plot('1', 40, null, [vec([1, 4, 9])]), plot('2', 220, vec([1, 2]), [vec([1, 2, 3])])] },
    }));
  });
  await idleP(p2);
  await sleep(80);
  const vinfo = await plotInfo(p2);
  check('a vector plots against its index', vinfo[0]?.dots === 3, vinfo[0]);
  check('mismatched lengths say so on the plot', vinfo[1]?.problem.includes('x has 2 values and y has 3') === true, vinfo[1]?.problem);
  await p2.close();

  // A file from before plots existed still opens.
  const p3 = await fresh();
  await p3.evaluate(() => (window as any).mathmath.load('old.mathmath', JSON.stringify({ format: 'mathmath', version: 1, worksheet: { regions: [], texts: [] } })));
  await sleep(80);
  check('an older file still opens', (await model(p3)).opaque?.length === 0);
  await p3.close();
}

// Units.
{
  const answers = async (p: Page) => (await shown(p)).map((t) => t.replace(/\s/g, ''));
  const page = await fresh();
  await type(page, 60, 60, 'L:3*m');
  await type(page, 60, 96, 'L=');
  await type(page, 60, 132, 'q:2*W/m^2');
  await type(page, 60, 168, 'q=');
  await type(page, 60, 204, 'P:2*kg*m^2/s^3');
  await type(page, 60, 240, 'P=');
  let text = await answers(page);
  check('a length shows in metres', text[1]?.endsWith('=3m') === true, text[1]);
  const irradiance = await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    return d.outcomes.get(d.ws.regions[3].id)?.value;
  });
  check('irradiance shows as Mathcad writes it, in base units', irradiance === '2\\ \\frac{\\mathrm{kg}}{\\mathrm{s}^{3}}', irradiance);
  check('a dimension with a name shows that name', text[5]?.endsWith('=2W') === true, text[5]);

  // Clicking the answer chooses its unit.
  const at = await page.evaluate(() => {
    const el = document.querySelectorAll<HTMLElement>('.region')[1]!.querySelector<HTMLElement>('[data-slot="unit"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  check('the answer is a unit slot', at !== null);
  if (at) {
    await page.mouse.click(at.x, at.y);
    await sleep(120);
    const opened = await page.evaluate(() => {
      const view = document.querySelectorAll<HTMLElement>('.region')[1]!;
      const unit = view.querySelector<HTMLElement>('[data-unitpart]');
      return {
        editor: ((document.getElementById('editor') as any).getValue?.('latex-unstyled') as string) ?? '',
        numberShown: view.style.visibility !== 'hidden' && getComputedStyle(view.querySelector('[data-slot="unit"]')!).visibility !== 'hidden',
        unitHidden: unit ? getComputedStyle(unit).visibility === 'hidden' : false,
      };
    });
    check('clicking the answer keeps the number in view, and opens its unit filled in', opened.numberShown && opened.unitHidden && /m/.test(opened.editor), opened);
    await keys(page, 'cm');
    await page.keyboard.press('Escape');
    await sleep(60);
  }
  text = await answers(page);
  check('choosing cm shows the length in centimetres', text[1]?.endsWith('=300cm') === true, text[1]);
  // Editing the math keeps the unit, and the old answer stays in view, grayed, while it's edited.
  await clickAt(page, 62, 94);
  const ghost = await page.evaluate(() => {
    const g = document.querySelector<HTMLElement>('.ghost-answer')!;
    return { hidden: g.hidden, text: (g.innerText ?? '').replace(/[\s\u200b]/g, '') };
  });
  check('while the math is edited, its answer stays in view', !ghost.hidden && ghost.text.startsWith('300'), ghost);
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await keys(page, '*2');
  await page.keyboard.press('Escape');
  await sleep(60);
  text = await answers(page);
  const c = (await model(page)).regions[1].content;
  check('editing the math keeps the chosen unit', text[1]?.endsWith('=600cm') === true && c.unit?.name === 'cm', { text: text[1], unit: c.unit });
  await page.close();

  // An imported region with an override keeps it through an edit, and temperatures convert.
  const p2 = await fresh();
  await p2.evaluate(() => {
    const m = (window as any).mathmath;
    const id = (name: string) => ({ k: 'id', name });
    const mult = (a: unknown, b: unknown) => ({ k: 'op', op: 'mult', args: [a, b] });
    const r = (n: number, content: unknown) => ({ id: String(n), left: 60, top: 30 + n * 36, alignX: 60, alignY: 38 + n * 36, disabled: false, content });
    m.load('u.mathmath', JSON.stringify({
      format: 'mathmath', version: 1,
      worksheet: { ...m.doc.ws, regions: [
        r(1, { k: 'define', target: { k: 'var', name: 'd' }, value: mult({ k: 'real', v: 2 }, id('km')), global: false, stored: null, unit: null, shown: false }),
        r(2, { k: 'eval', expr: id('d'), stored: null, unit: id('m') }),
        r(3, { k: 'eval', expr: mult({ k: 'real', v: 300 }, id('K')), stored: null, unit: id('°C') }),
      ] },
    }));
  });
  text = await answers(p2);
  check('an override from a file shows', text[1]?.endsWith('=2000m') === true || text[1]?.endsWith('=2×103m') === true, text[1]);
  check('degrees Celsius take their offset', text[2]?.endsWith('=26.85°C') === true, text[2]);
  await clickAt(p2, 62, 104);
  await p2.keyboard.press('End');
  await p2.keyboard.press('ArrowLeft');
  await keys(p2, '*3');
  await p2.keyboard.press('Escape');
  await sleep(60);
  const kept = (await model(p2)).regions[1].content;
  check('an imported override survives editing the math', kept.unit?.name === 'm' && kept.expr.k === 'op', kept);
  await p2.close();
}

// Images.
{
  const pixelsAt = (p: Page, n = 0) => p.evaluate((i) => {
    const canvas = document.querySelectorAll<HTMLElement>('.region.image')[i]?.querySelector('canvas');
    if (!canvas) return null;
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    return { width: canvas.width, height: canvas.height, data: [...data] };
  }, n);
  const page = await fresh();
  await type(page, 60, 60, 'M:');
  await clickAt(page, 62, 58);
  await page.keyboard.press('End');
  await page.evaluate(() => {
    [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === '2 × 2 matrix')!.click();
  });
  await sleep(40);
  for (const v of ['0', '100', '200', '255']) {
    await keys(page, v);
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Escape');
  await sleep(60);
  await clickAt(page, 60, 120);
  await page.evaluate(() => {
    [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === 'Image')!.click();
  });
  await sleep(60);
  await keys(page, 'M');
  await page.keyboard.press('Escape');
  await page.waitForFunction('!window.mathmath.doc.computing');
  await sleep(80);
  const px = await pixelsAt(page);
  check('a matrix shows as an image, pixel for element', px?.width === 2 && px.height === 2 && px.data[0] === 0 && px.data[4] === 100 && px.data[8] === 200 && px.data[12] === 255, px);
  // Color mode reads three blocks of columns.
  await page.evaluate(() => {
    const m = (window as any).mathmath;
    const region = m.doc.ws.regions.find((r: any) => r.content.k === 'image');
    m.doc.update(region, (c: any) => ({ ...c, mode: 'rgb' }));
  });
  await page.waitForFunction('!window.mathmath.doc.computing');
  await sleep(60);
  const bad = await page.evaluate(() => document.querySelector<HTMLElement>('.region.image')!.title);
  check('color mode needs three blocks, and says so', bad.includes('three equal blocks'), bad);
  await page.close();

  // Attaching a file, then reading it.
  const p2 = await fresh();
  const png = await p2.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 1;
    const g = c.getContext('2d')!;
    g.fillStyle = '#ff0000';
    g.fillRect(0, 0, 1, 1);
    g.fillStyle = '#0000ff';
    g.fillRect(1, 0, 1, 1);
    return c.toDataURL('image/png').split(',')[1]!;
  });
  const folder = mkdtempSync(join(tmpdir(), 'mathmath-img-'));
  writeFileSync(join(folder, 'tiny.png'), Buffer.from(png, 'base64'));
  const menu = (p: Page, label: string) => p.evaluate((l) => {
    [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === l)!.click();
  }, label);
  await clickAt(p2, 60, 60);
  const [chooser] = await Promise.all([p2.waitForFileChooser(), menu(p2, 'From this computer…')]);
  await chooser.accept([join(folder, 'tiny.png')]);
  await sleep(300);
  await keys(p2, 'P');
  await p2.keyboard.press('Escape');
  await sleep(60);
  const made = (await model(p2)).regions[0]?.content;
  check('loading a file adds readImage, assigned to the variable typed', made?.k === 'define' && made.target.name === 'P' && made.value.fn?.name === 'readImage' && made.value.args[0]?.v === 'tiny.png', made);
  await type(p2, 60, 120, 'P=');
  await p2.waitForFunction('!window.mathmath.doc.computing');
  await sleep(80);
  const read = (await shown(p2)).map((t) => t.replace(/[\s\u200b]/g, ''));
  check('an attached image reads as red, green and blue blocks', read[1]?.endsWith('=(2550000255)') === true, read);
  // A folder path in readImage is refused, with a reason.
  await clickAt(p2, 300, 60);
  await keys(p2, 'Q:readImage("C:/pics/tiny.png"');
  await p2.keyboard.press('Escape');
  await p2.waitForFunction('!window.mathmath.doc.computing');
  await sleep(60);
  const refused = await p2.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region.error')].map((e) => e.title));
  check('readImage refuses a folder path', refused.some((t) => t.includes('not a folder path')), refused);
  // A web address must be https.
  await p2.evaluate(() => {
    window.prompt = () => 'http://example.com/a.png';
  });
  await menu(p2, 'From a web address…');
  await sleep(150);
  check('a web address must be https', ((await p2.evaluate(() => document.querySelector('.busy')?.textContent)) ?? '').includes('https://'));
  // It travels inside the saved file.
  const saved = await p2.evaluate(() => (window as any).mathmath.save());
  check('attached files are saved with the worksheet', JSON.parse(saved).worksheet.assets['tiny.png']?.mime === 'image/png');
  // A picture from a file sits on the page.
  const [pick] = await Promise.all([p2.waitForFileChooser(), p2.evaluate(() => {
    [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((x) => x.textContent === 'Picture…')!.click();
  })]);
  await pick.accept([join(folder, 'tiny.png')]);
  await sleep(300);
  const pic = await p2.evaluate(() => {
    const img = document.querySelector<HTMLImageElement>('.region.opaque img');
    return img ? { src: img.src.slice(0, 22), ok: img.complete && img.naturalWidth === 2 } : null;
  });
  check('a picture from a file shows on the page', pic?.ok === true && pic.src.startsWith('data:image/png'), pic);
  await p2.close();
}

// Mathcad's file functions are grayed, with what to do instead.
{
  const page = await fresh();
  await page.evaluate(() => {
    const m = (window as any).mathmath;
    const r = (n: number, content: unknown) => ({ id: String(n), left: 60, top: 30 + n * 36, alignX: 60, alignY: 38 + n * 36, disabled: false, content });
    const read = { k: 'call', fn: { k: 'id', name: 'READRGB' }, args: [{ k: 'str', v: 'Z:\\home\\pics\\photo.jpg' }] };
    m.load('old.mathmath', JSON.stringify({
      format: 'mathmath', version: 1,
      worksheet: { ...m.doc.ws, regions: [
        r(1, { k: 'define', target: { k: 'var', name: 'I' }, value: read, global: false, stored: null, unit: null, shown: false }),
        r(2, { k: 'eval', expr: { k: 'op', op: 'mult', args: [{ k: 'id', name: 'I' }, { k: 'real', v: 2 }] }, stored: null, unit: null }),
      ] },
    }));
  });
  await page.waitForFunction('!window.mathmath.doc.computing');
  await sleep(60);
  const look = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region')].map((e) => ({ stale: e.classList.contains('stale'), error: e.classList.contains('error'), title: e.title })));
  check('a Mathcad file function is grayed, with advice to use Files and readImage', look[0]?.stale === true && !look[0].error && look[0].title.includes('Files') && look[0].title.includes('readImage'), look[0]);
  check('and so is what depends on it', look[1]?.stale === true && look[1].title.includes('READRGB'), look[1]);
  await page.close();
}

// Data files and references: loaded with Files, found by name.
{
  const page = await fresh();
  const folder = mkdtempSync(join(tmpdir(), 'mathmath-data-'));
  writeFileSync(join(folder, 'points.csv'), '1,10\r\n2,20\r\n');
  const other = { format: 'mathmath', version: 1, worksheet: { regions: [
    { id: '1', left: 60, top: 60, alignX: 60, alignY: 68, disabled: false, content: { k: 'define', target: { k: 'var', name: 'gk' }, value: { k: 'real', v: 9.5 }, global: false, stored: null, unit: null, shown: false } },
    { id: '2', left: 60, top: 90, alignX: 60, alignY: 98, disabled: false, content: { k: 'define', target: { k: 'var', name: 'T' }, value: { k: 'call', fn: { k: 'id', name: 'readTable' }, args: [{ k: 'str', v: 'extra.csv' }] }, global: false, stored: null, unit: null, shown: false } },
  ] } };
  writeFileSync(join(folder, 'Constants.mathmath'), JSON.stringify(other));
  const fromComputer = async (file: string) => {
    const [chooser] = await Promise.all([page.waitForFileChooser(), page.evaluate(() => {
      [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === 'From this computer…')!.click();
    })]);
    await chooser.accept([join(folder, file)]);
    await sleep(300);
  };
  await clickAt(page, 60, 60);
  await fromComputer('points.csv');
  await keys(page, 'D');
  await page.keyboard.press('Escape');
  await type(page, 60, 120, 'D[1,1', R, '=');
  await idle(page);
  await sleep(80);
  const made = (await model(page)).regions[0]?.content;
  check('loading a data file adds readTable, assigned to the variable typed', made?.k === 'define' && made.value.fn?.name === 'readTable' && made.value.args[0]?.v === 'points.csv', made);
  const read = (await shown(page)).map((t) => t.replace(/[\s\u200b]/g, ''));
  const notes = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region')].map((e) => e.title));
  check('an attached data file reads as a matrix', read.some((t) => t.endsWith('=20')), { read, notes });
  // A reference to a sheet that isn't attached is grayed, with what to do.
  await page.evaluate(() => {
    const m = (window as any).mathmath;
    const ws = JSON.parse(m.save()).worksheet;
    ws.regions = [
      { id: '1', left: 60, top: 30, alignX: 60, alignY: 38, disabled: false, content: { k: 'include', file: 'Constants.mcd' } },
      { id: '2', left: 60, top: 80, alignX: 60, alignY: 88, disabled: false, content: { k: 'eval', expr: { k: 'id', name: 'gk' }, stored: null, unit: null } },
    ];
    m.load('refs.mathmath', JSON.stringify({ format: 'mathmath', version: 1, worksheet: ws }));
  });
  await idle(page);
  await sleep(80);
  const before = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region')].map((e) => ({ stale: e.classList.contains('stale'), title: e.title, text: e.textContent })));
  const ref = before.find((r) => (r.text ?? '').includes('Reference'));
  check('a reference shows its file name, grayed until the sheet is attached', ref?.stale === true && ref.title.includes('Files') && (ref.text ?? '').includes('Constants'), before);
  await fromComputer('Constants.mathmath');
  await idle(page);
  await sleep(80);
  const after = (await shown(page)).map((t) => t.replace(/[\s\u200b]/g, ''));
  check("once attached, the other sheet's definitions hold", after.some((t) => t.endsWith('=9.5')), after);
  const partial = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region')].filter((e) => (e.textContent ?? '').includes('Reference')).map((e) => ({ stale: e.classList.contains('stale'), title: e.title }))[0]);
  check('a found sheet that needs more files shows as found, naming them', partial?.stale === false && partial.title.includes('is attached, but it needs extra.csv'), partial);
  // A reference can't be typed into, so clicking it leaves it as it is.
  await clickAt(page, 70, 38);
  await page.keyboard.press('Escape');
  await sleep(80);
  const kept = (await model(page)).regions.find((r: { content: { k: string } }) => r.content.k === 'include');
  check('clicking a reference leaves it intact', kept?.content.file === 'Constants.mcd', (await model(page)).regions);
  // A referenced sheet with other settings: its regions use this sheet's, and the reference says they differ.
  writeFileSync(join(folder, 'Settings.mathmath'), JSON.stringify({ format: 'mathmath', version: 1, worksheet: { origin: 1, regions: [
    { id: '1', left: 60, top: 60, alignX: 60, alignY: 68, disabled: false, content: { k: 'define', target: { k: 'var', name: 'gs' }, value: { k: 'real', v: 2 }, global: false, stored: null, unit: null, shown: false } },
  ] } }));
  await page.evaluate(() => {
    const m = (window as any).mathmath;
    const ws = JSON.parse(m.save()).worksheet;
    ws.regions = [
      { id: '1', left: 60, top: 30, alignX: 60, alignY: 38, disabled: false, content: { k: 'include', file: 'Settings.mathmath' } },
      { id: '2', left: 60, top: 80, alignX: 60, alignY: 88, disabled: false, content: { k: 'eval', expr: { k: 'id', name: 'gs' }, stored: null, unit: null } },
    ];
    m.load('refs2.mathmath', JSON.stringify({ format: 'mathmath', version: 1, worksheet: ws }));
  });
  await fromComputer('Settings.mathmath');
  await idle(page);
  await sleep(80);
  const differs = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region')].filter((e) => (e.textContent ?? '').includes('Reference')).map((e) => ({ stale: e.classList.contains('stale'), title: e.title, text: e.textContent ?? '' }))[0]);
  check("a reference whose sheet has other settings says so beside it, and how on hover", differs?.stale === false && differs.text.includes('settings differ') && differs.title.includes('ORIGIN is 1 in Settings.mathmath, 0 here'), differs);
  check('and its definitions still hold', (await shown(page)).map((t) => t.replace(/[\s\u200b]/g, '')).some((t) => t.endsWith('=2')), await shown(page));
  await page.close();
}

// Enter moves down the page, as in writing.
{
  const page = await fresh();
  await clickAt(page, 72, 72);
  await keys(page, 'a:2');
  await page.keyboard.press('Enter');
  await sleep(120);
  await keys(page, 'a+1=');
  await page.keyboard.press('Escape');
  await sleep(60);
  const ws = await model(page);
  check('Enter starts a new region below', ws.regions.length === 2 && ws.regions[1].alignY > ws.regions[0].alignY && ws.regions[1].alignX === 72, ws.regions.map((r: any) => [r.alignX, r.alignY]));
  check('and calculation continues', (await shown(page)).join('').replace(/\s/g, '').includes('=3'));
  await page.close();
}

// A region that grows pushes down what's below it.
{
  const page = await fresh();
  await type(page, 72, 72, 'a:1');
  await type(page, 72, 96, 'b:2');
  const before = (await model(page)).regions[1].top;
  await clickAt(page, 74, 70);
  await keys(page, ']');
  await keys(page, '2');
  await page.keyboard.press('ArrowDown');
  await keys(page, '3');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await sleep(80);
  const ws = await model(page);
  check('growing pushes regions below it down', ws.regions[1].top > before, { before, after: ws.regions[1].top, a: ws.regions[0].content });
  await page.close();
}

// Shift-click and align.
{
  const page = await fresh();
  await type(page, 72, 72, 'a:1');
  await type(page, 120, 120, 'b:2');
  const at = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region')].map((e) => {
    const r = e.getBoundingClientRect();
    return { x: r.left + 3, y: r.top + r.height / 2 };
  }));
  await page.keyboard.down('Shift');
  for (const p of at) await page.mouse.click(p.x, p.y);
  await page.keyboard.up('Shift');
  await sleep(40);
  check('shift-click selects several', (await page.evaluate(() => document.querySelectorAll('.region.selected').length)) === 2);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((x) => x.textContent === 'Align left')!;
    b.click();
  });
  await sleep(40);
  const ws = await model(page);
  check('Align lines them up', ws.regions[0].left === ws.regions[1].left && ws.regions[0].alignX === ws.regions[1].alignX, ws.regions.map((r: any) => r.left));
  await page.close();
}

// Text regions.
{
  const page = await fresh();
  await clickAt(page, 72, 72);
  await keys(page, '"');
  await sleep(40);
  await page.keyboard.type('A note about this.');
  await page.keyboard.press('Escape');
  await sleep(50);
  const ws = await model(page);
  check('a quote starts text', ws.texts[0]?.text === 'A note about this.', ws.texts);
  check('text does not become math', ws.regions.length === 0, ws.regions);
  await page.close();
}

// Moving things.
{
  const page = await fresh();
  await type(page, 72, 72, 'a:1');
  await type(page, 72, 120, 'b:2');
  const box = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region')].map((e) => {
    const r = e.getBoundingClientRect();
    return { x: r.left + 4, y: r.top + r.height / 2 };
  }));
  await page.mouse.move(box[0]!.x, box[0]!.y);
  await page.mouse.down();
  await page.mouse.move(box[0]!.x + 40, box[0]!.y + 30, { steps: 6 });
  await page.mouse.up();
  await sleep(60);
  let ws = await model(page);
  const moved = ws.regions[0];
  check('dragging moves a region', moved.left !== 72 || moved.alignY !== 72, moved);
  check('and it lands on the grid', moved.left % 6 === 0 && moved.alignY % 6 === 0, moved);
  // A box drag selects, then Delete removes.
  const b = await sheetBox(page);
  await page.mouse.move(b.x + 20 * PT, b.y + 30 * PT);
  await page.mouse.down();
  await page.mouse.move(b.x + 400 * PT, b.y + 300 * PT, { steps: 6 });
  await page.mouse.up();
  await sleep(60);
  const selected = await page.evaluate(() => document.querySelectorAll('.region.selected').length);
  check('a box selects what it touches', selected === 2, selected);
  check('and adds no region', (await model(page)).regions.length === 2);
  await page.keyboard.press('Delete');
  await sleep(50);
  ws = await model(page);
  check('Delete removes the selection', ws.regions.length === 0, ws.regions.length);
  await page.close();
}

// Undo.
{
  const page = await fresh();
  await type(page, 72, 72, 'a:1');
  await type(page, 72, 120, 'a+1=');
  const box = await page.evaluate(() => {
    const r = document.querySelectorAll<HTMLElement>('.region')[1]!.getBoundingClientRect();
    return { x: r.left - 30, y: r.top - 10, w: r.right + 10, h: r.bottom + 10 };
  });
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.w, box.h, { steps: 5 });
  await page.mouse.up();
  await sleep(40);
  await page.keyboard.press('Delete');
  await sleep(40);
  check('a region can be deleted', (await model(page)).regions.length === 1);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(40);
  check('undo brings it back', (await model(page)).regions.length === 2);
  check('and its answer', (await shown(page)).join('').replace(/\s/g, '').includes('=2'));
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyY');
  await page.keyboard.up('Control');
  await sleep(40);
  check('redo removes it again', (await model(page)).regions.length === 1);
  await page.close();
}

// Answers being recalculated must not look current.
{
  const page = await fresh();
  await type(page, 72, 72, 'x:3');
  await type(page, 72, 108, 'x+1=');
  await type(page, 300, 72, 'y:2');
  await type(page, 300, 108, 'y=');
  await idle(page);
  const during = await page.evaluate(() => {
    const m = (window as any).mathmath;
    const real = m.doc.recompute.bind(m.doc);
    const [, xAnswer, , yAnswer] = m.doc.ws.regions.map((r: any) => r.id);
    // Holds a calculation open, as a long one would, which may change x and its answer but not y's.
    m.doc.recompute = () => {
      m.doc.computing = true;
      m.doc.mayChange = new Set([m.doc.ws.regions[0].id, xAnswer]);
    };
    m.doc.setMath(m.doc.ws.regions[0], 'x\\coloneq9');
    const stale = (id: string) => document.querySelector(`[data-id="${id}"]`)!.classList.contains('stale');
    const seen = { x: stale(xAnswer), y: stale(yAnswer) };
    m.doc.recompute = real;
    m.doc.computing = false;
    m.doc.mayChange = null;
    m.doc.recompute();
    return seen;
  });
  check('an answer the calculation may change shows as provisional', during.x === true, during);
  check('and one it can\'t change stays current', during.y === false, during);
  await idle(page);
  check('and as current once it finishes', (await page.evaluate(() => document.querySelectorAll('.region.stale').length)) === 0);
  await page.close();
}

// The region being calculated gets a green box, once it has taken a moment, and loses it after.
{
  const page = await fresh();
  const T = { press: 'Tab' };
  await type(page, 72, 72, 'a:1');
  await idle(page);
  await type(page, 72, 108, { press: 'Digit4', ctrl: true, shift: true }, 'n', T, '1', T, '20000000', T, '1/n^2', R, '=');
  const boxed = await page.waitForSelector('.region.calculating', { timeout: 8000 }).then((h) => h?.evaluate((e) => (e as HTMLElement).dataset.id)).catch(() => null);
  if (shots) await page.screenshot({ path: `${shots}/calculating.png` as `${string}.png`, clip: { x: 0, y: 0, width: 700, height: 300 } });
  const ws = await model(page);
  check('the slow region gets the green box while it calculates', boxed === ws.regions[1]?.id, { boxed, ids: ws.regions.map((r: any) => r.id) });
  await page.waitForFunction('!window.mathmath.doc.computing', { timeout: 60000 });
  check('and loses it when the calculation ends', (await page.evaluate(() => document.querySelectorAll('.region.calculating').length)) === 0);
  check('with the right answer', (await shown(page)).join('').replace(/\s/g, '').includes('=1.645'), await shown(page));
  await page.close();
}

// Answers appear as they're ready: one above a slow region shows, current, while the slow one calculates.
{
  const page = await fresh();
  const T = { press: 'Tab' };
  await type(page, 72, 72, 'a:1');
  await type(page, 72, 108, 'a=');
  await type(page, 72, 150, { press: 'Digit4', ctrl: true, shift: true }, 'n', T, '1', T, '3000000', T, '1/n^2', R, '+a', R, '=');
  await idle(page);
  await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    d.update(d.ws.regions[0], (c: any) => ({ ...c, value: { k: 'real', v: 2 } }));
  });
  // Wait for a='s new answer, which comes before the slow sum below it finishes.
  await page.waitForFunction(() => {
    const d = (window as any).mathmath.doc;
    return /2/.test(d.outcomes.get(d.ws.regions[1].id)?.value ?? '');
  }, { timeout: 10000 });
  const mid = await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    const el = (id: string) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
    return { computing: d.computing, aStale: el(d.ws.regions[1].id).classList.contains('stale'), sumStale: el(d.ws.regions[2].id).classList.contains('stale') };
  });
  check('an answer shows as soon as it is ready, current, while a slow region below still calculates', mid.computing && !mid.aStale && mid.sumStale, mid);
  await idle(page);
  check('and the slow one follows', (await shown(page)).join('|').replace(/[\s\u200b]/g, '').includes('=3.64'), await shown(page));
  await page.close();
}

// A file the sheet needs is said under the toolbar, and attaching it clears the notice.
{
  const page = await fresh();
  await page.evaluate(() => {
    const m = (window as any).mathmath;
    const r = (n: number, content: unknown) => ({ id: String(n), left: 60, top: 30 + n * 40, alignX: 60, alignY: 38 + n * 40, disabled: false, content });
    const call = { k: 'call', fn: { k: 'id', name: 'readTable' }, args: [{ k: 'str', v: 'data.csv' }] };
    m.load('n.mathmath', JSON.stringify({
      format: 'mathmath', version: 1,
      worksheet: { ...m.doc.ws, regions: [
        r(1, { k: 'define', target: { k: 'var', name: 'D' }, value: call, global: false, stored: null, unit: null, shown: false }),
        r(2, { k: 'eval', expr: { k: 'op', op: 'indexer', args: [{ k: 'id', name: 'D' }, { k: 'real', v: 1 }, { k: 'real', v: 1 }] }, stored: null, unit: null }),
      ], texts: [] },
    }));
  });
  await idle(page);
  const bar = () => page.evaluate(() => { const b = document.getElementById('needs-bar')!; return b.hidden ? null : b.innerText; });
  check('a missing file is named under the toolbar, with a way to attach it', /needs a file to calculate: data\.csv/.test((await bar()) ?? '') && /Attach files/.test((await bar()) ?? ''), await bar());
  check('and the answer waiting for it keeps its = and says so', (await shown(page))[1]?.replace(/[\s\u200b]/g, '').endsWith('=needsafile') === true, await shown(page));
  await page.evaluate(() => (window as any).mathmath.doc.attach([{ name: 'data.csv', mime: 'text/csv', data: btoa('1,2\n3,4\n') }]));
  await idle(page);
  check('attaching it clears the notice and the answer appears', (await bar()) === null && (await shown(page))[1]?.replace(/[\s\u200b]/g, '').endsWith('=4') === true, { bar: await bar(), shown: await shown(page) });
  await page.close();
}

// Page orientation: Page → Landscape swaps the page's width and height, for the screen and for print.
{
  const page = await fresh();
  await type(page, 72, 72, 'x:1');
  await idle(page);
  const pick = (label: string) => page.evaluate((l) => {
    const menu = [...document.querySelectorAll<HTMLDetailsElement>('#toolbar details.menu')].find((d) => d.querySelector('summary')!.textContent === 'Page')!;
    menu.open = true;
    menu.dispatchEvent(new Event('toggle'));
    [...menu.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent!.includes(l))!.click();
  }, label);
  const state = () => page.evaluate(() => {
    const ws = (window as any).mathmath.doc.ws;
    const line = document.querySelector<HTMLElement>('.pagebreak');
    return { landscape: ws.page.landscape, width: ws.page.width, height: ws.page.height, firstBreak: line?.style.top, print: document.getElementById('page-style')?.textContent ?? '' };
  });
  await pick('Landscape');
  await sleep(80);
  let st = await state();
  check('Page → Landscape turns the page sideways', st.landscape && st.width === 792 && st.height === 612 && st.firstBreak === '612pt', st);
  check('and printing uses the landscape size', st.print.includes('size: 792pt 612pt'), st.print);
  check('changing the page calculates nothing', JSON.stringify(await page.evaluate(() => (window as any).mathmath.doc.lastRan)) === '[]');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(80);
  st = await state();
  check('one undo puts it back to portrait', !st.landscape && st.width === 612 && st.height === 792, st);
  // Paper sizes: A4 keeps the orientation, prints at its size, and new worksheets in this browser start on it.
  await pick('A4');
  await sleep(80);
  st = await state();
  check('Page → A4 sizes the page, for the screen and for print', !st.landscape && st.width === 595.28 && st.height === 841.89 && st.firstBreak === '841.89pt' && st.print.includes('size: 595.28pt 841.89pt'), st);
  await pick('Landscape');
  await sleep(80);
  st = await state();
  check('and A4 turns sideways', st.landscape && st.width === 841.89 && st.height === 595.28, st);
  await pick('Legal');
  await sleep(80);
  st = await state();
  check('a new paper keeps the orientation', st.landscape && st.width === 1008 && st.height === 612, st);
  const ticked = await page.evaluate(() => {
    const menu = [...document.querySelectorAll<HTMLDetailsElement>('#toolbar details.menu')].find((d) => d.querySelector('summary')!.textContent === 'Page')!;
    menu.dispatchEvent(new Event('toggle'));
    return [...menu.querySelectorAll('button')].filter((b) => b.textContent!.startsWith('✓')).map((b) => b.textContent);
  });
  check('the menu ticks the paper, the orientation and the margins', JSON.stringify(ticked) === JSON.stringify(['✓ Legal, 8.5 × 14 in', '✓ Landscape', '✓ Narrow margins, ½ in']), ticked);
  await pick('A4');
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((x) => x.textContent === 'New')!.click());
  await sleep(80);
  st = await state();
  check('New starts on the paper last chosen, upright', !st.landscape && st.width === 595.28 && st.height === 841.89, st);
  // And so does the sheet a reload opens with, as its starting point: undoing the first edit keeps the paper.
  await page.reload();
  await page.waitForFunction('!!window.mathmath');
  await type(page, 72, 72, 'q:1');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(80);
  st = await state();
  check('a reload opens on that paper, and undo keeps it', st.width === 595.28 && st.height === 841.89, st);
  await page.evaluate(() => localStorage.removeItem('mathmath.paper'));
  await page.close();
}

// One edit is one undo, even when it pushes regions down.
{
  const page = await fresh();
  await type(page, 72, 72, 'a:1');
  await type(page, 72, 96, 'b:2');
  await clickAt(page, 74, 70);
  await keys(page, ']2');
  await page.keyboard.press('ArrowDown');
  await keys(page, '3');
  await page.keyboard.press('Escape');
  await sleep(60);
  const pushed = (await model(page)).regions[1].top;
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(60);
  const ws = await model(page);
  check('one undo reverses the edit and the push together', ws.regions[1].top < pushed && ws.regions[0].content.k === 'define' && !JSON.stringify(ws.regions[0].content).includes('program'), ws.regions[1].top);
  await page.close();
}

// The real Save and Open buttons, with the file picker and with plain downloads.
{
  const folder = mkdtempSync(join(tmpdir(), 'mathmath-e2e-'));
  const press = (page: Page, label: string) => page.evaluate((l) => {
    [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === l)!.click();
  }, label);

  // No file picker in the browser: Save downloads a file.
  const page = await fresh();
  await page.evaluate(() => {
    delete (window as any).showSaveFilePicker;
    delete (Object.getPrototypeOf(window) as any).showSaveFilePicker;
  });
  const client = await page.createCDPSession();
  await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder });
  await type(page, 72, 72, 'x:2');
  await type(page, 72, 108, 'x*5=');
  await press(page, 'Save');
  await sleep(500);
  const files = readdirSync(folder).filter((f) => f.endsWith('.mathmath'));
  check('Save downloads a .mathmath file', files.length === 1, readdirSync(folder));
  check('and clears the unsaved mark', !(await page.evaluate(() => (window as any).mathmath.doc.dirty)));

  // Open reads it back through the real file chooser.
  const next = await fresh();
  const [chooser] = await Promise.all([next.waitForFileChooser(), press(next, 'Open')]);
  await chooser.accept([join(folder, files[0]!)]);
  await sleep(300);
  check('Open reads a saved file', (await shown(next)).join('').replace(/\s/g, '').includes('=10'), await shown(next));

  // An imported worksheet opens too, and its answer is recomputed.
  const xml = '<worksheet xmlns="w" xmlns:ml="m"><settings><calculation><builtInVariables array-origin="0" convergence-tolerance="0.001"/></calculation>'
    + '<pageModel page-width="792" page-height="612" orientation="landscape"><margins left="36" right="36" top="36" bottom="36"/></pageModel></settings><regions>'
    + '<region region-id="1" left="50" top="50" align-x="50" align-y="60"><math><ml:define><ml:id>k</ml:id><ml:real>4</ml:real></ml:define></math></region>'
    + '<region region-id="2" left="50" top="90" align-x="50" align-y="100"><math><ml:eval><ml:id>k</ml:id><result><ml:real>4</ml:real></result></ml:eval></math></region>'
    + '</regions></worksheet>';
  writeFileSync(join(folder, 'old.xmcd'), xml);
  const third = await fresh();
  const [picker] = await Promise.all([third.waitForFileChooser(), press(third, 'Open')]);
  await picker.accept([join(folder, 'old.xmcd')]);
  await sleep(300);
  const imported = await model(third);
  check('Open imports a worksheet', imported.regions.length === 2 && imported.page.width === 792, imported.page);
  check('and takes its landscape page', (await third.evaluate(() => document.getElementById('sheet')!.getBoundingClientRect().width)) === 1056);

  // With a file picker, Save writes through the handle, and again without asking.
  const fourth = await fresh();
  await fourth.evaluate(() => {
    const w = window as any;
    w.__written = [];
    w.__asked = 0;
    w.showSaveFilePicker = async () => {
      w.__asked++;
      return { name: 'notes.mathmath', createWritable: async () => ({ write: async (t: string) => w.__written.push(t), close: async () => {} }) };
    };
  });
  await type(fourth, 72, 72, 'x:2');
  await press(fourth, 'Save');
  await sleep(120);
  await type(fourth, 72, 108, 'x=');
  await press(fourth, 'Save');
  await sleep(120);
  const saved = await fourth.evaluate(() => ({ asked: (window as any).__asked, written: (window as any).__written.length, last: (window as any).__written.at(-1), name: document.title }));
  check('Save asks once, then writes to the same file', saved.asked === 1 && saved.written === 2, saved);
  check('the saved file is a real worksheet', JSON.parse(saved.last).format === 'mathmath' && saved.name.startsWith('notes'), saved.name);
  await page.close();
  await next.close();
  await third.close();
  await fourth.close();
}

// Save and load through the app.
{
  const page = await fresh();
  await type(page, 72, 72, 'x:2');
  await type(page, 72, 108, 'x*3=');
  const saved = await page.evaluate(() => (window as any).mathmath.save());
  const next = await fresh();
  await next.evaluate((t) => (window as any).mathmath.load('sheet.mathmath', t), saved);
  await sleep(100);
  const text = (await shown(next)).join('|').replace(/\s/g, '');
  check('a saved sheet opens and recomputes', text.includes('=6'), text);
  check('it stores trees, not LaTeX', !saved.includes('\\\\coloneq') && saved.includes('"k":"define"'));
  // Loaded regions stay editable.
  await clickAt(next, 74, 70);
  await page.close();
  await next.bringToFront();
  await next.keyboard.press('Escape');
  await sleep(40);
  check('an untouched region stays unchanged', JSON.stringify(await model(next)).length > 0 && !(await next.evaluate(() => (window as any).mathmath.doc.dirty)));
  await next.close();
}

// A calculation can be stopped, and it doesn't freeze the page.
{
  const page = await fresh();
  await type(page, 72, 72, 'n:1');
  await clickAt(page, 72, 120);
  await keys(page, 'f(x');
  await page.keyboard.press('ArrowRight');
  await keys(page, ':]s{0');
  await page.keyboard.press('Escape');
  await sleep(40);
  const hung = await page.evaluate(() => {
    const m = (window as any).mathmath;
    const text = JSON.stringify({
      format: 'mathmath', version: 1,
      worksheet: {
        ...m.doc.ws,
        regions: [{
          id: '1', left: 72, top: 64, alignX: 72, alignY: 72, disabled: false,
          content: {
            k: 'eval', stored: null, unit: null,
            expr: { k: 'program', body: [{ k: 'while', cond: { k: 'real', v: 1 }, body: { k: 'expr', e: { k: 'real', v: 1 } } }, { k: 'expr', e: { k: 'real', v: 2 } }] },
          },
        }],
      },
    });
    m.load('loop.mathmath', text);
    return m.doc.computing;
  });
  check('an endless loop is running', hung === true);
  const t = Date.now();
  const alive = await page.evaluate(() => 1 + 1);
  check('and the page still responds', alive === 2 && Date.now() - t < 1000, Date.now() - t);
  await page.keyboard.press('Escape');
  await sleep(60);
  check('Esc stops it', !(await page.evaluate(() => (window as any).mathmath.doc.computing)));
  await page.close();
}

// The mode button: LIVE calculates as you edit, EDIT doesn't until switched back.
{
  const page = await fresh();
  const mode = () => page.evaluate(() => {
    const b = document.querySelector<HTMLButtonElement>('#toolbar button.mode')!;
    return { text: b.textContent, pressed: b.getAttribute('aria-pressed'), live: (window as any).mathmath.doc.live };
  });
  const click = () => page.evaluate(() => document.querySelector<HTMLButtonElement>('#toolbar button.mode')!.click());
  check('the sheet starts LIVE', JSON.stringify(await mode()) === '{"text":"LIVE","pressed":"true","live":true}', await mode());
  await type(page, 72, 72, 'a:2');
  await type(page, 72, 120, 'a+1=');
  await idle(page);
  const answer = () => page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    const el = document.querySelector<HTMLElement>(`[data-id="${d.ws.regions[1].id}"]`);
    return { value: d.outcomes.get(d.ws.regions[1].id)?.value, stale: el?.classList.contains('stale'), note: el?.title };
  });
  check('LIVE calculates', /3/.test((await answer()).value ?? ''), await answer());
  await click();
  check('one click switches to EDIT', JSON.stringify(await mode()) === '{"text":"EDIT","pressed":"false","live":false}', await mode());
  await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    d.update(d.ws.regions[0], (c: any) => ({ ...c, value: { k: 'real', v: 5 } }));
  });
  const edited = { computing: await page.evaluate(() => (window as any).mathmath.doc.computing), ...(await answer()) };
  check('EDIT calculates nothing, and the old answer grays', !edited.computing && /3/.test(edited.value ?? '') && edited.stale === true
    && /EDIT/.test(edited.note ?? ''), edited);
  await click();
  // The worker remembers the sheet, so this one-region change can finish before anything looks: check what ran.
  await idle(page);
  check('switching back to LIVE calculates', (await mode()).live && JSON.stringify(await page.evaluate(() => (window as any).mathmath.doc.lastRan)) === JSON.stringify(await page.evaluate(() => (window as any).mathmath.doc.ws.regions.map((r: any) => r.id))),
    await page.evaluate(() => (window as any).mathmath.doc.lastRan));
  await idle(page);
  const after = await answer();
  check('and the answer is current again', /6/.test(after.value ?? '') && !after.stale, after);
  await page.close();
}

// Regions past the page edge are reachable.
{
  const page = await fresh();
  const wide = await page.evaluate(() => {
    const m = (window as any).mathmath;
    const text = JSON.stringify({
      format: 'mathmath', version: 1,
      worksheet: { ...m.doc.ws, texts: [{ id: '1', left: 900, top: 72, width: 100, height: 14, text: 'off to the side' }] },
    });
    m.load('wide.mathmath', text);
    const r = document.getElementById('sheet')!.getBoundingClientRect();
    const t = document.querySelector('.region.text')!.getBoundingClientRect();
    return { sheetRight: r.right, textRight: t.right };
  });
  check('the paper extends to regions past the page edge', wide.textRight <= wide.sheetRight, wide);
  await page.close();
}

// Regions past the page edge must not shrink the rest of the print, when it's of the first page width only.
{
  const page = await fresh();
  await page.evaluate(() => {
    const m = (window as any).mathmath;
    const text = JSON.stringify({
      format: 'mathmath', version: 1,
      worksheet: {
        ...m.doc.ws,
        page: { ...m.doc.ws.page, singleWidth: true },
        texts: [
          { id: '1', left: 100, top: 100, width: 80, height: 14, text: 'marker' },
          { id: '2', left: 900, top: 72, width: 100, height: 14, text: 'off to the side' },
          { id: '3', left: 560, top: 72, width: 200, height: 14, text: 'across the page edge of the sheet' },
        ],
      },
    });
    m.load('wide.mathmath', text);
  });
  await idle(page);
  if (shots) {
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    const file = `${shots}/wide.pdf`;
    writeFileSync(file, pdf);
    const bbox = execSync(`pdftotext -bbox ${file} -`).toString();
    const at = /xMin="([\d.]+)" yMin="[\d.]+" xMax="[\d.]+" yMax="[\d.]+">marker</.exec(bbox);
    check('printing keeps true scale when regions run past the edge', Math.abs(Number(at?.[1]) - 100) < 0.5, at?.[1]);
    check('regions past the edge do not print', !bbox.includes('>side<'));
    // Cut at the edge, not narrowed: its words don't wrap onto more lines.
    check('a text across the edge is cut there, not wrapped narrower', bbox.includes('>across<') && !bbox.includes('>sheet<'), bbox.match(/>[^<]+</g));
  }
  await page.close();
}

// A sheet wider than a page prints the pages to its right too: down the first column of pages, then down the next,
// only the pages with something on them; what runs across a page's edge prints its rest on the page to the right.
// Page → Print single page width prints the first page width only, as before. Reading the PDFs takes pdftotext.
const pdftotext = (() => {
  try {
    execSync('pdftotext -v', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!pdftotext) console.log('  skipped: printing wide sheets, which needs pdftotext (poppler-utils)');
if (pdftotext) {
  const page = await fresh();
  const folder = mkdtempSync(join(tmpdir(), 'mathmath-wide-'));
  const ws = emptyWorksheet();
  ws.texts = [
    { id: 'w1', left: 100, top: 100, width: 80, height: 14, text: 'marker' },
    { id: 'w2', left: 900, top: 72, width: 100, height: 14, text: 'sideways' },
    { id: 'w3', left: 560, top: 300, width: 400, height: 14, text: 'begins here and continues rightwards' },
    { id: 'w4', left: 100, top: 900, width: 100, height: 14, text: 'downwards' },
  ];
  // A plot across the edge too: the labels around it mustn't make the browser shrink the print.
  ws.regions = [{ id: 'wp', left: 420, top: 420, alignX: 420, alignY: 420, disabled: false, content: { k: 'plot', x: null, ys: [readTex('1')], xAxis: autoAxis(), yAxis: autoAxis(), markers: false, width: 300, height: 120 } }];
  await page.evaluate((f) => (window as any).mathmath.load('wide.mathmath', f), saveWorksheet(ws));
  await idle(page);
  await sleep(150);
  const printed = async (name: string) => {
    await page.evaluate(() => (window as any).mathmath.paper.preparePrint());
    const laid = await page.evaluate(() => ({ laid: document.getElementById('sheet')!.classList.contains('laid'), copies: document.querySelectorAll('.print-copy').length }));
    const file = join(folder, `${name}.pdf`);
    writeFileSync(file, await page.pdf({ preferCSSPageSize: true, printBackground: true }));
    await page.evaluate(() => (window as any).mathmath.paper.finishPrint());
    const bbox = execSync(`pdftotext -bbox ${file} -`).toString();
    // Each page's words, with where each starts and ends across it.
    const pages = bbox.split('<page ').slice(1).map((pg) => [...pg.matchAll(/xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="[\d.]+">([^<]+)</g)].map((m) => ({ w: m[4]!, x: Number(m[1]), y: Number(m[2]), right: Number(m[3]) })));
    return { ...laid, pages };
  };
  const where = (pages: { w: string; x: number }[][], w: string) => pages.findIndex((pg) => pg.some((t) => t.w === w));
  const wide = await printed('wide');
  const side = wide.pages[2]?.find((t) => t.w === 'sideways');
  check('a sheet wider than a page prints its first column of pages, then the page to the right', wide.laid && wide.pages.length === 3 && where(wide.pages, 'marker') === 0 && where(wide.pages, 'downwards') === 1 && where(wide.pages, 'sideways') === 2, wide.pages.map((p) => p.map((t) => t.w)));
  check('the page to the right is at true scale, from its own left edge', Math.abs((side?.x ?? 0) - (900 - 612)) < 1 && Math.abs((wide.pages[0]!.find((t) => t.w === 'marker')?.x ?? 0) - 100) < 0.5, { side });
  check('what runs across the edge prints its start on its own page and its rest on the page to the right', where(wide.pages, 'begins') === 0 && where(wide.pages, 'rightwards') === 2 && wide.copies === 2, wide.pages.map((p) => p.map((t) => t.w)));
  // A word cut at the edge is reported whole; none may start past it.
  check('nothing prints past a page\'s right edge', wide.pages.every((pg) => pg.every((t) => t.x < 612)) && where(wide.pages.slice(0, 2), 'rightwards') === -1, wide.pages.map((p) => p.filter((t) => t.x >= 612)));
  check('printing done, the sheet shows as before', await page.evaluate(() => !document.getElementById('sheet')!.classList.contains('laid') && document.querySelectorAll('.print-copy').length === 0 && (document.querySelector('[data-id="w2"]') as HTMLElement).style.left === '900pt'));
  // Zoomed in, the same layout: it's measured on screen, and worked out in points.
  const layout = () => page.evaluate(() => {
    const m = (window as any).mathmath;
    m.paper.preparePrint();
    const out = JSON.stringify({
      at: [...document.querySelectorAll<HTMLElement>('#sheet > .region')].map((e) => [e.dataset.id, e.style.getPropertyValue('--print-left'), e.style.getPropertyValue('--print-top')]),
      copies: [...document.querySelectorAll<HTMLElement>('.print-copy')].map((e) => [e.style.top, Math.round(parseFloat(e.style.width)), Math.round(parseFloat(e.style.height))]),
      pages: document.getElementById('sheet')!.style.getPropertyValue('--print-pages'),
    });
    m.paper.finishPrint();
    return out;
  });
  const at100 = await layout();
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === '+')!.click());
  await sleep(200);
  const zoomed = await layout();
  check('zoomed in, a wide sheet prints the same', zoomed === at100, { at100, zoomed });
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === '−')!.click());
  await sleep(200);
  // Print single page width, from the Page menu, as one step to undo.
  await page.click('details.menu > summary ::-p-text(Page)');
  await sleep(100);
  await page.click('::-p-text(Print single page width)');
  await sleep(150);
  const single = await printed('single');
  check('Page → Print single page width prints the first page width only', !single.laid && single.pages.length === 2 && where(single.pages, 'sideways') === -1 && where(single.pages, 'marker') === 0, single.pages.map((p) => p.map((t) => t.w)));
  const saved = await page.evaluate(() => JSON.parse((window as any).mathmath.save()).worksheet.page.singleWidth);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(150);
  check('the sheet keeps it, and undo takes it back', saved === true && await page.evaluate(() => (window as any).mathmath.doc.ws.page.singleWidth === undefined));
  // A sheet no wider than a page prints as it always has.
  const narrow = emptyWorksheet();
  narrow.texts = [ws.texts[0]!, ws.texts[3]!];
  await page.evaluate((f) => (window as any).mathmath.load('narrow.mathmath', f), saveWorksheet(narrow));
  await idle(page);
  await sleep(150);
  const plain = await printed('narrow');
  check('a sheet within the page width prints as before', !plain.laid && plain.pages.length === 2 && where(plain.pages, 'downwards') === 1, plain.pages.map((p) => p.map((t) => t.w)));
  await page.close();
}

// Signal processing: a WAV file attached after the sheet asks for it, its spectrum, and a filter.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const lines = [
    's\\coloneq \\mathrm{readWav}\\left(\\text{"beep.wav"}\\right)', 'r\\coloneq \\mathrm{wavRate}\\left(\\text{"beep.wav"}\\right)', 'r=',
    'S\\coloneq \\mathrm{cfft}\\left(s\\right)', 'm\\coloneq 0..399', 'h\\coloneq \\mathrm{firLowpass}\\left(31,\\frac{300\\cdot \\mathrm{Hz}}{r}\\right)',
    'y\\coloneq \\mathrm{zeroPhaseFilter}\\left(h,s\\right)', '\\mathrm{rows}\\left(y\\right)=',
  ];
  ws.regions = lines.map((l, i) => ({ id: `w${i}`, left: 60, top: 40 + i * 30 - 8, alignX: 60, alignY: 40 + i * 30, disabled: false, content: readRegion(l) }));
  ws.regions.push({ id: 'wp', left: 60, top: 300, alignX: 60, alignY: 300, disabled: false,
    content: { k: 'plot', x: readTex('m'), ys: [readTex('\\left|S_{m}\\right|')], xAxis: autoAxis(), yAxis: autoAxis(), markers: false, width: 300, height: 150 } });
  // 0.1 s of a 1 kHz tone at 8 kHz, 16-bit mono.
  const n = 800;
  const wav = Buffer.alloc(44 + n * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVE', 8); wav.write('fmt ', 12); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(16000 * Math.sin((2 * Math.PI * 1000 * i) / 8000)), 44 + i * 2);
  await page.evaluate((t) => (window as any).mathmath.load('wav.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await sleep(100);
  const needs = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region')].filter((e) => e.classList.contains('needs-file') || e.classList.contains('stale')).length);
  check('a sheet reading a WAV file that is not attached grays what needs it', needs >= 3, needs);
  await page.evaluate((data) => (window as any).mathmath.doc.attach([{ name: 'beep.wav', mime: 'audio/wav', data }]), wav.toString('base64'));
  await idle(page);
  await sleep(150);
  const got = await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    const o = (id: string) => d.outcomes.get(id);
    const el = document.querySelector<HTMLElement>('.region.plot')!;
    return {
      errors: [...document.querySelectorAll<HTMLElement>('.region.error')].map((e) => e.title),
      rate: document.querySelector<HTMLElement>('[data-id="w2"]')?.innerText.replace(/\s+/g, ' ') ?? '',
      rows: document.querySelector<HTMLElement>('[data-id="w7"]')?.innerText.replace(/\s+/g, ' ') ?? '',
      paths: el.querySelectorAll('.plot-svg path').length,
      peak: (() => {
        const t = o('wp')?.plot?.traces?.[0];
        if (!t) return -1;
        let best = 0;
        for (let k = 1; k < t.y.length; k++) if (t.y[k] > t.y[best]) best = k;
        return t.x[best];
      })(),
    };
  });
  check('attaching it calculates: readWav gives the samples, wavRate the rate in hertz', got.errors.length === 0 && /8000|8\s*×\s*10/.test(got.rate), got);
  check('cfft of 800 samples puts a 1 kHz tone at bin 100', got.peak === 100, got.peak);
  check('the spectrum plots, and a zero-phase filter keeps the length', got.paths >= 1 && got.rows.includes('800'), got);
  await page.close();

  // The names can be typed.
  const typed = await fresh();
  await type(typed, 72, 72, 'h:firLowpass(5,0.1');
  await type(typed, 72, 108, 'h=');
  await type(typed, 72, 300, 'b:butterLowpass(2,0.25');
  await type(typed, 72, 360, 'rows(fft(hannWindow(8', R, R, R, '=');
  const t = await shown(typed);
  check('typed signal functions calculate', t[1]?.startsWith('h=') === true && !(await typed.evaluate(() => document.querySelector('.region.error'))) && t[3]?.replace(/\s/g, '').endsWith('=5') === true, t);
  await typed.close();
}

// Image processing: display options from Format, and writeImage's Save button.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const lines = ['i\\coloneq 0..15', 'j\\coloneq 0..15', 'M_{i,j}\\coloneq i\\cdot j', 'w\\coloneq \\mathrm{writeImage}\\left(\\text{"out.png"},\\mathrm{gaussianBlur}\\left(M,1\\right)\\right)'];
  ws.regions = lines.map((l, k) => ({ id: `m${k}`, left: 60, top: 40 + k * 30 - 8, alignX: 60, alignY: 40 + k * 30, disabled: false, content: readRegion(l) }));
  ws.regions.push({ id: 'im', left: 60, top: 200, alignX: 60, alignY: 200, disabled: false, content: { k: 'image', expr: readTex('M'), mode: 'gray', width: 64, height: 64, png: null } });
  await page.evaluate((t) => (window as any).mathmath.load('img.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await sleep(100);
  const firstPixel = () => page.evaluate(() => (window as any).mathmath.doc.outcomes.get('im')?.image?.rgba.slice(0, 3).join(',') ?? '');
  const lastPixel = () => page.evaluate(() => {
    const px = (window as any).mathmath.doc.outcomes.get('im')?.image?.rgba;
    return px ? [...px.slice(px.length - 4, px.length - 1)].join(',') : '';
  });
  check('a matrix of 0 to 225 shows as gray, unscaled', (await lastPixel()) === '225,225,225', await lastPixel());
  const imgBox = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('[data-id="im"]')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(imgBox.x, imgBox.y);
  await sleep(80);
  const pick = (label: string) => page.evaluate((l) => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === l)!.click(), label);
  await pick('Fit image to its range');
  await idle(page);
  await sleep(80);
  check('Format → Fit image to its range stretches it to white', (await lastPixel()) === '255,255,255' && (await model(page)).regions.find((r: any) => r.id === 'im').content.fit === true, await lastPixel());
  await pick('False color (blue ramp)');
  await idle(page);
  await sleep(80);
  check('Format → False color uses the blue ramp', (await firstPixel()) === '205,226,251' && (await lastPixel()) === '13,54,107', [await firstPixel(), await lastPixel()]);
  const savedImg = await page.evaluate(() => (window as any).mathmath.save());
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await idle(page);
  await sleep(80);
  check('one undo takes false color off', (await model(page)).regions.find((r: any) => r.id === 'im').content.falseColor === undefined);
  check('a saved sheet keeps both options', /"fit":true/.test(savedImg) && /"falseColor":true/.test(savedImg));
  // The Save button: its download is a PNG of the blurred matrix.
  const button = await page.evaluate(() => document.querySelector('[data-id="m3"] .saves button')?.textContent ?? '');
  check('writeImage puts a Save button under its region', button === 'Save out.png', button);
  const file = await page.evaluate(async () => {
    const made: Blob[] = [];
    const original = URL.createObjectURL;
    URL.createObjectURL = (b: Blob | MediaSource) => {
      made.push(b as Blob);
      return original(b);
    };
    const clicked: string[] = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { clicked.push(this.download); };
    document.querySelector<HTMLButtonElement>('[data-id="m3"] .saves button')!.click();
    for (let n = 0; n < 50 && made.length === 0; n++) await new Promise((r) => setTimeout(r, 20));
    URL.createObjectURL = original;
    HTMLAnchorElement.prototype.click = click;
    const bytes = made[0] ? [...new Uint8Array(await made[0].arrayBuffer()).slice(0, 8)] : [];
    return { type: made[0]?.type, bytes, clicked };
  });
  check('clicking it downloads a PNG named as written', file.type === 'image/png' && file.bytes.join(',') === '137,80,78,71,13,10,26,10' && file.clicked[0] === 'out.png', file);
  await page.close();

  // Mathcad's file writes, WRITEBMP("name") := M and the like, get Save buttons too.
  const writes = await fresh();
  await writes.evaluate((lines) => (window as any).mathmath.paper.insertExample(lines), [
    'M\\coloneq \\begin{pmatrix}0&255\\\\128&64\\end{pmatrix}',
    '\\mathrm{WRITEBMP}\\left(\\text{"C:\\textbackslash pictures\\textbackslash two by two.bmp"}\\right)\\coloneq M',
    '\\mathrm{WRITERGB}\\left(\\text{"stars.gif"}\\right)\\coloneq \\begin{pmatrix}255&0&9\\end{pmatrix}',
    '\\mathrm{WRITEPRN}\\left(\\text{"d.prn"}\\right)\\coloneq M',
  ]);
  await idle(writes);
  await sleep(150);
  const saves = await writes.evaluate(() => [...document.querySelectorAll('.saves button')].map((b) => b.textContent));
  check("Mathcad's WRITEBMP, WRITERGB and WRITEPRN offer their files, named without folders; a .gif as PNG", JSON.stringify(saves) === JSON.stringify(['Save two by two.bmp', 'Save stars.png', 'Save d.prn']), saves);
  const got = await writes.evaluate(async () => {
    const made: Blob[] = [];
    const original = URL.createObjectURL;
    URL.createObjectURL = (b: Blob | MediaSource) => {
      made.push(b as Blob);
      return original(b);
    };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {};
    const out: { type: string; head: string }[] = [];
    for (const b of document.querySelectorAll<HTMLButtonElement>('.saves button')) {
      const n = made.length;
      b.click();
      for (let k = 0; k < 50 && made.length === n; k++) await new Promise((r) => setTimeout(r, 20));
      const blob = made.at(-1)!;
      out.push({ type: blob.type, head: new TextDecoder('latin1').decode(new Uint8Array(await blob.arrayBuffer()).slice(0, 16)) });
    }
    URL.createObjectURL = original;
    HTMLAnchorElement.prototype.click = click;
    return out;
  });
  check('they download a bitmap, a PNG and the numbers as text', got[0]?.type === 'image/bmp' && got[0].head.startsWith('BM') && got[1]?.type === 'image/png' && got[2]?.type === 'text/plain' && got[2].head.startsWith('       0     255'), got);
  await writes.close();

  const typed = await fresh();
  await type(typed, 72, 72, 'A:identity(5', R, '*200');
  await type(typed, 72, 160, 'rows(gaussianBlur(A,1', R, R, '=');
  const shownTyped = await shown(typed);
  check('a typed image function calculates', !(await typed.evaluate(() => document.querySelector('.region.error'))) && shownTyped[1]?.replace(/\s/g, '').endsWith('=5') === true, shownTyped);
  await typed.close();
}

// Electrical: typed units, and complex results switched to magnitude∠angle from Format.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const lines = ['Z\\coloneq 3\\cdot \\Omega+4\\mathrm{i}\\cdot \\Omega', 'Z=', '\\mathrm{phasor}\\left(2,90\\cdot \\mathrm{deg}\\right)=', '\\mathrm{parallel}\\left(Z,Z\\right)='];
  ws.regions = lines.map((l, k) => ({ id: `e${k}`, left: 60, top: 40 + k * 40 - 8, alignX: 60, alignY: 40 + k * 40, disabled: false, content: readRegion(l) }));
  await page.evaluate((t) => (window as any).mathmath.load('ac.mathmath', t), saveWorksheet(ws));
  await idle(page);
  const value = (id: string) => page.evaluate((i) => (window as any).mathmath.doc.outcomes.get(i)?.value ?? '', id);
  check('complex results show as re + im·i at first', (await value('e1')) === '3+4\\mathrm{i}\\ \\Omega' && (await value('e3')).startsWith('1.5+2'), [await value('e1'), await value('e3')]);
  const center = (id: string) => page.evaluate((i) => {
    const r = document.querySelector<HTMLElement>(`[data-id="${i}"]`)!.getBoundingClientRect();
    return { x: r.left + 8, y: r.top + r.height / 2 };
  }, id);
  const a = await center('e1');
  const b = await center('e2');
  await page.keyboard.down('Shift');
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  await page.keyboard.up('Shift');
  await sleep(80);
  const pick = (label: string) => page.evaluate((l) => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === l)!.click(), label);
  await pick('Complex results as magnitude∠angle');
  await idle(page);
  await sleep(80);
  check('Format → magnitude∠angle switches every selected result', (await value('e1')) === '5\\angle {53.13}^{\\circ}\\ \\Omega' && (await value('e2')) === '2\\angle {90}^{\\circ}', [await value('e1'), await value('e2')]);
  check('results not selected stay as they were', (await value('e3')).startsWith('1.5+2'), await value('e3'));
  await pick('Complex results as magnitude∠angle');
  await idle(page);
  await sleep(80);
  check('picking it again switches them back', (await value('e1')) === '3+4\\mathrm{i}\\ \\Omega', await value('e1'));
  await page.close();

  const typed = await fresh();
  await type(typed, 72, 72, 'R:4.7*kohm');
  await type(typed, 72, 120, 'C:100*nF');
  await type(typed, 72, 168, '1/(2*pi', R, '*R*C', R, '=');
  await type(typed, 72, 260, 'G:2*Omega');
  const shownTyped = await shown(typed);
  const typedModel = await model(typed);
  check('kohm and nF typed in the editor are units', typedModel.regions[0]?.content.value?.args?.[1]?.name === 'kohm' && !(await typed.evaluate(() => document.querySelector('.region.error'))), [typedModel.regions[0]?.content, shownTyped]);
  check('an RC corner frequency comes out in 1/s', /338\.6/.test(shownTyped[2] ?? ''), shownTyped);
  check('Omega typed alone is the ohm', typedModel.regions[3]?.content.value?.args?.[1]?.name === 'Ω', typedModel.regions[3]?.content);
  await typed.close();
}

// Solve blocks, typed: Given, an equation, Find; and an equation in primes.
{
  const page = await fresh();
  await type(page, 72, 60, 'x:3');
  await type(page, 72, 100, 'Given');
  await type(page, 72, 140, 'x^2', R, '=16');
  await type(page, 72, 180, 'Find(x', R, '=');
  await type(page, 72, 240, "y''(t", R, '+y(t', R, '=0');
  const shownSolve = await shown(page);
  const solveModel = await model(page);
  check('Given typed is the solve block keyword', solveModel.regions[1]?.content.k === 'show' && solveModel.regions[1]?.content.expr?.name === 'Given', solveModel.regions[1]?.content);
  check('an equation typed between is a constraint', solveModel.regions[2]?.content.expr?.op === 'equal', solveModel.regions[2]?.content);
  check('Find solves the block', /=4$/.test((shownSolve[3] ?? '').replace(/\s/g, '')), shownSolve);
  check("primes typed after a name are part of it, y''", JSON.stringify(solveModel.regions[4]?.content ?? {}).includes(`"name":"y''"`), solveModel.regions[4]?.content);
  await page.close();
}

// The splash: what MathMath is, and the copyright, when it opens.
{
  const page = await fresh(true);
  // Other pages in this browser turned it off; start as a first visit does.
  await page.evaluate(() => localStorage.removeItem('mathmath.splash'));
  await page.reload();
  await page.waitForFunction('!!window.mathmath');
  await sleep(100);
  const splash = () => page.evaluate(() => {
    const s = document.getElementById('splash')!;
    return { open: !s.hidden, text: s.innerText, focus: document.activeElement?.textContent ?? '' };
  });
  let s = await splash();
  check('the splash shows when the app opens, with the copyright, the license and no warranty in view, and the third-party notices folded', s.open && s.text.includes('© 2026 Pelican Labs, LLC') && s.text.includes('GNU Affero') && s.text.includes('with no warranty')
    && s.text.includes('Third-party notices') && !s.text.includes('Giac, by Bernard Parisse'), s.text.slice(0, 120));
  const atOpen = s;
  await page.click('#splash .notices summary');
  s = await splash();
  check('Third-party notices opens them, in the splash', s.open && s.text.includes('Giac, by Bernard Parisse') && s.text.includes('not affiliated with or endorsed by PTC'), s.text.slice(-200));
  const giac = await page.evaluate(() => [...document.querySelectorAll<HTMLAnchorElement>('#splash .legal a.giac, #splash .legal a.giac-source')].map((a) => a.href));
  check('it names Giac, its license and its source, in every build', s.text.includes('Giac, by Bernard Parisse') && s.text.includes('GNU General Public License')
    && giac[0] === 'https://www-fourier.univ-grenoble-alpes.fr/~parisse/giac.html' && /\/giac_2\.0\.0-14\.tar\.gz$/.test(giac[1] ?? ''), giac);
  const amos = await page.evaluate(async () => {
    const a = document.querySelector<HTMLAnchorElement>('#splash .legal a.amos-license');
    const text = a ? await (await fetch(a.href)).text() : '';
    return { href: a?.href ?? '', scipy: text.includes('Copyright (C) 2024 SciPy developers'), sandia: text.includes('APPROVED FOR UNLIMITED RELEASE') };
  });
  check('About links the notices of the Amos port, and they are served', amos.scipy && amos.sandia, amos);
  const lapack = await page.evaluate(async () => {
    const a = document.querySelector<HTMLAnchorElement>('#splash .legal a.lapack-license');
    const text = a ? await (await fetch(a.href)).text() : '';
    return { href: a?.href ?? '', license: text.includes('The University of Tennessee') && text.includes('LAPACK 3.0') };
  });
  check('About links LAPACK\'s license, and it is served', lapack.license, lapack);
  const loessNotice = await page.evaluate(async () => {
    const a = document.querySelector<HTMLAnchorElement>('#splash .legal a.loess-license');
    const text = a ? await (await fetch(a.href)).text() : '';
    return { href: a?.href ?? '', notice: text.includes('Copyright (c) 1989, 1992 by AT&T') && text.includes('this entire notice') };
  });
  check('About links the notice of the loess port, and it is served', loessNotice.notice, loessNotice);
  const bundled = await page.evaluate(async () => {
    const read = async (cls: string) => {
      const a = document.querySelector<HTMLAnchorElement>(`#splash .legal a.${cls}`);
      return a ? (await fetch(a.href)).text() : '';
    };
    const [pm, ml, cmu] = [await read('prosemirror-license'), await read('mathlive-license'), await read('cmu-license')];
    return {
      prosemirror: pm.includes('Marijn Haverbeke') && pm.includes('Permission is hereby granted'),
      mathlive: ml.includes('Arno Gourdol') && ml.includes('Permission is hereby granted'),
      fonts: ml.includes('Khan Academy') && ml.includes('Design Science') && ml.includes('SIL OPEN FONT LICENSE Version 1.1') && ml.includes('with Reserved Font Name KaTeX_Main.'),
      cmu: cmu.includes('Andrey V. Panov') && cmu.includes('Reserved Font Family Name "Computer Modern Unicode fonts"') && cmu.includes('SIL OPEN FONT LICENSE Version 1.1'),
    };
  });
  check('About links the notices of the libraries the build bundles, ProseMirror, MathLive and its fonts, and CMU Serif, and they are served', bundled.prosemirror && bundled.mathlive && bundled.fonts && bundled.cmu, bundled);
  check('it says what the app is, and its button has focus', atOpen.text.includes('So good we named it twice') && atOpen.focus === 'Start calculating', atOpen.focus);
  await page.keyboard.press('Escape');
  await sleep(60);
  check('Esc closes it', !(await splash()).open);
  check('a plain build has no site script, and its site bar stays hidden and empty', await page.evaluate(() => {
    const slot = document.getElementById('site-slot')!;
    return slot.hidden && slot.childElementCount === 0 && !document.querySelector('script[src="/site/extras.js"]') && !document.querySelector('#splash .legal a.site-source');
  }));
  await page.evaluate(() => (document.querySelector('#toolbar .version') as HTMLElement).click());
  await sleep(60);
  check('the version on the toolbar opens it again', (await splash()).open);
  await page.click('#splash .at-start');
  await page.click('#splash .start');
  await page.reload();
  await page.waitForFunction('!!window.mathmath');
  await sleep(100);
  check('turned off, it stays closed when the app opens again', !(await splash()).open);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === 'Help')!.click());
  await sleep(60);
  await page.evaluate(() => (document.querySelector('#help-panel [data-about]') as HTMLElement).click());
  await sleep(60);
  check('About MathMath in Help opens it', (await splash()).open);
  const icons = await page.evaluate(async () => {
    const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]')].map((l) => l.href);
    const manifest = await (await fetch('/manifest.webmanifest')).json() as { name: string; icons: { src: string }[] };
    const all = [...links, ...manifest.icons.map((i) => new URL(i.src, location.href).href)];
    const status = await Promise.all(all.map(async (u) => (await fetch(u)).status));
    return { links: links.length, name: manifest.name, icons: manifest.icons.length, ok: status.every((s) => s === 200) };
  });
  check('the favicon, touch icon and app manifest are there, with every icon they name', icons.links === 4 && icons.name === 'MathMath' && icons.icons === 4 && icons.ok, icons);
  await page.emulateMediaType('print');
  check('it doesn\'t print', await page.evaluate(() => getComputedStyle(document.getElementById('splash')!).display === 'none'));
  await page.emulateMediaType();
  await page.close();
}

// Random numbers: steady while editing, new ones with Reroll, and undo takes them back.
{
  const page = await fresh();
  await type(page, 72, 72, 'x:rnorm(3,0,1');
  await type(page, 72, 120, 'x=');
  await idle(page);
  const value = async () => (await shown(page))[1] ?? '';
  const first = await value();
  await type(page, 300, 72, 'y:1');
  await idle(page);
  check('random numbers stay the same as the sheet recalculates', (await value()) === first && /\d/.test(first), first);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === 'Reroll')!.click());
  await idle(page);
  const second = await value();
  check('Reroll draws new ones', second !== first && /\d/.test(second), [first, second]);
  const saved = await page.evaluate(() => (window as any).mathmath.save() as string);
  check('the new seed is saved with the sheet', /"seed": ?\d+/.test(saved));
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await idle(page);
  check('undo brings the old numbers back', (await value()) === first, [first, await value()]);
  await page.close();
}

// A phone: the page fits the screen, one row of tools, and the keypad for math.
{
  const page = await fresh();
  await page.emulate(KnownDevices['iPhone 13']);
  await page.reload();
  await page.waitForFunction('!!window.mathmath');
  await sleep(300);
  const layout = () => page.evaluate(() => ({
    toolbar: document.getElementById('toolbar')!.getBoundingClientRect().height,
    sheet: document.getElementById('sheet')!.getBoundingClientRect().width,
    width: innerWidth,
    keypad: (window as any).mathVirtualKeyboard?.visible === true,
    bar: !document.getElementById('keypad-bar')?.hidden,
  }));
  let l = await layout();
  check('on a phone the page fits the screen\'s width, and the tools are one row', l.sheet <= l.width && l.sheet > l.width * 0.8 && l.toolbar < 50, l);
  const box = await page.evaluate(() => document.getElementById('sheet')!.getBoundingClientRect().toJSON());
  await page.touchscreen.tap(box.left + 60, box.top + 60);
  await sleep(1500);
  l = await layout();
  check('tapping the paper opens math there, with the keypad and its bar', l.keypad && l.bar && (await page.evaluate(() => (window as any).mathmath.paper.mathEditor.isOpen)), l);
  const caps = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.MLK__keycap')].map((k) => {
    const r = k.getBoundingClientRect();
    return { t: k.innerText.trim(), x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width };
  }).filter((k) => k.w > 0));
  const key = async (t: string) => {
    const c = caps.find((k) => k.t === t);
    if (c) await page.touchscreen.tap(c.x, c.y);
    await sleep(150);
  };
  const action = (t: string) => page.evaluate((label) => [...document.querySelectorAll<HTMLButtonElement>('#keypad-bar button')].find((b) => b.textContent === label)!.click(), t);
  for (const t of ['x', ':=', '7', '×', '6']) await key(t);
  await action('⏎');
  await sleep(300);
  for (const t of ['x', '=']) await key(t);
  await action('⏎');
  await sleep(300);
  // The keypad's = and := go at the end too: from a fraction's denominator, and from inside f(t's brackets.
  for (const t of ['x', 'a/b', '2', '=']) await key(t);
  await action('⏎');
  await sleep(300);
  for (const t of ['y', '(', 't', ':=', 't', '+', '1']) await key(t);
  await action('⏎');
  await sleep(300);
  for (const t of ['y', '(', '4', '=']) await key(t);
  await action('Done');
  await idle(page);
  await sleep(300);
  const regions = await shown(page);
  const all = regions.join('|').replace(/\s/g, '');
  check('keys and the bar type and finish math: x := 7·6, then x = 42', all.includes('x=42'), regions);
  check('the keypad\'s = and := go at the end: x/2 = 21, y(t) := t+1, y(4) = 5', all.includes('=21') && all.includes('=5') && (await model(page)).regions.every((r: any) => r.content.k !== 'draft'), regions);
  l = await layout();
  check('Done puts the keypad away', !l.keypad && !l.bar, l);
  // A long press selects a region; then a finger drags it.
  const first = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('.region')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, id: (document.querySelector('.region') as HTMLElement).dataset.id };
  });
  const was = (await model(page)).regions.find((r: { id: string }) => r.id === first.id);
  await page.touchscreen.touchStart(first.x, first.y);
  await sleep(700);
  await page.touchscreen.touchEnd();
  await sleep(100);
  check('a long press selects a region without opening it', await page.evaluate((id) => document.querySelector(`.region[data-id="${id}"]`)!.classList.contains('selected'), first.id)
    && !(await page.evaluate(() => (window as any).mathmath.paper.mathEditor.isOpen)));
  await page.touchscreen.touchStart(first.x, first.y);
  for (let n = 1; n <= 5; n++) await page.touchscreen.touchMove(first.x + n * 10, first.y + n * 6);
  await page.touchscreen.touchEnd();
  await sleep(200);
  const moved = (await model(page)).regions.find((r: { id: string }) => r.id === first.id);
  check('a finger drags the selected region', moved.left > was.left + 50 && moved.top > was.top + 30, [was.left, was.top, moved.left, moved.top]);
  const before = l.sheet;
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === '+')!.click());
  await sleep(150);
  check('+ zooms the page in', (await layout()).sheet > before * 1.2);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === 'Fit')!.click());
  await sleep(150);
  check('Fit fits it again', Math.abs((await layout()).sheet - before) < 2);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === '☰')!.click());
  await sleep(150);
  check('☰ shows every tool', (await layout()).toolbar > 100);
  await page.close();
}

// Help: the panel, its search, Insert, and F1 on the name being typed.
{
  const page = await fresh();
  const panel = () => page.evaluate(() => {
    const p = document.getElementById('help-panel')!;
    return { open: !p.hidden, title: p.querySelector('h2')?.textContent ?? '', results: [...p.querySelectorAll('.results a')].map((a) => a.textContent) };
  });
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === 'Help')!.click());
  await sleep(100);
  let h = await panel();
  check('Help on the toolbar opens the panel at its contents', h.open && h.title === 'Topics', h);
  await page.type('#help-panel input', 'standing wave');
  await sleep(100);
  h = await panel();
  check('search finds an entry by what it does', h.results[0] === 'vswr', h);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Enter');
  await sleep(100);
  h = await panel();
  check('Backspace in the search stays in the search, and Enter opens the first match', h.title === 'vswr(Γ)', h);
  await page.click('#help-panel .insert');
  await idle(page);
  await sleep(200);
  const inserted = await shown(page);
  check('Insert puts the example on the sheet, calculated', inserted.length === 2 && /=3$/.test(inserted[0]!.replace(/\s/g, '')), inserted);
  await page.keyboard.press('Escape');
  await sleep(60);
  check('Esc closes it', !(await panel()).open);
  await type(page, 72, 300, 'z:lineInput(100');
  await clickAt(page, 72, 300);
  await sleep(100);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('F1');
  await sleep(100);
  h = await panel();
  check('F1 while typing opens the entry of the function the caret is in', h.open && h.title === 'lineInput(ZL, Z0, θ)', h);
  await page.emulateMediaType('print');
  check('the panel doesn\'t print', await page.evaluate(() => getComputedStyle(document.getElementById('help-panel')!).display === 'none'));
  await page.emulateMediaType();
  await page.close();
}

// The elementary functions on complex numbers, typed as a user would.
{
  const page = await fresh();
  await type(page, 72, 72, 'acosh(0.5', R, '=');
  await type(page, 72, 108, 'signum(3+4i', R, '=');
  await type(page, 72, 144, 'asin(2', R, '=');
  const s = await shown(page);
  check('typed acosh(0.5), signum(3+4i) and asin(2) give complex answers', s[0]?.replace(/\s/g, '') === 'acosh(0.5)=1.047i'
    && s[1]?.replace(/\s/g, '') === 'signum(3+4i)=0.6+0.8i' && s[2]?.replace(/\s/g, '') === 'asin(2)=1.571−1.317i', s);
  await page.close();
}

// Strings and rounding to a step, typed as a user would.
{
  const page = await fresh();
  await type(page, 72, 72, 'str2num("0FFh")=');
  await type(page, 72, 108, 'Floor(0.3,0.1', R, '=');
  await type(page, 72, 144, 'format("{0} and {1}",3,4.5)=');
  await type(page, 72, 180, 'concat("a","b")=');
  const s = await shown(page);
  check('typed str2num("0FFh"), Floor(0.3,0.1), format and concat("a","b") give Mathcad\'s answers, braces shown', s[0]?.replace(/\s/g, '') === 'str2num("0FFh")=255'
    && s[1]?.replace(/\s/g, '') === 'Floor(0.3,0.1)=0.3' && s[2]?.replace(/\s/g, '') === 'format("{0}and{1}",3,4.5)="3and4.5"' && s[3]?.replace(/\s/g, '') === 'concat("a","b")="ab"', s);
  await page.close();
}

// Special functions, typed as a user would: a scaled Bessel function's .sc is a literal subscript, and Γ is G, Ctrl+G.
{
  const page = await fresh();
  await type(page, 72, 72, 'J0.sc(1)=');
  await type(page, 72, 108, 'G', G, '(5)=');
  await type(page, 72, 144, 'Jn(0.5,-2)=');
  await type(page, 72, 180, 'lnG', G, '(5)=');
  const s = await shown(page);
  check('typed J0.sc(1), Γ(5), Jn(0.5,−2) and lnΓ(5) calculate', s[0]?.replace(/[\s\u200b]/g, '') === 'J0sc(1)=0.765' && s[1]?.replace(/\s/g, '') === 'Γ(5)=24'
    && s[2]?.replace(/\s/g, '') === 'Jn(0.5,−2)=0.513i' && s[3]?.replace(/\s/g, '') === 'lnΓ(5)=3.178', s);
  await page.close();
}

// Finance, typed as a user would: a rate as a percentage, with %.
{
  const page = await fresh();
  await type(page, 72, 72, 'r:8.25%');
  await type(page, 72, 108, 'pmt(r/12', R, ',360,200000)=');
  await type(page, 72, 144, 'r=');
  const s = await shown(page);
  const tex = (await model(page)).regions.map((r: { content: { value?: unknown } }) => JSON.stringify(r.content)).join(' ');
  check('typed 8.25% is a percentage, and pmt gives Mathcad\'s payment', s[1]?.replace(/[\s\u200b]/g, '') === 'pmt(12r,360,200000)=−1.503×103' && s[2]?.replace(/\s/g, '') === 'r=0.083'
    && tex.includes('"%"'), { s, tex: tex.slice(0, 200) });
  // % in the answer's unit blank shows it as a percentage.
  const slot = await page.evaluate(() => {
    const el = document.querySelectorAll<HTMLElement>('.region')[2]!.querySelector<HTMLElement>('[data-slot="unit"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (slot) {
    await page.mouse.click(slot.x, slot.y);
    await sleep(120);
    await keys(page, '%');
    await page.keyboard.press('Escape');
    await sleep(60);
  }
  const pct = (await shown(page))[2]?.replace(/[\s\u200b]/g, '');
  check('% typed in the unit blank shows the rate as a percentage', slot !== null && pct === 'r=8.25%', { slot, pct });
  await page.close();
}

// Plots and coordinates, typed as a user would: log in a name isn't the log function, digits run on in a name, and
// a function goes to CreateMesh by its name; then a CreateSpace value plots as a curve.
{
  const page = await fresh();
  await type(page, 72, 72, 'logspace(1,1000,4)=');
  await type(page, 72, 144, 'logpts(0,1,3)=');
  await type(page, 72, 216, 'xy2pol(3,4)=');
  await type(page, 72, 288, 'sph2xyz(1,0,0)=');
  await type(page, 72, 360, 'G(s,t', R, ':s*t');
  await type(page, 72, 396, 'rows(CreateMesh(G,0,1,0,1,2,3', R, R, R, ')=');
  await type(page, 72, 432, 'c(t', R, ':t^2');
  const s = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  check('typed logspace, logpts, xy2pol, sph2xyz and CreateMesh calculate', s[0]?.startsWith('logspace(1,1000,4)=') === true && s[0].includes('100')
    && s[1]?.includes('4') === true && s[1].includes('7') && s[2]?.includes('0.927') === true && s[3]?.replace(/[()]/g, '').includes('sph2xyz1,0,0=') === true
    && s[5]?.endsWith('=1') === true, s);
  await page.evaluate(() => {
    const m = (window as any).mathmath;
    const call = { k: 'call', fn: { k: 'id', name: 'CreateSpace' }, args: [{ k: 'id', name: 'c' }, { k: 'real', v: 0 }, { k: 'real', v: 6 }, { k: 'real', v: 50 }] };
    const plot = { id: 'p3d', left: 60, top: 500, alignX: 60, alignY: 500, disabled: false,
      content: { k: 'plot', x: null, ys: [call], xAxis: { min: null, max: null, log: false }, yAxis: { min: null, max: null, log: false }, markers: false, width: 260, height: 200, view: 'surface' } };
    m.load('c.mathmath', JSON.stringify({ format: 'mathmath', version: 1, worksheet: { ...m.doc.ws, regions: [...m.doc.ws.regions, plot] } }));
  });
  await idle(page);
  await sleep(120);
  const curve = await page.evaluate(() => ({ segs: document.querySelectorAll('.region.plot path.curve3d').length, problem: document.querySelector('.region.plot .plot-problem')?.textContent ?? '' }));
  check('a CreateSpace value plots as a curve in space', curve.segs === 49 && !curve.problem, curve);
  await page.close();
}

// Smoothing and wavelets, typed as a user would against vectors already on the sheet.
{
  const page = await fresh();
  await page.evaluate(() => {
    const m = (window as any).mathmath;
    const vec = (items: number[]) => ({ k: 'matrix', rows: items.length, cols: 1, items: items.map((v) => ({ k: 'real', v })) });
    const def = (id: string, top: number, name: string, value: unknown) => ({ id, left: 60, top, alignX: 60, alignY: top + 10, disabled: false,
      content: { k: 'define', target: { k: 'var', name }, value, global: false, stored: null, unit: null, shown: false } });
    m.load('s.mathmath', JSON.stringify({ format: 'mathmath', version: 1, worksheet: { ...m.doc.ws, regions: [
      def('x', 40, 'x', vec([1, 2, 3, 4, 5])), def('y', 40 + 0, 'y', vec([2, 1, 4, 3, 5])), def('v', 40, 'v', vec([1, 2, 3, 4, 5, 6, 7, 8])),
    ] } }));
  });
  await idle(page);
  await type(page, 72, 180, 'supsmooth(x,y)=');
  await type(page, 72, 300, 'wave(v)=');
  await type(page, 300, 180, 'ksmooth(x,y,1)=');
  const s = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  const has = (start: string, bit: string) => s.some((x) => x.startsWith(start) && x.includes(bit));
  check('typed supsmooth, ksmooth and wave calculate', has('supsmooth(x,y)=', '3.8') && has('wave(v)=', '5.902') && has('ksmooth(x,y,1)=', '3.075'), s);
  await page.close();
}

// FIF, hhmmss and DMS in a result's unit placeholder show it in that format; typed, FIF reads a builder's length.
{
  const page = await fresh();
  await page.evaluate(() => {
    const m = (window as any).mathmath;
    const times = (v: number, unit: string) => ({ k: 'op', op: 'mult', args: [{ k: 'real', v }, { k: 'id', name: unit }] });
    const ev = (id: string, top: number, expr: unknown, unit: string) => ({ id, left: 60, top, alignX: 60, alignY: top + 10, disabled: false,
      content: { k: 'eval', expr, stored: null, unit: { k: 'id', name: unit } } });
    m.load('f.mathmath', JSON.stringify({ format: 'mathmath', version: 1, worksheet: { ...m.doc.ws, regions: [
      ev('a', 40, times(114.25, 'in'), 'FIF'), ev('b', 100, times(3723.5, 's'), 'hhmmss'), ev('c', 160, times(10.51, 'deg'), 'DMS'), ev('d', 220, times(3, 'kg'), 'FIF'),
    ] } }));
  });
  await idle(page);
  await type(page, 72, 300, 'FIF(9,6,0.25)=');
  const s = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  check('FIF, hhmmss and DMS show a result in their formats', s.some((x) => /"9['’]6-1\/4""FIF/.test(x)) && s.some((x) => x.includes('"1:2:3.5"hhmmss'))
    && s.some((x) => /10.*30.*36.*DMS/.test(x)) && s.some((x) => x.startsWith('FIF(9,6,0.25)=2.902m')), s);
  const err = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region.error')].map((e) => e.title));
  check('a mass in FIF is refused', err.length === 1 && /length/.test(err[0]!), err);
  await page.close();
}

// genvals, genvecs and svd2, typed against matrices already on the sheet.
{
  const page = await fresh();
  await page.evaluate(() => {
    const m = (window as any).mathmath;
    const mat = (rows: number[][]) => ({ k: 'matrix', rows: rows.length, cols: rows[0]!.length, items: rows[0]!.flatMap((_, j) => rows.map((r) => ({ k: 'real', v: r[j] }))) });
    const def = (id: string, left: number, name: string, value: unknown) => ({ id, left, top: 40, alignX: left, alignY: 50, disabled: false,
      content: { k: 'define', target: { k: 'var', name }, value, global: false, stored: null, unit: null, shown: false } });
    m.load('g.mathmath', JSON.stringify({ format: 'mathmath', version: 1, worksheet: { ...m.doc.ws, regions: [
      def('K', 60, 'K', mat([[2, 1, 0], [1, 3, 1], [0, 1, 4]])), def('M', 260, 'M', mat([[4, 1, 0], [1, 2, 0], [0, 0, 1]])), def('P', 460, 'P', mat([[1, 2], [3, 4], [5, 6]])),
    ] } }));
  });
  await idle(page);
  await type(page, 72, 160, 'genvals(K,M)=');
  await type(page, 300, 160, 'genvecs(K,M)=');
  await type(page, 72, 300, 'S:svd2(P)');
  await type(page, 72, 360, 'S[0', R, '=');
  const s = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  const has = (start: string, bit: string) => s.some((x) => x.startsWith(start) && x.includes(bit));
  check('typed genvals, genvecs and svd2 give Mathcad\'s answers', has('genvals(K,M)=', '0.4591.3294.211') && has('genvecs(K,M)=', '−10.301−0.085') && has('S0=', '9.526'), s);
  await page.close();
}

// A Pdesolve block, and a typed call to its answer.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  // The equation itself is typed below, as a user would: u, then . for the literal subscript t.
  const lines = ['\\mathrm{Given}', 'u\\left(x,0\\right)=\\sin \\left(\\pi \\cdot x\\right)', 'u\\left(0,t\\right)=0', 'u\\left(1,t\\right)=0',
    'u\\coloneq \\mathrm{Pdesolve}\\left(u,x,\\begin{pmatrix}0\\\\1\\end{pmatrix},t,\\begin{pmatrix}0\\\\0.1\\end{pmatrix},21,11\\right)'];
  ws.regions = lines.map((l, i) => ({ id: `p${i}`, left: 60, top: 40 + i * 40 - 8, alignX: 60, alignY: 40 + i * 40, disabled: false, content: readRegion(l) }));
  await page.evaluate((t) => (window as any).mathmath.load('pde.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await type(page, 260, 40, 'u.t(x,t)=u.xx(x,t)');
  await type(page, 72, 320, 'u(0.5,0.1)=');
  const s = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  const notes = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region.error')].map((e) => e.title));
  check('a Pdesolve block solves the heat equation', s.some((x) => x.startsWith('u(0.5,0.1)=0.373')) && notes.length === 0, { s, notes });
  await page.close();
}

// Mathcad's symbolic-only functions: values with =, exact forms with →.
{
  const page = await fresh();
  // Clicking away, not Escape, to leave: Escape stops a calculation under way, as the first → may still be.
  const arrow = async (): Promise<void> => {
    await page.keyboard.down('Control');
    await page.keyboard.press('Period');
    await page.keyboard.up('Control');
    await sleep(60);
    await clickAt(page, 400, 700);
    await sleep(50);
  };
  await type(page, 72, 60, 'Si(2)=');
  await type(page, 300, 60, 'LambertW(-1,-0.2)=');
  await clickAt(page, 72, 120);
  await keys(page, 'Zeta(2');
  await arrow();
  await clickAt(page, 300, 120);
  await keys(page, 'Psi(1');
  await arrow();
  await clickAt(page, 72, 180);
  await keys(page, 'IsPrime(97');
  await arrow();
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.region')].every((e) => !/→\s*$/.test(e.innerText.trim())), { timeout: 60000 }).catch(() => {});
  await idle(page);
  const s = (await shown(page)).map((x) => x.replace(/[\s​]/g, ''));
  const has = (start: string, bit: string) => s.some((x) => x.startsWith(start) && x.includes(bit));
  check('Si and LambertW give their values with =', has('Si(2)=', '1.605') && has('LambertW(−1,−0.2)=', '−2.543'), s);
  check('Zeta(2) → π²/6, Psi(1) → −γ and IsPrime(97) → 1', has('Zeta(2)→', 'π') && has('Psi(1)→', '−γ') && has('IsPrime(97)→', '1'), s);
  await page.close();
}

// The final sweep's functions, typed: Seed, until, trace and PolyLookup.
{
  const page = await fresh();
  await type(page, 72, 60, 'Seed(7)=');
  await type(page, 300, 60, 'k:0;10');
  await type(page, 72, 120, 'x[k', R, ':until(5-k,k^2', R, R);
  await type(page, 300, 120, 'x=');
  await type(page, 72, 200, 'trace("a {0}",5)=');
  await type(page, 300, 200, 'PolyLookup(11)=');
  await idle(page);
  const s = (await shown(page)).map((x) => x.replace(/[\s​]/g, ''));
  const has = (start: string, bit: string) => s.some((x) => x.startsWith(start) && x.includes(bit));
  const traced = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region .traced')].map((e) => e.textContent));
  const errors = await page.evaluate(() => document.querySelectorAll('.region.error').length);
  check('typed Seed, until, trace and PolyLookup calculate, the trace printed under its region', has('Seed(7)=', '1') && has('x=', '0149162536'.slice(0, 5)) && has('trace(', '=0') && has('PolyLookup(11)=', 'cube') && traced.length === 1 && traced[0] === 'a 5' && errors === 0, { s, traced, errors });
  await page.close();
}

// Colour maps: a surface drawn in a map SaveColormap made, then another chosen from Format → Color map….
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const lines = ['f\\left(i,j\\right)\\coloneq \\sin \\left(0.3\\cdot i\\right)+\\cos \\left(0.3\\cdot j\\right)', 'H\\coloneq \\mathrm{matrix}\\left(20,20,f\\right)',
    'T\\coloneq \\begin{pmatrix}0&0&255\\\\0&255&0\\\\255&0&0\\end{pmatrix}', '\\mathrm{SaveColormap}\\left(\\text{"traffic"},T\\right)='];
  ws.regions = lines.map((l, i) => ({ id: `m${i}`, left: 60, top: 40 + i * 50 - 8, alignX: 60, alignY: 40 + i * 50, disabled: false, content: readRegion(l) }));
  ws.regions.push({ id: 'p', left: 60, top: 260, alignX: 60, alignY: 260, disabled: false, content: {
    k: 'plot', x: null, ys: [readTex('H')], markers: false, width: 260, height: 200, view: 'surface', colorMap: 'traffic',
    xAxis: { min: null, max: null }, yAxis: { min: null, max: null },
  } as never });
  await page.evaluate((t) => (window as any).mathmath.load('maps.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await sleep(150);
  const fills = () => page.evaluate(() => [...document.querySelectorAll<SVGPathElement>('.region.plot .plot-svg path[fill^="rgb"]')].map((p) => p.getAttribute('fill')!));
  const rgb = (f: string) => f.slice(4, -1).split(',').map(Number) as [number, number, number];
  const before = (await fills()).map(rgb);
  const saveButton = await page.evaluate(() => [...document.querySelectorAll('.region .saves button')].map((b) => b.textContent));
  check('a surface draws in the map SaveColormap made, and SaveColormap offers its .cmp file', before.length > 100 && before.some(([r, g, b]) => g > 200 && r < 60 && b < 60) && before.some(([r, , b]) => r > 200 && b < 60) && saveButton.includes('Save traffic.cmp'), { n: before.length, sample: before.slice(0, 3), saveButton });
  const b = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('.region.plot')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 3 };
  });
  await page.mouse.click(b.x, b.y);
  await sleep(80);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === 'Color map…')!.click());
  await sleep(80);
  const offered = await page.evaluate(() => [...document.querySelectorAll('.map-chooser button')].map((x) => x.textContent));
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('.map-chooser button')].find((x) => x.textContent === 'gray')!.click());
  await sleep(150);
  const after = (await fills()).map(rgb);
  const stored = await page.evaluate(() => (window as any).mathmath.doc.ws.regions.find((r: any) => r.id === 'p').content.colorMap);
  check('Format → Color map… offers MathMath\'s maps and the sheet\'s, and switching to gray redraws in gray', offered.includes('traffic') && offered.includes('viridis') && stored === 'gray' && after.length === before.length && after.every(([r, g, bl]) => r === g && g === bl), { offered, stored, sample: after.slice(0, 3) });
  await page.close();
}

// An attached Mathcad colour map file: loaded by name, drawn in, and offered in Color map….
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const bytes = writeCmp([[0, 0, 0], [255, 120, 0], [255, 255, 200]]);
  ws.assets[fileKey('Fire.cmp')] = { mime: 'application/octet-stream', data: Buffer.from(bytes).toString('base64') };
  const lines = ['f\\left(i,j\\right)\\coloneq i+j', 'H\\coloneq \\mathrm{matrix}\\left(12,12,f\\right)', '\\mathrm{LoadColormap}\\left(\\text{"fire"}\\right)='];
  ws.regions = lines.map((l, i) => ({ id: `m${i}`, left: 60, top: 40 + i * 50 - 8, alignX: 60, alignY: 40 + i * 50, disabled: false, content: readRegion(l) }));
  ws.regions.push({ id: 'p', left: 60, top: 260, alignX: 60, alignY: 260, disabled: false, content: {
    k: 'plot', x: null, ys: [readTex('H')], markers: false, width: 240, height: 190, view: 'contour', colorMap: 'Fire',
    xAxis: { min: null, max: null }, yAxis: { min: null, max: null },
  } as never });
  await page.evaluate((t) => (window as any).mathmath.load('fire.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await sleep(150);
  const s = (await shown(page)).map((x) => x.replace(/[\s​]/g, ''));
  const strokes = await page.evaluate(() => [...document.querySelectorAll<SVGPathElement>('.region.plot .plot-svg path[stroke^="rgb"]')].map((p) => p.getAttribute('stroke')!));
  const b = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('.region.plot')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 3 };
  });
  await page.mouse.click(b.x, b.y);
  await sleep(80);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === 'Color map…')!.click());
  await sleep(80);
  const offered = await page.evaluate(() => [...document.querySelectorAll('.map-chooser button')].map((x) => x.textContent));
  await page.keyboard.press('Escape');
  const warm = strokes.map((c) => c.slice(4, -1).split(',').map(Number)).filter(([r, , bl]) => r > 200 && bl < 120);
  check('an attached .cmp file loads by name, a plot draws in it, and Color map… offers it', s.some((x) => x.startsWith('LoadColormap("fire")=') && x.includes('120')) && strokes.length > 3 && warm.length > 0 && offered.some((x) => x?.toLowerCase() === 'fire'), { s, strokes: strokes.slice(0, 4), offered });
  await page.close();
}

// Polyhedron: a surface plot of Polyhedron("#80") draws the solid, turns when dragged, and colors its kinds of
// face apart in a colour map.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  ws.regions = [{ id: 'p', left: 60, top: 60, alignX: 60, alignY: 60, disabled: false, content: {
    k: 'plot', x: null, ys: [readTex('\\mathrm{Polyhedron}\\left(\\text{"#80"}\\right)')], markers: false, width: 260, height: 240, view: 'surface',
    xAxis: { min: null, max: null }, yAxis: { min: null, max: null },
  } as never }, { id: 'c', left: 360, top: 60, alignX: 360, alignY: 60, disabled: false, content: {
    k: 'plot', x: null, ys: [readTex('\\text{"cube"}')], markers: false, width: 200, height: 200, view: 'contour',
    xAxis: { min: null, max: null }, yAxis: { min: null, max: null },
  } as never }];
  await page.evaluate((t) => (window as any).mathmath.load('poly.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await sleep(200);
  // The picture's colours, read back from its image: how many pixels are drawn, and how many distinct hues.
  const picture = () => page.evaluate(async () => {
    const img = document.querySelector<SVGImageElement>('.region.plot image.poly3d');
    if (!img) return null;
    const href = img.getAttribute('href')!;
    const el = new Image();
    el.src = href;
    await el.decode();
    const cv = document.createElement('canvas');
    [cv.width, cv.height] = [el.width, el.height];
    const ctx = cv.getContext('2d')!;
    ctx.drawImage(el, 0, 0);
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let drawn = 0;
    const hues = new Set<string>();
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3]! < 255) continue;
      drawn++;
      const [r, g, b] = [d[i]!, d[i + 1]!, d[i + 2]!];
      const m = Math.max(r, g, b);
      if (m > 60) hues.add([r, g, b].map((x) => Math.round((x / m) * 4)).join(','));
    }
    return { href: href.slice(0, 40) + href.length, drawn, hues: hues.size, title: document.querySelector('.region.plot svg title')?.textContent };
  });
  const first = await picture();
  const problem = await page.evaluate(() => document.querySelector('[data-id="c"] .plot-problem')?.textContent ?? document.querySelector<HTMLElement>('[data-id="c"]')?.title);
  check('a surface plot of Polyhedron("#80") draws the great dirhombicosidodecahedron in one blue, and a contour plot says it can\'t', !!first && first.drawn > 5000 && first.hues <= 3 && first.title === 'great dirhombicosidodecahedron' && /contour plot can't draw a polyhedron/.test(problem ?? ''), { first, problem });
  const box = await page.evaluate(() => {
    const r = document.querySelector<SVGRectElement>('[data-id="p"] .rotate-area')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 10, { steps: 4 });
  await page.mouse.up();
  await sleep(150);
  const turned = await picture();
  const view = await page.evaluate(() => (window as any).mathmath.doc.ws.regions.find((r: any) => r.id === 'p').content.view3d);
  check('dragging turns the polyhedron and redraws it', !!view && view.azimuth !== -55 && !!turned && turned.href !== first?.href && turned.drawn > 5000, { view, turned });
  await page.evaluate(() => {
    const doc = (window as any).mathmath.doc;
    const r = doc.ws.regions.find((x: any) => x.id === 'p');
    doc.update(r, (c: any) => ({ ...c, colorMap: 'viridis' }));
  });
  await sleep(250);
  const mapped = await picture();
  check('in a colour map, its triangles, squares and pentagrams each take their own colour', !!mapped && mapped.hues >= 3 && mapped.drawn > 5000, { mapped });
  // Switched to contour and back: it says it can't, then draws again, calculating nothing either way.
  const setView = (view: string) => page.evaluate((v) => {
    const doc = (window as any).mathmath.doc;
    doc.update(doc.ws.regions.find((x: any) => x.id === 'p'), (c: any) => ({ ...c, view: v }));
  }, view);
  await setView('contour');
  await idle(page);
  await sleep(150);
  const asContour = await page.evaluate(() => ({ problem: document.querySelector('[data-id="p"] .plot-problem')?.textContent ?? '', ran: (window as any).mathmath.doc.lastRan }));
  await setView('surface');
  await idle(page);
  await sleep(150);
  const back = await picture();
  const ranBack = await page.evaluate(() => (window as any).mathmath.doc.lastRan);
  check('switched to a contour plot it says it can\'t draw a polyhedron, and back to a surface it draws it, calculating nothing', /can't draw a polyhedron/.test(asContour.problem) && JSON.stringify(asContour.ran) === '[]' && !!back && back.drawn > 5000 && JSON.stringify(ranBack) === '[]', { asContour, back, ranBack });
  // Typed: a new plot of Polyhedron("cube"), made a surface plot from Format.
  await clickAt(page, 360, 330);
  await keys(page, '@');
  await sleep(80);
  await keys(page, 'Polyhedron("cube"');
  await page.keyboard.press('Tab');
  await sleep(60);
  await page.keyboard.press('Escape');
  await sleep(80);
  const typed = await page.evaluate(() => (window as any).mathmath.doc.ws.regions.find((r: any) => r.content.k === 'plot' && r.id !== 'p' && r.id !== 'c')?.id);
  const at = await page.evaluate((id) => {
    const r = document.querySelector<HTMLElement>(`[data-id="${id}"]`)!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 3 };
  }, typed);
  await page.mouse.click(at.x, at.y);
  await sleep(80);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === 'Surface plot (3-D)')!.click());
  await idle(page);
  await sleep(200);
  const cube = await page.evaluate((id) => ({ title: document.querySelector(`[data-id="${id}"] svg title`)?.textContent, image: !!document.querySelector(`[data-id="${id}"] image.poly3d`), ys: (window as any).mathmath.doc.ws.regions.find((r: any) => r.id === id)?.content.ys }), typed);
  check('typing Polyhedron("cube") into a new plot and making it a surface plot draws a cube', cube.title === 'cube' && cube.image, cube);
  await page.close();
}

// Vector field plots: a complex matrix as Mathcad gives one, switched to from Format; arrows in space turned by
// dragging; and a colour map coloring arrows by length.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const lines = ['f\\left(i,j\\right)\\coloneq \\left(i-3\\right)+\\left(j-3\\right)\\cdot 1i', 'M\\coloneq \\mathrm{matrix}\\left(7,7,f\\right)',
    'P\\coloneq \\begin{pmatrix}0\\\\1\\\\0\\\\1\\end{pmatrix}', 'Q\\coloneq \\begin{pmatrix}0\\\\0\\\\1\\\\1\\end{pmatrix}',
    'g\\left(i,j\\right)\\coloneq 1', 'R\\coloneq \\mathrm{matrix}\\left(4,4,g\\right)'];
  ws.regions = lines.map((l, i) => ({ id: `m${i}`, left: 60, top: 40 + i * 50 - 8, alignX: 60, alignY: 40 + i * 50, disabled: false, content: readRegion(l) }));
  ws.regions.push({ id: 'p', left: 60, top: 260, alignX: 60, alignY: 260, disabled: false, content: {
    k: 'plot', x: null, ys: [readTex('M')], markers: false, width: 240, height: 220, view: 'surface',
    xAxis: { min: null, max: null }, yAxis: { min: null, max: null },
  } as never }, { id: 's', left: 340, top: 260, alignX: 340, alignY: 260, disabled: false, content: {
    k: 'plot', x: null, ys: [readTex('\\begin{pmatrix}P\\\\Q\\\\P\\\\Q\\\\P\\\\P\\end{pmatrix}')], markers: false, width: 240, height: 220, view: 'vector',
    xAxis: { min: null, max: null }, yAxis: { min: null, max: null },
  } as never });
  await page.evaluate((t) => (window as any).mathmath.load('field.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await sleep(150);
  const b = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('[data-id="p"]')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 3 };
  });
  await page.mouse.click(b.x, b.y);
  await sleep(80);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === 'Vector field plot')!.click());
  await idle(page);
  await sleep(150);
  const arrows = () => page.evaluate(() => {
    const el = document.querySelector('[data-id="p"]')!;
    return { paths: el.querySelectorAll('.plot-svg path[stroke-linecap="round"]').length, dots: el.querySelectorAll('.plot-svg circle').length, strokes: [...el.querySelectorAll<SVGPathElement>('.plot-svg path[stroke-linecap="round"]')].map((p) => p.getAttribute('stroke')), view: (window as any).mathmath.doc.ws.regions.find((r: any) => r.id === 'p').content.view };
  });
  const flat = await arrows();
  // 7 × 7 points: 48 arrows and the one of length 0, at the middle, a dot.
  check('Format → Vector field plot draws a complex matrix as Mathcad does: an arrow at each point, a dot where it is 0', flat.view === 'vector' && flat.paths === 48 && flat.dots === 1 && flat.strokes.every((c) => c === '#1f1f1f'), flat);
  // Color map…: ink is the default, ramp a choice, and ink again puts the arrows back.
  const chooseFor = async (name: string) => {
    await page.mouse.click(b.x, b.y);
    await sleep(80);
    await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === 'Color map…')!.click());
    await sleep(80);
    const offered = await page.evaluate(() => [...document.querySelectorAll('.map-chooser button')].map((x) => x.textContent));
    await page.evaluate((n) => [...document.querySelectorAll<HTMLButtonElement>('.map-chooser button')].find((x) => x.textContent!.split(' (')[0] === n)!.click(), name);
    await sleep(200);
    return offered;
  };
  const offered = await chooseFor('ramp');
  const ramped = await arrows();
  const rampMap = await page.evaluate(() => (window as any).mathmath.doc.ws.regions.find((r: any) => r.id === 'p').content.colorMap);
  await chooseFor('ink');
  const inked = await arrows();
  const inkMap = await page.evaluate(() => (window as any).mathmath.doc.ws.regions.find((r: any) => r.id === 'p').content.colorMap);
  check('Color map… on a vector field offers ink as the default; ramp colors the arrows by length, and ink puts them back', offered[0] === 'ink (the default)' && rampMap === 'ramp' && new Set(ramped.strokes).size > 3 && !ramped.strokes.includes('#1f1f1f') && inkMap === undefined && inked.strokes.every((c) => c === '#1f1f1f'), { offered: offered.slice(0, 3), rampMap, ramped: ramped.strokes.slice(0, 3), inkMap });
  // Typed from scratch: a plot of R, R, two matrices separated by a comma, as Mathcad takes them, made a vector
  // field from Format. Equal parts point up and to the right.
  await clickAt(page, 60, 520);
  await keys(page, '@');
  await sleep(80);
  await keys(page, 'R,R');
  await page.keyboard.press('Tab');
  await sleep(60);
  await page.keyboard.press('Escape');
  await sleep(80);
  const typed = await page.evaluate(() => (window as any).mathmath.doc.ws.regions.find((r: any) => r.content.k === 'plot' && r.id !== 'p' && r.id !== 's')?.id);
  const tb = await page.evaluate((id) => {
    const r = document.querySelector<HTMLElement>(`[data-id="${id}"]`)!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 3 };
  }, typed);
  await page.mouse.click(tb.x, tb.y);
  await sleep(80);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === 'Vector field plot')!.click());
  await idle(page);
  await sleep(150);
  const typedArrows = await page.evaluate((id) => [...document.querySelectorAll<SVGPathElement>(`[data-id="${id}"] .plot-svg path[stroke-linecap="round"]`)].map((p) => p.getAttribute('d')!.match(/-?[\d.]+/g)!.slice(0, 4).map(Number)), typed);
  const upRight = typedArrows.every(([x0, y0, x1, y1]) => x1! > x0! + 1 && y1! < y0! - 1);
  check('typing R, R in a new plot and making it a vector field draws the pair as arrows up and to the right', typedArrows.length === 16 && upRight, { n: typedArrows.length, first: typedArrows[0] });
  // Arrows in space turn when dragged.
  const before = await page.evaluate(() => document.querySelector('[data-id="s"] .plot-svg path[stroke-linecap="round"]')?.getAttribute('d'));
  const area = await page.evaluate(() => {
    const r = document.querySelector('[data-id="s"] .rotate-area')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.move(area.x, area.y);
  await page.mouse.down();
  await page.mouse.move(area.x + 40, area.y + 12, { steps: 4 });
  await page.mouse.up();
  await sleep(150);
  const after = await page.evaluate(() => ({ d: document.querySelector('[data-id="s"] .plot-svg path[stroke-linecap="round"]')?.getAttribute('d'), view3d: (window as any).mathmath.doc.ws.regions.find((r: any) => r.id === 's').content.view3d, n: document.querySelectorAll('[data-id="s"] .plot-svg path[stroke-linecap="round"], [data-id="s"] .plot-svg circle').length }));
  check('arrows in space are drawn in a box and turn when dragged, one seen end-on as a dot', after.n === 4 && !!after.view3d && after.d !== before, { before, after });
  await page.close();
}

// statespace, sbval and Jacob, typed against functions already on the sheet.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const lines = [
    'A\\left(t\\right)\\coloneq \\begin{pmatrix}0&1\\\\-4&-0.2\\end{pmatrix}', 'D\\left(x,y\\right)\\coloneq \\begin{pmatrix}y_{1}\\\\-y_{0}\\end{pmatrix}',
    'L\\left(x,v\\right)\\coloneq \\begin{pmatrix}0\\\\v_{0}\\end{pmatrix}', 'S\\left(x,y\\right)\\coloneq y_{0}-1',
    'F\\left(x\\right)\\coloneq \\begin{pmatrix}x_{0}^{2}\\cdot x_{1}\\\\5\\cdot x_{0}\\end{pmatrix}', 'x\\coloneq \\begin{pmatrix}1\\\\2\\end{pmatrix}',
  ];
  ws.regions = lines.map((l, i) => ({ id: `d${i}`, left: 60, top: 40 + i * 50 - 8, alignX: 60, alignY: 40 + i * 50, disabled: false, content: readRegion(l) }));
  await page.evaluate((t) => (window as any).mathmath.load('ode.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await type(page, 72, 340, 'sbval(1,0,1,D,L,S)=');
  await type(page, 72, 400, 'Jacob(F(x),x)=');
  await type(page, 72, 480, 'statespace(stack(1,0),0,1,2,A)=');
  const s = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  const has = (start: string, bit: string) => s.some((x) => x.startsWith(start) && x.includes(bit));
  const notes = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region.error')].map((e) => e.title));
  check('typed sbval, Jacob and statespace calculate', has('sbval(1,0,1,D,L,S)=', '1.188') && has('Jacob(F(x),x)=', '4510') && has('statespace(stack(1,0),0,1,2,A)=', '0.555'), { s, notes });
  await page.close();
}

// Mathcad's file functions: grayed with a note naming MathMath's, and Convert changes them once the files are attached.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const lines = [
    'P\\coloneq \\mathrm{READRGB}\\left(\\text{"C:\\\\pics\\\\two.bmp"}\\right)', 'P=',
    'H\\coloneq \\mathrm{READ\\_HSV\\_HUE}\\left(\\text{"C:\\\\pics\\\\two.bmp"}\\right)', 'H=',
    'S\\coloneq \\mathrm{READWAV}\\left(\\text{"beep.wav"}\\right)', 'S=',
  ];
  ws.regions = lines.map((l, i) => ({ id: `c${i}`, left: 60, top: 40 + i * 40 - 8, alignX: 60, alignY: 40 + i * 40, disabled: false, content: readRegion(l) }));
  await page.evaluate((t) => (window as any).mathmath.load('convert.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await sleep(100);
  const bar = () => page.evaluate(() => {
    const b = document.getElementById('convert-bar')!;
    return { shown: !b.hidden, text: b.textContent ?? '', button: !b.querySelector('button')!.hidden };
  });
  const before = await bar();
  const note = await page.evaluate(() => document.querySelector<HTMLElement>('[data-id="c0"]')?.title ?? '');
  check('a Mathcad file function is grayed, its note naming MathMath\'s, and the bar offers to convert', before.shown && /readImage\("name"\)/.test(note) && before.text.includes('Convert changes READRGB') && before.text.includes('READWAV (attach beep.wav first'), { before, note });
  // A 2 × 1 bitmap, red then (10, 200, 90), and four 16-bit samples.
  const bmp = Buffer.alloc(54 + 8);
  bmp.write('BM', 0); bmp.writeUInt32LE(62, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(2, 18); bmp.writeInt32LE(1, 22);
  bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28); bmp.writeUInt32LE(8, 34);
  Buffer.from([0, 0, 255, 90, 200, 10, 0, 0]).copy(bmp, 54);
  const wav = Buffer.alloc(44 + 8);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + 8, 4); wav.write('WAVE', 8); wav.write('fmt ', 12); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(8, 40);
  [0, 1000, -32768, 32767].forEach((v, i) => wav.writeInt16LE(v, 44 + i * 2));
  await page.evaluate((b, w) => (window as any).mathmath.doc.attach([{ name: 'two.bmp', mime: 'image/bmp', data: b }, { name: 'beep.wav', mime: 'audio/wav', data: w }]), bmp.toString('base64'), wav.toString('base64'));
  await idle(page);
  await sleep(150);
  const ready = await bar();
  await page.click('#convert-bar button');
  await idle(page);
  await sleep(150);
  const s = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  const has = (start: string, bit: string) => s.some((x) => x.startsWith(start) && x.includes(bit));
  const after = await bar();
  check('Convert changes them all to MathMath\'s, with Mathcad\'s numbers', ready.button && ready.text.includes('READ_HSV_HUE and READWAV to MathMath') && !after.shown
    && s.some((x) => x.startsWith('P:=readImage("two.bmp")')) && has('P=', '25510') && has('H=', '0145.263') && has('S=', '01×103−3.277×1043.277×104'), s);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await idle(page);
  await sleep(100);
  const undone = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  check('Undo puts the Mathcad calls back', undone.some((x) => x.startsWith('P:=READRGB')) && (await bar()).shown, undone);
  await page.close();
}

// Comparisons and Boolean operators, with Mathcad's keys and from the Boolean menu.
{
  const page = await fresh();
  await type(page, 72, 60, 'x:3');
  const key = (code: string, shift = false) => ({ press: code, ctrl: true, shift });
  await type(page, 72, 120, 'x>1', key('Digit7', true), 'x<5=');
  await type(page, 72, 180, 'x', key('Digit0'), '4', key('Digit6', true), 'x=');
  await type(page, 72, 240, key('Digit1', true), '(x', key('Digit5', true), '0)=');
  await clickAt(page, 300, 120);
  await keys(page, 'x>5');
  const menu = await page.$$eval('details.menu > summary', (els) => els.map((e) => e.textContent));
  await page.evaluate(() => {
    const m = [...document.querySelectorAll<HTMLDetailsElement>('details.menu')].find((d) => d.querySelector('summary')!.textContent === 'Boolean')!;
    m.open = true;
    [...m.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Or'))!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await keys(page, 'x<5=');
  await page.keyboard.press('Escape');
  const s = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  check('Boolean keys and menu type ∧, ≥, ∨, ¬ and ⊕', menu.includes('Boolean')
    && s.some((x) => x === 'x>1∧x<5=1') && s.some((x) => x === 'x≥4∨x=1') && s.some((x) => x === '¬(x⊕0)=0') && s.some((x) => x === 'x>5∨x<5=1'), s);
  await page.close();
}

// Vector calculus from the ∇ menu: ∇ before a call, ∂/∂x typed twice showing as one, and a hat making î.
{
  const page = await fresh();
  const del = (start: string) => page.evaluate((start) => {
    const m = [...document.querySelectorAll<HTMLDetailsElement>('details.menu')].find((d) => d.querySelector('summary')!.textContent === '∇')!;
    m.open = true;
    [...m.querySelectorAll('button')].find((b) => b.textContent!.startsWith(start))!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }, start);
  await type(page, 72, 60, 'f(x,y', R, ':x^2', R, '*y');
  await type(page, 72, 110, 'x:1');
  await type(page, 160, 110, 'y:2');
  await clickAt(page, 72, 160);
  await del('Gradient');
  await keys(page, 'f(1,2)=');
  await page.keyboard.press('Escape');
  await clickAt(page, 72, 230);
  await del('Partial derivative');
  await keys(page, 'x');
  await page.keyboard.press('Tab');
  await del('Partial derivative');
  await keys(page, 'y');
  await page.keyboard.press('Tab');
  await keys(page, 'f(x,y)=');
  await page.keyboard.press('Escape');
  await clickAt(page, 72, 300);
  await keys(page, '3*');
  await del('Hat');
  await keys(page, 'i');
  await page.keyboard.press('ArrowRight');
  await keys(page, '+');
  await del('Hat');
  await keys(page, 'k');
  await page.keyboard.press('ArrowRight');
  await keys(page, '=');
  await page.keyboard.press('Escape');
  const s = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  const ws = await model(page);
  // ∂/∂x of ∂/∂y shows as one, ∂²/∂x∂y; î shows as a dotless i under a hat.
  check('the ∇ menu types ∇f, ∂/∂x and î, and they calculate', ws.regions.every((r: any) => r.content.k !== 'draft')
    && s.includes('∇f(1,2)=(41)') && s.includes('∂x∂y∂2f(x,y)=2') && s.includes('3⋅ı^+k^=⎝⎛301⎠⎞'), s);
  await page.close();
}

// ∇ on an expression, with its variables typed below ∇ from the menu: the gradient and the Laplacian by =, and the
// gradient exactly by →.
{
  const page = await fresh();
  const del = (start: string) => page.evaluate((start) => {
    const m = [...document.querySelectorAll<HTMLDetailsElement>('details.menu')].find((d) => d.querySelector('summary')!.textContent === '∇')!;
    m.open = true;
    [...m.querySelectorAll('button')].find((b) => b.textContent!.startsWith(start))!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }, start);
  await type(page, 72, 60, 'x:1');
  await type(page, 160, 60, 'y:2');
  await clickAt(page, 72, 120);
  await del('Gradient of an expression');
  await keys(page, 'x,y');
  await page.keyboard.press('Tab');
  await keys(page, 'x^2');
  await page.keyboard.press('ArrowRight');
  await keys(page, '*y=');
  await page.keyboard.press('Escape');
  await clickAt(page, 72, 190);
  await del('Gradient of an expression');
  await keys(page, 'x,y');
  await page.keyboard.press('Tab');
  await keys(page, '^2');
  await page.keyboard.press('ArrowRight');
  await keys(page, 'x^2');
  await page.keyboard.press('ArrowRight');
  await keys(page, '*y=');
  await page.keyboard.press('Escape');
  await clickAt(page, 72, 260);
  await del('Gradient of an expression');
  await keys(page, 'x,y');
  await page.keyboard.press('Tab');
  await keys(page, 'x^2');
  await page.keyboard.press('ArrowRight');
  await keys(page, '*y');
  await page.keyboard.down('Control');
  await page.keyboard.press('Period');
  await page.keyboard.up('Control');
  await sleep(60);
  // Clicking away, not Escape: Escape stops a calculation under way.
  await clickAt(page, 400, 700);
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.region')].every((e) => !/→\s*$/.test(e.innerText.trim())), { timeout: 60000 }).catch(() => {});
  await idle(page);
  const s = (await shown(page)).map((x) => x.replace(/[\s​]/g, ''));
  const ws = await model(page);
  const latex = ws.regions.map((r: any) => JSON.stringify(r.content));
  check('the ∇ menu types ∇ with its variables below it, and ∇ₓ,ᵧ x²·y = (4, 1)', s.some((x) => x.includes('=(41)')) && latex.some((l: string) => l.includes('"op":"gradient"') && l.includes('"name":"y"}]')), { s, latex });
  check('∇ₓ,ᵧ² x²·y = 4, typed with ^2 after the names', s.some((x) => x.endsWith('=4')), s);
  check('∇ₓ,ᵧ x²·y → gives the exact gradient (2xy, x²)', s.some((x) => x.includes('→') && x.includes('2⋅x⋅y')), s);
  await page.close();
}

// Limits: a worksheet asking for a huge array says so at once, and the page carries on.
{
  const page = await fresh();
  const t = Date.now();
  await type(page, 72, 60, 'x:0;10^9');
  await type(page, 72, 100, 'x=');
  await type(page, 72, 140, 'identity(100000)=');
  await type(page, 72, 180, '2+2=');
  const s = (await shown(page)).map((x) => x.replace(/[\s\u200b]/g, ''));
  const reasons = await page.evaluate(() => [...(window as any).mathmath.doc.outcomes.values()].map((o: any) => o.error).filter(Boolean));
  check('huge ranges and arrays are refused at once, and the page carries on', Date.now() - t < 15000 && s.includes('2+2=4')
    && reasons.some((r: string) => r.includes('gives 1,000,000,001 values')) && reasons.some((r: string) => r.includes('at most 10,000,000 elements')), { s, reasons });
  await page.close();
}

// Examples: the gallery, from the splash, the toolbar and Help, and every example opens and calculates cleanly.
{
  const page = await fresh(true);
  await page.evaluate(() => localStorage.removeItem('mathmath.splash'));
  await page.reload();
  await page.waitForFunction('!!window.mathmath');
  await sleep(100);
  await page.click('#splash .try');
  await page.waitForFunction(() => document.querySelectorAll('#examples [data-slug]').length > 0, { timeout: 5000 }).catch(() => {});
  const gallery = () => page.evaluate(() => ({
    splash: !document.getElementById('splash')!.hidden,
    open: !document.getElementById('examples')!.hidden,
    slugs: [...document.querySelectorAll<HTMLElement>('#examples [data-slug]')].map((b) => b.dataset.slug!),
    focus: (document.activeElement as HTMLElement | null)?.dataset?.slug ?? '',
  }));
  const built = buildAll();
  let g = await gallery();
  check('Try an example on the splash closes it and opens the gallery, listing every example', !g.splash && g.open && JSON.stringify(g.slugs) === JSON.stringify(built.map((b) => b.slug)), g);
  check('the first example has focus', g.focus === built[0]?.slug, g.focus);
  await page.keyboard.press('Escape');
  await sleep(60);
  check('Esc closes the gallery', !(await gallery()).open);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === 'Help')!.click());
  await sleep(60);
  await page.evaluate(() => (document.querySelector('#help-panel [data-examples]') as HTMLElement).click());
  await sleep(60);
  check('Examples in Help opens it', (await gallery()).open);
  await page.keyboard.press('Escape');
  for (const b of built) {
    await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((x) => x.textContent === 'Examples')!.click());
    await page.waitForSelector(`#examples [data-slug="${b.slug}"]`, { timeout: 5000 });
    await page.click(`#examples [data-slug="${b.slug}"]`);
    await page.waitForFunction((t) => (window as any).mathmath.doc.name === t, { timeout: 5000 }, b.title).catch(() => {});
    await idle(page);
    // Symbolic answers come from the algebra engine, which loads on first use.
    if (b.symbolic) await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.region')].every((e) => !/→\s*$/.test(e.innerText.trim())), { timeout: 60000 }).catch(() => {});
    const r = await page.evaluate(() => ({
      name: (window as any).mathmath.doc.name as string,
      dirty: (window as any).mathmath.doc.dirty as boolean,
      regions: document.querySelectorAll('.region').length,
      errors: [...document.querySelectorAll<HTMLElement>('.region.error, .region.stale')].map((e) => [e.dataset.id!, e.title]),
    }));
    const unexpected = r.errors.filter(([id]) => !b.sheet.expectedErrors.has(id!));
    check(`example ${b.slug} opens and calculates with no errors but its own`, r.name === b.title && !r.dirty && r.regions === b.sheet.ws.regions.length + b.sheet.ws.texts.length && unexpected.length === 0 && r.errors.length === b.sheet.expectedErrors.size, r);
    if (b.slug === 'spectrum') {
      // Its time plots end at a typed 0.2·s, shown in the axis's unit as the fitted limits are.
      const ends = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region.plot [data-slot="xmax"]')].slice(0, 1).map((e) => [e.innerText.trim(), e.querySelector('.typed') !== null]));
      check('a typed axis limit with a unit shows as a number in the axis unit', JSON.stringify(ends) === '[["0.2",true]]', ends);
    }
    if (b.slug === 'earth') {
      const s = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.region')].map((e) => e.innerText.replace(/\s+/g, '')).find((t) => t.includes('Apollo_17.jpg')));
      check('a string shows straight quotes', s === 'file:="The_Earth_seen_from_Apollo_17.jpg"', s);
    }
  }
  await page.close();
}

// Regions stay where they are: editing one moves nothing below it, unless it grows into what's below.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const at = (id: string, top: number, latex: string) => ({ id, left: 72, top, alignX: 72, alignY: top + 8, disabled: false, content: readRegion(latex) });
  ws.regions.push(at('1', 72, 'a\\coloneq 3'), at('2', 100, 'b\\coloneq a+1'), at('3', 220, 'b='));
  ws.texts.push({ id: '4', left: 72, top: 150, width: 200, height: 14, text: 'A note below' });
  await page.evaluate((t) => (window as any).mathmath.load('e.mathmath', t), saveWorksheet(ws));
  await idle(page);
  const tops = async () => {
    const m = await model(page);
    return Object.fromEntries([...m.regions, ...m.texts].map((r: { id: string; top: number }) => [r.id, r.top])) as Record<string, number>;
  };
  const edit = async (id: string, keysTyped: string, backspaces = 0) => {
    const box = await page.evaluate((i) => { const r = document.querySelector<HTMLElement>(`#sheet [data-id="${i}"]`)!.getBoundingClientRect(); return { x: r.right - 2, y: r.top + r.height / 2 }; }, id);
    await page.mouse.click(box.x, box.y);
    await sleep(150);
    await page.keyboard.press('End');
    for (let n = 0; n < backspaces; n++) await page.keyboard.press('Backspace');
    await keys(page, keysTyped);
    await page.keyboard.press('Escape');
    await idle(page);
  };
  const t0 = await tops();
  await edit('1', '4', 1);
  const t1 = await tops();
  check('changing a value moves nothing on the sheet', JSON.stringify(t1) === JSON.stringify(t0) && (await model(page)).regions[0].content.value?.v === 4, [t0, t1]);
  const note = await page.evaluate(() => { const r = document.querySelector<HTMLElement>('#sheet [data-id="4"]')!.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; });
  await page.mouse.click(note.x, note.y);
  await sleep(150);
  await page.mouse.click(note.x + 400, note.y + 300);
  await page.keyboard.press('Escape');
  await idle(page);
  const afterText = await tops();
  check('clicking into text and out moves nothing', Object.keys(t0).every((k) => afterText[k] === t0[k]), { afterText, model: JSON.stringify((await model(page)).regions.filter((r: { id: string }) => !(r.id in t0))).slice(0, 300), texts: JSON.stringify((await model(page)).texts.filter((r: { id: string }) => !(r.id in t0))).slice(0, 200) });
  // Nested fractions make the first region tall enough to reach the next one.
  await edit('1', '/2/3/5/7');
  const t2 = await tops();
  const grown = await page.evaluate(() => { const e = document.querySelector<HTMLElement>('#sheet [data-id="1"]')!; return e.offsetTop + e.offsetHeight; });
  const second = await page.evaluate(() => document.querySelector<HTMLElement>('#sheet [data-id="2"]')!.offsetTop);
  const d = t2['2']! - t0['2']!;
  check('growing into a region moves the ones below just clear of it, together', d > 0 && second >= grown && t2['3']! - t0['3']! === d && t2['4']! - t0['4']! === d && t2['1'] === t0['1'], { t0, t2, grown, second });
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await idle(page);
  check('one undo puts the edit and the move back', JSON.stringify(await tops()) === JSON.stringify(t0), await tops());
  await page.close();
}

// Printing: one PDF page per sheet page, sized from the worksheet.
{
  const page = await fresh();
  await type(page, 72, 72, 'x:1');
  await page.evaluate(() => document.getElementById('desk')!.scrollTo(0, 500));
  await type(page, 72, 900, 'x+1=');
  const pages = await page.evaluate(() => document.getElementById('sheet')!.getBoundingClientRect().height / (96 / 72) / 792);
  await idle(page);
  check('there is always a page to click on past the last one', pages === 3, pages);
  check('regions land past the first page', (await model(page)).regions[1]?.alignY === 900, (await model(page)).regions[1]);
  check('page breaks are drawn', (await page.evaluate(() => document.querySelectorAll('.pagebreak').length)) === 2);
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const count = (Buffer.from(pdf).toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  check('printing gives two pages', count === 2, count);
  if (shots) writeFileSync(`${shots}/print.pdf`, pdf);
  await page.close();
}

// A loop typed from the toolbar has a body: ] there adds a line to the loop, not to the program around it.
{
  const page = await fresh();
  const button = (t: string) => page.evaluate((t) => {
    const b = [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((x) => x.textContent === t)!;
    b.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    b.click();
  }, t);
  await clickAt(page, 72, 72);
  await keys(page, 'f(n):]s{0]');
  await button('for');
  await keys(page, 'i');
  await page.keyboard.press('Tab');
  await keys(page, '1..n');
  await page.keyboard.press('Tab');
  await keys(page, 's{s+i]t{s');
  await page.keyboard.press('Tab');
  await keys(page, 's');
  await page.keyboard.press('Escape');
  await sleep(100);
  await type(page, 72, 200, 'f(4)=');
  const m = await model(page);
  const body = m.regions[0].content.value?.body ?? [];
  check('] in a for loop\'s body adds a line to the loop', body.length === 3 && body[1].k === 'for' && body[1].body.body.length === 2, m.regions[0].content);
  check('and the loop runs both lines', (await shown(page)).join('|').replace(/[\s​]/g, '').includes('f(4)=10'), await shown(page));
  await page.close();
}

// Examples by address, and the words the page carries before any script: the splash, written in by the build.
{
  const built = buildAll();
  const raw = readFileSync('dist/index.html', 'utf8');
  const words = raw.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  check('the page as served says what MathMath is, with no script run', /Write math the way you would on paper/.test(words) && /Click on the paper and type/.test(words) && /© 2026 Pelican Labs, LLC/.test(words), words.slice(0, 200));
  const links = [...raw.matchAll(/<a class="example-link" data-slug="([^"]+)" href="\/\?example=([^"]+)"/g)];
  const featured = built.filter((b) => b.featured);
  check('it links the featured examples by their addresses, with their titles and summaries, and then all of them', featured.length === 6 && links.length === featured.length && links.every((m, i) => m[1] === featured[i]!.slug && m[2] === featured[i]!.slug)
    && featured.every((b) => raw.includes(b.title.replace(/&/g, '&amp;')) && raw.includes(b.summary.replace(/&/g, '&amp;'))) && raw.includes(`<a class="all-examples" data-gallery href="/?examples">All ${built.length} examples →</a>`), links.map((m) => m[1]));
  check('the script that hides it, when it isn\'t wanted, comes first, before the page is drawn', raw.indexOf('<script src="/boot.js"></script>') > 0 && raw.indexOf('<script src="/boot.js"></script>') < raw.indexOf('<link rel="stylesheet"') && raw.indexOf('<script src="/boot.js"></script>') < raw.indexOf('id="splash"'));

  // With no script, and with it, a first visit reads the same.
  const noScript = await browser.newPage();
  await noScript.setJavaScriptEnabled(false);
  await noScript.goto(url);
  const without = await noScript.evaluate(() => {
    const s = document.getElementById('splash')!;
    return { shown: getComputedStyle(s).display !== 'none', text: (s.querySelector('.card') as HTMLElement).innerText };
  });
  await noScript.close();
  const page = await fresh(true);
  await page.evaluate(() => localStorage.removeItem('mathmath.splash'));
  await page.reload();
  await page.waitForFunction('!!window.mathmath');
  const withScript = await page.evaluate(() => {
    const s = document.getElementById('splash')!;
    return { shown: !s.hidden && getComputedStyle(s).display !== 'none', text: (s.querySelector('.card') as HTMLElement).innerText, count: document.querySelectorAll('#splash').length };
  });
  // The one line that differs: with no script, that it needs one, in place of how to start.
  const needs = /\n*MathMath runs in the browser, so it needs JavaScript turned on to calculate\.\n*/;
  const start = /\n*Click on the paper and type\. F1 opens help any time\.\n*/;
  const scriptless = without.text.replace(needs, '\n\n');
  const scripted = withScript.text.replace(start, '\n\n');
  check('with a script, the app takes over the same splash: one, showing the same words but for how to start', without.shown && withScript.shown && withScript.count === 1
    && needs.test(without.text) && !start.test(without.text) && start.test(withScript.text) && scriptless.replace(/\s+/g, ' ') === scripted.replace(/\s+/g, ' '),
    { without: scriptless.slice(0, 300), with: scripted.slice(0, 300) });

  // Tab reaches the example links; Enter on one opens it here, with its name in the address.
  let reached = false;
  for (let i = 0; i < 12 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.classList.contains('example-link') ?? false);
  }
  check('Tab moves through the splash to its example links', reached);
  // It fits a 1366 × 768 screen with nothing to scroll, as it did before it carried examples.
  await page.setViewport({ width: 1366, height: 768 });
  await sleep(100);
  const fits = await page.evaluate(() => {
    const c = document.querySelector('#splash .card') as HTMLElement;
    return { scroll: c.scrollHeight, client: c.clientHeight };
  });
  check('the splash fits a 1366 × 768 screen without a scrollbar', fits.scroll <= fits.client, fits);
  await page.setViewport({ width: 1000, height: 1200 });
  if (reached) {
    const slug = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.slug!);
    await page.keyboard.press('Enter');
    await page.waitForFunction((t) => (window as any).mathmath.doc.name === t, { timeout: 5000 }, built.find((b) => b.slug === slug)!.title).catch(() => {});
    const r = await page.evaluate(() => ({ name: (window as any).mathmath.doc.name, search: location.search, splash: !document.getElementById('splash')!.hidden, loads: performance.getEntriesByType('navigation').length }));
    check('Enter on an example\'s link opens it in place, without loading the page again, its name in the address', r.name === built.find((b) => b.slug === slug)!.title && r.search === `?example=${slug}` && !r.splash, r);
  }
  // All of them: the gallery, as the toolbar opens it; and ?examples, as a page with no script links to it.
  await page.click('#toolbar .version');
  await page.waitForSelector('#splash:not([hidden]) a.all-examples');
  await page.click('#splash a.all-examples');
  await sleep(150);
  const all = await page.evaluate(() => ({ gallery: !document.getElementById('examples')!.hidden, splash: !document.getElementById('splash')!.hidden, href: location.href }));
  check('All examples on the splash opens the gallery, in place', all.gallery && !all.splash && !all.href.includes('?examples'), all);
  await page.keyboard.press('Escape');
  // Another sheet takes its name out of the address; a gallery pick puts it in.
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === 'New')!.click());
  await sleep(100);
  check('a new sheet clears the example from the address', await page.evaluate(() => location.search === ''));
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((b) => b.textContent === 'Examples')!.click());
  await page.waitForSelector('#examples [data-slug="beam"]', { timeout: 5000 });
  await page.click('#examples [data-slug="beam"]');
  await page.waitForFunction(() => location.search === '?example=beam', { timeout: 5000 }).catch(() => {});
  check('an example picked from the gallery puts its name in the address', await page.evaluate(() => location.search === '?example=beam'));
  await page.close();

  /** Opens the app at an address, the splash on, as for a first visit, and says what opened. */
  const open = async (address: string, onRequest?: (r: import('puppeteer-core').HTTPRequest) => boolean, splashOff = false) => {
    const p = await browser.newPage();
    const alerts: string[] = [];
    p.on('pageerror', (e) => problems.push(`page error: ${String((e as Error).stack ?? e).slice(0, 300)}`));
    p.on('dialog', (d) => {
      alerts.push(d.message());
      void d.accept();
    });
    await p.evaluateOnNewDocument(`try { localStorage.setItem('mathmath.offline', 'off'); ${splashOff ? "localStorage.setItem('mathmath.splash', 'off')" : "localStorage.removeItem('mathmath.splash')"} } catch {}`);
    // Whether the splash was marked hidden when the page drew it, before the app ran.
    await p.evaluateOnNewDocument(`new MutationObserver((_, o) => { if (document.getElementById('splash')) { window.__splashOff = document.documentElement.classList.contains('splash-off'); o.disconnect(); } }).observe(document, { childList: true, subtree: true });`);
    await p.evaluateOnNewDocument('globalThis.__name = (f) => f;');
    if (onRequest) {
      await p.setRequestInterception(true);
      p.on('request', (r) => {
        if (!onRequest(r)) void r.continue();
      });
    }
    let opened = 0;
    await p.exposeFunction('__opened', () => opened++);
    await p.goto(`${url}${address}`);
    await p.waitForFunction('!!window.mathmath');
    await p.evaluate(() => {
      const doc = (window as any).mathmath.doc;
      const replace = doc.replace.bind(doc);
      doc.replace = (...a: unknown[]) => {
        (window as any).__opened();
        return replace(...a);
      };
    });
    await sleep(800);
    const r = await p.evaluate(() => ({
      name: (window as any).mathmath.doc.name as string, href: location.href, splash: !document.getElementById('splash')!.hidden,
      off: (window as any).__splashOff as boolean, status: document.getElementById('toolbar')!.innerText,
    }));
    await p.close();
    return { ...r, alerts, opened };
  };
  let r = await open('?example=wall');
  check('?example= opens that example, not the splash, which never showed', r.name === 'Heat loss through a wall' && !r.splash && r.off && r.href === `${url}?example=wall`, r);
  r = await open('#example=matching');
  check('#example=, as older links have it, opens it too, the address rewritten as ?example=', r.name === 'Matching an antenna' && !r.splash && r.off && r.href === `${url}?example=matching`, r);
  r = await open('?example=wall#example=wall');
  check('a link with both forms opens the example once, the # gone before anything else can read it', r.name === 'Heat loss through a wall' && r.href === `${url}?example=wall` && r.opened === 0, r);
  r = await open('', undefined, true);
  check('turned off, the splash is hidden before the page is drawn, and stays closed', r.off && !r.splash && r.name === 'Untitled', r);
  r = await open('');
  check('on a first visit it isn\'t hidden: the page and the app show it', r.off === false && r.splash, r);
  {
    const p = await fresh(true);
    await p.goto(`${url}?examples`);
    await p.waitForFunction('!!window.mathmath');
    await sleep(500);
    const g = await p.evaluate(() => ({ gallery: !document.getElementById('examples')!.hidden, splash: !document.getElementById('splash')!.hidden, href: location.href, off: document.documentElement.classList.contains('splash-off') }));
    check('?examples opens the gallery rather than the splash, and leaves the address plain', g.gallery && !g.splash && g.href === url && !g.off, g);
    await p.close();
  }
  r = await open('?example=no-such-example');
  check('a name that isn\'t an example opens the app as usual, with the splash, and says so', r.name === 'Untitled' && r.splash && r.href === url && /no example named “no-such-example”/.test(r.status), r);
  r = await open('?example=%3Cscript%3E');
  check('nor does a name that couldn\'t be one', r.name === 'Untitled' && r.splash && r.href === url, r);

  // An example newer than this copy: the server's list has it, so it comes from the server.
  const index = readFileSync('dist/examples/index.json', 'utf8');
  const newer = JSON.stringify([...JSON.parse(index), { slug: 'brand-new', title: 'Brand new', summary: 'Newer than this copy.' }]);
  const sheet = readFileSync('dist/examples/beam.mathmath', 'utf8');
  // The app asks for the list twice: the one this copy came with, then the server's, straight from the network.
  let asked = 0;
  r = await open('?example=brand-new', (req) => {
    if (req.url() === `${url}examples/index.json`) {
      void req.respond({ status: 200, contentType: 'application/json', body: asked++ === 0 ? index : newer });
      return true;
    }
    if (req.url() === `${url}examples/brand-new.mathmath`) {
      void req.respond({ status: 200, contentType: 'text/plain', body: sheet });
      return true;
    }
    return false;
  });
  check('an example newer than this copy comes from the server', r.name === 'Brand new' && r.href === `${url}?example=brand-new`, r);
  // And with no server to ask, it says plainly that it may come with a newer version.
  asked = 0;
  r = await open('?example=brand-new', (req) => {
    if (req.url() === `${url}examples/index.json` && asked++ > 0) {
      void req.abort('internetdisconnected');
      return true;
    }
    return false;
  });
  check('offline, one this copy doesn\'t have says it may come with a newer version', r.name === 'Untitled' && r.splash && r.alerts.length === 1 && /may come with a newer version/.test(r.alerts[0]!), r);
}

// Sharing: a link with a gist opens its worksheet, read from GitHub (stood in for here), and Share makes the link.
{
  const ID = 'aa5a315d61ae9438b18d0123456789ab';
  const ws = emptyWorksheet();
  const at = (id: string, top: number, latex: string) => ({ id, left: 72, top, alignX: 72, alignY: top + 8, disabled: false, content: readRegion(latex) });
  ws.regions.push(at('1', 72, 'a\\coloneq 6'), at('2', 100, 'a\\cdot 7='));
  // A hostile sheet's attempts: markup in a text, a plot title and a trace's style. None may run or reach the network.
  ws.texts.push({ id: '3', left: 72, top: 140, width: 300, height: 14, text: '<img src=x onerror="window.__pwned=1">' });
  ws.regions.push({ id: '4', left: 72, top: 180, alignX: 72, alignY: 188, disabled: false,
    content: { k: 'plot', x: readTex('a'), ys: [readTex('a')], xAxis: autoAxis(), yAxis: autoAxis(), markers: true, width: 200, height: 140,
      title: '<svg onload="window.__pwned=2">', traces: [{ color: '#000" onmouseover="window.__pwned=3" x="', weight: 2 }] } });
  const gistBody = JSON.stringify({ owner: { login: 'someone' }, html_url: `https://gist.github.com/someone/${ID}`, files: { 'shared sheet.mathmath': { filename: 'shared sheet.mathmath', content: saveWorksheet(ws), size: 1 } } });
  const page = await browser.newPage();
  page.on('pageerror', (e) => problems.push(`page error: ${String((e as Error).stack ?? e).slice(0, 300)}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text().slice(0, 200)}`);
  });
  page.on('dialog', (d) => void d.accept());
  await page.evaluateOnNewDocument("try { localStorage.setItem('mathmath.offline', 'off') } catch {}");
  const away: string[] = [];
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    const u = r.url();
    if (u.startsWith(url) || u.startsWith('data:') || u.startsWith('blob:')) return void r.continue();
    if (u === `https://api.github.com/gists/${ID}`) {
      return void r.respond({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: gistBody });
    }
    if (r.method() === 'OPTIONS') return void r.respond({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    away.push(u);
    void r.abort();
  });
  await page.evaluateOnNewDocument('globalThis.__name = (f) => f;');
  // The splash is on, as for a first visit: a link opens the worksheet instead.
  await page.goto(`${url}?gist=${ID}`);
  await page.waitForFunction('!!window.mathmath');
  await page.waitForFunction(() => (window as any).mathmath.doc.name === 'shared sheet', { timeout: 5000 }).catch(() => {});
  await idle(page);
  // Hover the plot's trace, which a hostile style would have hooked.
  const trace = await page.$('.region.plot svg path, .region.plot svg circle');
  if (trace) await trace.hover();
  await sleep(200);
  const r = await page.evaluate(() => ({
    name: (window as any).mathmath.doc.name as string,
    dirty: (window as any).mathmath.doc.dirty as boolean,
    splash: !document.getElementById('splash')!.hidden,
    answer: [...document.querySelectorAll<HTMLElement>('.region')].map((e) => e.innerText.replace(/[\s\u200b]/g, '')).find((t) => t.endsWith('=42')),
    bar: document.getElementById('shared-bar')!.hidden ? null : document.getElementById('shared-bar')!.innerText.replace(/\s+/g, ' '),
    link: document.querySelector<HTMLAnchorElement>('#shared-bar a')?.href,
    pwned: (window as any).__pwned ?? null,
    injected: document.querySelectorAll('#sheet img[src="x"], #sheet svg svg[onload], #sheet [onmouseover]').length,
  }));
  check('a link with a gist opens its worksheet instead of the splash, and calculates', r.name === 'shared sheet' && !r.dirty && !r.splash && r.answer === 'a⋅7=42', r);
  check('the bar says who shared it and links to the gist', r.bar === 'Shared on GitHub by someone. The gist and its comments' && r.link === `https://gist.github.com/someone/${ID}`, r);
  check('nothing in a shared worksheet runs or reaches the network', r.pwned === null && r.injected === 0 && away.length === 0, { r, away });
  // Share: the dialog copies the worksheet and turns a gist's address into the link.
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((x) => x.textContent === 'Share')!.click());
  await page.click('#share .copy-sheet');
  await page.waitForFunction(() => document.querySelector('#share .note')!.textContent !== '', { timeout: 3000 }).catch(() => {});
  const copied = await page.evaluate(() => ({ note: document.querySelector('#share .note')!.textContent, inside: document.getElementById('share')!.contains(document.activeElement) }));
  check('Copy the worksheet says it copied, and the keys stay in the dialog', copied.note === 'Copied.' && copied.inside, copied);
  await page.type('#share .gist', `https://gist.github.com/someone/${ID}`);
  const link = await page.evaluate(() => ({ shown: !document.querySelector<HTMLElement>('#share .link-row')!.hidden, value: document.querySelector<HTMLInputElement>('#share .link')!.value }));
  check('Share makes the link from a gist\'s address', link.shown && link.value === `${url}?gist=${ID}`, link);
  await page.type('#share .address', 'https://example.com/a.mathmath');
  await page.keyboard.press('Enter');
  const refused = await page.evaluate(() => ({ open: !document.getElementById('share')!.hidden, status: document.querySelector('#share .status')!.textContent }));
  check('the open box takes only gists', refused.open && refused.status === 'That isn\'t a gist or a link to one.' && away.length === 0, { refused, away });
  await page.keyboard.press('Escape');
  // New replaces it: the bar goes, and the address loses the gist, so reloading doesn't bring it back.
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar button')].find((x) => x.textContent === 'New')!.click());
  const after = await page.evaluate(() => ({ bar: document.getElementById('shared-bar')!.hidden, search: location.search }));
  check('New drops the shared bar and the gist from the address', after.bar && after.search === '', after);
  await page.close();
}

// A surface plot with more drawn over it: a marked point, arrows on the surface, one that can't be drawn, one in other
// units; Format → Contour lines below a surface, and undo.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const lines = ['f\\left(x,y\\right)\\coloneq x\\cdot e^{-x^{2}-y^{2}}', 'P\\coloneq \\begin{pmatrix}0.7\\\\0\\\\f\\left(0.7,0\\right)\\end{pmatrix}',
    'X\\coloneq \\begin{pmatrix}0\\\\0.5\\end{pmatrix}', 'A\\coloneq \\begin{pmatrix}X\\\\X\\\\X\\\\X\\\\X\\\\X\\end{pmatrix}', 'L\\coloneq \\begin{pmatrix}1\\\\1\\\\1\\end{pmatrix}\\cdot \\mathrm{m}'];
  ws.regions = lines.map((l, i) => ({ id: `m${i}`, left: 60, top: 40 + i * 50 - 8, alignX: 60, alignY: 40 + i * 50, disabled: false, content: readRegion(l) }));
  ws.regions.push({ id: 'p', left: 60, top: 300, alignX: 60, alignY: 300, disabled: false, content: {
    k: 'plot', x: null, ys: ['f', 'P', 'A', 'q', 'L'].map((e) => readTex(e)), markers: false, width: 300, height: 240, view: 'surface',
    xAxis: { ...autoAxis(), min: readTex('-2'), max: readTex('2') }, yAxis: { ...autoAxis(), min: readTex('-2'), max: readTex('2') },
  } as never });
  await page.evaluate((t) => (window as any).mathmath.load('layers.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await sleep(150);
  const look = () => page.evaluate(() => {
    const el = document.querySelector('[data-id="p"]')!;
    return {
      points: el.querySelectorAll('.point3d').length, problems: [...el.querySelectorAll('.layer-problem')].map((x) => x.textContent),
      // The first arrow has length 0, so it's a dot.
      arrows: [...el.querySelectorAll<SVGPathElement>('.plot-svg path')].filter((x) => x.getAttribute('stroke') === '#1baf7a').length
        + [...el.querySelectorAll('.plot-svg circle')].filter((x) => x.getAttribute('fill') === '#1baf7a').length,
      floor: el.querySelectorAll('.floor-contour').length, whole: !el.querySelector('.plot-problem'),
      on: (window as any).mathmath.doc.ws.regions.find((r: any) => r.id === 'p').content.floorContours,
    };
  });
  const before = await look();
  check('a surface plot draws a marked point and arrows over the surface, in the series colors', before.whole && before.points === 1 && before.arrows === 2, before);
  check('an expression that can\'t be drawn says why, and so does one in other units, while the rest draw',
    JSON.stringify(before.problems) === JSON.stringify(['Expression 4: q isn\'t defined', 'Expression 5: Its heights are in other units than the first\'s']), before.problems);
  const b = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('[data-id="p"]')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 3 };
  });
  await page.mouse.click(b.x, b.y);
  await sleep(80);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === 'Contour lines below a surface')!.click());
  await sleep(150);
  const floored = await look();
  check('Format → Contour lines below a surface draws them on the floor, calculating nothing new', floored.on === true && floored.floor > 20 && floored.points === 1, floored);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(150);
  const undone = await look();
  check('and undo takes them away', undone.on === undefined && undone.floor === 0, undone);
  // To a contour plot and back: the layers come back without calculating again.
  for (const kind of ['Contour plot', 'Surface plot (3-D)']) {
    await page.mouse.click(b.x, b.y);
    await sleep(80);
    await page.evaluate((k) => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === k)!.click(), kind);
    await sleep(150);
  }
  const switched = await look();
  check('switching to a contour plot and back keeps the point and arrows', switched.points === 1 && switched.arrows === 2 && switched.problems.length === 2, switched);
  await page.close();
}

// Text styles: Format → Heading, Italic, Text color… and Plain text while typing in a text, undo, and a file's styles held in range.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  ws.texts = [
    { id: 't1', left: 72, top: 80, width: 0, height: 0, text: 'Vector calculus' },
    { id: 't2', left: 72, top: 140, width: 0, height: 0, text: 'From a file', style: { size: 4000, color: 'red;background:url(https://example.com/x)', bold: 'yes' } as never },
  ];
  await page.evaluate((t) => (window as any).mathmath.load('styles.mathmath', t), saveWorksheet(ws));
  await sleep(100);
  // How the first word looks, from the element holding it.
  const css = (id: string) => page.evaluate((i) => {
    const el = document.querySelector<HTMLElement>(`[data-id="${i}"]`)!;
    const word = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!.parentElement!;
    const cs = getComputedStyle(word);
    const t = (window as any).mathmath.doc.ws.texts.find((x: any) => x.id === i);
    return { size: parseFloat(cs.fontSize) * 72 / 96, weight: cs.fontWeight, italic: cs.fontStyle, color: cs.color, inline: el.getAttribute('style') ?? '', style: t.style, blocks: t.blocks };
  }, id);
  const hostile = await css('t2');
  check('a text style from a file is held to what Format could set', Math.abs(hostile.size - 48) < 0.01 && hostile.weight === '400' && !hostile.inline.includes('url'), hostile);
  const t = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('[data-id="t1"]')!.getBoundingClientRect();
    return { x: r.left + 5, y: r.top + r.height / 2 };
  });
  const menu = async (label: string) => {
    await page.evaluate((l) => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((x) => x.textContent === l)!.click(), label);
    await sleep(120);
  };
  await page.mouse.click(t.x, t.y);
  await sleep(80);
  await menu('Heading');
  const heading = await css('t1');
  check('Format → Heading makes the text being typed a large bold heading', Math.abs(heading.size - 16) < 0.01 && heading.weight === '700', heading);
  await menu('Italic text');
  const twice = await css('t1');
  check('a second format applies straight after, to all the words when none are selected', twice.italic === 'italic' && twice.weight === '700', twice);
  await menu('Italic text');
  await menu('Text color…');
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('.map-chooser button')].find((x) => x.textContent === 'Red')!.click());
  await sleep(120);
  const red = await css('t1');
  check('Text color… colors the words, keeping the heading', red.color === 'rgb(179, 38, 30)' && red.weight === '700' && red.italic === 'normal', red);
  await page.keyboard.press('Escape');
  await sleep(120);
  const kept = await css('t1');
  check('they are kept as a heading with red words, not as a style for the region',
    kept.style === undefined && JSON.stringify(kept.blocks) === JSON.stringify([{ runs: [{ t: 'Vector calculus', color: '#b3261e' }], kind: 'h1' }]), kept);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(120);
  const back = await css('t1');
  check('one undo takes back all that typing did', back.blocks === undefined && back.weight === '400' && back.color !== 'rgb(179, 38, 30)', back);
  await page.mouse.click(t.x, t.y);
  await sleep(80);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyB');
  await page.keyboard.up('Control');
  await menu('Plain text');
  await page.keyboard.press('Escape');
  await sleep(120);
  const plain = await css('t1');
  check('Plain text puts it back to plain 10-point text', plain.style === undefined && plain.blocks === undefined && Math.abs(plain.size - 10) < 0.01 && plain.weight === '400', plain);
  // Selected without typing in it, Format acts on the whole region, as before.
  await page.evaluate(() => (window as any).mathmath.paper.select(['t1']));
  await menu('Heading');
  const whole = await css('t1');
  check('Format → Heading on a selected text makes all of it a heading', whole.style === undefined && JSON.stringify(whole.blocks) === JSON.stringify([{ runs: [{ t: 'Vector calculus' }], kind: 'h1' }]), whole);
  const text = await page.evaluate(() => (window as any).mathmath.doc.ws.texts.find((x: any) => x.id === 't1').text);
  check('styling leaves the words alone', text === 'Vector calculus', text);
  await page.close();
}

// Formatted text: typing it, undo while typing, pastes, files that open as they were saved, and hostile ones.
{
  const page = await fresh();
  const ctrl = async (key: string, shift = false) => {
    await page.keyboard.down('Control');
    if (shift) await page.keyboard.down('Shift');
    await page.keyboard.press(key as never);
    if (shift) await page.keyboard.up('Shift');
    await page.keyboard.up('Control');
  };
  await clickAt(page, 72, 72);
  await keys(page, '"');
  await sleep(40);
  await page.keyboard.type('Water is H');
  await ctrl('Comma');
  await page.keyboard.type('2');
  await ctrl('Comma');
  await page.keyboard.type('O and ');
  await ctrl('KeyB');
  await page.keyboard.type('wet');
  await ctrl('KeyB');
  check('a bar of formats shows over text being typed', await page.evaluate(() => !!document.getElementById('format-bar')));
  await page.keyboard.press('Enter');
  await page.keyboard.type('- one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('two');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('After the list');
  await page.keyboard.press('Escape');
  await sleep(120);
  const typed = (await model(page)).texts[0];
  check('typed formats are kept: subscript, bold, a list typed with "- ", Tab a level in, Enter on an empty item out of it', JSON.stringify(typed?.blocks) === JSON.stringify([
    { runs: [{ t: 'Water is H' }, { t: '2', script: 'sub' }, { t: 'O and ' }, { t: 'wet', bold: true }] },
    { runs: [{ t: 'one' }], kind: 'bullet' },
    { runs: [{ t: 'two' }], kind: 'bullet', level: 1 },
    { runs: [{ t: 'After the list' }] },
  ]) && typed?.text === 'Water is H2O and wet\none\ntwo\nAfter the list', typed);
  check('the bar goes when typing ends', await page.evaluate(() => !document.getElementById('format-bar')));
  const drawn = await page.evaluate(() => {
    const el = document.querySelector('.region.text')!;
    return { sub: el.querySelector('sub')?.textContent, bold: getComputedStyle(el.querySelector('[data-bold]')!).fontWeight, bullets: el.querySelectorAll('.tb.bullet').length };
  });
  check('it is drawn as typed', drawn.sub === '2' && drawn.bold === '700' && drawn.bullets === 2, drawn);
  // Undo straight after a format, mid-typing, takes back only what was typed since.
  await clickAt(page, 72, 300);
  await keys(page, '"');
  await sleep(40);
  await page.keyboard.type('abc');
  await ctrl('KeyB');
  await page.keyboard.type('def');
  await ctrl('KeyZ');
  const undone = await page.evaluate(() => document.querySelector('.region.text.editing')?.textContent);
  check('Ctrl+Z straight after Ctrl+B and more typing takes back only the typing since', undone === 'abc', undone);
  await ctrl('KeyZ');
  await page.keyboard.press('Escape');
  await sleep(80);
  // What's pasted from elsewhere arrives as words, and a paste that pretends to be MathMath's is read only for what it could hold.
  const first = await page.$('.region.text');
  const fb = (await first!.boundingBox())!;
  await page.mouse.click(fb.x + 3, fb.y + 4);
  // The editor takes a moment to take the caret: End pressed sooner can go unseen when the machine is busy.
  await sleep(400);
  await page.keyboard.press('End');
  const paste = (html: string, text: string) => page.evaluate((h, t) => {
    const dt = new DataTransfer();
    dt.setData('text/html', h);
    dt.setData('text/plain', t);
    document.querySelector('.region.text .pm')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, html, text);
  // The browser reports any inline handler it parses, even where nothing can run, so only the one never parsed has one.
  await paste('<p style="color:red"><b>loud</b><img src=x onerror="window.pwned=1"></p>', ' loud');
  await paste('<div data-pm-slice="1 1 []"><div class="tb h1 evil" data-level="99" data-align="url(x)" style="position:fixed"><span data-color="red;background:url(x)">C</span><span data-size="900">S</span><span data-bold="">B</span><script>window.pwned=2</script><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></div></div>', 'CSB');
  await sleep(80);
  const pastedDom = await page.evaluate(() => document.querySelector('.region.text .pm')!.innerHTML);
  await page.keyboard.press('Escape');
  await sleep(120);
  const pasted = (await model(page)).texts.find((x: any) => x.text.startsWith('Water'));
  const pwned = await page.evaluate(() => (window as any).pwned);
  const line0 = pasted?.blocks?.[0]?.runs ?? [];
  check('a paste from a web page brings words, no markup, and a forged one only checked formats',
    pwned === undefined && !/img|script|url|fixed|900/.test(pastedDom) && pasted?.text.startsWith('Water is H2O and wet loudCSB')
      && JSON.stringify(line0.slice(-2)) === JSON.stringify([{ t: 'S', size: 48 }, { t: 'B', bold: true }]) && !JSON.stringify(pasted).includes('url'), { pastedDom, pasted, pwned });
  await page.close();
}
{
  // Copying formatted text into another keeps it all; opening another sheet while typing takes the editor away; new text
  // across the page pushes only what it reaches, the same while typing as when done.
  const page = await fresh();
  const ws = emptyWorksheet();
  ws.textLook = 'paper';
  ws.texts = [{ id: 'c', left: 72, top: 60, width: 0, height: 0, text: 'Head\nx2 red\nline\nitem', blocks: [
    { kind: 'h1', runs: [{ t: 'Head' }] },
    { align: 'center', runs: [{ t: 'x' }, { t: '2', script: 'sup' }, { t: ' red', color: '#b3261e' }, { t: '\nline', bold: true }] },
    { kind: 'bullet', level: 2, runs: [{ t: 'item', italic: true }] },
  ] }];
  await page.evaluate((t) => (window as any).mathmath.load('copy.mathmath', t), saveWorksheet(ws));
  await sleep(150);
  const c = (await (await page.$('[data-id="c"]'))!.boundingBox())!;
  await page.mouse.click(c.x + 3, c.y + 3);
  await sleep(80);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  const copied = await page.evaluate(() => {
    const dt = new DataTransfer();
    document.querySelector('.region.text .pm')!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
    return { html: dt.getData('text/html'), text: dt.getData('text/plain') };
  });
  await page.keyboard.press('Escape');
  await clickAt(page, 72, 400);
  await keys(page, '"');
  await sleep(60);
  await page.evaluate((d) => {
    const dt = new DataTransfer();
    dt.setData('text/html', d.html);
    dt.setData('text/plain', d.text);
    document.querySelector('.region.text.editing .pm')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, copied);
  await page.keyboard.press('Escape');
  await sleep(120);
  const both = (await model(page)).texts;
  check('formatted text copied into another text arrives with all its formats', both.length === 2 && JSON.stringify(both[1].blocks) === JSON.stringify(both[0].blocks) && both[1].text === both[0].text, both);
  await page.mouse.click(c.x + 3, c.y + 3);
  await sleep(80);
  await page.evaluate((t) => (window as any).mathmath.load('other.mathmath', t), saveWorksheet(emptyWorksheet()));
  await sleep(120);
  check('opening another sheet while typing takes the editor and its bar away', await page.evaluate(() => !document.getElementById('format-bar') && !document.querySelector('.region.text.editing')));
  await page.evaluate((t) => (window as any).mathmath.load('paper.mathmath', t), saveWorksheet({ ...emptyWorksheet(), textLook: 'paper' }));
  await sleep(120);
  await type(page, 72, 220, 'a:1');
  await clickAt(page, 72, 150);
  await keys(page, '"');
  await sleep(60);
  await page.keyboard.type('Words enough to wrap across the page onto a second line and a third, so that this new text reaches the math below it and has to push it down to make room, and then some more words after that.');
  const live = await page.evaluate(() => document.querySelector('.region.math')!.getBoundingClientRect().top);
  await page.keyboard.press('Escape');
  await sleep(200);
  const done = await page.evaluate(() => document.querySelector('.region.math')!.getBoundingClientRect().top);
  check('new text across the page moves what is below as far while typing as when done', Math.abs(live - done) < 1.5, { live, done });
  await page.close();
}
{
  // A file: a plain text saves exactly as it was; a rich one opens as it was; a hostile one is held to what typing could make.
  const page = await fresh();
  const ws = emptyWorksheet();
  ws.texts = [
    { id: 'p', left: 72, top: 60, width: 0, height: 0, text: 'a\tb  c \n\n d ' },
    { id: 'r', left: 72, top: 140, width: 0, height: 0, text: 'Rich\nitem', blocks: [{ kind: 'h2', runs: [{ t: 'Rich', italic: true }] }, { kind: 'number', runs: [{ t: 'item' }] }] },
    { id: 'h', left: 72, top: 260, width: 0, height: 0, text: 'xy', blocks: [{ kind: '<img src=x onerror=alert(1)>', level: 99, align: 'url(x)', line: 1e9, after: -5, runs: [{ t: 'x', color: 'red;background:url(x)', size: 1e9, script: 'evil', bold: 'yes' }, { t: 'y', '<b>': true }] }] as never },
    { id: 'm', left: 72, top: 360, width: 0, height: 0, text: 'edited by an older version', blocks: [{ kind: 'h1', runs: [{ t: 'before' }] }] },
  ];
  const file = saveWorksheet(ws);
  await page.evaluate((t) => (window as any).mathmath.load('rich.mathmath', t), file);
  await sleep(150);
  const again = await page.evaluate(() => (window as any).mathmath.save());
  check('a sheet with formatted text saves just as it was opened', again === file);
  const looks = await page.evaluate(() => {
    const q = (id: string) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
    const h = q('h');
    return {
      rich: [...q('r').querySelectorAll('.tb')].map((b) => b.className), richItalic: getComputedStyle(q('r').querySelector('[data-italic]')!).fontStyle,
      hostile: h.innerHTML, hostileSize: parseFloat(getComputedStyle(h.querySelector('[data-size]') ?? h).fontSize) * 72 / 96,
      older: q('m').textContent, olderHeading: !!q('m').querySelector('.h1'),
    };
  });
  check('a formatted text opens as it was saved', JSON.stringify(looks.rich) === JSON.stringify(['tb h2', 'tb number']) && looks.richItalic === 'italic', looks);
  check('a hostile file\'s formats are held to what typing could make', !/img|url|evil|onerror|99|<b>/.test(looks.hostile) && looks.hostileSize <= 48, looks);
  check('words changed by a version without formatting win over formats that no longer match them', looks.older === 'edited by an older version' && !looks.olderHeading, looks);
  // Opening and leaving texts without a change leaves the sheet as it was.
  for (const id of ['p', 'r']) {
    const b = (await (await page.$(`[data-id="${id}"]`))!.boundingBox())!;
    await page.mouse.click(b.x + 3, b.y + 3);
    await sleep(80);
    await page.keyboard.press('Escape');
    await sleep(80);
  }
  const after = await page.evaluate(() => ({ saved: (window as any).mathmath.save(), dirty: (window as any).mathmath.doc.dirty }));
  check('opening texts and leaving them unchanged changes nothing, spaces and tabs and all', after.saved === file && !after.dirty, after.dirty);
  await page.close();
}
{
  // Text across the page pushes what's below while typing, keeps the gap when done, and undoes in one step. A long one
  // moves lines off the page's end, and the bar isn't printed.
  const page = await fresh();
  const ws = emptyWorksheet();
  ws.textLook = 'paper';
  ws.texts = [
    { id: 'a', left: 72, top: 72, width: 400, height: 0, text: 'Introduction', flow: true, blocks: [{ kind: 'h1', runs: [{ t: 'Introduction' }] }] },
    { id: 'b', left: 72, top: 100, width: 400, height: 0, text: 'Some words.', flow: true },
  ];
  await page.evaluate((t) => (window as any).mathmath.load('flow.mathmath', t), saveWorksheet(ws));
  await sleep(200);
  await type(page, 72, 170, 'a:1');
  await sleep(100);
  const mid: string = await page.evaluate(() => (window as any).mathmath.doc.ws.regions[0].id);
  const tops = () => page.evaluate(() => Object.fromEntries([...(window as any).mathmath.doc.ws.regions, ...(window as any).mathmath.doc.ws.texts].map((r: any) => [r.id, r.top])));
  const was = await tops();
  const b = (await (await page.$('[data-id="b"]'))!.boundingBox())!;
  await page.mouse.click(b.x + b.width - 2, b.y + b.height / 2);
  await sleep(80);
  await page.keyboard.type(' More words, enough of them that the paragraph runs onto a second line across the page and on to a third, which is wide.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('A second paragraph.');
  const moving = await page.evaluate(() => document.querySelector<HTMLElement>('.region.math')!.style.transform);
  check('text across the page pushes what is below down as it grows', /translateY\(\d/.test(moving), moving);
  check('the format bar is not printed', await page.evaluate(() => {
    const css = [...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSMediaRule && r.conditionText === 'print');
    return css.some((r) => (r as CSSMediaRule).cssText.includes('#format-bar') && (r as CSSMediaRule).cssText.includes('display: none'));
  }));
  await page.keyboard.press('Escape');
  await sleep(200);
  const now = await tops();
  const gap = await page.evaluate(() => {
    const t = document.querySelector('[data-id="b"]')!.getBoundingClientRect();
    const m = document.querySelector('.region.math')!.getBoundingClientRect();
    return { gap: (m.top - t.bottom) * 72 / 96, transform: document.querySelector<HTMLElement>('.region.math')!.style.transform };
  });
  check('when typing ends, what is below has moved down for real', now[mid] > was[mid] + 20 && gap.transform === '' && gap.gap > 0, { was, now, gap });
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyZ');
  await page.keyboard.up('Control');
  await sleep(150);
  const undone = await tops();
  check('one undo takes back the words and the move', JSON.stringify(undone) === JSON.stringify(was), { undone, was });
  // A long text across the page: no line sits in the margins at a page's end.
  const long = Array.from({ length: 90 }, (_, i) => `Line ${i + 1} of a long paragraph that runs on across the page.`).join(' ');
  await page.evaluate((words) => {
    const w = (window as any).mathmath;
    w.load('long.mathmath', JSON.stringify({ format: 'mathmath', version: 1, worksheet: { ...JSON.parse(w.save()).worksheet, regions: [], texts: [{ id: 'L', left: 72, top: 600, width: 400, height: 0, text: words, flow: true }] } }));
  }, long);
  await sleep(300);
  const crossing = await page.evaluate(() => {
    const ws = (window as any).mathmath.doc.ws;
    const { height, margins } = ws.page;
    const sheet = document.getElementById('sheet')!.getBoundingClientRect();
    const el = document.querySelector('[data-id="L"]')!;
    const k = (el as HTMLElement).offsetWidth / el.getBoundingClientRect().width * 72 / 96;
    // Each line of words: the boxes of the words' own text, not of the paragraph holding them.
    const range = document.createRange();
    const rects: DOMRect[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      range.selectNodeContents(n);
      rects.push(...range.getClientRects());
    }
    const bad = rects.map((r) => [(r.top - sheet.top) * k, (r.bottom - sheet.top) * k]).filter(([a, b2]) => {
      const p = Math.floor((b2! + margins.bottom) / height);
      return p >= 1 && b2! > p * height - margins.bottom + 0.5 && a! < p * height + margins.top - 0.5;
    });
    return { bad: bad.length, gaps: el.querySelectorAll('.page-gap').length };
  });
  check('a long text across the page keeps its lines off the page\'s end', crossing.bad === 0 && crossing.gaps >= 1, crossing);
  // A heading at a page's end goes to the next page with what it heads, two headings together, and lands on its top
  // line, wherever the text starts.
  const para = 'Words of a paragraph that runs on for a line or two, so there is something to read under each heading.';
  const headed = [
    { runs: [{ t: para }] }, { kind: 'h1', runs: [{ t: 'First' }] }, { runs: [{ t: para }] }, { kind: 'h1', runs: [{ t: 'Second' }] },
    { kind: 'h2', runs: [{ t: 'Under it' }] }, { runs: [{ t: `${para} ${para}` }] }, { kind: 'h2', runs: [{ t: 'Third' }] }, { runs: [{ t: para }] },
  ];
  const kept: unknown[] = [];
  let movedOne = false;
  for (let top = 560; top <= 760; top += 6) {
    await page.evaluate((blocks, at) => {
      const w = (window as any).mathmath;
      const text = blocks.map((b: any) => b.runs[0].t).join('\n');
      w.load('headed.mathmath', JSON.stringify({ format: 'mathmath', version: 1, worksheet: { ...JSON.parse(w.save()).worksheet, textLook: 'paper', regions: [], texts: [{ id: 'H', left: 72, top: at, width: 0, height: 0, text, blocks, flow: true }] } }));
    }, headed, top);
    await sleep(60);
    const r = await page.evaluate((at) => {
      const { height, margins } = (window as any).mathmath.doc.ws.page;
      const el = document.querySelector('[data-id="H"]') as HTMLElement;
      const box = el.getBoundingClientRect();
      const k = el.offsetWidth / box.width * 72 / 96;
      const firstLine = (b: Element): number => {
        const range = document.createRange();
        const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
        range.selectNodeContents(walker.nextNode()!);
        return at + (range.getClientRects()[0]!.top - box.top) * k;
      };
      const blocks = [...el.querySelectorAll(':scope > .tb')];
      const stranded = blocks.flatMap((b, i) => /h1|h2/.test(b.className) && blocks[i + 1] && Math.floor(firstLine(blocks[i + 1]!) / height) > Math.floor(firstLine(b) / height) ? [b.textContent] : []);
      const onTop = blocks.filter((b) => /h1|h2/.test(b.className)).some((b) => Math.abs(firstLine(b) % height - margins.top) < 1.5);
      return { stranded, onTop };
    }, top);
    if (r.stranded.length) kept.push({ top, stranded: r.stranded });
    movedOne ||= r.onTop;
  }
  check('a heading at a page\'s end goes to the next page with what it heads, on its top line', kept.length === 0 && movedOne, { kept, movedOne });
  await page.close();
}

// Math in a line of text: typed with Ctrl+M, calculated where the text starts and live while the text is still being
// typed, opened by a click, one step to undo, copied as new math, and a hostile file's links held to what typing makes.
{
  const page = await fresh();
  const ctrl = async (key: string) => {
    await page.keyboard.down('Control');
    await page.keyboard.press(key as never);
    await page.keyboard.up('Control');
    await sleep(120);
  };
  const doc = () => page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    return {
      texts: JSON.parse(JSON.stringify(d.ws.texts)), undo: d.undoStack.length,
      regions: d.ws.regions.map((r: any) => ({ id: r.id, inText: r.inText, k: r.content.k, alignY: r.alignY })),
      values: Object.fromEntries([...d.outcomes].map(([id, o]: [string, any]) => [id, o.value ?? o.error])),
    };
  });
  await type(page, 72, 300, 'y:x+1');
  await clickAt(page, 72, 120);
  await keys(page, '"');
  await sleep(40);
  await page.keyboard.type('Let ');
  await ctrl('KeyM');
  const opened = await page.evaluate(() => document.activeElement?.id);
  await keys(page, 'x:3');
  await page.keyboard.press('Escape');
  await sleep(150);
  check('Ctrl+M in text opens math in the line, and Esc goes back to the words', opened === 'editor' && await page.evaluate(() => !!document.activeElement?.closest('.pm')), opened);
  await page.keyboard.type(' so ');
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#format-bar button')].find((b) => b.textContent === 'Math')!.click());
  await sleep(120);
  await keys(page, 'x^2');
  await page.keyboard.press('ArrowRight');
  await keys(page, '=');
  await page.keyboard.press('Escape');
  await idle(page);
  await sleep(150);
  const live = await page.evaluate(() => ({ typing: !!document.querySelector('.region.text.editing'), words: document.querySelector('.region.text')!.textContent }));
  check('math in text calculates as soon as it is finished, while the words are still being typed', live.typing && /x2=9/.test(live.words ?? ''), live);
  await page.keyboard.type(' here.');
  await page.keyboard.press('Escape');
  await idle(page);
  await sleep(150);
  const typed = await doc();
  const text = typed.texts[0];
  const inline = typed.regions.filter((r: any) => r.inText === text.id);
  check('math in text is a math region of the text\'s own, named in its words', text.text === 'Let  so  here.' && inline.length === 2 && JSON.stringify(text.blocks[0].runs.map((r: any) => r.math ?? r.t)) === JSON.stringify(['Let ', inline[0].id, ' so ', inline[1].id, ' here.']), typed);
  const yId = typed.regions.find((r: any) => !r.inText).id;
  check('math in text is calculated where the text starts, so math below it sees its definitions', typed.values[yId] === '4' && inline.every((r: any) => r.alignY === text.top + 8), typed.values);
  check('typing text with math in it is one step to undo', typed.undo === 2, typed.undo);
  // A click on the math opens it.
  const m = (await (await page.$('.region.math.inline'))!.boundingBox())!;
  await page.mouse.click(m.x + m.width / 2, m.y + m.height / 2);
  await sleep(150);
  const reopened = await page.evaluate(() => ({ active: document.activeElement?.id, typing: !!document.querySelector('.region.text.editing'), value: (document.getElementById('editor') as any).value }));
  check('a click on math in text opens it in the math editor', reopened.active === 'editor' && reopened.typing && reopened.value.includes('3'), reopened);
  await page.keyboard.press('End');
  await page.keyboard.press('Backspace');
  await keys(page, '4');
  await page.keyboard.press('Escape');
  await sleep(100);
  await page.keyboard.press('Escape');
  await idle(page);
  await sleep(150);
  const edited = await doc();
  check('math in text edited by a click calculates again, and what depends on it', edited.values[inline[1].id] === '16' && edited.values[yId] === '5' && edited.undo === 3, edited.values);
  await ctrl('KeyZ');
  await idle(page);
  const undone = await doc();
  check('one undo takes the edit to math in text back', undone.values[inline[1].id] === '9' && undone.undo === 2, undone.values);
  // New math left empty leaves nothing; math taken out with Backspace takes its region with it.
  const t = (await (await page.$('.region.text'))!.boundingBox())!;
  await page.mouse.click(t.x + t.width - 2, t.y + t.height / 2);
  await sleep(100);
  await page.keyboard.press('End');
  await ctrl('KeyM');
  await page.keyboard.press('Escape');
  await sleep(100);
  for (let i = 0; i < ' here.'.length + 1; i++) await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await idle(page);
  const removed = await doc();
  check('empty math leaves nothing, and math deleted from the words goes with its region', removed.regions.length === 2 && removed.texts[0].text === 'Let  so ' && removed.values[yId] === '4', removed);
  // Copied into another text, math is new math, calculated there.
  await page.mouse.click(t.x + 3, t.y + 3);
  await sleep(100);
  await ctrl('KeyA');
  const copied = await page.evaluate(() => {
    const dt = new DataTransfer();
    document.querySelector('.region.text .pm')!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
    return { html: dt.getData('text/html'), text: dt.getData('text/plain') };
  });
  await page.keyboard.press('Escape');
  await clickAt(page, 72, 450);
  await keys(page, '"');
  await sleep(40);
  await page.evaluate((c) => {
    const dt = new DataTransfer();
    dt.setData('text/html', c.html);
    dt.setData('text/plain', c.text);
    document.querySelector('.region.text.editing .pm')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, copied);
  await page.keyboard.press('Escape');
  await idle(page);
  await sleep(150);
  const pasted = await doc();
  const second = pasted.texts[1];
  const theirs = pasted.regions.filter((r: any) => r.inText === second?.id);
  check('math in copied text arrives as new math of the text it is pasted in', theirs.length === 1 && theirs[0].id !== inline[0].id && theirs[0].k === 'define' && second.blocks[0].runs.some((r: any) => r.math === theirs[0].id), pasted);
  // Deleting a text takes its math with it.
  await page.evaluate((id) => (window as any).mathmath.doc.remove(new Set([id])), second.id);
  await sleep(100);
  check('a text deleted takes its math with it', (await doc()).regions.length === 2);
  // On one row, math to the right of a text's first line comes after the math in it.
  await page.evaluate(() => (window as any).mathmath.load('row.mathmath', JSON.stringify({ format: 'mathmath', version: 1, worksheet: { ...JSON.parse((window as any).mathmath.save()).worksheet, regions: [], texts: [] } })));
  await sleep(150);
  await clickAt(page, 72, 600);
  await keys(page, '"');
  await sleep(40);
  await page.keyboard.type('With ');
  await ctrl('KeyM');
  await keys(page, 'r:2');
  await page.keyboard.press('Escape');
  await sleep(100);
  await page.keyboard.press('Escape');
  await type(page, 300, 600, 'r=');
  await idle(page);
  const row = await doc();
  const right = row.regions.find((r: any) => !r.inText);
  check('math to the right of a text, on its first line, sees what math in the text defines', row.values[right?.id] === '2', row);
  // Text across the page with math in it: what's below keeps its distance, and one undo puts everything back.
  {
    const ws2 = emptyWorksheet();
    ws2.textLook = 'paper';
    ws2.texts = [{ id: 'f', left: 36, top: 72, width: 400, height: 0, text: 'Words.', flow: true }];
    ws2.regions = [{ id: 'below', left: 72, top: 140, alignX: 72, alignY: 148, disabled: false, content: readRegion('1+1=') }];
    await page.evaluate((f) => (window as any).mathmath.load('flow-math.mathmath', f), saveWorksheet(ws2));
    await idle(page);
    await sleep(150);
    const tops = () => page.evaluate(() => JSON.stringify([...(window as any).mathmath.doc.ws.regions, ...(window as any).mathmath.doc.ws.texts].map((r: any) => [r.id, r.top])));
    const was = await tops();
    const gapOf = () => page.evaluate(() => {
      const t = document.querySelector('[data-id="f"]')!.getBoundingClientRect();
      const m = document.querySelector('[data-id="below"]') as HTMLElement;
      return { gap: (m.getBoundingClientRect().top - t.bottom) * 72 / 96, transform: m.style.transform };
    });
    const before = await gapOf();
    const f = (await (await page.$('[data-id="f"]'))!.boundingBox())!;
    await page.mouse.click(f.x + f.width - 2, f.y + f.height / 2);
    await sleep(80);
    await page.keyboard.press('End');
    await page.keyboard.type(' A fraction ');
    await ctrl('KeyM');
    await keys(page, 'h:1/2');
    await page.keyboard.press('Escape');
    await sleep(100);
    await page.keyboard.type(' in a line, and more words, enough of them to run onto a second line across the page and further on.');
    await page.keyboard.press('Escape');
    await idle(page);
    await sleep(150);
    const after = await gapOf();
    check('text across the page with math in it keeps what is below at its distance', Math.abs(after.gap - before.gap) < 1.5 && after.transform === '', { before, after });
    await ctrl('KeyZ');
    await idle(page);
    await sleep(150);
    check('one undo takes back the words, their math and the move', await tops() === was && (await doc()).regions.length === 1, { was, now: await tops() });
  }
  // Opening math in text and leaving it changes nothing.
  await page.evaluate((f) => (window as any).mathmath.load('again.mathmath', f), saveWorksheet((() => {
    const w = emptyWorksheet();
    w.texts = [{ id: 'g', left: 72, top: 72, width: 0, height: 0, text: 'g is ', blocks: [{ runs: [{ t: 'g is ' }, { t: '', math: 'gm' }] }] }];
    w.regions = [{ id: 'gm', left: 72, top: 72, alignX: 72, alignY: 80, disabled: false, content: readRegion('g\\coloneq 9.81\\cdot \\frac{\\mathrm{m}}{\\mathrm{s}^{2}}'), inText: 'g' }];
    return w;
  })()));
  await idle(page);
  const gm = (await (await page.$('[data-id="gm"]'))!.boundingBox())!;
  await page.mouse.click(gm.x + gm.width / 2, gm.y + gm.height / 2);
  await sleep(150);
  await page.keyboard.press('Escape');
  await sleep(100);
  await page.keyboard.press('Escape');
  await sleep(150);
  const untouched = await page.evaluate(() => ({ dirty: (window as any).mathmath.doc.dirty, undo: (window as any).mathmath.doc.undoStack.length }));
  check('opening math in text and leaving it changes nothing', !untouched.dirty && untouched.undo === 0, untouched);
  // A hostile file: math named twice, math another text names too, a region named that isn't the text's, and markup
  // for an id. Each is drawn once in its own text, on its own, or not at all, and nothing runs.
  const ws = emptyWorksheet();
  const at = (id: string, latex: string, inText?: string) => ({ id, left: 300, top: 500, alignX: 300, alignY: 500, disabled: false, content: readRegion(latex), ...(inText ? { inText } : {}) });
  ws.texts = [
    { id: 'h', left: 72, top: 72, width: 0, height: 0, text: 'a  b  c  d', blocks: [{ runs: [{ t: 'a ' }, { t: '', math: 'q1' }, { t: ' b ' }, { t: '', math: 'q1' }, { t: ' c ' }, { t: '', math: 'q2' }, { t: ' d' }, { t: '', math: 'free' }, { t: '', math: '"><img src=x onerror=alert(1)>' }] }] } as never,
    { id: 'o', left: 72, top: 200, width: 0, height: 0, text: 'other', blocks: [{ runs: [{ t: 'other' }, { t: '', math: 'q2' }] }] } as never,
  ];
  // Math in text is placed where its text starts when a sheet opens; this one's is there already, so it saves the same.
  ws.regions = [{ ...at('q1', 'q:=1', 'h'), left: 72, top: 72, alignX: 72, alignY: 80 }, { ...at('q2', 'q=', 'h'), left: 72, top: 72, alignX: 72.001, alignY: 80 }, at('free', 'q=')];
  const file = saveWorksheet(ws);
  await page.evaluate((f) => (window as any).mathmath.load('hostile-math.mathmath', f), file);
  await idle(page);
  await sleep(150);
  const hostile = await page.evaluate(() => ({
    inside: [...document.querySelectorAll('[data-id="h"] .region.math.inline')].map((e) => (e as HTMLElement).dataset.id),
    onOwn: [...document.querySelectorAll('#sheet > .region.math')].map((e) => (e as HTMLElement).dataset.id),
    other: document.querySelector('[data-id="o"] .region.math'),
    img: !!document.querySelector('#sheet img'),
  }));
  check('a hostile file\'s math in text is held to what typing could make: once, and only the text\'s own', JSON.stringify(hostile.inside) === '["q1","q2"]' && JSON.stringify(hostile.onOwn) === '["free"]' && !hostile.other && !hostile.img, hostile);
  const again = await page.evaluate(() => (window as any).mathmath.save());
  check('a sheet with math in text saves as it was opened', again === file);
  // Words changed without their math, as by an older version: the math is drawn on its own, and undo puts it back.
  const where = () => page.evaluate(() => ({
    inside: [...document.querySelectorAll('[data-id="h"] .region.math')].map((e) => (e as HTMLElement).dataset.id),
    onOwn: [...document.querySelectorAll('#sheet > .region.math')].map((e) => (e as HTMLElement).dataset.id).sort(),
  }));
  await page.evaluate(() => { const d = (window as any).mathmath.doc; d.setText(d.ws.texts[0], 'words alone'); });
  await sleep(150);
  const alone = await where();
  await page.evaluate(() => (window as any).mathmath.doc.undo());
  await sleep(150);
  const back = await where();
  check('math whose text no longer names it is drawn on its own, and undo puts it back in the words', alone.inside.length === 0 && JSON.stringify(alone.onOwn) === '["free","q1","q2"]' && JSON.stringify(back.inside) === '["q1","q2"]', { alone, back });
  await page.close();
}

// An answer in text across the page that grows, as a number turning into a matrix, moves what's below the text by
// as much, with the edit that grew it: one undo takes both back. Opening a sheet, or undo and redo, moves nothing.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  ws.textLook = 'paper';
  ws.texts = [{ id: 'g', left: 36, top: 120, width: 400, height: 0, text: 'So M is  here.', flow: true, blocks: [{ runs: [{ t: 'So M is ' }, { t: '', math: 'gm' }, { t: ' here.' }] }] }];
  ws.regions = [
    { id: 'gd', left: 72, top: 72, alignX: 72, alignY: 80, disabled: false, content: readRegion('M\\coloneq 2') },
    { id: 'gm', left: 72, top: 120, alignX: 72, alignY: 128, disabled: false, inText: 'g', content: readRegion('M=') },
    { id: 'gb', left: 72, top: 200, alignX: 72, alignY: 208, disabled: false, content: readRegion('1+1=') },
  ];
  const saved = saveWorksheet(ws);
  await page.evaluate((f) => (window as any).mathmath.load('grows.mathmath', f), saved);
  await idle(page);
  await sleep(150);
  const state = () => page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    const t = document.querySelector('[data-id="g"]')!.getBoundingClientRect();
    const b = document.querySelector('[data-id="gb"]')!.getBoundingClientRect();
    return { gap: Math.round((b.top - t.bottom) * 72 / 96 * 10) / 10, tall: Math.round(t.height * 72 / 96), top: d.ws.regions.find((r: any) => r.id === 'gb').top, undo: d.undoStack.length };
  });
  const set = (latex: string) => page.evaluate((l) => {
    const d = (window as any).mathmath.doc;
    d.batch(() => d.setMath(d.ws.regions.find((r: any) => r.id === 'gd'), l));
  }, latex);
  const press = async (key: 'KeyZ' | 'KeyY' | 'KeyM') => {
    await page.keyboard.down('Control');
    await page.keyboard.press(key);
    await page.keyboard.up('Control');
    await sleep(120);
  };
  const opened = await state();
  check('opening a sheet with an answer in text across the page moves nothing below it', opened.top === 200, opened);
  await set('M\\coloneq \\begin{pmatrix}1\\\\2\\\\3\\\\4\\\\5\\end{pmatrix}');
  await idle(page);
  await sleep(200);
  const grown = await state();
  check('an answer in text across the page that grows moves what is below as far', grown.tall > opened.tall + 20 && Math.abs(grown.gap - opened.gap) < 1.5 && grown.undo === opened.undo + 1, { opened, grown });
  await set('M\\coloneq 3');
  await idle(page);
  await sleep(200);
  const shrunk = await state();
  check('and back up as it shrinks again', Math.abs(shrunk.tall - opened.tall) < 1 && Math.abs(shrunk.gap - opened.gap) < 1.5 && shrunk.top === 200, { opened, shrunk });
  await page.keyboard.press('Escape');
  await press('KeyZ');
  await idle(page);
  await sleep(200);
  const undone = await state();
  check('one undo puts the matrix and what is below back together', undone.top === grown.top && Math.abs(undone.gap - opened.gap) < 1.5, { grown, undone });
  await press('KeyZ');
  await idle(page);
  await sleep(200);
  const first = await state();
  check('and another, the number and the place it started at', first.top === 200 && Math.abs(first.gap - opened.gap) < 1.5, { opened, first });
  await press('KeyY');
  await idle(page);
  await sleep(200);
  const redone = await state();
  check('redo moves it as far as the edit did, once', redone.top === grown.top && Math.abs(redone.gap - opened.gap) < 1.5, { grown, redone });
  // A sheet saved with the matrix opens as it was saved: nothing moves again.
  const again = await page.evaluate(() => (window as any).mathmath.save());
  await page.evaluate((f) => (window as any).mathmath.load('grown.mathmath', f), again);
  await idle(page);
  await sleep(200);
  const reopened = await state();
  check('a sheet saved after it grew opens with nothing moving', reopened.top === grown.top && Math.abs(reopened.gap - opened.gap) < 1.5, { grown, reopened });
  // Typed: a matrix answer put in the words, the text left at once, before or after the answer arrives.
  for (const wait of [0, 600]) {
    const w = emptyWorksheet();
    w.textLook = 'paper';
    w.texts = [{ id: 'g', left: 36, top: 120, width: 400, height: 0, text: 'Words.', flow: true }];
    w.regions = [ws.regions[0]!, ws.regions[2]!].map((r) => (r.id === 'gd' ? { ...r, content: readRegion('M\\coloneq \\begin{pmatrix}1\\\\2\\\\3\\\\4\\\\5\\end{pmatrix}') } : r));
    await page.evaluate((f) => (window as any).mathmath.load('typed.mathmath', f), saveWorksheet(w));
    await idle(page);
    await sleep(150);
    const start = await state();
    const g = (await (await page.$('[data-id="g"]'))!.boundingBox())!;
    await page.mouse.click(g.x + g.width - 2, g.y + g.height / 2);
    await sleep(400);
    await page.keyboard.press('End');
    await page.keyboard.type(' M is ');
    await press('KeyM');
    await keys(page, 'M=');
    await page.keyboard.press('Escape');
    await sleep(wait);
    await page.keyboard.press('Escape');
    await idle(page);
    await sleep(250);
    const typed = await state();
    check(`a matrix answer typed in text across the page moves what is below as far (left after ${wait} ms)`, typed.tall > start.tall + 20 && Math.abs(typed.gap - start.gap) < 1.5, { start, typed });
    await press('KeyZ');
    await idle(page);
    await sleep(200);
    const back = await state();
    check(`one undo takes back the words, the answer and the move (left after ${wait} ms)`, back.top === 200 && Math.abs(back.gap - start.gap) < 1.5 && back.undo === start.undo, { start, back });
  }
  // An answer that grows while other text is being typed: nothing moves under the typing; once it's done, what's
  // below the grown text moves, that other text with it, and the words typed are kept.
  {
    const w = emptyWorksheet();
    w.textLook = 'paper';
    w.texts = [ws.texts[0]!, { id: 'h', left: 36, top: 200, width: 400, height: 0, text: 'More words.', flow: true }];
    w.regions = [ws.regions[0]!, ws.regions[1]!, { ...ws.regions[2]!, top: 300, alignY: 308 }];
    await page.evaluate((f) => (window as any).mathmath.load('typing.mathmath', f), saveWorksheet(w));
    await idle(page);
    await sleep(150);
    const tops = () => page.evaluate(() => Object.fromEntries([...(window as any).mathmath.doc.ws.texts, ...(window as any).mathmath.doc.ws.regions].map((r: any) => [r.id, r.top])));
    const start = await tops();
    const h = (await (await page.$('[data-id="h"]'))!.boundingBox())!;
    await page.mouse.click(h.x + h.width - 2, h.y + h.height / 2);
    await sleep(400);
    await page.keyboard.press('End');
    await set('M\\coloneq \\begin{pmatrix}1\\\\2\\\\3\\\\4\\\\5\\end{pmatrix}');
    await idle(page);
    await sleep(200);
    const during = await tops();
    const open = await page.evaluate(() => !!document.querySelector('[data-id="h"].editing'));
    check('an answer that grows while other text is typed moves nothing under the typing', open && during.h === start.h && during.gb === start.gb, { start, during, open });
    await page.keyboard.type(' Typed.');
    await page.keyboard.press('Escape');
    await idle(page);
    await sleep(250);
    const done = await tops();
    const tall = await page.evaluate(() => document.querySelector('[data-id="g"]')!.getBoundingClientRect().height * 72 / 96);
    const words = await page.evaluate(() => (window as any).mathmath.doc.ws.texts.find((t: any) => t.id === 'h').text);
    const dy = done.h - start.h;
    check('once it is done, what is below the grown text moves by as much, the typed words kept', dy > 20 && Math.abs(done.gb - start.gb - dy) < 0.5 && Math.abs(tall - opened.tall - dy) < 2 && words === 'More words. Typed.', { start, done, tall, words });
  }
  // New text with an answer in it: the same layout whether its answer arrives before or after the text is left.
  {
    const placed: number[] = [];
    for (const wait of [0, 800]) {
      const w = emptyWorksheet();
      w.textLook = 'paper';
      w.regions = [{ ...ws.regions[0]!, content: readRegion('M\\coloneq \\begin{pmatrix}1\\\\2\\\\3\\\\4\\\\5\\end{pmatrix}') }, ws.regions[2]!];
      await page.evaluate((f) => (window as any).mathmath.load('new-text.mathmath', f), saveWorksheet(w));
      await idle(page);
      await sleep(150);
      await clickAt(page, 72, 150);
      await keys(page, '"');
      await sleep(60);
      await page.keyboard.type('M is ');
      await press('KeyM');
      await keys(page, 'M=');
      await page.keyboard.press('Escape');
      await sleep(wait);
      await page.keyboard.press('Escape');
      await idle(page);
      await sleep(250);
      placed.push(await page.evaluate(() => (window as any).mathmath.doc.ws.regions.find((r: any) => r.id === 'gb').top));
    }
    check('new text with an answer in it lays out the same whether the answer comes before or after it is left', placed[0] === placed[1], placed);
  }
  await page.close();
}

// The unit of an answer in text: chosen by a click on the answer, as on the page, kept as the words change, one step
// to undo, and kept by a copy of the math pasted into other text.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  ws.texts = [{ id: 't', left: 72, top: 140, width: 300, height: 0, text: 'The length is  in all.', blocks: [{ runs: [{ t: 'The length is ' }, { t: '', math: 'm2' }, { t: ' in all.' }] }] }];
  ws.regions = [
    { id: 'm1', left: 72, top: 72, alignX: 72, alignY: 80, disabled: false, content: readRegion('L\\coloneq 2\\cdot \\mathrm{m}') },
    { id: 'm2', left: 72, top: 140, alignX: 72, alignY: 140, disabled: false, inText: 't', content: readRegion('L=') },
    { id: 'p1', left: 300, top: 400, alignX: 300, alignY: 400, disabled: false, content: { k: 'plot', x: null, ys: [readTex('L')], xAxis: autoAxis(), yAxis: autoAxis(), markers: false, width: 120, height: 80 } },
  ];
  await page.evaluate((f) => (window as any).mathmath.load('unit-in-text.mathmath', f), saveWorksheet(ws));
  await idle(page);
  await sleep(150);
  const shown = () => page.evaluate(() => document.querySelector('[data-id="t"]')!.textContent!.replace(/\s+/g, ' '));
  const unitOf = (id: string) => page.evaluate((i) => JSON.stringify((window as any).mathmath.doc.ws.regions.find((r: any) => r.id === i)?.content.unit ?? null), id);
  const undo0 = await page.evaluate(() => (window as any).mathmath.doc.undoStack.length);
  let a = (await (await page.$('[data-id="m2"] [data-slot="unit"]'))!.boundingBox())!;
  await page.mouse.click(a.x + a.width - 3, a.y + a.height / 2);
  await sleep(150);
  const opened = await page.evaluate(() => ({ editor: document.activeElement?.id, typing: !!document.querySelector('[data-id="t"] .pm') }));
  await page.keyboard.type('cm');
  await page.keyboard.press('Enter');
  await idle(page);
  await sleep(150);
  const chosen = { shown: await shown(), unit: await unitOf('m2'), steps: (await page.evaluate(() => (window as any).mathmath.doc.undoStack.length)) - undo0 };
  check('a click on an answer in text chooses its unit, as on the page, in one step to undo',
    opened.editor === 'editor' && !opened.typing && chosen.shown.includes('L=200 cm') && chosen.unit.includes('cm') && chosen.steps === 1, { opened, chosen });
  // Words typed later keep it.
  const t = (await (await page.$('[data-id="t"]'))!.boundingBox())!;
  await page.mouse.click(t.x + 3, t.y + t.height / 2);
  await sleep(150);
  await page.keyboard.press('Home');
  await page.keyboard.type('So: ');
  // A click on the answer while the words are open opens the math, as before.
  a = (await (await page.$('[data-id="m2"] [data-slot="unit"]'))!.boundingBox())!;
  await page.mouse.click(a.x + a.width / 2, a.y + a.height / 2);
  await sleep(150);
  const whileTyping = await page.evaluate(() => (window as any).mathmath.paper.editing?.kind ?? null);
  await page.keyboard.press('Escape');
  // Copied into new text, the math keeps its unit.
  await page.evaluate(() => {
    const v = (window as any).mathmath.paper.typing.view;
    const TS = v.state.selection.constructor;
    v.dispatch(v.state.tr.setSelection(TS.create(v.state.doc, 0, v.state.doc.content.size)));
  });
  const copied = await page.evaluate(() => {
    const dt = new DataTransfer();
    document.querySelector('.region.text .pm')!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
    return { html: dt.getData('text/html'), text: dt.getData('text/plain') };
  });
  await page.keyboard.press('Escape');
  await idle(page);
  const kept = { shown: await shown(), unit: await unitOf('m2') };
  await clickAt(page, 72, 400);
  await keys(page, '"');
  await sleep(40);
  await page.evaluate((c) => {
    const dt = new DataTransfer();
    dt.setData('text/html', c.html);
    dt.setData('text/plain', c.text);
    document.querySelector('.region.text.editing .pm')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, copied);
  await page.keyboard.press('Escape');
  await idle(page);
  await sleep(150);
  const copy = await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    const text = d.ws.texts.find((x: any) => x.id !== 't');
    const math = d.ws.regions.find((r: any) => r.inText === text?.id);
    return { id: math?.id, unit: JSON.stringify(math?.content.unit ?? null), shown: document.querySelector(`[data-id="${text?.id}"]`)?.textContent?.replace(/\s+/g, ' ') };
  });
  check('the unit of an answer in text stays as the words change, and a copy pasted into other text keeps it',
    kept.shown.includes('So: The length is L=200 cm') && kept.unit.includes('cm') && whileTyping === 'inline'
      && copy.id !== 'm2' && copy.unit.includes('cm') && copy.shown?.includes('L=200 cm') === true, { kept, whileTyping, copy });
  // A paste that names a plot as what its math is a copy of makes no plot in the words.
  await clickAt(page, 72, 600);
  await keys(page, '"');
  await sleep(40);
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/html', '<div data-pm-slice="1 1 []"><div class="tb">Forged <span class="inline-math" data-math="p1" data-latex=""></span> and <span class="inline-math" data-math="p1" data-latex="x"></span></div></div>');
    dt.setData('text/plain', 'Forged');
    document.querySelector('.region.text.editing .pm')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.keyboard.press('Escape');
  await idle(page);
  const forged = await page.evaluate(() => (window as any).mathmath.doc.ws.regions.map((r: any) => [r.id, r.content.k, r.inText ?? null]));
  check('a paste naming a plot as what its math copies makes no plot in the words', forged.filter(([, k]: any) => k === 'plot').length === 1 && forged.some(([id, k]: any) => id === 'p1' && k === 'plot'), forged);
  await page.close();
}

// Numbered equations, figure captions and references: numbers in the order read, kept up to date in references as
// things are numbered, typed or taken away, a reference made from the format bar, one step to undo, and a hostile file's
// references and labels held to what typing makes.
{
  const page = await fresh();
  const ctrl = async (key: string) => {
    await page.keyboard.down('Control');
    await page.keyboard.press(key as never);
    await page.keyboard.up('Control');
    await sleep(120);
  };
  const words = (bs: any[]) => bs.map((b) => b.runs.map((r: any) => r.t).join('')).join('\n');
  const ws = emptyWorksheet();
  ws.textLook = 'paper';
  const intro = [{ kind: 'h1', label: 'Lm', runs: [{ t: 'Motion' }] }, { runs: [{ t: 'By ' }, { t: '', ref: 'e2' }, { t: ', see ' }, { t: '', ref: 'Lf' }, { t: ' in ' }, { t: '', ref: 'Lm' }, { t: '.' }] }];
  const cap = [{ kind: 'caption', label: 'Lf', runs: [{ t: 'The stone ' }, { t: '', ref: 'Lm' }] }];
  const other = [{ kind: 'h2', runs: [{ t: 'Other' }] }];
  ws.texts = [
    { id: 't', left: 72, top: 72, width: 300, height: 0, text: words(intro), blocks: intro },
    { id: 'c', left: 72, top: 330, width: 300, height: 0, text: words(cap), blocks: cap },
    { id: 'u', left: 72, top: 400, width: 300, height: 0, text: words(other), blocks: other },
  ] as never;
  const eq = (id: string, top: number, latex: string, numbered: boolean) => ({ id, left: 90, top, alignX: 90, alignY: top + 8, disabled: false, content: readRegion(latex), ...(numbered ? { numbered: true } : {}) });
  ws.regions = [eq('e3', 150, 'a\\coloneq 1', false), eq('e1', 200, 'b\\coloneq 2', true), eq('e2', 250, 'c\\coloneq a+b', true)] as never;
  const file = saveWorksheet(ws);
  await page.evaluate((f) => (window as any).mathmath.load('numbers.mathmath', f), file);
  await idle(page);
  await sleep(150);
  const state = () => page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    return {
      refs: [...document.querySelectorAll('[data-id="t"] .ref')].map((e) => e.textContent + (e.classList.contains('missing') ? '!' : '')),
      numbers: Object.fromEntries([...document.querySelectorAll('.eq-number')].map((e) => [(e.parentElement as HTMLElement).dataset.id, e.textContent])),
      right: [...document.querySelectorAll('.eq-number')].map((e) => Math.round(e.getBoundingClientRect().right)),
      undo: d.undoStack.length, dirty: d.dirty,
      blocks: JSON.parse(JSON.stringify(d.ws.texts.map((t: any) => t.blocks))),
    };
  });
  const first = await state();
  const sheetBox = await page.evaluate(() => {
    const r = document.getElementById('sheet')!.getBoundingClientRect();
    const { width, margins } = (window as any).mathmath.doc.ws.page;
    return { margin: r.left + r.width * (width - margins.right) / width };
  });
  check('numbered equations are numbered in the order read, level at the page\'s right margin', first.numbers.e1 === '(1)' && first.numbers.e2 === '(2)' && !first.numbers.e3
    && first.right.every((r: number) => Math.abs(r - sheetBox.margin) < 2), { first, sheetBox });
  check('references show what they name: an equation, a figure and a section', JSON.stringify(first.refs) === '["(2)","Figure 1","Section 1"]', first.refs);
  check('a sheet with numbers and references saves as it was opened', await page.evaluate(() => (window as any).mathmath.save()) === file);
  // Opening text with references and leaving it changes nothing.
  const para = (await (await page.$('[data-id="t"] .tb:last-child'))!.boundingBox())!;
  await page.mouse.click(para.x + para.width - 2, para.y + para.height / 2);
  await sleep(300);
  await page.keyboard.press('Escape');
  await sleep(150);
  const left = await state();
  check('opening text with references and leaving it changes nothing', !left.dirty && left.undo === 0, left);
  // Format → Number equation on math above the others: they and the reference to them renumber.
  const menu = (label: string) => page.evaluate((l) => [...document.querySelectorAll<HTMLButtonElement>('#toolbar .menu button')].find((b) => b.textContent === l)!.click(), label);
  // Math clicked open is what Format numbers.
  const e3 = (await (await page.$('[data-id="e3"]'))!.boundingBox())!;
  await page.mouse.click(e3.x + e3.width / 2, e3.y + e3.height / 2);
  await sleep(150);
  await menu('Number equation');
  await idle(page);
  await sleep(100);
  const renumbered = await state();
  await page.keyboard.press('Escape');
  await sleep(150);
  check('Format → Number equation numbers math, and what\'s after it and references to it renumber', renumbered.numbers.e3 === '(1)' && renumbered.numbers.e2 === '(3)' && renumbered.refs[0] === '(3)' && renumbered.undo === 1, renumbered);
  await ctrl('KeyZ');
  await idle(page);
  check('one undo takes the number back', (await state()).refs[0] === '(2)');
  // Typing: Enter at the start of the heading puts a new heading before it, and the reference to it renumbers before
  // typing ends.
  const t = (await (await page.$('[data-id="t"] .tb.h1'))!.boundingBox())!;
  await page.mouse.click(t.x + 40, t.y + t.height / 2);
  await sleep(150);
  // The caret to the heading's start, as Home would.
  await page.evaluate(() => { const v = (window as any).mathmath.paper.typing.view; v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.near(v.state.doc.resolve(1)))); });
  await page.keyboard.press('Enter');
  await sleep(60);
  await page.keyboard.press('ArrowUp');
  await sleep(60);
  await page.keyboard.type('Start');
  await sleep(100);
  const typing = await state();
  const elsewhere = await page.evaluate(() => document.querySelector('[data-id="c"] .ref')?.textContent);
  check('a heading typed before a reference renumbers it while still typing, here and in other text', typing.refs[2] === 'Section 2' && elsewhere === 'Section 2', { refs: typing.refs, elsewhere });
  // The format bar's Ref: what it offers, and a reference to a heading in another text, which is given a label.
  await page.evaluate(() => { const v = (window as any).mathmath.paper.typing.view; v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.atEnd(v.state.doc))); });
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#format-bar button')].find((b) => b.textContent === 'Ref ▾')!.click());
  await sleep(100);
  const offered = await page.evaluate(() => [...document.querySelectorAll('#format-bar .format-menu button')].map((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim()));
  check('Ref offers what is numbered, in the order read', offered.length === 6 && offered[0] === 'Section 1 Start' && offered[1] === 'Section 2 Motion' && offered[2]!.startsWith('(1)') && offered[4] === 'Figure 1. The stone' && offered[5] === 'Section 2.1 Other', offered);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#format-bar .format-menu button')].at(-1)!.click());
  await sleep(100);
  await page.keyboard.press('Escape');
  await idle(page);
  await sleep(150);
  const done = await state();
  const label = done.blocks[2][0].label;
  check('a reference to a heading in another text gives it a label, and shows its number', /^L\d+$/.test(label ?? '') && JSON.stringify(done.refs) === '["(2)","Figure 1","Section 2","Section 2.1"]'
    && done.blocks[0][2].runs.at(-1).ref === label && done.blocks[0][1].label === 'Lm' && done.blocks[0][0].label === undefined, done);
  check('typing text with references, and labelling another text, is one step to undo', done.undo === 1, done.undo);
  await ctrl('KeyZ');
  await idle(page);
  const back = await state();
  check('one undo takes back the words, the reference and the label', back.blocks[2][0].label === undefined && JSON.stringify(back.refs) === '["(2)","Figure 1","Section 1"]', back);
  // What a reference names, taken away: it says so.
  await page.evaluate(() => { const d = (window as any).mathmath.doc; d.remove(new Set(['e2'])); });
  await sleep(150);
  check('a reference to what has gone shows (?)', (await state()).refs[0] === '(?)!');
  // Pasted from a MathMath text: a caption copied keeps its words and references, and the label stays with the first.
  const p = (await (await page.$('[data-id="t"] .tb:last-child'))!.boundingBox())!;
  await page.mouse.click(p.x + p.width - 2, p.y + p.height / 2);
  await sleep(300);
  await page.evaluate(() => { const v = (window as any).mathmath.paper.typing.view; v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.atEnd(v.state.doc))); });
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/html', '<div data-pm-slice="0 0 []"><div class="tb caption" data-label="Lf" style="position:fixed">Copy <span data-ref="Lm" style="color:red">Figure 9</span></div><div class="tb caption" data-label="Lnew">New</div></div>');
    dt.setData('text/plain', 'Copy\nNew');
    document.querySelector('[data-id="t"] .pm')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await sleep(100);
  await page.keyboard.press('Escape');
  await idle(page);
  const pastedRefs = await state();
  const caps = pastedRefs.blocks[0].filter((b: any) => b.kind === 'caption');
  check('a pasted caption keeps its references, and a copy\'s label stays with the first', caps.length === 2 && caps[0].label === undefined && caps[0].runs[1]?.ref === 'Lm' && caps[1].label === 'Lnew', caps);
  // A hostile file: a reference with markup for a label, a label on a paragraph, a label named twice, and a plot numbered.
  const bad = emptyWorksheet();
  const hb = [{ kind: 'caption', label: 'Lx', runs: [{ t: 'one' }] }, { kind: 'caption', label: 'Lx', runs: [{ t: 'two' }] }, { label: 'Lp', runs: [{ t: 'para ' }, { t: '', ref: '"><img src=x onerror=alert(1)>' }, { t: '', ref: 'Lx' }, { t: '', ref: 'Lp' }, { t: '', ref: 'pl' }] }];
  bad.texts = [{ id: 'h', left: 72, top: 72, width: 300, height: 0, text: words(hb), blocks: hb }, { id: 'nb', left: 72, top: 600, width: 300, height: 0, text: 'plain', blocks: [null] }] as never;
  bad.regions = [{ ...eq('pl', 300, 'x\\coloneq 1', true), content: { k: 'plot', x: null, ys: [], xAxis: { min: null, max: null, log: false }, yAxis: { min: null, max: null, log: false }, markers: false, width: 100, height: 80 } }] as never;
  await page.evaluate((f) => (window as any).mathmath.load('hostile-refs.mathmath', f), saveWorksheet(bad));
  await idle(page);
  await sleep(150);
  const hostile = await page.evaluate(() => ({
    refs: [...document.querySelectorAll('[data-id="h"] .ref')].map((e) => e.textContent),
    captions: [...document.querySelectorAll('[data-id="h"] .tb.caption')].length, img: !!document.querySelector('#sheet img'), numbers: document.querySelectorAll('.eq-number').length,
    plain: document.querySelector('[data-id="nb"]')?.textContent,
  }));
  check('a hostile file\'s references and labels are held to what typing makes', JSON.stringify(hostile.refs) === '["Figure 1","(?)","(?)"]' && hostile.captions === 2 && !hostile.img && hostile.numbers === 0 && hostile.plain === 'plain', hostile);
  await page.close();
}

// Table captions, numbered apart from figures, in other text too; and a caption dragged with its plot or picture,
// as one step to undo, while text that isn't only captions, or isn't just under it, stays.
{
  const page = await fresh();
  const plotAt = { id: 'p', left: 72, top: 100, alignX: 72, alignY: 100, disabled: false, content: { k: 'plot' as const, x: null, ys: [readTex('1')], xAxis: autoAxis(), yAxis: autoAxis(), markers: false, width: 200, height: 120 } };
  const load = async (texts: any[], plot: any = plotAt) => {
    const ws = emptyWorksheet();
    ws.regions = [plot];
    ws.texts = texts;
    await page.evaluate((f) => (window as any).mathmath.load('captions.mathmath', f), saveWorksheet(ws));
    await idle(page);
    await sleep(100);
  };
  // Where the plot's drawing ends, in points down the sheet.
  await load([]);
  const [bottom, drawn] = await page.evaluate(() => {
    const el = document.querySelector('[data-id="p"]') as HTMLElement;
    const k = el.offsetHeight / el.getBoundingClientRect().height * 72 / 96;
    const top = el.getBoundingClientRect().top;
    // Its axis names are drawn below its box.
    return [100 + el.offsetHeight * 72 / 96, 100 + Math.max(...[...el.querySelectorAll('*')].map((c) => (c.getBoundingClientRect().bottom - top) * k))];
  });
  const text = (id: string, left: number, top: number, blocks: any[], flow?: true) => ({ id, left, top, width: 0, height: 0, text: blocks.map((b) => b.runs.map((r: any) => r.t).join('')).join('\n'), blocks, ...(flow ? { flow } : {}) });
  const cap = (kind: string, t: string) => ({ kind, runs: [{ t }] });
  // Numbered apart: a figure, then a table, then a reference to each from other text.
  await load([
    text('c', 80, bottom + 4, [cap('caption', 'The plot.')]),
    text('t', 80, bottom + 60, [{ kind: 'table-caption', label: 'Lt', runs: [{ t: 'Sizes.' }] }, { kind: 'caption', label: 'Lf', runs: [{ t: 'Another.' }] }]),
    text('r', 80, bottom + 140, [{ runs: [{ t: 'See ' }, { t: '', ref: 'Lt' }, { t: ' and ' }, { t: '', ref: 'Lf' }] }]),
  ]);
  const numbers = await page.evaluate(() => ({
    before: [...document.querySelectorAll('.tb.caption, .tb.table-caption')].map((b) => getComputedStyle(b, '::before').content),
    refs: [...document.querySelectorAll('[data-id="r"] .ref')].map((e) => e.textContent),
    // The second text's captions count on from the first's: its table is Table 1, its figure Figure 2.
    reset: (document.querySelector('[data-id="t"]') as HTMLElement).style.counterReset,
  }));
  check('a table caption is numbered apart from figures, as it shows and where it is referred to',
    JSON.stringify(numbers.before) === '["\\"Figure \\" counter(fig) \\". \\"","\\"Table \\" counter(tab) \\". \\"","\\"Figure \\" counter(fig) \\". \\""]' && JSON.stringify(numbers.refs) === '["Table 1","Figure 2"]' && numbers.reset === 'h1 0 h2 0 fig 1 tab 0', numbers);
  // Drag the plot by its middle; which texts went with it.
  const dragPlot = async () => {
    const box = (await (await page.$('[data-id="p"] svg'))!.boundingBox())!;
    const undo0 = await page.evaluate(() => (window as any).mathmath.doc.undoStack.length);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 90, { steps: 6 });
    await page.mouse.up();
    await sleep(150);
    return page.evaluate((u) => {
      const d = (window as any).mathmath.doc;
      return { at: Object.fromEntries([...d.ws.regions, ...d.ws.texts].map((r: any) => [r.id, [r.left, r.top]])), steps: d.undoStack.length - u, selected: [...(window as any).mathmath.paper.selection] };
    }, undo0);
  };
  await load([
    text('c', 80, Math.round(drawn + 20), [cap('caption', 'The plot.'), { runs: [] }]),
    text('far', 80, Math.round(drawn + 60), [cap('caption', 'Far below.')]),
    text('side', 400, bottom + 4, [cap('caption', 'Beside it.')]),
  ]);
  const before = await page.evaluate(() => Object.fromEntries([...(window as any).mathmath.doc.ws.texts].map((r: any) => [r.id, [r.left, r.top]])));
  const dragged = await dragPlot();
  const moved = (id: string) => JSON.stringify(dragged.at[id]) !== JSON.stringify(before[id]);
  const delta = (id: string) => [dragged.at[id][0] - (id === 'p' ? 72 : before[id][0]), dragged.at[id][1] - (id === 'p' ? 100 : before[id][1])];
  await page.evaluate(() => (window as any).mathmath.doc.undo());
  await sleep(100);
  const undone = await page.evaluate(() => Object.fromEntries([...(window as any).mathmath.doc.ws.regions, ...(window as any).mathmath.doc.ws.texts].map((r: any) => [r.id, [r.left, r.top]])));
  check('a caption just under a plot and its axis names moves with it, by as much, as one step to undo, and captions further off stay',
    moved('p') && moved('c') && JSON.stringify(delta('c')) === JSON.stringify(delta('p')) && !moved('far') && !moved('side') && dragged.steps === 1
      && JSON.stringify(dragged.selected) === '["p"]'
      && JSON.stringify(undone.c) === JSON.stringify(before.c) && JSON.stringify(undone.p) === '[72,100]', { dragged, before, undone, bottom, drawn });
  // A paragraph under the plot, a caption with words besides, and a caption across the page all stay.
  const stays: Record<string, boolean> = {};
  for (const [id, t] of [
    ['para', text('para', 80, bottom + 4, [{ runs: [{ t: 'Just words.' }] }])],
    ['mixed', text('mixed', 80, bottom + 4, [cap('caption', 'The plot.'), { runs: [{ t: 'And more words.' }] }])],
    ['flow', text('flow', 36, bottom + 4, [cap('caption', 'The plot.')], true)],
    // A trace far past the plot's limits doesn't reach a caption well below it.
    ['clipped', text('clipped', 80, Math.round(drawn + 50), [cap('caption', 'Another figure.')])],
  ] as const) {
    await load([t], id === 'clipped' ? { ...plotAt, content: { ...plotAt.content, ys: [readTex('0')], yAxis: { min: 0.9, max: 1, log: false } } } : plotAt);
    const was = await page.evaluate((i) => (window as any).mathmath.doc.ws.texts.find((x: any) => x.id === i).top, id);
    const after = await dragPlot();
    stays[id] = after.at[id][1] === was && after.at.p[1] !== 100;
  }
  // The caption dragged alone moves alone.
  await load([text('c', 80, bottom + 4, [cap('caption', 'The plot.')])]);
  const capBox = (await (await page.$('[data-id="c"]'))!.boundingBox())!;
  await page.mouse.move(capBox.x + capBox.width / 2, capBox.y + capBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(capBox.x + capBox.width / 2 + 40, capBox.y + capBox.height / 2 + 60, { steps: 6 });
  await page.mouse.up();
  await sleep(150);
  const alone = await page.evaluate(() => { const d = (window as any).mathmath.doc; return { p: [d.ws.regions[0].left, d.ws.regions[0].top], c: d.ws.texts[0].top }; });
  check('text under a plot that isn\'t only its captions stays when the plot is dragged, and a caption dragged moves alone',
    stays.para === true && stays.mixed === true && stays.flow === true && stays.clipped === true && JSON.stringify(alone.p) === '[72,100]' && alone.c !== bottom + 4, { stays, alone });
  await page.close();
}

// Paper style's letters: accented letters, Greek and Cyrillic, in every style, come from the fonts the app serves, the
// math's face and CMU Serif, never from whatever the computer has; the degree sign from CMU Serif. And names in math.
{
  const page = await fresh();
  const sample = 'Café naïve Ångström señor ł ř ő ğ İ Tiếng Việt Ελληνικά Русский 5 °C ± 2 µm';
  const styles: { bold?: true; italic?: true }[] = [{}, { bold: true }, { italic: true }, { bold: true, italic: true }];
  const ws = emptyWorksheet();
  ws.textLook = 'paper';
  const blocks = [...styles.map((st) => ({ runs: [{ t: sample, ...st }] })), { runs: [{ t: '°' }] }];
  ws.texts = [{ id: 'i18n', left: 72, top: 72, width: 0, height: 0, text: blocks.map((b) => b.runs[0]!.t).join('\n'), blocks, flow: true }];
  // A name in math with a letter the math's faces lack, and one they have.
  ws.regions = [
    { id: 'name', left: 72, top: 400, alignX: 72, alignY: 408, disabled: false, content: readRegion('\\mathrm{Größe}') },
    { id: 'greek', left: 72, top: 440, alignX: 72, alignY: 448, disabled: false, content: readRegion('\\alpha+\\Gamma') },
  ];
  await page.evaluate((f) => (window as any).mathmath.load('letters.mathmath', f), saveWorksheet(ws));
  await page.evaluate(() => document.fonts.ready);
  await sleep(300);
  const cdp = await page.createCDPSession();
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
  const fontsOf = async (n: number): Promise<string[]> => {
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-id="i18n"] .tb:nth-child(${n})` });
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId, selector: '*' });
    const out = new Set<string>();
    for (const id of [nodeId, ...nodeIds]) {
      for (const f of (await cdp.send('CSS.getPlatformFontsForNode', { nodeId: id })).fonts) out.add(`${f.familyName}${f.isCustomFont ? '' : ' (system)'}`);
    }
    return [...out].sort();
  };
  const used = [];
  for (let n = 1; n <= 5; n++) used.push(await fontsOf(n));
  const mathFonts = async (id: string): Promise<string[]> => {
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-id="${id}"]` });
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId, selector: '*' });
    const out = new Set<string>();
    for (const n of [nodeId, ...nodeIds]) {
      for (const f of (await cdp.send('CSS.getPlatformFontsForNode', { nodeId: n })).fonts) out.add(`${f.familyName}${f.isCustomFont ? '' : ' (system)'}`);
    }
    return [...out].sort();
  };
  const names = { name: await mathFonts('name'), greek: await mathFonts('greek') };
  check('a name in math with a letter the math faces lack takes it from CMU Serif, and Greek stays in the math faces',
    JSON.stringify(names.name) === '["CMU Serif","KaTeX_Main"]' && JSON.stringify(names.greek) === '["KaTeX_Main","KaTeX_Math"]', names);
  check('accented letters, Greek and Cyrillic in Paper style come from the fonts the app serves, in every style, and the degree sign from CMU Serif',
    used.slice(0, 4).every((f) => JSON.stringify(f) === '["CMU Serif","KaTeX_Main"]') && JSON.stringify(used[4]) === '["CMU Serif"]', used);
  await page.close();
}

// A contour plot draws its other expressions too: a second function's contour lines in its own color, a point where it
// lies, arrows; one that can't be drawn says why, and so does a surface of three matrices, which has no heights over
// the plane.
{
  const page = await fresh();
  const ws = emptyWorksheet();
  const lines = ['f\\left(x,y\\right)\\coloneq x\\cdot e^{-x^{2}-y^{2}}', 'g\\left(x,y\\right)\\coloneq \\frac{x+y}{4}', 'P\\coloneq \\begin{pmatrix}0.7\\\\0\\\\f\\left(0.7,0\\right)\\end{pmatrix}',
    'X\\coloneq \\begin{pmatrix}0\\\\0.5\\end{pmatrix}', 'A\\coloneq \\begin{pmatrix}X\\\\X\\\\X\\\\X\\\\X\\\\X\\end{pmatrix}',
    'F\\left(u,v\\right)\\coloneq \\begin{pmatrix}u\\\\v\\\\u\\cdot v\\end{pmatrix}', 'S\\coloneq \\mathrm{CreateMesh}\\left(F,0,1,0,1,5,5\\right)'];
  ws.regions = lines.map((l, i) => ({ id: `m${i}`, left: 60, top: 40 + i * 50 - 8, alignX: 60, alignY: 40 + i * 50, disabled: false, content: readRegion(l) }));
  ws.regions.push({ id: 'p', left: 60, top: 460, alignX: 60, alignY: 360, disabled: false, content: {
    k: 'plot', x: null, ys: ['f', 'g', 'P', 'A', 'q', 'S'].map((e) => readTex(e)), markers: false, width: 300, height: 240, view: 'contour',
    xAxis: { ...autoAxis(), min: readTex('-2'), max: readTex('2') }, yAxis: { ...autoAxis(), min: readTex('-2'), max: readTex('2') },
  } as never });
  await page.evaluate((t) => (window as any).mathmath.load('contour-layers.mathmath', t), saveWorksheet(ws));
  await idle(page);
  await sleep(150);
  const got = await page.evaluate(() => {
    const el = document.querySelector('[data-id="p"]')!;
    return {
      contours: el.querySelectorAll('.layer-contour').length, points: el.querySelectorAll('.layer-point').length, whole: !el.querySelector('.plot-problem'),
      own: el.querySelectorAll('path:not(.layer-contour)[stroke-linecap="round"]').length,
      arrows: el.querySelectorAll('.layer-arrow').length,
      problems: [...el.querySelectorAll('.layer-problem')].map((x) => x.textContent),
    };
  });
  check('a contour plot draws a second function\'s contours, a point and arrows over its own', got.whole && got.contours === 1 && got.points === 1 && got.arrows === 2 && got.own > 1, got);
  check('a contour plot\'s expressions that can\'t be drawn say why, a surface of three matrices among them', JSON.stringify(got.problems) === JSON.stringify(['Expression 5: q isn\'t defined', 'Expression 6: A contour plot needs a matrix of heights or a function']), got.problems);
  await page.close();
}

// Offline: once opened, the app opens and calculates with no network, symbolic math too; a new version waits for a
// reload, fetches only what changed, and the page on the old one still calculates meanwhile. On a server of its own,
// which can go away, in a browser context of its own.
{
  let online = true;
  // A new version: sw.js with another version, and one file with new content and its new hash.
  let next = false;
  // The server's examples gain one this copy doesn't have.
  let extra = false;
  const EXTRA = { slug: 'brand-new', title: 'Brand new', summary: 'Newer than the copy kept.' };
  const CHANGED = '/licenses/cmu.txt';
  const asked = new Map<string, number>();
  const own = createServer((req, res) => {
    if (!online) return void req.socket.destroy();
    const at = decodeURIComponent(req.url!.split('?')[0]!);
    asked.set(at, (asked.get(at) ?? 0) + 1);
    const path = join('dist', at === '/' ? 'index.html' : at);
    if (extra && at === '/examples/index.json') return void res.end(JSON.stringify([...JSON.parse(readFileSync(path, 'utf8')), EXTRA]));
    if (extra && at === '/examples/brand-new.mathmath') return void res.end(readFileSync('dist/examples/beam.mathmath', 'utf8'));
    if (!existsSync(path) || !statSync(path).isFile()) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': mime[extname(path)] ?? 'application/octet-stream', 'content-security-policy': CSP });
    if (next && at === '/sw.js') {
      const sw = readFileSync(path, 'utf8').replace(/(const VERSION = \/\* VERSION \*\/ ")([^"]*)"/, '$1next"')
        .replace(new RegExp(`("url":"${CHANGED}","hash":")[^"]*"`), '$1changed00000000"');
      return void res.end(sw);
    }
    if (next && at === CHANGED) return void res.end(`${readFileSync(path, 'utf8')}\nChanged.\n`);
    createReadStream(path).pipe(res);
  });
  await new Promise<void>((r) => own.listen(0, '127.0.0.1', () => r()));
  const ownUrl = `http://127.0.0.1:${(own.address() as { port: number }).port}/`;
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`offline page error: ${String((e as Error).stack ?? e).slice(0, 300)}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`offline console: ${m.text().slice(0, 200)}`);
  });
  const dialogs: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.accept();
  });
  await page.evaluateOnNewDocument('globalThis.__name = (f) => f;');
  await page.evaluateOnNewDocument("try { localStorage.setItem('mathmath.splash', 'off') } catch {}");
  await page.goto(ownUrl);
  await page.waitForFunction('!!window.mathmath');
  const readied = await page.waitForFunction(() => document.querySelector('#toolbar .version')?.textContent?.includes('offline'), { timeout: 120000 }).then(() => true, () => false);
  const label = await page.evaluate(() => document.querySelector('#toolbar .version')?.textContent);
  check('opened once, the app says when it is kept for working offline, the algebra engine too', readied, label);
  // An example newer than the copy kept: its list doesn't have it, so the server's is asked, past the kept copy.
  extra = true;
  await page.goto(`${ownUrl}?example=brand-new`);
  await page.waitForFunction('!!window.mathmath');
  const newer = await page.waitForFunction(() => (window as any).mathmath.doc.name === 'Brand new', { timeout: 10000 }).then(() => true, () => false);
  check('kept for offline, the app still opens an example newer than itself from the server', newer && !!(await page.evaluate(() => navigator.serviceWorker.controller)), await page.evaluate(() => (window as any).mathmath.doc.name));
  await page.goto(ownUrl);
  await page.waitForFunction('!!window.mathmath');
  // The network goes. A reload still opens it, and it calculates, numbers and symbols.
  online = false;
  await page.reload();
  await page.waitForFunction('!!window.mathmath', { timeout: 30000 });
  const ws = emptyWorksheet();
  ws.regions = [
    { id: 'a', left: 72, top: 72, alignX: 72, alignY: 80, disabled: false, content: readRegion('a\\coloneq 6') },
    { id: 'b', left: 72, top: 110, alignX: 72, alignY: 118, disabled: false, content: readRegion('a\\cdot 7=') },
    { id: 'c', left: 72, top: 150, alignX: 72, alignY: 158, disabled: false, content: readRegion('\\frac{\\mathrm{d}}{\\mathrm{d}x}x^{3}\\to ') },
  ];
  ws.textLook = 'paper';
  ws.texts = [{ id: 't', left: 72, top: 200, width: 300, height: 0, text: 'Café Ελλάδα', blocks: [{ runs: [{ t: 'Café Ελλάδα' }] }] }];
  await page.evaluate((f) => (window as any).mathmath.load('offline.mathmath', f), saveWorksheet(ws));
  await page.waitForFunction(() => {
    const o = (window as any).mathmath.doc.outcomes;
    return o.get('b')?.value !== undefined && (o.get('c')?.value !== undefined || o.get('c')?.error);
  }, { timeout: 60000 }).catch(() => undefined);
  const away = await page.evaluate(async () => {
    const o = (window as any).mathmath.doc.outcomes;
    const fetched = async (u: string) => { try { return (await fetch(u)).ok; } catch { return false; } };
    return {
      b: o.get('b')?.value, c: o.get('c')?.value ?? o.get('c')?.error,
      example: await fetched('examples/index.json'), notice: await fetched('licenses/cmu.txt'),
      font: (await document.fonts.load('10pt "CMU Serif"', 'é')).length > 0,
    };
  });
  check('with no network, a reload opens the app, and it calculates numbers and symbols, with its examples, notices and fonts',
    away.b === '42' && typeof away.c === 'string' && away.c.includes('3') && !away.c.toLowerCase().includes('engine') && away.example && away.notice && away.font, away);
  // With no network, that newer example can't be had, and the app says so.
  dialogs.length = 0;
  const logged = problems.length;
  await page.goto(`${ownUrl}?example=brand-new`);
  await page.waitForFunction('!!window.mathmath', { timeout: 30000 });
  await sleep(1500);
  const said = await page.evaluate(() => ({ name: (window as any).mathmath.doc.name, href: location.href }));
  // The browser logs the request that found no network; that's what's being tested, not a fault.
  for (let i = problems.length - 1; i >= logged; i--) if (/ERR_EMPTY_RESPONSE/.test(problems[i]!)) problems.splice(i, 1);
  check('with no network, an example newer than the copy kept says it may come with a newer version', dialogs.length === 1 && /may come with a newer version/.test(dialogs[0]!) && said.name === 'Untitled' && said.href === ownUrl, { dialogs, said });
  await page.goto(ownUrl);
  await page.waitForFunction('!!window.mathmath', { timeout: 30000 });
  await page.evaluate((f) => (window as any).mathmath.load('offline.mathmath', f), saveWorksheet(ws));
  // A new version: only its changed files are fetched, the open page keeps working, and Reload changes to it.
  online = true;
  next = true;
  const before = new Map(asked);
  await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())?.update(); });
  const offered = await page.waitForSelector('#toolbar button.update:not([hidden])', { timeout: 60000 }).then(() => true, () => false);
  const fetchedAgain = [...asked].filter(([at, n]) => n > (before.get(at) ?? 0)).map(([at]) => at);
  await page.evaluate(() => {
    const d = (window as any).mathmath.doc;
    d.setMath(d.ws.regions[0], 'a\\coloneq 5');
  });
  await page.waitForFunction(() => (window as any).mathmath.doc.outcomes.get('b')?.value === '35', { timeout: 20000 }).catch(() => undefined);
  const stillWorks = await page.evaluate(() => (window as any).mathmath.doc.outcomes.get('b')?.value);
  check('a new version is offered, not forced, the open page still calculates, and nothing unchanged is fetched again',
    offered && stillWorks === '35' && JSON.stringify(fetchedAgain.sort()) === JSON.stringify([CHANGED, '/sw.js']), { offered, stillWorks, fetchedAgain });
  await page.evaluate(() => { (window as any).mathmath.doc.dirty = false; });
  const reloaded = page.waitForNavigation({ timeout: 30000 }).then(() => true, () => false);
  await page.click('#toolbar button.update');
  const changed = await reloaded;
  await page.waitForFunction('!!window.mathmath', { timeout: 30000 }).catch(() => undefined);
  const after = await page.evaluate(async () => ({
    controlled: !!navigator.serviceWorker.controller, waiting: !!(await navigator.serviceWorker.getRegistration())?.waiting,
    button: !!document.querySelector('#toolbar button.update:not([hidden])'),
  }));
  const engine = asked.get('/giac/vendor/giacwasm.js') ?? 0;
  const relabelled = await page.waitForFunction(() => document.querySelector('#toolbar .version')?.textContent?.includes('offline'), { timeout: 60000 }).then(() => true, () => false);
  const kept = await page.evaluate(async () => ({
    caches: (await caches.keys()).filter((k) => k.startsWith('mathmath-')).length,
    changed: await (await fetch('licenses/cmu.txt')).text().then((t) => t.includes('Changed.')),
  }));
  check('Reload changes to the new version, with its changed file, keeping the last version\'s cache, and the engine isn\'t fetched again',
    changed && after.controlled && !after.waiting && !after.button && relabelled && kept.caches === 2 && kept.changed && (asked.get('/giac/vendor/giacwasm.js') ?? 0) === engine,
    { changed, after, relabelled, kept, engine });
  // And the new version works offline too.
  online = false;
  await page.reload();
  await page.waitForFunction('!!window.mathmath', { timeout: 30000 }).catch(() => undefined);
  await page.evaluate((f) => (window as any).mathmath.load('offline.mathmath', f), saveWorksheet(ws));
  await page.waitForFunction(() => (window as any).mathmath.doc.outcomes.get('c')?.value !== undefined, { timeout: 60000 }).catch(() => undefined);
  const again = await page.evaluate(() => {
    const o = (window as any).mathmath.doc.outcomes;
    return { b: o.get('b')?.value, c: o.get('c')?.value };
  });
  check('the new version opens and calculates with no network, symbols too', again.b === '42' && typeof again.c === 'string' && again.c.includes('3'), again);
  await context.close();
  own.close();
}

check('no page errors, console errors or policy violations', problems.length === 0, problems);
console.log(`\n${passed} passed, ${failed} failed`);
await browser.close();
server.close();
process.exit(failed > 0 ? 1 : 0);

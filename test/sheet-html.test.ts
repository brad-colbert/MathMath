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


import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { buildAll } from '../examples/index.js';
import { Sheet } from '../examples/sheet.js';
import { sheetHtml } from '../src/render/sheet-html.js';

/** Math as its LaTeX, marked, so what was drawn can be read back. */
const math = (latex: string): string => `<m>${latex}</m>`;
const built = buildAll();
const example = (slug: string) => built.find((b) => b.slug === slug)!.sheet.ws;

describe('a worksheet as static HTML', () => {
  test('every example renders, with its words, in the order they are read', () => {
    for (const b of built) {
      const { html } = sheetHtml(b.sheet.ws, { math });
      expect(html, b.slug).toMatch(/^<div class="mm-sheet">/);
      const words = b.sheet.ws.texts.filter((t) => !t.blocks).map((t) => t.text.split('\n')[0]!.slice(0, 30).replace(/[&<>"]/g, (c) => `&${({ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' } as Record<string, string>)[c]};`));
      let at = 0;
      for (const w of words) {
        const found = html.indexOf(w, at);
        expect(found, `${b.slug}: ${w}`).toBeGreaterThan(-1);
        at = found;
      }
    }
  });

  test('answers are worked out as the paper shows them, in the unit asked for, and plots drawn as SVG', () => {
    const { html, missing } = sheetHtml(example('beam'), { math });
    expect(html).toContain('<m>w=544.8139\\ \\frac{\\mathrm{N}}{\\mathrm{m}}</m>');
    expect(html).toContain('<m>h_{\\text{min}}=21.4934\\ \\mathrm{mm}</m>');
    expect(html).toMatch(/<figure class="mm-plot"><svg class="plot-svg"[^>]*>.*<path d="M/s);
    // The note beside the plot stays beside it.
    expect(html).toMatch(/<div class="mm-row"><figure class="mm-plot">.*?<\/figure><div class="mm-text"><p>Blue, a 19 mm board/s);
    // Several traces each get their line beside their expression; an axis title names its axis.
    expect(html).toMatch(/<figcaption><svg width="16pt" height="8pt"[^>]*>.*?<\/svg><m>-y/s);
    expect(sheetHtml(example('tolerance'), { math }).html).toContain('<figcaption>boards: ');
    expect(missing).toEqual([]);
  });

  test("the sheet's own errors show as the paper shows them; what needs a browser is said in missing instead", () => {
    const tour = sheetHtml(example('tour'), { math });
    expect(tour.html).toContain('<m>d+t=</m> <span class="mm-error">units do not match</span>');
    expect(tour.missing).toEqual(['exact answers, which the algebra engine works out only in a browser: 3']);
    expect(sheetHtml(example('washer'), { math }).missing).toEqual(['pictures: 6']);
    expect(sheetHtml(example('fields'), { math }).missing).toEqual(['vector plots: 4', 'contour plots: 1']);
    // Not calculated: the math as written, nothing missing but the answers.
    const plain = sheetHtml(example('beam'), { math, calculate: false });
    expect(plain.html).toContain('<m>w=</m>');
    expect(plain.html).not.toContain('<svg');
  });

  test('formatted text keeps its headings, lists, looks, math in a line, references and equation numbers', () => {
    const s = new Sheet();
    s.formatted([
      { kind: 'title', runs: [{ t: 'Title' }] },
      { kind: 'h1', runs: [{ t: 'First' }] },
      { runs: [{ t: 'Bold', bold: true }, { t: ' and ' }, { t: 'red', color: '#ff0000' }, { t: ', with ' }, { latex: 'a\\coloneq 2' }, { t: ' in a line; see ' }, { ref: 'eq' }, { t: '.' }] },
      { kind: 'bullet', runs: [{ t: 'one <two>' }] },
      { kind: 'bullet', level: 1, runs: [{ t: 'nested' }] },
      { kind: 'number', runs: [{ t: 'numbered' }] },
    ]);
    s.paperStyle();
    s.row({ latex: 'a^{2}=', numbered: 'eq' });
    const { html } = sheetHtml(s.ws, { math, headingLevel: 2 });
    expect(html).toContain('<h2 class="mm-title">Title</h2>');
    expect(html).toContain('<h3 class="mm-h1"><span class="mm-secno">1</span> First</h3>');
    expect(html).toContain('<p><strong>Bold</strong> and <span style="color:#ff0000">red</span>, with <span class="mm-inline"><m>a\\mathrel{:=}2</m></span> in a line; see (1).</p>');
    expect(html).toContain('<ul><li>one &lt;two&gt;<ul><li>nested</li></ul></li></ul><ol><li>numbered</li></ol>');
    expect(html).toContain('<m>{a}^{2}=4</m> <span class="mm-eqno">(1)</span>');
  });

  test('it runs in plain Node, imported by file address as a site build does, with MathLive drawing the math', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mathmath-static-'));
    const root = new URL('..', import.meta.url).pathname;
    const script = join(dir, 'render.mts');
    writeFileSync(script, `
      import { readFileSync } from 'node:fs';
      const root = ${JSON.stringify(root)};
      const { sheetHtml } = await import(root + 'src/render/sheet-html.ts');
      const { loadWorksheet } = await import(root + 'src/format/native.ts');
      const { convertLatexToMarkup } = await import(root + 'node_modules/mathlive/mathlive-ssr.min.mjs');
      const ws = loadWorksheet(readFileSync(root + 'public/examples/beam.mathmath', 'utf8'));
      const r = sheetHtml(ws, { math: convertLatexToMarkup });
      console.log(JSON.stringify({ ok: r.html.includes('ML__') && r.html.includes('<svg'), missing: r.missing }));
    `);
    const out = execFileSync(join(root, 'node_modules/.bin/tsx'), [script], { encoding: 'utf8', cwd: dir });
    expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual({ ok: true, missing: [] });
  }, 60000);
});

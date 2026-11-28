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


/**
 * A worksheet as static HTML, with no page, worker or algebra engine: for a page about a sheet that a reader, or a
 * search engine, can read without running MathMath. Text keeps its paragraphs, headings, lists and looks; math shows
 * with the answers the engine works out here; X-Y, polar and Smith plots are drawn as SVG. Things side by side on
 * the sheet, as a row of math or a plot with a note beside it, stay side by side; otherwise it reads down the page.
 *
 * What it can't do here is left out and said in `missing`: exact answers (the algebra engine runs only in a
 * browser), pictures, surface, contour and vector field plots and polyhedra, and anything that reads a file.
 *
 * Math is drawn by the caller, as MathLive's Node build does it: `convertLatexToMarkup` from 'mathlive/ssr', with
 * its static stylesheet and fonts on the page. Class names start mm-, for the page to style.
 */
import { runWorksheet, type Outcome } from '../engine/evaluate.js';
import { regionLatex } from '../latex/region.js';
import { tex } from '../latex/latex.js';
import { type Content, type Region, type TextRegion, type Worksheet, textStyleOf } from '../model/ast.js';
import { type TextBlock, type TextRun, colorOf, inlineMath, isList, numbering, plainBlocks, refText, textBlocksOf } from '../model/richtext.js';
import { formatStored } from '../ui/format.js';
import { drawnStrings, escapeHtml as esc } from './drawn.js';
import { legendSwatch, polarSvg, smithSvg, xySvg } from './plot-svg.js';
import { type Shown, shownValue } from './shown.js';

export interface SheetHtmlOptions {
  /** Math as HTML, from LaTeX. MathMath's fixes to strings as they're drawn are made first. */
  math: (latex: string) => string;
  /** Work out answers and plots: true when left out. False shows the math as written, and any saved answers. */
  calculate?: boolean;
  /** The heading level a sheet's title starts at, below the page's own: 2 when left out, for h2. */
  headingLevel?: number;
}

export interface SheetHtml {
  /** A `<div class="mm-sheet">`, in reading order. */
  html: string;
  /** What was left out or not worked out, one line each, for whoever builds the page; empty when nothing was. */
  missing: string[];
}

type Plot = Extract<Content, { k: 'plot' }>;

/** A region's math with the definition sign spaced as the paper spaces it (ui/paper.ts). */
const display = (latex: string): string => latex.replace(/\\coloneq\s*/g, '\\mathrel{:=}').replace(/\\equiv\s*/g, '\\mathrel{\\equiv}');

/** The page's words for what's left out, counted. */
class Missing {
  private counts = new Map<string, number>();
  add(what: string): void {
    this.counts.set(what, (this.counts.get(what) ?? 0) + 1);
  }
  lines(): string[] {
    return [...this.counts].map(([what, n]) => `${what}: ${n}`);
  }
}

/** The worksheet as HTML. */
export function sheetHtml(ws: Worksheet, opts: SheetHtmlOptions): SheetHtml {
  const math = (latex: string): string => {
    try {
      return opts.math(drawnStrings(latex));
    } catch {
      return `<code>${esc(latex)}</code>`;
    }
  };
  const missing = new Missing();
  const outcomes = new Map<string, Outcome>();
  if (opts.calculate !== false) {
    try {
      for (const o of runWorksheet(ws)) outcomes.set(o.region.id, o);
    } catch (err) {
      missing.add(`the sheet couldn't be calculated (${(err as Error).message})`);
    }
  }
  const shown = (r: Region): Shown | undefined => {
    const o = outcomes.get(r.id);
    return o ? shownValue(o, ws.format) : undefined;
  };
  // Errors that are the sheet's, shown as the paper shows them, by region. One that's only for want of a browser,
  // the algebra engine or a file, is said in `missing` instead.
  const errors = new Map<string, string>();
  const ownError = (r: Region): string | undefined => {
    const e = outcomes.get(r.id)?.error;
    if (!e || e.kind === 'needs-file' || /needs symbolic evaluation/.test(e.reason)) return undefined;
    // A picture from a web address, which only a browser loads.
    if (/isn't loaded in this worksheet/.test(e.reason)) return undefined;
    return e.reason;
  };
  const inline = inlineMath(ws.texts, ws.regions);
  const numbers = numbering(ws, inline);
  const paper = ws.textLook === 'paper';
  const byId = new Map(ws.regions.map((r) => [r.id, r]));

  /** A math region's LaTeX as the paper shows it, answer and all; null for one with nothing to show. */
  const mathOf = (r: Region): string | null => {
    const c = r.content;
    if (c.k === 'draft') return c.latex;
    if (c.k === 'show') return regionLatex(c);
    if (c.k === 'include') return `\\text{Reference: ${c.file.replace(/[\\{}_%&#$^~]/g, (ch) => (ch === '\\' ? '\\textbackslash ' : `\\${ch}`))}}`;
    if (c.k === 'sym') {
      const m = display(regionLatex(c));
      const s = shown(r);
      if (s?.value) return `${m}${s.value}`;
      if (c.stored) return `${m}${tex(c.stored)}`;
      missing.add('exact answers, which the algebra engine works out only in a browser');
      return m;
    }
    if (c.k !== 'define' && c.k !== 'eval') return null;
    const m = display(regionLatex(c)).replace(/=$/, '');
    const shows = c.k === 'eval' || c.shown;
    if (!shows) return m;
    const s = shown(r);
    if (s?.value) return `${m}=${s.value}`;
    const format = c.format ?? ws.format;
    if (c.stored) return `${m}=${formatStored(c.stored, format)}`;
    const own = ownError(r);
    if (own) errors.set(r.id, own);
    else if (opts.calculate !== false) missing.add(s?.error ? `answers that need a browser or a file (${s.error})` : 'answers not worked out');
    return `${m}=`;
  };

  const plotHtml = (r: Region, c: Plot): string => {
    const s = shown(r);
    const svg = c.view === 'polar' ? polarSvg : c.view === 'smith' ? smithSvg : c.view === undefined ? xySvg : null;
    if (!svg || !s?.plot) {
      missing.add(svg ? 'plots not worked out' : `${c.view} plots`);
      return '';
    }
    const drawn = svg(c, s.plot, s.error, `mm-${r.id}`, true).svg;
    // The axes' units, which the paper shows beside them, go after the expressions.
    const unit = (latex: string | undefined): string => (latex ? ` <span class="mm-unit">(${math(latex)})</span>` : '');
    // Each trace's line beside its expression, when there are several, so colour is never alone; and the titles.
    const named = (title: string | undefined): string => (title ? `${esc(title)}: ` : '');
    const ys = named(c.yAxis.title) + c.ys.map((y, n) => `${c.ys.length > 1 ? legendSwatch(c, n) : ''}${math(tex(y))}`).join(', ') + (c.view === 'smith' ? '' : unit(s.plot.labels?.y));
    const label = c.view === 'smith' ? ys : c.x ? `${ys} <span class="mm-against">against</span> ${named(c.xAxis.title)}${math(tex(c.x))}${unit(s.plot.labels?.x)}` : ys;
    const title = c.title ? `<strong class="mm-plot-title">${esc(c.title)}</strong><br>` : '';
    return `<figure class="mm-plot">${drawn}<figcaption>${title}${label}</figcaption></figure>`;
  };

  const regionHtml = (r: Region): string => {
    const c = r.content;
    if (c.k === 'plot') return plotHtml(r, c);
    if (c.k === 'image') {
      missing.add('pictures');
      return '';
    }
    if (c.k === 'other') {
      missing.add(`regions of a kind MathMath doesn't show (${c.tag})`);
      return '';
    }
    const latex = mathOf(r);
    if (latex === null) return '';
    const n = numbers.equations.get(r.id);
    const error = errors.get(r.id);
    return `<div class="mm-math">${math(latex)}${error ? ` <span class="mm-error">${esc(error)}</span>` : ''}${n !== undefined ? ` <span class="mm-eqno">(${n})</span>` : ''}</div>`;
  };

  const runHtml = (run: TextRun): string => {
    if (run.math !== undefined) {
      const r = byId.get(run.math);
      const latex = r && inline.has(r.id) ? mathOf(r) : null;
      return latex === null ? '' : `<span class="mm-inline">${math(latex)}</span>`;
    }
    if (run.ref !== undefined) return esc(refText(numbers.labels.get(run.ref), paper));
    let h = esc(run.t).replace(/\n/g, '<br>');
    if (!h) return '';
    if (run.script === 'sub') h = `<sub>${h}</sub>`;
    if (run.script === 'sup') h = `<sup>${h}</sup>`;
    if (run.underline) h = `<u>${h}</u>`;
    if (run.italic) h = `<em>${h}</em>`;
    if (run.bold) h = `<strong>${h}</strong>`;
    const color = colorOf(run.color);
    if (color) h = `<span style="color:${color}">${h}</span>`;
    return h;
  };

  const level = (k: number): number => Math.min(6, (opts.headingLevel ?? 2) + k);
  const textHtml = (t: TextRegion): string => {
    const blocks: TextBlock[] = (t.blocks === undefined ? null : textBlocksOf(t.blocks, t.text)) ?? plainBlocks(t.text);
    const sections = new Map(numbers.targets.filter((x) => x.region === t.id && x.block !== undefined).map((x) => [x.block!, x]));
    const out: string[] = [];
    // Lists nest by level: open and close them as the levels go.
    const lists: string[] = [];
    const closeTo = (depth: number): void => {
      while (lists.length > depth) out.push(`</li></${lists.pop()!}>`);
    };
    blocks.forEach((b, i) => {
      const words = b.runs.map(runHtml).join('');
      const align = b.align && b.align !== 'left' ? ` style="text-align:${b.align}"` : '';
      if (isList(b)) {
        const tag = b.kind === 'number' ? 'ol' : 'ul';
        const depth = Math.max(0, Math.min(3, b.level ?? 0)) + 1;
        if (lists.length > depth) closeTo(depth);
        if (lists.length === depth && lists[depth - 1] !== tag) closeTo(depth - 1);
        if (lists.length === depth) out.push('</li>');
        while (lists.length < depth) {
          lists.push(tag);
          out.push(`<${tag}>`);
        }
        out.push(`<li${align}>${words}`);
        return;
      }
      closeTo(0);
      const target = sections.get(i);
      if (b.kind === 'title' || b.kind === 'h1' || b.kind === 'h2') {
        const h = level(b.kind === 'title' ? 0 : b.kind === 'h1' ? 1 : 2);
        const n = paper && target && b.kind !== 'title' ? `<span class="mm-secno">${esc(target.n)}</span> ` : '';
        out.push(`<h${h} class="mm-${b.kind}"${align}>${n}${words}</h${h}>`);
      } else if (b.kind === 'caption' || b.kind === 'table-caption') {
        const name = target ? `${b.kind === 'caption' ? 'Figure' : 'Table'} ${esc(target.n)}. ` : '';
        out.push(`<p class="mm-caption"${align}>${name}${words}</p>`);
      } else if (words) out.push(`<p${align}>${words}</p>`);
    });
    closeTo(0);
    const style = textStyleOf(t.style);
    const look = [style.bold ? 'font-weight:bold' : '', style.italic ? 'font-style:italic' : '', style.color ? `color:${style.color}` : '',
      style.size && style.size >= 14 ? `font-size:${(style.size / 10).toFixed(2)}em` : ''].filter(Boolean).join(';');
    return out.length ? `<div class="mm-text"${look ? ` style="${look}"` : ''}>${out.join('')}</div>` : '';
  };

  // Everything on the sheet, with where it starts and ends down the page: math has no height of its own, so its
  // line is taken to end a little below its baseline.
  type Item = { top: number; bottom: number; left: number; html: () => string };
  const items: Item[] = [];
  const margin = ws.page.margins.left;
  for (const t of ws.texts) items.push({ top: t.top, bottom: t.top + Math.max(t.height, 10), left: t.flow === true ? margin : t.left, html: () => textHtml(t) });
  for (const r of ws.regions) {
    if (inline.has(r.id)) continue;
    const c = r.content;
    const height = c.k === 'plot' || c.k === 'image' ? c.height : Math.max(12, r.alignY + 6 - r.top);
    items.push({ top: r.top, bottom: r.top + height, left: r.left, html: () => regionHtml(r) });
  }
  for (const o of ws.opaque) {
    items.push({
      top: o.top, bottom: o.top + o.height, left: o.left,
      html: () => {
        if (o.png && /^[A-Za-z0-9+/=]+$/.test(o.png)) {
          const mime = o.mime && /^image\/(png|jpeg|gif|webp)$/.test(o.mime) ? o.mime : 'image/png';
          return `<img class="mm-picture" alt="" width="${Math.round(o.width)}" height="${Math.round(o.height)}" src="data:${mime};base64,${o.png}">`;
        }
        missing.add(`regions of a kind MathMath doesn't show (${o.kind})`);
        return '';
      },
    });
  }
  items.sort((a, b) => a.top - b.top || a.left - b.left);
  // Things that overlap down the page are side by side: one row.
  const rows: Item[][] = [];
  let bottom = -Infinity;
  for (const it of items) {
    if (rows.length && it.top < bottom - 2) {
      rows.at(-1)!.push(it);
      bottom = Math.max(bottom, it.bottom);
    } else {
      rows.push([it]);
      bottom = it.bottom;
    }
  }
  const body = rows.map((row) => {
    const cells = row.sort((a, b) => a.left - b.left).map((it) => it.html()).filter(Boolean);
    if (cells.length === 0) return '';
    return cells.length === 1 ? cells[0] : `<div class="mm-row">${cells.join('')}</div>`;
  }).filter(Boolean);
  return { html: `<div class="mm-sheet">\n${body.join('\n')}\n</div>`, missing: missing.lines() };
}

/** A starting stylesheet for sheetHtml's markup; a page may use its own instead. */
export const SHEET_CSS = `.mm-sheet { display: grid; gap: 10px; }
.mm-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 28px; }
.mm-math { overflow-x: auto; max-width: 100%; }
.mm-eqno { color: #6b7280; margin-left: 12px; }
.mm-error { color: #b91c1c; font-size: 0.85em; font-style: italic; margin-left: 10px; }
.mm-row > .mm-text { flex: 1 1 200px; }
.mm-plot { margin: 0; max-width: 100%; }
.mm-plot svg { max-width: 100%; height: auto; }
.mm-plot figcaption { font-size: 0.9em; color: #4b5563; }
.mm-text p { margin: 0 0 6px; }
.mm-caption { font-size: 0.9em; color: #4b5563; }
.mm-secno { color: #6b7280; }
`;

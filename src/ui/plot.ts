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
 * Draws a plot as SVG, which prints as sharp vectors and matches the screen. Axis expressions and
 * limits are slots, edited in place like Mathcad's placeholders.
 */
import type { LimitKey, PlotData } from '../engine/evaluate.js';
import { tex } from '../latex/latex.js';
import type { Content } from '../model/ast.js';
import { mathMarkup } from './markup.js';
import { drawContour, drawSurface, drawVector } from './plot3d.js';
import type { MapRows } from '../engine/colormaps.js';
import { pointsPerPixel } from './zoom.js';
import { type BarRect, M, type Scale, TITLE, esc, label, legendSwatch, polarSvg, short, smithSvg, traceLook, xySvg } from '../render/plot-svg.js';

export { BAR_GAP, LINE_DASHES, SERIES, barGapOf, type Scale, label, scaleFor, svgId, symbol, ticks, traceLook } from '../render/plot-svg.js';

type Plot = Extract<Content, { k: 'plot' }>;

/** An axis limit as a number: gray when fitted to the data, in ink when typed. */
const limitNumber = (v: number, kind: 'auto' | 'typed'): string =>
  `<span class="${kind}">${esc(label(v)).replace(/10\^(-?\d+)$/, '10<sup>$1</sup>')}</span>`;


function markup(latex: string): string {
  try {
    return mathMarkup(latex);
  } catch {
    return esc(latex);
  }
}

const slot = (name: string, html: string, style: string, hint: string): string =>
  `<div class="slot${html ? '' : ' empty'}" data-slot="${name}" title="${hint}" style="${style}">${html || '&#9632;'}</div>`;


export function drawPlot(el: HTMLElement, c: Plot, data: PlotData | undefined, problem: string | undefined, palette?: MapRows): void {
  if (c.view === 'polar') {
    drawPolar(el, c, data, problem);
    return;
  }
  if (c.view === 'smith') {
    drawSmith(el, c, data, problem);
    return;
  }
  if (c.view === 'surface') {
    drawSurface(el, c, data, problem, palette);
    return;
  }
  if (c.view === 'contour') {
    drawContour(el, c, data, problem, palette);
    return;
  }
  if (c.view === 'vector') {
    drawVector(el, c, data, problem, palette);
    return;
  }
  const { svg, m, area, sx, sy, traces, bars } = xySvg(c, data, problem, el.dataset.id);
  const [w, h] = [c.width, c.height];
  const [hasTitle, hasX, hasY] = [c.title !== undefined, c.xAxis.title !== undefined, c.yAxis.title !== undefined];

  // The y expressions double as the legend: each carries its trace's line, so color is never alone.
  const swatch = (n: number): string => legendSwatch(c, n);
  // Each axis's unit sits after its expression: gray when it's the default, and clicked to choose another.
  const labels = data?.labels;
  const unit = (name: 'xunit' | 'yunit', latex: string | undefined, chosen: boolean | undefined): string => (latex
    ? `<span class="axis-unit${chosen ? '' : ' auto'}" data-slot="${name}" title="${chosen ? 'The unit this axis shows. Clear it for the default' : 'The default unit. Click to show the axis in another, such as ft'}">(${markup(latex)})</span>`
    : '');
  const ys = c.ys.map((y, n) => `<div class="ylabel">${c.ys.length > 1 ? swatch(n) : ''}${markup(tex(y))}</div>`).join('')
    + unit('yunit', labels?.y, labels?.yChosen);
  // A typed limit shows its value in the axis's unit, as the limits fitted to the data do, so 0.2·s on an axis in
  // seconds reads 0.2. Its expression comes back to edit; one that doesn't calculate stays as typed.
  const limit = (key: LimitKey, auto: number | undefined): string => {
    const e = key === 'xmin' ? c.xAxis.min : key === 'xmax' ? c.xAxis.max : key === 'ymin' ? c.yAxis.min : c.yAxis.max;
    const typed = data?.limits[key];
    if (e) return typed !== undefined ? limitNumber(typed, 'typed') : markup(tex(e));
    return auto !== undefined ? limitNumber(auto, 'auto') : '';
  };
  const auto = (s: Scale | string): { lo?: number; hi?: number } => (typeof s === 'string' ? {} : { lo: s.lo, hi: s.hi });
  const [ax, ay] = [auto(sx), auto(sy)];
  const below = area.y + area.h;
  const html = [
    svg,
    slot('ys', ys, `left:${m.left - M.left}pt;top:${area.y}pt;width:${M.left - 26}pt;height:${area.h}pt`, 'y values. Separate several with commas'),
    slot('x', c.x ? `${markup(tex(c.x))}${unit('xunit', labels?.x, labels?.xChosen)}` : '', `left:${area.x}pt;width:${area.w}pt;top:${below + M.bottom - 16}pt`, 'x values'),
    slot('ymax', limit('ymax', ay.hi), `left:${area.x - 28}pt;width:25pt;top:${area.y - 4}pt;justify-content:flex-end`, 'Top of the y axis. Leave empty to fit the data'),
    slot('ymin', limit('ymin', ay.lo), `left:${area.x - 28}pt;width:25pt;top:${below - 7}pt;justify-content:flex-end`, 'Bottom of the y axis. Leave empty to fit the data'),
    slot('xmin', limit('xmin', ax.lo), `left:${area.x - 4}pt;top:${below + 2}pt`, 'Left end of the x axis. Leave empty to fit the data'),
    slot('xmax', limit('xmax', ax.hi), `left:${area.x + area.w - 28}pt;top:${below + 2}pt;justify-content:flex-end;width:32pt`, 'Right end of the x axis. Leave empty to fit the data'),
    hasTitle ? slot('title', esc(c.title!), `left:${area.x}pt;width:${area.w}pt;top:0;height:${TITLE.top}pt`, 'Plot title. Click to type it; Format turns it off') : '',
    hasX ? slot('titlex', esc(c.xAxis.title!), `left:${area.x}pt;width:${area.w}pt;top:${h - TITLE.bottom}pt;height:${TITLE.bottom}pt`, 'x axis title. Click to type it; Format turns it off') : '',
    hasY ? slot('titley', esc(c.yAxis.title!), `left:0;width:${TITLE.left}pt;top:${area.y}pt;height:${area.h}pt`, 'y axis title. Click to type it; Format turns it off') : '',
    '<div class="readout" hidden></div>',
  ].join('');
  el.innerHTML = html;
  el.style.width = `${w}pt`;
  el.style.height = `${h}pt`;
  if (typeof sx !== 'string' && typeof sy !== 'string') {
    // The traces that draw a line or points, which a pointer close to one of their points reads before a bar.
    const drawn = traces.map((_, n) => {
      const look = traceLook(c, n);
      return !look.bars || look.line || look.points !== 'none';
    });
    hover(el, traces, sx, sy, area, bars, drawn);
  }
}

/** Shows a line's point close to the pointer, or else the bar under it, or else the nearest point. */
function hover(
  el: HTMLElement, traces: PlotData['traces'], sx: Scale, sy: Scale, area: { x: number; y: number; w: number; h: number }, bars: BarRect[], drawn: boolean[],
): void {
  const svg = el.querySelector<SVGSVGElement>('.plot-svg')!;
  const readout = el.querySelector<HTMLElement>('.readout')!;
  const unmap = (s: Scale, t: number): number => (s.log ? 10 ** (Math.log10(s.lo) + t * (Math.log10(s.hi) - Math.log10(s.lo))) : s.lo + t * (s.hi - s.lo));
  svg.addEventListener('mousemove', (e) => {
    const box = svg.getBoundingClientRect();
    const [px, py] = [(e.clientX - box.left) * pointsPerPixel(), (e.clientY - box.top) * pointsPerPixel()];
    if (px < area.x || px > area.x + area.w || py < area.y || py > area.y + area.h) {
      readout.hidden = true;
      return;
    }
    // A bar is read anywhere in its column, so a short one is as easy to point at as a tall one; but a line drawn over
    // the bars, as a histogram's curve, is read where the pointer is within a few points of one of its points.
    const page = (s: Scale, v: number, from: number, size: number, flip: boolean): number => {
      const [a, b, x] = s.log ? [Math.log10(s.lo), Math.log10(s.hi), Math.log10(v)] : [s.lo, s.hi, v];
      const f = (x - a) / (b - a);
      return flip ? from + size - f * size : from + f * size;
    };
    let close: { d: number; i: number; n: number } | null = null;
    for (let n = 0; bars.length > 0 && n < traces.length; n++) {
      const t = traces[n]!;
      if (!drawn[n]) continue;
      for (let i = 0; i < t.x.length; i++) {
        const d = Math.hypot(page(sx, t.x[i]!, area.x, area.w, false) - px, page(sy, t.y[i]!, area.y, area.h, true) - py);
        if (d <= 6 && (!close || d < close.d)) close = { d, i, n };
      }
    }
    const bar = close ? undefined : bars.find((r) => px >= r.x && px <= r.x + r.w);
    if (close) {
      const t = traces[close.n]!;
      readout.hidden = false;
      readout.textContent = `${traces.length > 1 ? `trace ${close.n + 1}: ` : ''}x = ${Number(t.x[close.i]!.toPrecision(6))}, y = ${Number(t.y[close.i]!.toPrecision(6))}`;
      return;
    }
    if (bar) {
      const t = traces[bar.n]!;
      readout.hidden = false;
      readout.textContent = `${traces.length > 1 ? `trace ${bar.n + 1}: ` : ''}x = ${Number(t.x[bar.i]!.toPrecision(6))}, y = ${Number(t.y[bar.i]!.toPrecision(6))}`;
      return;
    }
    const x = unmap(sx, (px - area.x) / area.w);
    const y = unmap(sy, 1 - (py - area.y) / area.h);
    let best: { d: number; x: number; y: number; n: number } | null = null;
    traces.forEach((t, n) => {
      for (let i = 0; i < t.x.length; i++) {
        const dx = (t.x[i]! - x) / (sx.hi - sx.lo);
        const dy = (t.y[i]! - y) / (sy.hi - sy.lo);
        const d = dx * dx + dy * dy;
        if (Number.isFinite(d) && (!best || d < best.d)) best = { d, x: t.x[i]!, y: t.y[i]!, n };
      }
    });
    if (!best) return;
    const b: { x: number; y: number; n: number } = best;
    readout.hidden = false;
    readout.textContent = `${traces.length > 1 ? `trace ${b.n + 1}: ` : ''}x = ${Number(b.x.toPrecision(6))}, y = ${Number(b.y.toPrecision(6))}`;
  });
  svg.addEventListener('mouseleave', () => {
    readout.hidden = true;
  });
}

/**
 * A polar plot: x is the angle, in radians, counterclockwise from the right, and each y a radius. Rings mark
 * the radius and spokes every 30°; a radius typed at the top end of the scale fixes the outer ring.
 */
function drawPolar(el: HTMLElement, c: Plot, data: PlotData | undefined, problem: string | undefined): void {
  const { svg, m, area, cx, cy, R, rmax } = polarSvg(c, data, problem, el.dataset.id);
  const [w, h] = [c.width, c.height];
  const [hasTitle, hasX, hasY] = [c.title !== undefined, c.xAxis.title !== undefined, c.yAxis.title !== undefined];
  const traces = data?.traces ?? [];
  const swatch = (n: number): string => legendSwatch(c, n);
  const ys = c.ys.map((y, n) => `<div class="ylabel">${c.ys.length > 1 ? swatch(n) : ''}${markup(tex(y))}</div>`).join('');
  const limit = c.yAxis.max && data?.limits.ymax === undefined ? markup(tex(c.yAxis.max)) : rmax !== undefined ? limitNumber(rmax, c.yAxis.max ? 'typed' : 'auto') : '';
  el.innerHTML = [
    svg,
    slot('ys', ys, `left:${m.left - M.left}pt;top:${area.y}pt;width:${M.left - 26}pt;height:${area.h}pt`, 'Radius. Separate several with commas'),
    slot('x', c.x ? markup(tex(c.x)) : '', `left:${area.x}pt;width:${area.w}pt;top:${area.y + area.h + M.bottom - 16}pt`, 'Angle, in radians'),
    slot('ymax', limit, `left:${(cx + R - 26).toFixed(2)}pt;width:25pt;top:${(cy + 3).toFixed(2)}pt;justify-content:flex-end`, 'Radius of the outer ring. Leave empty to fit the data'),
    hasTitle ? slot('title', esc(c.title!), `left:${area.x}pt;width:${area.w}pt;top:0;height:${TITLE.top}pt`, 'Plot title. Click to type it; Format turns it off') : '',
    hasX ? slot('titlex', esc(c.xAxis.title!), `left:${area.x}pt;width:${area.w}pt;top:${h - TITLE.bottom}pt;height:${TITLE.bottom}pt`, 'Angle title. Click to type it; Format turns it off') : '',
    hasY ? slot('titley', esc(c.yAxis.title!), `left:0;width:${TITLE.left}pt;top:${area.y}pt;height:${area.h}pt`, 'Radius title. Click to type it; Format turns it off') : '',
    '<div class="readout" hidden></div>',
  ].join('');
  el.style.width = `${w}pt`;
  el.style.height = `${h}pt`;
  if (rmax !== undefined && rmax > 0) polarHover(el, traces, { cx, cy, R, rmax });
}

/** Shows the nearest point under the pointer, as an angle in degrees and a radius. */
function polarHover(el: HTMLElement, traces: PlotData['traces'], g: { cx: number; cy: number; R: number; rmax: number }): void {
  const svg = el.querySelector<SVGSVGElement>('.plot-svg')!;
  const readout = el.querySelector<HTMLElement>('.readout')!;
  svg.addEventListener('mousemove', (e) => {
    const box = svg.getBoundingClientRect();
    const [px, py] = [(e.clientX - box.left) * pointsPerPixel(), (e.clientY - box.top) * pointsPerPixel()];
    if (Math.hypot(px - g.cx, py - g.cy) > g.R) {
      readout.hidden = true;
      return;
    }
    let best: { d: number; th: number; r: number; n: number } | null = null;
    traces.forEach((t, n) => {
      for (let i = 0; i < t.x.length; i++) {
        const [th, r] = [t.x[i]!, t.y[i]!];
        if (!Number.isFinite(th) || !Number.isFinite(r)) continue;
        const qx = g.cx + (r / g.rmax) * g.R * Math.cos(th);
        const qy = g.cy - (r / g.rmax) * g.R * Math.sin(th);
        const d = (qx - px) ** 2 + (qy - py) ** 2;
        if (!best || d < best.d) best = { d, th, r, n };
      }
    });
    if (!best) return;
    const b: { th: number; r: number; n: number } = best;
    readout.hidden = false;
    readout.textContent = `${traces.length > 1 ? `trace ${b.n + 1}: ` : ''}θ = ${Number(((b.th * 180) / Math.PI).toPrecision(5))}°, r = ${Number(b.r.toPrecision(6))}`;
  });
  svg.addEventListener('mouseleave', () => {
    readout.hidden = true;
  });
}



/**
 * A Smith chart: each y is complex reflection coefficients Γ, drawn in the unit circle. Circles of constant
 * normalized resistance and arcs of constant reactance mark z = (1 + Γ)/(1 − Γ); the centre is a match.
 */
function drawSmith(el: HTMLElement, c: Plot, data: PlotData | undefined, problem: string | undefined): void {
  const { svg, m, area, cx, cy, R, traces } = smithSvg(c, data, problem, el.dataset.id);
  const [w, h] = [c.width, c.height];
  const [hasTitle, hasX, hasY] = [c.title !== undefined, c.xAxis.title !== undefined, c.yAxis.title !== undefined];
  const swatch = (n: number): string => legendSwatch(c, n);
  const ys = c.ys.map((y, n) => `<div class="ylabel">${c.ys.length > 1 ? swatch(n) : ''}${markup(tex(y))}</div>`).join('');
  el.innerHTML = [
    svg,
    slot('ys', ys, `left:${m.left - M.left}pt;top:${area.y}pt;width:${M.left - 26}pt;height:${area.h}pt`, 'Reflection coefficients Γ. Separate several with commas'),
    slot('x', c.x ? markup(tex(c.x)) : '', `left:${area.x}pt;width:${area.w}pt;top:${area.y + area.h + M.bottom - 16}pt`, 'What Γ is swept over, as a frequency, shown on hover. Optional'),
    hasTitle ? slot('title', esc(c.title!), `left:${area.x}pt;width:${area.w}pt;top:0;height:${TITLE.top}pt`, 'Plot title. Click to type it; Format turns it off') : '',
    hasX ? slot('titlex', esc(c.xAxis.title!), `left:${area.x}pt;width:${area.w}pt;top:${h - TITLE.bottom}pt;height:${TITLE.bottom}pt`, 'Swept value title. Click to type it; Format turns it off') : '',
    hasY ? slot('titley', esc(c.yAxis.title!), `left:0;width:${TITLE.left}pt;top:${area.y}pt;height:${area.h}pt`, 'Γ title. Click to type it; Format turns it off') : '',
    '<div class="readout" hidden></div>',
  ].join('');
  el.style.width = `${w}pt`;
  el.style.height = `${h}pt`;
  smithHover(el, traces, { cx, cy, R });
}

/** Shows the nearest point under the pointer: Γ as magnitude and angle, z normalized to Z0, and the swept value. */
function smithHover(el: HTMLElement, traces: PlotData['traces'], g: { cx: number; cy: number; R: number }): void {
  const svg = el.querySelector<SVGSVGElement>('.plot-svg')!;
  const readout = el.querySelector<HTMLElement>('.readout')!;
  svg.addEventListener('mousemove', (e) => {
    const box = svg.getBoundingClientRect();
    const [px, py] = [(e.clientX - box.left) * pointsPerPixel(), (e.clientY - box.top) * pointsPerPixel()];
    if (Math.hypot(px - g.cx, py - g.cy) > g.R) {
      readout.hidden = true;
      return;
    }
    let best: { d: number; i: number; n: number } | null = null;
    traces.forEach((t, n) => {
      for (let i = 0; i < t.x.length; i++) {
        if (!Number.isFinite(t.x[i]!) || !Number.isFinite(t.y[i]!)) continue;
        const d = (g.cx + t.x[i]! * g.R - px) ** 2 + (g.cy - t.y[i]! * g.R - py) ** 2;
        if (!best || d < best.d) best = { d, i, n };
      }
    });
    if (!best) return;
    const b: { i: number; n: number } = best;
    const t = traces[b.n]!;
    const [gr, gi] = [t.x[b.i]!, t.y[b.i]!];
    // z = (1 + Γ)/(1 − Γ)
    const [nr, ni, dr, di] = [1 + gr, gi, 1 - gr, -gi];
    const q = dr * dr + di * di;
    const [zr, zi] = [(nr * dr + ni * di) / q, (ni * dr - nr * di) / q];
    const z = q === 0 ? '∞' : `${short(zr)} ${zi < 0 ? '−' : '+'} ${short(Math.abs(zi))}j`;
    const swept = t.param ? `x = ${short(t.param[b.i]!)}, ` : '';
    readout.hidden = false;
    readout.textContent = `${traces.length > 1 ? `trace ${b.n + 1}: ` : ''}${swept}Γ = ${short(Math.hypot(gr, gi))}∠${short((Math.atan2(gi, gr) * 180) / Math.PI)}°, z = ${z}`;
  });
  svg.addEventListener('mouseleave', () => {
    readout.hidden = true;
  });
}

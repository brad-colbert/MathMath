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
 * Plots drawn as SVG, as text, with no page: X-Y, polar and Smith charts, and what they share with the rest of the
 * plots (ui/plot.ts adds the slots and hover; ui/plot3d.ts draws surfaces, contours and fields). Runs in Node too.
 */
import type { PlotData } from '../engine/evaluate.js';
import type { Content, TraceStyle } from '../model/ast.js';

export type Plot = Extract<Content, { k: 'plot' }>;

/** Validated for white paper. Contrast is low for some, so each trace also gets its own dash. */
export const SERIES = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
export const DASHES = ['', '6 3', '2 3', '8 3 2 3', '1 2', '10 4', '4 2 1 2', '3 5'];
export const INK = '#0b0b0b';

/** The dash patterns a trace's line can be given by name. */
export const LINE_DASHES: Record<NonNullable<TraceStyle['line']>, string> = { solid: '', dash: '6 3', dot: '1.5 2.5', dashdot: '8 3 2 3', none: '' };

export const POINTS: readonly NonNullable<TraceStyle['points']>[] = ['none', 'circle', 'square', 'triangle', 'cross'];

/** A region's id as it can appear in an SVG id and url(#…): ids come from the file. */
export const svgId = (id: string | undefined): string => (id ?? '').replace(/[^A-Za-z0-9_-]/g, '_');

/** How trace n is drawn: its own style where set, the plot's defaults otherwise. */
export function traceLook(c: Plot, n: number): { color: string; dash: string; line: boolean; weight: number; points: NonNullable<TraceStyle['points']>; bars: boolean } {
  // A file's styles go into the drawing's markup, so only values the trace panel could have made are used.
  const given = c.traces?.[n] ?? {};
  const s: { [K in keyof TraceStyle]?: TraceStyle[K] | undefined } = {
    color: typeof given.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(given.color) ? given.color : undefined,
    line: given.line && Object.hasOwn(LINE_DASHES, given.line) ? given.line : undefined,
    weight: typeof given.weight === 'number' && given.weight > 0 && given.weight <= 50 ? given.weight : undefined,
    points: given.points && POINTS.includes(given.points) ? given.points : undefined,
  };
  // Bars are an X-Y plot's; other views draw the trace as a line. A bar trace has no line or points unless given.
  const bars = given.kind === 'bars' && c.view === undefined;
  return {
    color: s.color ?? SERIES[n % SERIES.length]!,
    dash: s.line ? LINE_DASHES[s.line] : DASHES[n % DASHES.length]!,
    line: s.line ? s.line !== 'none' : !c.markers && !bars,
    weight: s.weight ?? 1.5,
    points: s.points ?? (c.markers && !bars ? 'circle' : 'none'),
    bars,
  };
}

/** The gap between bars when the plot doesn't set one, as a fraction of the space for each x. */
export const BAR_GAP = 0.2;

/** The plot's gap between bars, from 0 (touching) to 0.9. A file's value outside that is ignored. */
export const barGapOf = (c: Plot): number => (typeof c.barGap === 'number' && c.barGap >= 0 && c.barGap <= 0.9 ? c.barGap : BAR_GAP);

/** A bar as drawn, in points, for the page's hover: trace n's point i. */
export interface BarRect { x: number; y: number; w: number; h: number; n: number; i: number }

/**
 * Where the bars of an X-Y plot go, in the x axis's own terms (log10 of x on a log axis): the space for each x, the
 * smallest gap between the bar traces' x values, and each bar trace's offset from its x and width. Bar traces stand
 * side by side, in their order in the plot, so the legend reads left to right.
 */
export function barLayout(c: Plot, traces: PlotData['traces'], log: boolean): { unit: number; offset: Map<number, number>; width: number } | null {
  const ns = traces.map((_, n) => n).filter((n) => traceLook(c, n).bars && !traces[n]!.error);
  if (ns.length === 0) return null;
  const xs: number[] = [];
  for (const n of ns) for (const x of traces[n]!.x) if (Number.isFinite(x) && !(log && x <= 0)) xs.push(log ? Math.log10(x) : x);
  xs.sort((a, b) => a - b);
  let unit = Infinity;
  for (let i = 1; i < xs.length; i++) {
    const d = xs[i]! - xs[i - 1]!;
    if (d > 1e-12 * Math.max(1, Math.abs(xs[i]!)) && d < unit) unit = d;
  }
  // One x, or all the same: a bar as wide as one step of the x values would be, if they were 0, 1, 2…
  if (!Number.isFinite(unit)) unit = log ? 0.2 : 1;
  const group = unit * (1 - barGapOf(c));
  const width = group / ns.length;
  const offset = new Map(ns.map((n, k) => [n, -group / 2 + (k + 0.5) * width]));
  return { unit, offset, width };
}

/** A point symbol at (x, y), its size following the line weight. */
export function symbol(kind: NonNullable<TraceStyle['points']>, x: number, y: number, color: string, weight: number): string {
  const r = 1.6 + weight * 0.4;
  switch (kind) {
    case 'circle': return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${r.toFixed(2)}" fill="${color}" stroke="#fff" stroke-width="0.75"/>`;
    case 'square': return `<rect x="${(x - r).toFixed(2)}" y="${(y - r).toFixed(2)}" width="${(2 * r).toFixed(2)}" height="${(2 * r).toFixed(2)}" fill="${color}" stroke="#fff" stroke-width="0.75"/>`;
    case 'triangle': return `<path d="M${x.toFixed(2)} ${(y - 1.2 * r).toFixed(2)}L${(x + 1.1 * r).toFixed(2)} ${(y + 0.8 * r).toFixed(2)}L${(x - 1.1 * r).toFixed(2)} ${(y + 0.8 * r).toFixed(2)}Z" fill="${color}" stroke="#fff" stroke-width="0.75"/>`;
    case 'cross': return `<path d="M${(x - r).toFixed(2)} ${(y - r).toFixed(2)}L${(x + r).toFixed(2)} ${(y + r).toFixed(2)}M${(x + r).toFixed(2)} ${(y - r).toFixed(2)}L${(x - r).toFixed(2)} ${(y + r).toFixed(2)}" stroke="${color}" stroke-width="${Math.max(1, weight * 0.8).toFixed(2)}" stroke-linecap="round"/>`;
    default: return '';
  }
}
export const SECONDARY = '#52514e';

/** A trace's entry in the legend: its line and point symbol, so color is never alone. */
export function legendSwatch(c: Plot, n: number): string {
  const look = traceLook(c, n);
  if (look.bars) return `<svg width="16pt" height="8pt" viewBox="0 0 16 8"><rect x="3" y="0.5" width="10" height="7" fill="${look.color}"/></svg>`;
  const line = look.line ? `<line x1="0" y1="4" x2="16" y2="4" stroke="${look.color}" stroke-width="${look.weight}"${look.dash ? ` stroke-dasharray="${look.dash}"` : ''}/>` : '';
  const mark = look.points !== 'none' || !look.line ? symbol(look.points !== 'none' ? look.points : 'circle', 8, 4, look.color, Math.min(look.weight, 1.5)) : '';
  return `<svg width="16pt" height="8pt" viewBox="0 0 16 8">${line}${mark}</svg>`;
}
export const GRID = '#e6e5e1';

/** Space around the plot area, in points: room for limits, tick labels and axis expressions. */
export const M = { left: 62, right: 10, top: 8, bottom: 40 };


export interface Scale {
  lo: number;
  hi: number;
  log: boolean;
}

/** Tick positions at 1, 2 or 5 times a power of ten, or at decades on a log axis. */
export function ticks(s: Scale, count = 5): number[] {
  if (!(s.hi > s.lo)) return [s.lo];
  if (s.log) {
    const out: number[] = [];
    for (let p = Math.ceil(Math.log10(s.lo)); p <= Math.floor(Math.log10(s.hi)); p++) out.push(10 ** p);
    return out.length >= 2 ? out : [s.lo, s.hi];
  }
  const raw = (s.hi - s.lo) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((st) => st >= raw) ?? 10 * power;
  const out: number[] = [];
  for (let v = Math.ceil(s.lo / step) * step; v <= s.hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

/** Limits from the data, widened to round values, unless typed on the plot. */
export function scaleFor(values: Float64Array[], log: boolean, min?: number, max?: number): Scale | string {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    for (const x of v) {
      if (!Number.isFinite(x) || (log && x <= 0)) continue;
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
  }
  if (min !== undefined) lo = min;
  if (max !== undefined) hi = max;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return log ? 'A log axis needs values above 0' : 'There are no points to plot';
  if (log && lo <= 0) return 'A log axis needs limits above 0';
  if (lo === hi) {
    const pad = log ? 10 : Math.abs(lo) || 1;
    [lo, hi] = log ? [lo / pad, hi * pad] : [lo - pad / 2, hi + pad / 2];
  }
  if (log) {
    if (min === undefined) lo = 10 ** Math.floor(Math.log10(lo));
    if (max === undefined) hi = 10 ** Math.ceil(Math.log10(hi));
  } else {
    const t = ticks({ lo, hi, log: false });
    const step = t.length > 1 ? t[1]! - t[0]! : (hi - lo);
    if (min === undefined) lo = Math.floor(lo / step + 1e-9) * step;
    if (max === undefined) hi = Math.ceil(hi / step - 1e-9) * step;
  }
  return { lo, hi, log };
}

/** A short, readable tick label. */
export function label(v: number): string {
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) {
    const p = Math.floor(Math.log10(a));
    const m = Number((v / 10 ** p).toPrecision(3));
    return m === 1 ? `10^${p}` : `${m}·10^${p}`;
  }
  return String(Number(v.toPrecision(4)));
}

export const tickText = (v: number): string => {
  const s = label(v);
  const m = /^(.*?)10\^(-?\d+)$/.exec(s);
  return m ? `${m[1]}10<tspan dy="-4" font-size="6.5">${m[2]}</tspan>` : s;
};

export const esc = (s: string): string => s.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** Room taken by each title, in points. The plot keeps its size, so its area shrinks to fit them. */
export const TITLE = { top: 13, left: 11, bottom: 11 };

/** The resistances and reactances, normalized to Z0, that a Smith chart's grid marks. */
const SMITH_GRID = [0.2, 0.5, 1, 2, 5];

/** A number for a readout, to four figures. */
export const short = (v: number): string => String(Number(v.toPrecision(4)));

/**
 * An X-Y plot's drawing, and where its parts are, for what goes round it. `ends` labels the axes' ends too, which the
 * page leaves to the limits it shows beside them, for a drawing shown on its own.
 */
export function xySvg(c: Plot, data: PlotData | undefined, problem: string | undefined, id: string | undefined, ends = false) {
  const [w, h] = [c.width, c.height];
  const [hasTitle, hasX, hasY] = [c.title !== undefined, c.xAxis.title !== undefined, c.yAxis.title !== undefined];
  const m = {
    left: M.left + (hasY ? TITLE.left : 0), right: M.right, top: M.top + (hasTitle ? TITLE.top : 0), bottom: M.bottom + (hasX ? TITLE.bottom : 0),
  };
  const area = { x: m.left, y: m.top, w: Math.max(20, w - m.left - m.right), h: Math.max(20, h - m.top - m.bottom) };
  const traces = data?.traces ?? [];
  // Bars stand on 0, so a y axis fitted to the data takes it in. An x axis fitted to the data ends half a bar past the
  // first and last x: exactly, on a linear axis, rather than rounded out to the next tick, which would leave a bar's
  // width or more empty; on a log axis, out to whole decades, as any log axis is.
  const bars = barLayout(c, traces, c.xAxis.log);
  const xFit = traces.map((t) => t.x);
  const yFit = traces.map((t) => t.y);
  let [xmin, xmax] = [data?.limits.xmin, data?.limits.xmax];
  if (bars) {
    const at = (v: number): number => (c.xAxis.log ? 10 ** v : v);
    let [lo, hi] = [Infinity, -Infinity];
    traces.forEach((t, n) => {
      const half = bars.offset.has(n) ? bars.unit / 2 : 0;
      for (const x of t.x) {
        if (!Number.isFinite(x) || (c.xAxis.log && x <= 0)) continue;
        const v = c.xAxis.log ? Math.log10(x) : x;
        lo = Math.min(lo, v - half);
        hi = Math.max(hi, v + half);
      }
    });
    if (lo < hi && c.xAxis.log) xFit.push(Float64Array.of(at(lo), at(hi)));
    else if (lo < hi) {
      xmin ??= lo;
      xmax ??= hi;
    }
    if (!c.yAxis.log) yFit.push(Float64Array.of(0));
  }
  const sx = scaleFor(xFit, c.xAxis.log, xmin, xmax);
  const sy = scaleFor(yFit, c.yAxis.log, data?.limits.ymin, data?.limits.ymax);
  const rects: BarRect[] = [];
  const parts: string[] = [`<svg class="plot-svg" width="${w}pt" height="${h}pt" viewBox="0 0 ${w} ${h}" font-family="system-ui, sans-serif" font-size="8">`];
  const message = problem ?? traces.find((t) => t.error)?.error ?? (c.ys.length === 0 ? undefined : typeof sx === 'string' ? sx : typeof sy === 'string' ? sy : undefined);
  parts.push(`<rect x="${area.x}" y="${area.y}" width="${area.w}" height="${area.h}" fill="none" stroke="${SECONDARY}" stroke-width="0.75"/>`);
  if (typeof sx !== 'string' && typeof sy !== 'string') {
    const map = (s: Scale, v: number, from: number, size: number, flip: boolean): number => {
      const [a, b, x] = s.log ? [Math.log10(s.lo), Math.log10(s.hi), Math.log10(v)] : [s.lo, s.hi, v];
      const t = (x - a) / (b - a);
      return flip ? from + size - t * size : from + t * size;
    };
    const X = (v: number): number => map(sx, v, area.x, area.w, false);
    const Y = (v: number): number => map(sy, v, area.y, area.h, true);
    // The axis ends carry the limits, which are editable, so ticks there would print twice.
    const inside = (pos: number, from: number, size: number): boolean => ends || (pos > from + 9 && pos < from + size - 9);
    for (const t of ticks(sx)) {
      const x = X(t);
      parts.push(`<line x1="${x}" y1="${area.y}" x2="${x}" y2="${area.y + area.h}" stroke="${GRID}" stroke-width="0.75"/>`);
      if (inside(x, area.x, area.w)) parts.push(`<text x="${x}" y="${area.y + area.h + 9}" text-anchor="middle" fill="${SECONDARY}">${tickText(t)}</text>`);
    }
    for (const t of ticks(sy)) {
      const y = Y(t);
      parts.push(`<line x1="${area.x}" y1="${y}" x2="${area.x + area.w}" y2="${y}" stroke="${GRID}" stroke-width="0.75"/>`);
      if (inside(y, area.y, area.h)) parts.push(`<text x="${area.x - 3}" y="${y + 2.8}" text-anchor="end" fill="${SECONDARY}">${tickText(t)}</text>`);
    }
    parts.push(`<clipPath id="clip-${svgId(id)}"><rect x="${area.x}" y="${area.y}" width="${area.w}" height="${area.h}"/></clipPath>`);
    parts.push(`<g clip-path="url(#clip-${svgId(id)})">`);
    // Bars first, so a line or points drawn with them stay on top. Each runs from 0, or from the bottom of a log
    // axis, to its value, held to just past the plot area so a far-off 0 makes no huge numbers.
    if (bars) {
      const clamp = (v: number): number => Math.min(area.y + area.h + 1, Math.max(area.y - 1, v));
      const base = clamp(Y(sy.log ? sy.lo : 0));
      for (const [n, offset] of bars.offset) {
        const t = traces[n]!;
        const { color } = traceLook(c, n);
        for (let i = 0; i < t.x.length; i++) {
          const [x, y] = [t.x[i]!, t.y[i]!];
          if (!Number.isFinite(x) || !Number.isFinite(y) || (c.xAxis.log && x <= 0) || (sy.log && y <= 0)) continue;
          const left = (c.xAxis.log ? Math.log10(x) : x) + offset - bars.width / 2;
          const [x0, x1] = c.xAxis.log ? [X(10 ** left), X(10 ** (left + bars.width))] : [X(left), X(left + bars.width)];
          const top = clamp(Y(y));
          const r = { x: x0, y: Math.min(top, base), w: x1 - x0, h: Math.abs(base - top), n, i };
          rects.push(r);
          // A thin white edge keeps touching bars apart, when there's room for it.
          const edge = r.w > 3 ? ' stroke="#fff" stroke-width="0.5"' : '';
          parts.push(`<rect x="${r.x.toFixed(2)}" y="${r.y.toFixed(2)}" width="${r.w.toFixed(2)}" height="${r.h.toFixed(2)}" fill="${color}"${edge}/>`);
        }
      }
    }
    traces.forEach((t, n) => {
      const look = traceLook(c, n);
      const { color, dash } = look;
      const usable = (i: number): boolean => Number.isFinite(t.x[i]!) && Number.isFinite(t.y[i]!) && !(sx.log && t.x[i]! <= 0) && !(sy.log && t.y[i]! <= 0);
      let d = '';
      let pen = false;
      for (let i = 0; i < t.x.length; i++) {
        if (!usable(i)) {
          pen = false;
          continue;
        }
        d += `${pen ? 'L' : 'M'}${X(t.x[i]!).toFixed(2)} ${Y(t.y[i]!).toFixed(2)}`;
        pen = true;
      }
      if (d && look.line) parts.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${look.weight}" stroke-linejoin="round" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`);
      // A lone point always shows, or there'd be nothing to see.
      const points = look.points !== 'none' || look.bars ? look.points : t.x.length === 1 || !look.line ? 'circle' : 'none';
      if (points !== 'none') {
        for (let i = 0; i < t.x.length; i++) {
          if (usable(i)) parts.push(symbol(points, X(t.x[i]!), Y(t.y[i]!), color, look.weight));
        }
      }
    });
    parts.push('</g>');
  }
  if (message) parts.push(`<text class="plot-problem" x="${area.x + area.w / 2}" y="${area.y + area.h / 2}" text-anchor="middle" fill="#c00">${esc(message)}</text>`);
  parts.push('</svg>');
  return { svg: parts.join(''), m, area, sx, sy, traces, bars: rects };
}

/** A polar plot's drawing: x is the angle, in radians, and each y a radius. `ends` labels the outer ring too. */
export function polarSvg(c: Plot, data: PlotData | undefined, problem: string | undefined, id: string | undefined, ends = false) {
  const [w, h] = [c.width, c.height];
  const [hasTitle, hasX, hasY] = [c.title !== undefined, c.xAxis.title !== undefined, c.yAxis.title !== undefined];
  const m = { left: M.left + (hasY ? TITLE.left : 0), right: M.right, top: M.top + (hasTitle ? TITLE.top : 0), bottom: M.bottom + (hasX ? TITLE.bottom : 0) };
  const area = { x: m.left, y: m.top, w: Math.max(20, w - m.left - m.right), h: Math.max(20, h - m.top - m.bottom) };
  const traces = data?.traces ?? [];
  // Room round the outer ring for the angle labels.
  const R = Math.max(10, Math.min(area.w, area.h) / 2 - 12);
  const [cx, cy] = [area.x + area.w / 2, area.y + area.h / 2];
  let rmax = data?.limits.ymax;
  if (rmax === undefined) {
    let big = 0;
    for (const t of traces) for (const r of t.y) if (Number.isFinite(r)) big = Math.max(big, Math.abs(r));
    if (big > 0) {
      const t = ticks({ lo: 0, hi: big, log: false }, 4);
      const step = t.length > 1 ? t[1]! - t[0]! : big;
      rmax = Math.ceil(big / step - 1e-9) * step;
    }
  }
  const message = problem ?? traces.find((t) => t.error)?.error
    ?? (c.ys.length === 0 ? undefined : rmax === undefined || !(rmax > 0) ? 'There are no points to plot' : undefined);
  const parts: string[] = [`<svg class="plot-svg" width="${w}pt" height="${h}pt" viewBox="0 0 ${w} ${h}" font-family="system-ui, sans-serif" font-size="8">`];
  const at = (theta: number, r: number): [number, number] => [cx + (r / rmax!) * R * Math.cos(theta), cy - (r / rmax!) * R * Math.sin(theta)];
  if (rmax !== undefined && rmax > 0) {
    const rings = ticks({ lo: 0, hi: rmax, log: false }, 4).filter((r) => r > 0 && r <= rmax! * (1 + 1e-9));
    for (const r of rings) {
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${((r / rmax) * R).toFixed(2)}" fill="none" stroke="${r >= rmax * (1 - 1e-9) ? SECONDARY : GRID}" stroke-width="0.75"/>`);
      // The outer ring's value is the editable limit, so only the inner rings get a label.
      if (ends || r < rmax * (1 - 1e-9)) parts.push(`<text x="${(cx + (r / rmax) * R + 2).toFixed(2)}" y="${cy - 2}" fill="${SECONDARY}">${tickText(r)}</text>`);
    }
    if (rings.length === 0 || rings[rings.length - 1]! < rmax * (1 - 1e-9)) parts.push(`<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${SECONDARY}" stroke-width="0.75"/>`);
    for (let deg = 0; deg < 360; deg += 30) {
      const th = (deg * Math.PI) / 180;
      const [ex, ey] = [cx + R * Math.cos(th), cy - R * Math.sin(th)];
      parts.push(`<line x1="${cx}" y1="${cy}" x2="${ex.toFixed(2)}" y2="${ey.toFixed(2)}" stroke="${GRID}" stroke-width="0.75"/>`);
      const [lx, ly] = [cx + (R + 7) * Math.cos(th), cy - (R + 7) * Math.sin(th) + 2.8];
      parts.push(`<text x="${lx.toFixed(2)}" y="${ly.toFixed(2)}" text-anchor="middle" fill="${SECONDARY}">${deg}°</text>`);
    }
    parts.push(`<clipPath id="clip-${svgId(id)}"><circle cx="${cx}" cy="${cy}" r="${R + 0.5}"/></clipPath>`);
    parts.push(`<g clip-path="url(#clip-${svgId(id)})">`);
    traces.forEach((t, n) => {
      const look = traceLook(c, n);
      const usable = (i: number): boolean => Number.isFinite(t.x[i]!) && Number.isFinite(t.y[i]!);
      let d = '';
      let pen = false;
      for (let i = 0; i < t.x.length; i++) {
        if (!usable(i)) {
          pen = false;
          continue;
        }
        const [px, py] = at(t.x[i]!, t.y[i]!);
        d += `${pen ? 'L' : 'M'}${px.toFixed(2)} ${py.toFixed(2)}`;
        pen = true;
      }
      if (d && look.line) parts.push(`<path d="${d}" fill="none" stroke="${look.color}" stroke-width="${look.weight}" stroke-linejoin="round" stroke-linecap="round"${look.dash ? ` stroke-dasharray="${look.dash}"` : ''}/>`);
      const points = look.points !== 'none' ? look.points : t.x.length === 1 || !look.line ? 'circle' : 'none';
      if (points !== 'none') {
        for (let i = 0; i < t.x.length; i++) {
          if (!usable(i)) continue;
          const [px, py] = at(t.x[i]!, t.y[i]!);
          parts.push(symbol(points, px, py, look.color, look.weight));
        }
      }
    });
    parts.push('</g>');
  }
  if (message) parts.push(`<text class="plot-problem" x="${cx}" y="${cy}" text-anchor="middle" fill="#c00">${esc(message)}</text>`);
  parts.push('</svg>');
  return { svg: parts.join(''), m, area, cx, cy, R, rmax };
}

/** A Smith chart's drawing: each y is complex reflection coefficients Γ, in the unit circle. */
export function smithSvg(c: Plot, data: PlotData | undefined, problem: string | undefined, id: string | undefined) {
  const [w, h] = [c.width, c.height];
  const [hasTitle, hasX, hasY] = [c.title !== undefined, c.xAxis.title !== undefined, c.yAxis.title !== undefined];
  const m = { left: M.left + (hasY ? TITLE.left : 0), right: M.right, top: M.top + (hasTitle ? TITLE.top : 0), bottom: M.bottom + (hasX ? TITLE.bottom : 0) };
  const area = { x: m.left, y: m.top, w: Math.max(20, w - m.left - m.right), h: Math.max(20, h - m.top - m.bottom) };
  const traces = data?.traces ?? [];
  // Room round the rim for the reactance labels.
  const R = Math.max(10, Math.min(area.w, area.h) / 2 - 14);
  const [cx, cy] = [area.x + area.w / 2, area.y + area.h / 2];
  const at = (re: number, im: number): [number, number] => [cx + re * R, cy - im * R];
  const f = (v: number): string => v.toFixed(2);
  const parts: string[] = [`<svg class="plot-svg" width="${w}pt" height="${h}pt" viewBox="0 0 ${w} ${h}" font-family="system-ui, sans-serif" font-size="7">`];
  const clip = `smith-${svgId(id)}`;
  parts.push(`<clipPath id="${clip}"><circle cx="${cx}" cy="${cy}" r="${R}"/></clipPath>`, `<g clip-path="url(#${clip})">`);
  for (const r of SMITH_GRID) {
    // Constant resistance r: centre r/(1 + r), radius 1/(1 + r).
    const [ox] = at(r / (1 + r), 0);
    parts.push(`<circle cx="${f(ox)}" cy="${cy}" r="${f(R / (1 + r))}" fill="none" stroke="${GRID}" stroke-width="0.75"/>`);
  }
  for (const x of SMITH_GRID) {
    // Constant reactance ±x: centre 1 ± j/x, radius 1/x, inside the rim only.
    for (const sign of [1, -1]) {
      const [ox, oy] = at(1, sign / x);
      parts.push(`<circle cx="${f(ox)}" cy="${f(oy)}" r="${f(R / x)}" fill="none" stroke="${GRID}" stroke-width="0.75"/>`);
    }
  }
  parts.push(`<line x1="${cx - R}" y1="${cy}" x2="${cx + R}" y2="${cy}" stroke="${GRID}" stroke-width="0.75"/>`, '</g>');
  parts.push(`<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${SECONDARY}" stroke-width="0.75"/>`);
  // Resistances along the real axis, at Γ = (r − 1)/(r + 1); reactances round the rim, at z = ±jx.
  for (const r of [0, ...SMITH_GRID]) {
    const [lx] = at((r - 1) / (r + 1), 0);
    parts.push(`<text x="${f(lx + 1.5)}" y="${cy - 2}" fill="${SECONDARY}">${short(r)}</text>`);
  }
  for (const x of SMITH_GRID) {
    for (const sign of [1, -1]) {
      const [gr, gi] = [(x * x - 1) / (x * x + 1), (sign * 2 * x) / (x * x + 1)];
      const len = Math.hypot(gr, gi);
      const [lx, ly] = [cx + (gr / len) * (R + 8), cy - (gi / len) * (R + 8) + 2.5];
      parts.push(`<text x="${f(lx)}" y="${f(ly)}" text-anchor="middle" fill="${SECONDARY}">${sign > 0 ? '' : '−'}j${short(x)}</text>`);
    }
  }
  parts.push(`<g clip-path="url(#${clip})">`);
  traces.forEach((t, n) => {
    const look = traceLook(c, n);
    const usable = (i: number): boolean => Number.isFinite(t.x[i]!) && Number.isFinite(t.y[i]!);
    let d = '';
    let pen = false;
    for (let i = 0; i < t.x.length; i++) {
      if (!usable(i)) {
        pen = false;
        continue;
      }
      const [px, py] = at(t.x[i]!, t.y[i]!);
      d += `${pen ? 'L' : 'M'}${f(px)} ${f(py)}`;
      pen = true;
    }
    if (d && look.line) parts.push(`<path d="${d}" fill="none" stroke="${look.color}" stroke-width="${look.weight}" stroke-linejoin="round" stroke-linecap="round"${look.dash ? ` stroke-dasharray="${look.dash}"` : ''}/>`);
    const points = look.points !== 'none' ? look.points : t.x.length === 1 || !look.line ? 'circle' : 'none';
    if (points !== 'none') {
      for (let i = 0; i < t.x.length; i++) {
        if (!usable(i)) continue;
        const [px, py] = at(t.x[i]!, t.y[i]!);
        parts.push(symbol(points, px, py, look.color, look.weight));
      }
    }
  });
  parts.push('</g>');
  const message = problem ?? traces.find((t) => t.error)?.error;
  if (message) parts.push(`<text class="plot-problem" x="${cx}" y="${cy + 12}" text-anchor="middle" fill="#c00" font-size="8">${esc(message)}</text>`);
  parts.push('</svg>');
  return { svg: parts.join(''), m, area, cx, cy, R, traces };
}

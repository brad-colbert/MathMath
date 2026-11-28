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
 * What the page shows for a region's outcome: its answer as LaTeX in the unit and format it asks for, or its plot in
 * each axis's display unit. The compute worker sends these to the page, and render/sheet-html.ts draws them in Node.
 */
import type { LimitKey, Outcome, Pixels, PlotData, Written } from '../engine/evaluate.js';
import { SCALED_DISPLAYS, scaledDisplay } from '../engine/scaling.js';
import { EvalError, dimEq } from '../engine/values.js';
import { tex } from '../latex/latex.js';
import type { Content, NumberFormat, Region } from '../model/ast.js';
import { axisScale, displayUnit, formatValue, unitLatexOf } from '../ui/format.js';

/** What the page needs for one region. Values can't cross to the page, so they travel as LaTeX. */
export interface Shown {
  id: string;
  value?: string;
  /** The error is a Mathcad feature to replace, not a mistake. */
  mathcad?: boolean;
  plot?: PlotData;
  image?: Pixels;
  error?: string;
  /** Symbolic evaluation found no closed form. */
  unevaluated?: boolean;
  /** A reference whose sheet is attached, though it still needs other files, listed in `error`. */
  partial?: boolean;
  /** The unit part of `value`, as LaTeX, so the page can let it be edited apart from the number. */
  unit?: string;
  /** Files the region is waiting for, by name: attached, they'd let it calculate. */
  needs?: string[];
  /** Image files the region wrote, for the page to offer to save. */
  files?: Written[];
  /** What trace and pause printed, for the page to show under the region. */
  trace?: string[];
  /** Something to know about a region that calculated, shown on hover with a word beside it. */
  note?: string;
}

type Plot = Extract<Content, { k: 'plot' }>;

/** Puts a plot's values into each axis's display unit, and says which unit that is. */
export function inUnits(p: PlotData, c: Plot): PlotData {
  const axis = (which: 'x' | 'y') => {
    const dim = p.dims?.[which];
    // Traces with different units share no unit, so the axis shows plain base-unit numbers.
    if (dim === null || dim === undefined) return { divide: 1, zero: 0, latex: '', chosen: false };
    const chosen = displayUnit((which === 'x' ? c.xAxis : c.yAxis).unit ?? null, p.units?.[which]);
    return { ...axisScale(dim, chosen), chosen: chosen !== undefined };
  };
  const [ax, ay] = [axis('x'), axis('y')];
  // Traces can share an array, which must be converted once.
  const done = new Map<Float64Array, Float64Array>();
  const convert = (a: Float64Array, s: { divide: number; zero: number }): Float64Array => {
    if (s.divide === 1 && s.zero === 0) return a;
    let out = done.get(a);
    if (!out) done.set(a, (out = a.map((v) => (v - s.zero) / s.divide)));
    return out;
  };
  // A Smith chart's x and y are Γ, which has no units; only the swept value shown on hover converts.
  const traces = c.view === 'smith'
    ? p.traces.map((t) => (t.param ? { ...t, param: convert(t.param, ax) } : t))
    : p.traces.map((t) => ({ ...t, x: convert(t.x, ax), y: convert(t.y, ay) }));
  const limits: PlotData['limits'] = {};
  for (const [key, v] of Object.entries(p.limits) as [LimitKey, number][]) {
    const s = key[0] === 'x' ? ax : ay;
    // A limit typed with units converts; a bare number is already in the axis's unit.
    limits[key] = p.dims?.limits[key] ? (v - s.zero) / s.divide : v;
  }
  const out: PlotData = { traces, limits, labels: { x: ax.latex, y: ay.latex, xChosen: ax.chosen, yChosen: ay.chosen } };
  // The sheet's colour maps go too, for the page to draw a surface in the one it names.
  if (p.maps) out.maps = p.maps;
  // A polyhedron goes as it is: its corners have no units. So does a vector field, whose units are dropped, as
  // Mathcad drops them.
  if (p.poly) out.poly = p.poly;
  if (p.field) out.field = p.field;
  if (p.surface) {
    // Heights in their default display unit, which the color bar names.
    const zs = axisScale(p.surface.zDim, undefined);
    const z = zs.divide === 1 && zs.zero === 0 ? p.surface.z : p.surface.z.map((v) => (v - zs.zero) / zs.divide);
    out.surface = { ...p.surface, z };
    out.zLabel = zs.latex;
    // The surface plot's layers share its heights' unit, so one color bar and box read them all.
    if (p.layers) {
      const plain = zs.divide === 1 && zs.zero === 0;
      out.layers = p.layers.map((l) => {
        // Arrows have no units, but their heights are drawn on the same axis, so they move with it.
        if (l.field) return plain ? l : { field: { ...l.field, z: l.field.z.map((v) => (v - zs.zero) / zs.divide), w: l.field.w.map((v) => v / zs.divide) } };
        if (!l.surface) return l;
        if (!dimEq(l.surface.zDim, p.surface!.zDim)) return { error: 'Its heights are in other units than the first\'s' };
        return { surface: { ...l.surface, z: zs.divide === 1 && zs.zero === 0 ? l.surface.z : l.surface.z.map((v) => (v - zs.zero) / zs.divide) } };
      });
    }
  }
  return out;
}

export const formatFor = (r: Region, fallback: NumberFormat): NumberFormat =>
  (r.content.k === 'define' || r.content.k === 'eval' ? r.content.format : undefined) ?? fallback;

/** What the page shows for one region. Values can't cross to the page, so they go as LaTeX. */
export function shownValue(o: Outcome, format: NumberFormat): Shown {
  const id = o.region.id;
  // Grayed, not red: something to replace or a file to load, not a mistake in the math.
  if (o.error) {
    const c = o.region.content;
    const needs = o.error.kind === 'needs-file' && o.error.needs.length > 0 ? { needs: o.error.needs } : {};
    if (c.k === 'include' && o.error.kind === 'needs-file' && !o.error.needs.includes(c.file)) return { id, error: o.error.reason, partial: true, ...needs };
    return o.error.kind === 'mathcad' || o.error.kind === 'needs-file' ? { id, error: o.error.reason, mathcad: true, ...needs } : { id, error: o.error.reason };
  }
  // Points and pixels are copied, because sending moves them, and the snapshot keeps its own.
  if (o.plot && o.region.content.k === 'plot') {
    const plot = inUnits(o.plot, o.region.content);
    const surface = plot.surface ? { ...plot.surface, x: plot.surface.x.slice(), y: plot.surface.y.slice(), z: plot.surface.z.slice() } : undefined;
    const f = plot.field;
    const field = f ? { ...f, x: f.x.slice(), y: f.y.slice(), z: f.z.slice(), u: f.u.slice(), v: f.v.slice(), w: f.w.slice() } : undefined;
    const layers = plot.layers?.map((l) => ({
      ...l,
      ...(l.surface ? { surface: { ...l.surface, x: l.surface.x.slice(), y: l.surface.y.slice(), z: l.surface.z.slice() } } : {}),
      ...(l.field ? { field: { ...l.field, x: l.field.x.slice(), y: l.field.y.slice(), z: l.field.z.slice(), u: l.field.u.slice(), v: l.field.v.slice(), w: l.field.w.slice() } } : {}),
    }));
    return { id, plot: { ...plot, traces: plot.traces.map((t) => ({ ...t, x: t.x.slice(), y: t.y.slice(), ...(t.param ? { param: t.param.slice() } : {}) })), ...(surface ? { surface } : {}), ...(field ? { field } : {}), ...(layers ? { layers } : {}) } };
  }
  if (o.image) return { id, image: { ...o.image, rgba: o.image.rgba.slice() } };
  if (o.unevaluated) return { id, unevaluated: true };
  if (o.symbolic) return { id, value: tex(o.symbolic) };
  const c = o.region.content;
  if (!o.value) return { id };
  // FIF, hhmmss or DMS in the unit placeholder shows the value in that format, unless the name was given a value.
  if ((c.k === 'eval' || c.k === 'define') && c.unit?.k === 'id' && SCALED_DISPLAYS[c.unit.name] && !o.unit) {
    try {
      const scaled = scaledDisplay(c.unit.name, o.value)!;
      const name = `\\mathrm{${c.unit.name}}`;
      return { id, value: `${formatValue(scaled, formatFor(o.region, format), undefined)}\\ ${name}`, unit: name };
    } catch (err) {
      return { id, error: err instanceof EvalError ? err.reason : String(err) };
    }
  }
  const unit = c.k === 'eval' || c.k === 'define' ? displayUnit(c.unit, o.unit) : undefined;
  const shownUnit = unitLatexOf(o.value, unit);
  return { id, value: formatValue(o.value, formatFor(o.region, format), unit), ...(shownUnit ? { unit: shownUnit } : {}) };
}

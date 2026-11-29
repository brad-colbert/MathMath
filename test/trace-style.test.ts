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

import { describe, expect, test } from 'vitest';
import { autoAxis, type Content } from '../src/model/ast.js';
import { readTex } from '../src/latex/latex.js';
import { withBarGap, withBars, withTraceStyle } from '../src/ui/trace-panel.js';
import { BAR_GAP, barGapOf, traceLook } from '../src/ui/plot.js';
import { legendSwatch, xySvg } from '../src/render/plot-svg.js';

type Plot = Extract<Content, { k: 'plot' }>;
const plot = (): Plot => ({ k: 'plot', x: readTex('x'), ys: [readTex('a'), readTex('b')], xAxis: autoAxis(), yAxis: autoAxis(), markers: false, width: 216, height: 150 });

describe('trace styles', () => {
  test('a style changes one trace and leaves the others on their defaults', () => {
    const c = withTraceStyle(plot(), 1, { color: '#123456', line: 'dot', points: 'square' });
    expect(c.traces).toEqual([null, { color: '#123456', line: 'dot', points: 'square' }]);
    expect(traceLook(c, 1)).toMatchObject({ color: '#123456', dash: '1.5 2.5', line: true, points: 'square' });
    expect(traceLook(c, 0)).toEqual(traceLook(plot(), 0));
  });

  test('clearing a part, or the whole style, goes back to the default, and a plot with none saves as before', () => {
    let c = withTraceStyle(plot(), 0, { color: '#123456', weight: 3 });
    c = withTraceStyle(c, 0, { weight: undefined });
    expect(c.traces?.[0]).toEqual({ color: '#123456' });
    c = withTraceStyle(c, 0, null);
    expect('traces' in c).toBe(false);
    expect(JSON.stringify(c)).toBe(JSON.stringify(plot()));
  });

  test('a line of none draws points instead, and the plot-wide points setting still applies by default', () => {
    expect(traceLook(withTraceStyle(plot(), 0, { line: 'none' }), 0)).toMatchObject({ line: false });
    expect(traceLook({ ...plot(), markers: true }, 0)).toMatchObject({ line: false, points: 'circle' });
  });
  test('a style from a file is used only if the trace panel could have made it', () => {
    const c = { ...plot(), traces: [{ color: '#000" onmouseover="x', weight: '3" x="1' as unknown as number, line: 'zigzag' as 'dot', points: 'star' as 'cross' }] };
    expect(traceLook(c, 0)).toEqual(traceLook(plot(), 0));
  });
});

describe('bars', () => {
  const data = (x: number[], ...ys: number[][]) => ({ traces: ys.map((y) => ({ x: Float64Array.from(x), y: Float64Array.from(y) })), limits: {} });
  const rects = (svg: string) => [...svg.matchAll(/<rect x="([-\d.]+)" y="([-\d.]+)" width="([-\d.]+)" height="([-\d.]+)" fill="(#[0-9a-f]+)"/g)]
    .map((m) => ({ x: +m[1]!, y: +m[2]!, w: +m[3]!, h: +m[4]!, color: m[5]! }));

  test('a bar trace has no line or points unless given, and other kinds of plot draw it as a line', () => {
    const c = withTraceStyle(plot(), 0, { kind: 'bars' });
    expect(traceLook(c, 0)).toMatchObject({ bars: true, line: false, points: 'none' });
    expect(traceLook(withTraceStyle(c, 0, { line: 'solid', points: 'circle' }), 0)).toMatchObject({ bars: true, line: true, points: 'circle' });
    expect(traceLook({ ...c, view: 'polar' }, 0)).toMatchObject({ bars: false, line: true });
    expect(traceLook(c, 1)).toMatchObject({ bars: false, line: true });
  });

  test('bars stand on 0, the axes take in 0 and half a bar past each end, and the gap comes from the plot', () => {
    const c = withTraceStyle({ ...plot(), ys: [readTex('a')] }, 0, { kind: 'bars' });
    const { svg, sx, sy, bars } = xySvg(c, data([1, 2, 3], [5, 7, 6]), undefined, 'p');
    expect(sy).toMatchObject({ lo: 0 });
    expect(sx).toMatchObject({ lo: 0.5, hi: 3.5 });
    const r = rects(svg).filter((b) => b.color === '#2a78d6');
    expect(r).toHaveLength(3);
    expect(bars).toHaveLength(3);
    // Each bar is 80% of the space for one x, by default, and all three end on the same baseline.
    const space = r[1]!.x - r[0]!.x;
    expect(r[0]!.w / space).toBeCloseTo(1 - BAR_GAP, 6);
    expect(new Set(r.map((b) => (b.y + b.h).toFixed(1))).size).toBe(1);
    const touching = rects(xySvg(withBarGap(c, 0), data([1, 2, 3], [5, 7, 6]), undefined, 'p').svg);
    expect(touching[0]!.x + touching[0]!.w).toBeCloseTo(touching[1]!.x, 1);
  });

  test('several bar traces stand side by side at each x, in order, with a line over them', () => {
    let c: Plot = { ...plot(), ys: [readTex('a'), readTex('b'), readTex('c')] };
    c = withTraceStyle(withTraceStyle(c, 0, { kind: 'bars' }), 1, { kind: 'bars' });
    const { svg } = xySvg(c, data([0, 1], [1, 2], [3, 4], [2, 2]), undefined, 'p');
    const [a, b] = [rects(svg).filter((r) => r.color === '#2a78d6'), rects(svg).filter((r) => r.color === '#eb6834')];
    expect(a).toHaveLength(2);
    expect(b[0]!.x).toBeCloseTo(a[0]!.x + a[0]!.w, 1);
    expect(svg.indexOf('fill="#eb6834"')).toBeLessThan(svg.indexOf('stroke="#1baf7a"'));
  });

  test('a negative value hangs below 0, a missing one is left out, and a lone bar still has a width', () => {
    const c = withTraceStyle({ ...plot(), ys: [readTex('a')] }, 0, { kind: 'bars' });
    const r = rects(xySvg(c, data([0, 1, 2], [2, Number.NaN, -1]), undefined, 'p').svg).filter((b) => b.color === '#2a78d6');
    expect(r).toHaveLength(2);
    expect(r[1]!.y).toBeCloseTo(r[0]!.y + r[0]!.h, 1);
    const lone = rects(xySvg(c, data([4], [3]), undefined, 'p').svg).filter((b) => b.color === '#2a78d6');
    expect(lone).toHaveLength(1);
    expect(lone[0]!.w).toBeGreaterThan(5);
  });

  test('on log axes bars rise from the bottom and keep their width in decades', () => {
    const c = withTraceStyle({ ...plot(), ys: [readTex('a')], xAxis: { ...autoAxis(), log: true }, yAxis: { ...autoAxis(), log: true } }, 0, { kind: 'bars' });
    const { svg, sy } = xySvg(c, data([1, 10, 100], [5, 50, 500]), undefined, 'p');
    expect(sy).toMatchObject({ lo: 1 });
    expect(xySvg(c, data([1, 10, 100], [5, 50, 500]), undefined, 'p').sx).toMatchObject({ lo: 0.1, hi: 1000 });
    const r = rects(svg).filter((b) => b.color === '#2a78d6');
    expect(r).toHaveLength(3);
    expect(r[0]!.w).toBeCloseTo(r[2]!.w, 1);
  });

  test('Bars instead of lines turns every trace to bars, then back, and the default gap is left out of the file', () => {
    const c = withBars(plot());
    expect(c.traces).toEqual([{ kind: 'bars' }, { kind: 'bars' }]);
    expect(JSON.stringify(withBars(c))).toBe(JSON.stringify(plot()));
    expect(withBarGap(c, 0).barGap).toBe(0);
    expect('barGap' in withBarGap(withBarGap(c, 0), BAR_GAP)).toBe(false);
  });

  test('a kind or gap from a file is used only if the panel could have made it', () => {
    const c = { ...plot(), barGap: 7, traces: [{ kind: 'pie' as 'bars' }] };
    expect(traceLook(c, 0)).toEqual(traceLook(plot(), 0));
    expect(barGapOf(c)).toBe(BAR_GAP);
    expect(legendSwatch(withBars(plot()), 0)).toContain('<rect');
  });
});

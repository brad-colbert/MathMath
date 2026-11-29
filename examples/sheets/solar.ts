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

import type { Example } from '../sheet.js';

const col = (...a: (string | number)[]): string => `\\begin{pmatrix}${a.join('\\\\')}\\end{pmatrix}`;

export const solar: Example = {
  slug: 'solar',
  title: 'Rooftop solar, month by month',
  summary: 'Bar charts: a house\'s electricity use and its solar panels\' output side by side, and the monthly surplus that the grid banks.',
  description: 'A house uses between 560 and 980 kWh a month, most in winter for heating and a second peak in summer for cooling. An 8 kW array on the roof makes P·η·H·d each month: its rating, a performance ratio of 0.8 for heat, wiring and inverter losses, the hours of full sun a day, which follow a cosine through the year, and the days in the month. The two are drawn as bars side by side for each month.\n\n'
    + 'The net, output less use, is drawn as bars too, hanging below zero in the months the house draws from the grid. With net metering the surplus is banked, and the running balance, a range sum, is drawn as a line over the bars: it shows whether the summer surplus lasts through the winter. The totals for the year give the share of the house\'s use the roof covers.',
  build(s) {
    s.text('How much of a house\'s electricity can an 8 kW rooftop array supply, and when? Monthly figures are a natural bar chart: one bar per month, and two side by side to compare.');
    s.section('Use and output. The house\'s monthly use is read from its bills. The array\'s output each month is its rating times a performance ratio times the hours of full sun a day times the days in the month.', true);
    s.row('i\\coloneq 0..11', { latex: 'P\\coloneq 8\\cdot \\mathrm{kW}', x: 110 }, { latex: '\\eta \\coloneq 0.8', x: 220 });
    s.row(
      { latex: `U\\coloneq ${col(980, 850, 760, 620, 560, 690, 840, 860, 680, 590, 720, 930)}\\cdot \\mathrm{kWh}` },
      { latex: `d\\coloneq ${col(31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)}`, x: 150 },
    );
    s.row(
      'H\\left(m\\right)\\coloneq \\left(4.4+2.1\\cdot \\cos \\left(2\\cdot \\pi \\cdot \\frac{m-6.5}{12}\\right)\\right)\\cdot \\mathrm{hr}',
      { latex: 'G_{i}\\coloneq P\\cdot \\eta \\cdot H\\left(i+1\\right)\\cdot d_{i}', x: 290 },
    );
    s.plot(
      {
        x: 'i+1', ys: ['U_{i}', 'G_{i}'], width: 300, height: 180, yUnit: '\\mathrm{kWh}', xTitle: 'month', yTitle: 'energy',
        traces: [{ color: '#6b7280', kind: 'bars' }, { color: '#eda100', kind: 'bars' }],
      },
      { text: 'Use in gray, output in amber, for each month from January. Format → Bars instead of lines draws a plot\'s traces as bars; Trace styles… sets each trace on its own and the gap between bars.', x: 330 },
    );
    s.section('What the grid banks. The net each month is output less use: below zero, the house draws from the grid. Net metering banks a surplus for later, so the running balance is the sum of the nets so far.');
    s.row(
      'N_{i}\\coloneq G_{i}-U_{i}',
      { latex: 'B_{i}\\coloneq \\sum _{j=0}^{i}N_{j}', x: 150 },
    );
    s.plot(
      {
        x: 'i+1', ys: ['N_{i}', 'B_{i}'], width: 300, height: 180, yUnit: '\\mathrm{kWh}', xTitle: 'month', yTitle: 'energy',
        traces: [{ color: '#2a78d6', kind: 'bars' }, { color: '#e34948', line: 'solid', weight: 2, points: 'circle' }],
      },
      { text: 'The monthly net as bars and the running balance as a line over them. A bar trace and a line can share a plot, each with its own style.', x: 330 },
    );
    s.section('The year. The totals, and the share of the year\'s use the roof supplies.');
    s.row(
      { latex: '\\sum _{i}U_{i}=', unit: '\\mathrm{kWh}' },
      { latex: '\\sum _{i}G_{i}=', unit: '\\mathrm{kWh}', x: 160 },
      { latex: '\\frac{\\sum _{i}G_{i}}{\\sum _{i}U_{i}}=', x: 320 },
    );
    s.text('Over 100% means the array makes more than the house uses in a year, though in winter it still draws from the grid. A larger array moves every amber bar up by the same share; try P = 6 kW and see the balance end the year below zero.', { end: true });
  },
};

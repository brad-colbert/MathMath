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
 * The fixes MathMath makes to math as it's drawn, without MathLive, so they can run where MathLive's browser
 * build can't, as in Node. ui/markup.ts explains them.
 */

/** Each string, \text{"…"}, in braces, with its quotes straight. */
export const drawnStrings = (latex: string): string =>
  latex.replace(/\\text\{"(?:[^{}\\]|\\.)*"\}/g, (s) => `{${s.replace(/"/g, '\\char34{}')}}`);

/** Text as HTML: the characters that would start markup, escaped. */
export const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, (c) => `&${({ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' } as Record<string, string>)[c]};`);

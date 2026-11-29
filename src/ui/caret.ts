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
 * Where a click on math as drawn on the paper falls in the same math in the editor. The two aren't laid out alike:
 * the paper draws := wider than the editor's ≔, and a blank ■ as a narrow space where the editor shows a box, so
 * the same point lands further and further off along a long line. Instead, the glyph clicked is found by what it
 * is, the nth 4 say, and the point given is on the same side of the same glyph in the editor.
 */

interface Glyph {
  ch: string;
  rect: DOMRect;
}

/** One character as drawn: := counts as one, as the editor's ≔ does, and a space as wide as a blank as a blank. */
function glyphs(root: ParentNode): Glyph[] {
  const out: Glyph[] = [];
  for (const math of root.querySelectorAll('.ML__latex')) {
    const walker = document.createTreeWalker(math, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const text = node.data;
      for (let i = 0; i < text.length; i++) {
        let ch = text[i]!;
        let end = i + 1;
        if (ch === ':' && text[i + 1] === '=') {
          ch = '≔';
          end = i + 2;
        } else if (ch === ' ') ch = '▢';
        else if (/\s|​/.test(ch)) continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, end);
        const rect = range.getBoundingClientRect();
        i = end - 1;
        if (rect.width > 0 && rect.height > 0) out.push({ ch, rect });
      }
    }
  }
  return out;
}

const distance = (r: DOMRect, x: number, y: number): number =>
  Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));

/**
 * The point in `field` matching `x, y` on `drawn`, or null when the click was past the math, on an answer or a
 * number shown after it: the caret stays at the end there.
 */
export function matchingPoint(drawn: Element, field: ParentNode, x: number, y: number): { x: number; y: number } | null {
  const from = glyphs(drawn);
  if (from.length === 0) return null;
  let hit = 0;
  for (let i = 1; i < from.length; i++) if (distance(from[i]!.rect, x, y) < distance(from[hit]!.rect, x, y)) hit = i;
  const { ch, rect } = from[hit]!;
  const nth = from.slice(0, hit).filter((g) => g.ch === ch).length;
  const to = glyphs(field).filter((g) => g.ch === ch)[nth];
  if (!to) return null;
  const right = x > rect.left + rect.width / 2;
  return { x: to.rect.left + to.rect.width * (right ? 0.75 : 0.25), y: to.rect.top + to.rect.height / 2 };
}

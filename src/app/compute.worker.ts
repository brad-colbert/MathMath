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

/** Runs a worksheet off the main thread, so a long calculation can't freeze the page. */
import { type Outcome, type SymAnswer, type SymSolver } from '../engine/evaluate.js';
import { type Snapshot, runIncremental } from '../engine/incremental.js';
import { type DecodedImage, type Files, SHEET_MIME, fileKey, isSheetName, sheetKey } from '../engine/files.js';
import { type DecodedAudio, isWavFile, parseWav } from '../engine/wav.js';
import { type MapRows, isCmpFile, readCmp } from '../engine/colormaps.js';
import { loadWorksheet } from '../format/native.js';
import type { Content, Expr, NumberFormat, Region, Worksheet } from '../model/ast.js';
import type { Defs } from '../symbolic/defs.js';
import { NotSymbolic, expand } from '../symbolic/expand.js';
import { type GiacRequest, Printer, buildRequest, readAnswer } from '../symbolic/giac.js';
import { type Shown, shownValue } from '../render/shown.js';

export type { Shown } from '../render/shown.js';

export interface ComputeRequest {
  seq: number;
  sheet: Pick<Worksheet, 'regions' | 'origin' | 'tol' | 'ctol' | 'seed' | 'exactCompare' | 'zeroOverZero' | 'format' | 'assets'>;
}


/** Sent as each region starts, so the page can show which one is calculating. */
export interface Progress { seq: number; at: string }

/** Sent as a calculation starts: the regions it may change. The rest of the sheet is already current. */
export interface Planned { seq: number; pending: string[] }

/** Sent when one of those turns out to need no calculating, so it can show as current again. */
export interface Kept { seq: number; kept: string }

/** One region's answer, sent as soon as it's ready. The final message carries them all again. */
export interface Answer { seq: number; ready: Shown }

/** A finished calculation: what to show for every region, and which regions were calculated this time. */
export interface Done { seq: number; shown: Shown[]; ran: string[]; failure?: string }

/** Messages to the page, which owns the long-lived algebra engine. */
export interface AskAlgebra { ask: GiacRequest; id: number }



const pending = new Map<number, (out: string) => void>();
let nextAsk = 1;

function ask(request: GiacRequest): Promise<string> {
  const id = nextAsk++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    const message: AskAlgebra = { ask: request, id };
    self.postMessage(message);
  });
}

const solve: SymSolver = async (c: Extract<Content, { k: 'sym' }>, defs: Defs): Promise<SymAnswer> => {
  try {
    // Definitions apply everywhere, keyword arguments included. Tested in Mathcad 14: with x := 5,
    // `x²+2x coeffs,x` gives 35, and `solve,x` is an error.
    const clear = (): Set<string> => new Set();
    const expr: Expr = expand(c.expr, defs, clear());
    const commands = c.commands.map((k) => ({ name: k.name, args: k.args.map((a) => expand(a, defs, clear())) }));
    const printer = new Printer();
    const request = buildRequest(expr, commands, printer);
    let answer = readAnswer(await ask(request), c, request, printer);
    if ('retry' in answer) answer = readAnswer(await ask({ ...request, command: answer.retry }), c, request, printer);
    if ('result' in answer) return { result: answer.result };
    if ('unevaluated' in answer) return { result: null, unevaluated: true };
    if ('error' in answer) return { result: null, error: answer.error };
    return { result: null, error: 'No usable answer came back' };
  } catch (err) {
    if (err instanceof NotSymbolic) return { result: null, error: err.message };
    return { result: null, error: (err as Error).message };
  }
};

/** Decodes attached files up front, so reading one during evaluation needs no waiting. */
async function decode(assets: Worksheet['assets']): Promise<Files> {
  const images = new Map<string, DecodedImage>();
  const tables = new Map<string, string>();
  const sheets = new Map<string, Worksheet>();
  const audio = new Map<string, DecodedAudio | string>();
  const colormaps = new Map<string, MapRows | string>();
  const utf8 = new TextDecoder();
  for (const [name, asset] of Object.entries(assets)) {
    if (isCmpFile(name)) {
      colormaps.set(fileKey(name), readCmp(Uint8Array.from(atob(asset.data), (ch) => ch.charCodeAt(0))));
      continue;
    }
    if (isWavFile(name, asset.mime)) {
      audio.set(fileKey(name), parseWav(Uint8Array.from(atob(asset.data), (ch) => ch.charCodeAt(0))));
      continue;
    }
    if (!asset.mime.startsWith('image/')) {
      const text = utf8.decode(Uint8Array.from(atob(asset.data), (ch) => ch.charCodeAt(0)));
      if (asset.mime === SHEET_MIME || isSheetName(name)) {
        try {
          sheets.set(sheetKey(name), loadWorksheet(text));
        } catch {
          // An unreadable worksheet reads as missing, and the reference to it says so.
        }
      } else tables.set(fileKey(name), text);
      continue;
    }
    try {
      const bytes = Uint8Array.from(atob(asset.data), (ch) => ch.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: asset.mime }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      images.set(fileKey(name), { width: bitmap.width, height: bitmap.height, rgba: data });
    } catch {
      // An unreadable image reads as missing, and the region that asks for it says so.
    }
  }
  return { image: (name) => images.get(name), table: (name) => tables.get(name), sheet: (name) => sheets.get(name), audio: (name) => audio.get(name), colormap: (name) => colormaps.get(name) };
}

/** The last run's state, kept between runs so the next one recalculates only what changed. */
let snapshot: Snapshot | null = null;
let decoded: { key: string; files: Files } | null = null;
/** The newest request. A run checks it between regions, and stops when it's been overtaken. */
let latest = -1;
let queued: ComputeRequest | null = null;
let busy = false;

class Superseded extends Error {}

/** Lets messages in, so a newer request can arrive mid-run. A promise alone wouldn't: it's a microtask. */
const yieldTask = (): Promise<void> => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => resolve();
  channel.port2.postMessage(0);
});

/** Identifies the attached files, so a change to any of them starts the calculation over. */
function assetsKey(assets: Worksheet['assets']): string {
  let h = 0x811c9dc5;
  const mix = (text: string): void => {
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  };
  for (const [name, a] of Object.entries(assets ?? {}).sort(([x], [y]) => (x < y ? -1 : 1))) {
    mix(name);
    mix(a.mime);
    mix(a.data);
  }
  return `${Object.keys(assets ?? {}).length}:${(h >>> 0).toString(16)}`;
}

async function run({ seq, sheet }: ComputeRequest): Promise<void> {
  const ws: Worksheet = { ...sheet, page: null as never, texts: [], opaque: [], otherRegions: {}, componentOutputs: [] };
  const key = assetsKey(sheet.assets ?? {});
  if (decoded?.key !== key) decoded = { key, files: await decode(sheet.assets ?? {}) };
  const starting = (region: Region): void => {
    const message: Progress = { seq, at: region.id };
    self.postMessage(message);
  };
  let result: Awaited<ReturnType<typeof runIncremental>>;
  try {
    result = await runIncremental(ws, solve, snapshot, {
      files: decoded.files,
      filesKey: key,
      starting,
      between: async () => {
        await yieldTask();
        if (latest !== seq) throw new Superseded();
      },
      progress: (s) => {
        snapshot = s;
      },
      planned: (pending) => {
        const message: Planned = { seq, pending };
        self.postMessage(message);
      },
      kept: (id) => {
        const message: Kept = { seq, kept: id };
        self.postMessage(message);
      },
      // Each answer goes to the page as soon as it's ready, so a long sheet fills in from the top.
      finished: (o) => {
        const one = shownOf(o, sheet.format);
        const message: Answer = { seq, ready: one };
        self.postMessage(message, { transfer: buffersOf([one]) });
      },
    });
  } catch (err) {
    // Overtaken: what it finished is kept, and the newer request carries on from there.
    if (err instanceof Superseded) return;
    // Anything else leaves nothing reliable to resume from.
    snapshot = null;
    throw err;
  }
  snapshot = result.snapshot;
  const shown = result.outcomes.map((o) => shownOf(o, sheet.format));
  const done: Done = { seq, shown, ran: result.ran };
  self.postMessage(done, { transfer: buffersOf(shown) });
}

/** What the page shows for one region, with any image files it wrote, copied as pixels are. */
function shownOf(o: Outcome, format: NumberFormat): Shown {
  const shown = shownValue(o, format);
  const withFiles = o.files ? { ...shown, files: o.files.map((f) => (f.image ? { ...f, image: { ...f.image, rgba: f.image.rgba.slice() } } : { ...f })) } : shown;
  // Kept even when the region failed: what it printed on the way is what finds the mistake.
  const noted = o.note && !o.error ? { ...withFiles, note: o.note } : withFiles;
  return o.trace ? { ...noted, trace: o.trace } : noted;
}


/**
 * Point data and pixels move to the page rather than being copied a second time: plots can be large. Traces
 * can share an array, and a buffer listed twice makes the browser refuse the whole message.
 */
function buffersOf(shown: Shown[]): ArrayBuffer[] {
  return [...new Set(shown.flatMap((s) => [
    ...(s.plot?.traces.flatMap((t) => [t.x.buffer, t.y.buffer]) ?? []),
    ...(s.plot?.surface ? [s.plot.surface.x.buffer, s.plot.surface.y.buffer, s.plot.surface.z.buffer] : []),
    ...(s.plot?.field ? [s.plot.field.x, s.plot.field.y, s.plot.field.z, s.plot.field.u, s.plot.field.v, s.plot.field.w].map((a) => a.buffer) : []),
    ...(s.plot?.layers?.flatMap((l) => [
      ...(l.surface ? [l.surface.x.buffer, l.surface.y.buffer, l.surface.z.buffer] : []),
      ...(l.field ? [l.field.x, l.field.y, l.field.z, l.field.u, l.field.v, l.field.w].map((a) => a.buffer) : []),
    ]) ?? []),
    ...(s.image ? [s.image.rgba.buffer] : []),
    ...(s.files?.flatMap((f) => (f.image ? [f.image.rgba.buffer] : [])) ?? []),
  ]))] as ArrayBuffer[];
}

/** Runs requests one at a time; a newer one stops an older one at its next region. */
async function pump(): Promise<void> {
  busy = true;
  while (queued) {
    const request = queued;
    queued = null;
    // A failure here must end the calculation visibly, or the page waits for ever.
    await run(request).catch((err: Error) => self.postMessage({ seq: request.seq, shown: [], failure: err.message }));
  }
  busy = false;
}

self.onmessage = (m: MessageEvent<ComputeRequest | { answer: string; id: number }>) => {
  const data = m.data;
  if ('answer' in data) {
    pending.get(data.id)?.(data.answer);
    pending.delete(data.id);
    return;
  }
  latest = data.seq;
  queued = data;
  if (!busy) void pump();
};

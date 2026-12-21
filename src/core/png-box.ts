/**
 * Black boxes drawn into a PNG, with no image library: the picture is
 * decoded (8-bit, interlaced or not: what Chrome and SAP GUI write), the boxes
 * filled, and the picture written again. Anything else is refused, never
 * passed on unmasked.
 */
import { deflateSync, inflateSync } from "node:zlib";

/** A box in the picture's pixels: left, top, width, height. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Bytes per pixel by colour type, at 8 bits: grey, RGB, palette, grey+alpha, RGBA. */
const BPP: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export class PngError extends Error {}

/** Adam7's passes: first column and row, then the step across and down. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = (CRC_TABLE[(c ^ x) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** The size of a PNG, from its header. */
export function pngSize(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || !png.subarray(0, 8).equals(SIGNATURE) || png.toString("latin1", 12, 16) !== "IHDR") throw new PngError("not a PNG");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** A PNG's pixels, unfiltered, row after row. */
export interface Pixels {
  width: number;
  height: number;
  /** PNG colour type: 0 grey, 2 RGB, 3 palette, 4 grey+alpha, 6 RGBA. */
  type: number;
  /** Bytes per pixel. */
  bpp: number;
  px: Buffer;
  palette?: Buffer;
  trns?: Buffer;
}

/** Decodes a PNG of 8 bits per channel; throws PngError for any other. */
export function decodePng(png: Buffer): Pixels {
  const { width, height } = pngSize(png);
  let depth = 0;
  let type = -1;
  let interlace = 0;
  let palette: Buffer | undefined;
  let trns: Buffer | undefined;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= png.length; ) {
    const len = png.readUInt32BE(at);
    const kind = png.toString("latin1", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + len);
    if (kind === "IHDR") {
      depth = data[8] ?? 0;
      type = data[9] ?? -1;
      interlace = data[12] ?? 0;
    } else if (kind === "PLTE") palette = Buffer.from(data);
    else if (kind === "tRNS") trns = Buffer.from(data);
    else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    at += 12 + len;
  }
  const bpp = BPP[type];
  if (depth !== 8 || bpp === undefined || interlace > 1 || (type === 3 && !palette)) throw new PngError(`a PNG of a kind not boxed (depth ${depth}, colour type ${type})`);
  const raw = inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(width * height * bpp);
  // Not interlaced: one pass over the whole picture. Adam7 (SAP GUI's HardCopy writes it): seven passes, each a
  // smaller picture of every n-th pixel, filtered on its own.
  const passes = interlace ? ADAM7 : [[0, 0, 1, 1]];
  let at = 0;
  for (const [x0, y0, dx, dy] of passes as number[][]) {
    const w = Math.ceil((width - (x0 as number)) / (dx as number));
    const h = Math.ceil((height - (y0 as number)) / (dy as number));
    if (w <= 0 || h <= 0) continue;
    const stride = w * bpp;
    if (raw.length < at + h * (stride + 1)) throw new PngError("a PNG cut short");
    const sub = Buffer.alloc(h * stride);
    for (let y = 0; y < h; y++) {
      const f = raw[at + y * (stride + 1)] as number;
      if (f > 4) throw new PngError(`a PNG with filter ${f}`);
      const src = at + y * (stride + 1) + 1;
      const row = y * stride;
      for (let i = 0; i < stride; i++) {
        const x = raw[src + i] as number;
        const a = i >= bpp ? (sub[row + i - bpp] as number) : 0;
        const b = y > 0 ? (sub[row - stride + i] as number) : 0;
        const c = i >= bpp && y > 0 ? (sub[row - stride + i - bpp] as number) : 0;
        sub[row + i] = (f === 0 ? x : f === 1 ? x + a : f === 2 ? x + b : f === 3 ? x + ((a + b) >> 1) : x + paeth(a, b, c)) & 0xff;
      }
      for (let i = 0; i < w; i++) sub.copy(px, (((y0 as number) + y * (dy as number)) * width + (x0 as number) + i * (dx as number)) * bpp, row + i * bpp, row + (i + 1) * bpp);
    }
    at += h * (stride + 1);
  }
  return { width, height, type, bpp, px, ...(palette ? { palette } : {}), ...(trns ? { trns } : {}) };
}

/** The PNG with each box filled black (opaque); the PNG itself when there is no box. */
export function boxPng(png: Buffer, boxes: readonly Box[]): Buffer {
  pngSize(png);
  if (!boxes.length) return png;
  const { width, height, type, bpp, px, palette, trns } = decodePng(png);
  const stride = width * bpp;
  // Black: zero colour, full alpha; in a palette, its darkest opaque entry.
  let fill: number[];
  if (type === 3) {
    const p = palette as Buffer;
    let best = 0;
    let dark = Infinity;
    for (let i = 0; i * 3 + 2 < p.length; i++) {
      const alpha = trns && i < trns.length ? (trns[i] as number) : 255;
      const v = (p[i * 3] as number) + (p[i * 3 + 1] as number) + (p[i * 3 + 2] as number) + (255 - alpha) * 3;
      if (v < dark) [dark, best] = [v, i];
    }
    fill = [best];
  } else fill = type === 0 ? [0] : type === 2 ? [0, 0, 0] : type === 4 ? [0, 255] : [0, 0, 0, 255];
  for (const b of boxes) {
    const x0 = Math.max(0, Math.floor(b.x));
    const y0 = Math.max(0, Math.floor(b.y));
    const x1 = Math.min(width, Math.ceil(b.x + b.w));
    const y1 = Math.min(height, Math.ceil(b.y + b.h));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let k = 0; k < bpp; k++) px[y * stride + x * bpp + k] = fill[k] as number;
  }
  return encodePng({ width, height, type, bpp, px, ...(palette ? { palette } : {}), ...(trns ? { trns } : {}) });
}

/** Writes pixels as a PNG, each row unfiltered. */
export function encodePng(p: Pixels): Buffer {
  const stride = p.width * p.bpp;
  const out = Buffer.alloc(p.height * (stride + 1));
  for (let y = 0; y < p.height; y++) p.px.copy(out, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(p.width, 0);
  ihdr.writeUInt32BE(p.height, 4);
  ihdr[8] = 8;
  ihdr[9] = p.type;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    ...(p.palette ? [chunk("PLTE", p.palette)] : []),
    ...(p.trns ? [chunk("tRNS", p.trns)] : []),
    chunk("IDAT", deflateSync(out)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

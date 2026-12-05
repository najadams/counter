// Receipts printed as a picture, in a sans-serif font.
//
// A thermal printer's own fonts are fixed monospace bitmaps, so the only way
// to print Verdana is to draw the receipt on the PC and send the dots. Every
// ESC/POS printer takes a raster image (GS v 0); the picture is the same rows
// as the text receipt (receiptBlocks), laid out like the on-screen preview.
//
// The drawing itself needs a browser engine, which only the Electron main
// process has: index.ts registers it with setReceiptRasterizer. Anywhere
// without one (tests, the dev LAN server), or if drawing fails, printing
// falls back to the printer's own font, so a receipt is never lost to this.

import log from 'electron-log/main';
import type { ReceiptBlock, SaleReceipt } from './receipt.js';
import { receiptBlocks } from './receipt.js';

export type ReceiptDensity = 'compact' | 'normal' | 'spacious';

export interface ReceiptImageLayout {
  paperWidthMm: 58 | 80;
  sideMarginMm: number;
  density: ReceiptDensity;
  bold: boolean;
}

/** Dots the head prints across: 72 mm on 80 mm paper, 48 mm on 58 mm, at
 *  8 dots per mm (203 dpi). */
export function headDots(paperWidthMm: 58 | 80): number {
  return paperWidthMm === 58 ? 384 : 576;
}

/** Dots kept clear inside each edge of the head. The outermost elements of a
 *  thermal head run cooler and print faint, so text never goes right up to
 *  them; a side margin wider than the head's own unprinted edge adds to it. */
export function gutterDots(paperWidthMm: 58 | 80, sideMarginMm: number): number {
  const headEdgeMm = (paperWidthMm - headDots(paperWidthMm) / 8) / 2;
  const extraMm = Math.max(0, Math.min(6, sideMarginMm) - headEdgeMm);
  return 20 + Math.round(extraMm * 8);
}

const LINE_HEIGHT: Record<ReceiptDensity, number> = { compact: 1.2, normal: 1.35, spacious: 1.6 };

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function blockHtml(b: ReceiptBlock): string {
  switch (b.kind) {
    case 'title': return `<div class="title">${esc(b.text)}</div>`;
    case 'center': return `<div class="center">${esc(b.text)}</div>`;
    case 'rule': return '<div class="rule"></div>';
    case 'notice': return `<div class="notice">${b.lines.map((l) => `<div>${esc(l)}</div>`).join('')}</div>`;
    case 'row':
      return `<div class="row${b.total ? ' total' : ''}"><span>${esc(b.left)}</span><span class="amt">${esc(b.right)}</span></div>`;
    case 'item':
      return `<div class="item"><span class="qty">${esc(b.qty)}</span><span class="name">${esc(b.name)}${
        b.unit ? `<div class="unit">${esc(b.unit)}</div>` : ''}</span><span class="amt">${esc(b.total)}</span></div>`;
    case 'blank': return '<div class="blank"></div>';
  }
}

/** The receipt as a page exactly as wide as the print head, 1 CSS px = 1 dot. */
export function receiptHtml(receipt: SaleReceipt, layout: ReceiptImageLayout): string {
  const width = headDots(layout.paperWidthMm);
  const gutter = gutterDots(layout.paperWidthMm, layout.sideMarginMm);
  const narrow = layout.paperWidthMm === 58;
  const body = narrow ? 22 : 25;
  const weight = layout.bold ? 700 : 400;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#fff;color:#000;width:${width}px;overflow:hidden}
body{padding:6px ${gutter}px 10px;font-family:Verdana,"DejaVu Sans",Tahoma,Arial,sans-serif;
  font-size:${body}px;font-weight:${weight};line-height:${LINE_HEIGHT[layout.density]};
  -webkit-font-smoothing:none;text-rendering:geometricPrecision}
.title{text-align:center;font-size:${narrow ? 30 : 36}px;font-weight:700;line-height:1.2;overflow-wrap:anywhere}
.center{text-align:center;overflow-wrap:anywhere}
.rule{border-top:2px dashed #000;margin:6px 0}
.notice{border:3px solid #000;text-align:center;font-weight:700;padding:4px;margin:6px 0}
.row{display:flex;justify-content:space-between;gap:12px}
.row>span:first-child{min-width:0;overflow-wrap:anywhere}
.amt{white-space:nowrap;text-align:right}
.total{font-size:${narrow ? 27 : 31}px;font-weight:700}
.item{display:flex;gap:8px;align-items:flex-start}
.qty{flex:0 0 ${narrow ? 30 : 38}px}
.name{flex:1 1 auto;min-width:0;overflow-wrap:anywhere;font-weight:400}
.unit{font-size:${body - 3}px}
.blank{height:1em}
</style></head><body>${receiptBlocks(receipt).map(blockHtml).join('')}</body></html>`;
}

/** Pixels the rasterizer hands back: 4 bytes a pixel (RGBA or BGRA — the
 *  conversion only looks at brightness, so the order doesn't matter). */
export interface ReceiptBitmap {
  data: Buffer;
  width: number;
  height: number;
}

/** Dots darker than this print black. Above mid-grey, so the soft edges of
 *  each letter print too and strokes come out solid rather than thin. */
const INK_THRESHOLD = 180;
/** Rows per GS v 0 command; small bands keep cheap printers' buffers happy. */
const BAND_ROWS = 128;

/** ESC/POS raster bytes (GS v 0, normal size) for a bitmap, in bands. */
export function bitmapToEscPos(bmp: ReceiptBitmap): Buffer {
  const bytesPerRow = Math.ceil(bmp.width / 8);
  const parts: Buffer[] = [];
  for (let top = 0; top < bmp.height; top += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, bmp.height - top);
    const band = Buffer.alloc(8 + bytesPerRow * rows);
    band.set([0x1d, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, rows & 0xff, rows >> 8]);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < bmp.width; x++) {
        const i = ((top + y) * bmp.width + x) * 4;
        const lum = (bmp.data[i]! + bmp.data[i + 1]! + bmp.data[i + 2]!) / 3;
        if (lum < INK_THRESHOLD) band[8 + y * bytesPerRow + (x >> 3)]! |= 0x80 >> (x & 7);
      }
    }
    parts.push(band);
  }
  return Buffer.concat(parts);
}

export type Rasterizer = (html: string, widthDots: number) => Promise<ReceiptBitmap>;

let rasterizer: Rasterizer | null = null;

/** index.ts registers the Electron renderer; null switches pictures off. */
export function setReceiptRasterizer(fn: Rasterizer | null): void {
  rasterizer = fn;
}

/** The receipt as printer dots, or null to print in the printer's own font
 *  (no rasterizer here, or drawing failed — logged, never thrown). */
export async function receiptRaster(receipt: SaleReceipt, layout: ReceiptImageLayout): Promise<Buffer | null> {
  if (!rasterizer) return null;
  try {
    const width = headDots(layout.paperWidthMm);
    const bmp = await rasterizer(receiptHtml(receipt, layout), width);
    if (bmp.width !== width || bmp.height <= 0) throw new Error(`picture came back ${bmp.width}x${bmp.height}`);
    return bitmapToEscPos(bmp);
  } catch (err) {
    log.warn(`[printer] receipt picture failed, printing in the printer's font: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

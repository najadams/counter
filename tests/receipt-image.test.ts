// Receipts printed as a picture (Verdana, like the on-screen preview): the
// page that gets drawn, the gutter that keeps text off the faint edge dots,
// the ESC/POS raster bytes, and the fallback to the printer's own font.

import { afterEach, describe, expect, it } from 'vitest';
import {
  bitmapToEscPos, gutterDots, headDots, receiptHtml, receiptRaster, setReceiptRasterizer,
} from '../src/main/printer/receiptImage';
import { writeReceipt } from '../src/main/printer/printer';

const receipt = {
  shopName: 'Osu <Drinks> & Co', shopSubtitle: 'Accra', receiptId: 'sa-12345678', workerName: 'Ama',
  saleAt: new Date(2026, 10, 29, 12, 19).toISOString(), channel: 'WALK_IN',
  lines: [{ quantity: 2, name: 'Club Beer', unitPricePesewas: 1500, lineTotalPesewas: 3000 }],
  subtotalPesewas: 3000, discountPesewas: 0, totalPesewas: 3000, showVatBreakdown: false,
  payment: { method: 'CASH', cashGivenPesewas: 5000, changePesewas: 2000 },
} as never;
const layout = { paperWidthMm: 80 as const, sideMarginMm: 2, density: 'normal' as const, bold: true };

afterEach(() => setReceiptRasterizer(null));

describe('receipt picture page', () => {
  it('is as wide as the head, in a sans-serif font, with the same rows as the text receipt', () => {
    const html = receiptHtml(receipt, layout);
    expect(html).toContain('width:576px');
    expect(html).toMatch(/font-family:Verdana/);
    expect(html).toContain('Osu &lt;Drinks&gt; &amp; Co');
    for (const text of ['Date', '29 Nov 2026, 12:19', 'Cashier', 'GHS 30.00', '@ GHS 15.00', 'TOTAL', 'Cash given', 'GHS 20.00']) {
      expect(html).toContain(text);
    }
  });

  it('keeps text off the faint outer dots, more with a wide side margin', () => {
    expect(headDots(80)).toBe(576);
    expect(headDots(58)).toBe(384);
    expect(gutterDots(80, 2)).toBe(20);
    expect(gutterDots(80, 6)).toBe(20 + 16);
    expect(gutterDots(58, 6)).toBe(20 + 8);
  });
});

describe('ESC/POS raster', () => {
  it('turns dark pixels into dots, in GS v 0 bands', () => {
    // 10 x 2: first row black at x=0 and x=9, second row all white.
    const data = Buffer.alloc(10 * 2 * 4, 255);
    for (const x of [0, 9]) data.fill(0, x * 4, x * 4 + 3);
    const bytes = bitmapToEscPos({ data, width: 10, height: 2 });
    expect([...bytes.subarray(0, 8)]).toEqual([0x1d, 0x76, 0x30, 0x00, 2, 0, 2, 0]);
    expect([...bytes.subarray(8)]).toEqual([0x80, 0x40, 0x00, 0x00]);
  });

  it('splits a tall picture into bands of 128 rows', () => {
    const bytes = bitmapToEscPos({ data: Buffer.alloc(8 * 300 * 4, 255), width: 8, height: 300 });
    expect(bytes.length).toBe(3 * 8 + 300);
    expect(bytes[6]).toBe(128);
    expect(bytes[8 + 128 + 6]).toBe(128);
    expect(bytes[2 * (8 + 128) + 6]).toBe(44);
  });
});

describe('printing with and without a picture', () => {
  it('prints the picture and cuts when one is drawn', async () => {
    setReceiptRasterizer(async (_html, width) => ({ data: Buffer.alloc(width * 4 * 4, 0), width, height: 4 }));
    const picture = await receiptRaster(receipt, layout);
    expect(picture).not.toBeNull();
    const calls: string[] = [];
    writeReceipt({
      setTypeFontA: () => calls.push('fontA'), bold: () => calls.push('bold'), setLineSpacing: () => calls.push('spacing'),
      setTextDoubleHeight: () => calls.push('tall'), setTextNormal: () => calls.push('normal'),
      println: () => calls.push('line'), add: (b: Buffer) => calls.push(`picture:${b.length}`), cut: () => calls.push('cut'),
    }, receipt, picture);
    expect(calls).toEqual([`picture:${picture!.length}`, 'cut']);
  });

  it('prints product names in regular weight, even on a bold receipt', async () => {
    expect(receiptHtml(receipt, layout)).toMatch(/\.name\{[^}]*font-weight:400/);
    const calls: string[] = [];
    writeReceipt({
      setTypeFontA: () => {}, bold: (on: boolean) => calls.push(on ? 'bold' : 'regular'), setLineSpacing: () => {},
      setTextDoubleHeight: () => {}, setTextNormal: () => {},
      println: (t: string) => calls.push(t.trim()), add: () => {}, cut: () => {},
    }, receipt, null);
    const at = calls.findIndex((c) => c.includes('Club Beer'));
    expect(calls[at - 1]).toBe('regular');
    expect(calls[at + 1]).toBe('bold');
    expect(calls[0]).toBe('bold');
  });

  it("falls back to the printer's own font when drawing fails or isn't available", async () => {
    expect(await receiptRaster(receipt, layout)).toBeNull();
    setReceiptRasterizer(async () => { throw new Error('no GPU'); });
    expect(await receiptRaster(receipt, layout)).toBeNull();
    setReceiptRasterizer(async () => ({ data: Buffer.alloc(4), width: 1, height: 1 }));
    expect(await receiptRaster(receipt, layout)).toBeNull();
  });
});

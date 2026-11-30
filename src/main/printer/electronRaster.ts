// Draws a receipt page into pixels with Electron's own browser engine, in a
// hidden offscreen window: no extra native module, and the same fonts the PC
// shows on screen. Registered by index.ts via setReceiptRasterizer.

import { BrowserWindow } from 'electron';
import type { ReceiptBitmap } from './receiptImage.js';

/** Tallest picture drawn in one go; a longer receipt prints in the printer's
 *  own font instead (thousands of items, far past a real sale). */
const MAX_HEIGHT = 16000;

function nextPaint(win: BrowserWindow, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    win.webContents.once('paint', () => {
      clearTimeout(timer);
      resolve();
    });
    win.webContents.invalidate();
  });
}

export async function renderReceiptBitmap(html: string, widthDots: number): Promise<ReceiptBitmap> {
  const win = new BrowserWindow({
    show: false,
    width: widthDots,
    height: 600,
    useContentSize: true,
    frame: false,
    paintWhenInitiallyHidden: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    // Written into a blank page rather than loaded as a data: URL, so a long
    // receipt never runs into URL length limits.
    await win.loadURL('about:blank');
    const height = Number(await win.webContents.executeJavaScript(
      `document.open(); document.write(${JSON.stringify(html)}); document.close();
       document.fonts.ready.then(() => Math.ceil(document.body.getBoundingClientRect().height))`,
    ));
    if (!Number.isFinite(height) || height <= 0) throw new Error('receipt page has no height');
    if (height > MAX_HEIGHT) throw new Error(`receipt picture too tall (${height} dots)`);
    win.setContentSize(widthDots, height);
    await nextPaint(win, 1000);
    let image = await win.webContents.capturePage({ x: 0, y: 0, width: widthDots, height });
    // A high-DPI screen captures at 2x; the printer wants one pixel per dot.
    if (image.getSize().width !== widthDots) image = image.resize({ width: widthDots, quality: 'best' });
    const size = image.getSize();
    return { data: image.toBitmap(), width: size.width, height: size.height };
  } finally {
    win.destroy();
  }
}

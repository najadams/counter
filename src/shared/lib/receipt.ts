// Receipt formatter. Pure — takes a SaleReceipt struct, returns string[].
//
// Monospace, as wide as the shop's paper allows (receiptColumns: 32 on 58 mm,
// 48 on 80 mm). No external deps. Easy to test, easy to read.
// The print adapter joins the lines with '\n' and ships them to the device.

import { RECEIPT_COLUMNS } from './constants.js';
import { formatMoneyWithCurrency } from './money.js';

export interface ReceiptLine {
  quantity: number;
  name: string;             // product name as displayed
  unitPricePesewas: number;
  lineTotalPesewas: number;
}

export interface ReceiptPayment {
  method: string;           // 'CASH', 'MOMO_MTN', etc.
  reference?: string | null;
  cashGivenPesewas?: number | null;
  changePesewas?: number | null;
}

export interface ReceiptTender {
  method: string;
  amountPesewas: number;
  reference?: string | null;
  cashGivenPesewas?: number | null;
  changePesewas?: number | null;
}

export interface SaleReceipt {
  shopName: string;
  shopSubtitle?: string | null;
  /** Optional extra header lines (e.g. phone, address). */
  headerLine3?: string | null;
  headerLine4?: string | null;
  receiptId: string;        // sale_id (typically uuid; we'll show the last 8)
  workerName: string;
  saleAt: string;           // ISO timestamp
  channel: 'WALK_IN' | 'WHOLESALE' | 'ROUTE';
  customerName?: string | null;
  lines: ReceiptLine[];
  subtotalPesewas: number;
  discountPesewas: number;
  totalPesewas: number;
  /** Ghana VAT breakdown (Act 1151). Extracted from the VAT-inclusive total.
   *  All optional and 0/absent in the no-VAT build — the VAT block is then
   *  suppressed entirely so the no-VAT receipt is unchanged. */
  taxablePesewas?: number;
  vatPesewas?: number;
  nhilPesewas?: number;
  getfundPesewas?: number;
  /** False hides the VAT receipt block even when VAT is recorded on the sale. */
  showVatBreakdown?: boolean;
  /** Shop's VAT/TIN registration number, printed under the VAT block. */
  vatRegistrationNumber?: string | null;
  /** Legacy single-tender summary (always set; mirrors payments[0] for one-tender sales). */
  payment: ReceiptPayment;
  /** New: one entry per tender. If absent or single-row, formatter falls back to `payment`. */
  payments?: ReceiptTender[];
  printerFailedNotice?: boolean;
  /** Set on a sale-correction replacement receipt: prints a prominent
   *  "CORRECTED — supersedes #<id>" banner so the door-check honours this slip
   *  and not the superseded original. */
  correctedFromReceiptId?: string | null;
  /** Reprint-only operational warning, e.g. a pending void request. */
  statusNotice?: string | null;
  /** Customization. All optional — defaults preserve the legacy output. */
  footerText?: string | null;
  showCashier?: boolean;
  showChannel?: boolean;
  showCustomer?: boolean;
}

// Characters per line for the receipt being formatted. formatReceipt sets it
// for one synchronous call; the helpers below read it.
let W = RECEIPT_COLUMNS;

/** Printable width of a thermal head, by roll width. 80 mm rolls print 72 mm
 *  (576 dots), 58 mm rolls print 48 mm (384 dots), at 8 dots/mm. */
const PRINTABLE_MM: Record<58 | 80, number> = { 58: 48, 80: 72 };
/** ESC/POS Font A is 12 dots wide: 1.5 mm per character. */
const CHAR_MM = 1.5;

/** Characters per line for the shop's paper and side margin, as Settings →
 *  Receipt sets them. The margin is measured from the paper's edge, the way
 *  the on-screen preview draws it, so a margin inside the head's own
 *  unprinted edge costs nothing. */
export function receiptColumns(paperWidthMm: 58 | 80, sideMarginMm = 0): number {
  const printable = PRINTABLE_MM[paperWidthMm] ?? PRINTABLE_MM[58];
  const margin = Math.max(0, Math.min(6, sideMarginMm));
  const usable = Math.min(printable, paperWidthMm - 2 * margin);
  return Math.max(24, Math.floor(usable / CHAR_MM));
}

/** Most characters the head can print on one line of this paper. */
export function maxReceiptColumns(paperWidthMm: 58 | 80): number {
  return Math.floor((PRINTABLE_MM[paperWidthMm] ?? PRINTABLE_MM[58]) / CHAR_MM);
}

export interface ReceiptFormatOptions {
  /** Characters per line. Defaults to 32 (58 mm paper). */
  columns?: number;
}

/** A formatted receipt: the lines, plus which of them the printer should
 *  print taller (the shop name and TOTAL, as the on-screen preview does). */
export interface FormattedReceipt {
  lines: string[];
  emphasis: Set<number>;
  /** Item lines (product names), always printed in regular weight so the
   *  names stay sharp even when Settings asks for a bold receipt. */
  plain: Set<number>;
}

function center(s: string): string {
  if (s.length >= W) return s.slice(0, W);
  const pad = Math.floor((W - s.length) / 2);
  return ' '.repeat(pad) + s;
}

function divider(ch = '-'): string {
  return ch.repeat(W);
}

function wrapWords(value: string): string[] {
  const words = value.trim().split(/\s+/);
  const rows: string[] = [];
  let row = '';
  for (const word of words) {
    const next = row ? `${row} ${word}` : word;
    if (next.length <= W) row = next;
    else {
      if (row) rows.push(row);
      row = word;
    }
  }
  if (row) rows.push(row);
  return rows;
}

/** Place a label on the left and a value on the right, padded to width W. */
function leftRight(left: string, right: string): string {
  if (left.length + right.length + 1 >= W) {
    // Truncate the left if too long.
    const room = W - right.length - 1;
    const lt = room > 0 ? left.slice(0, room) : '';
    return `${lt} ${right}`.padEnd(W).slice(0, W);
  }
  const pad = W - left.length - right.length;
  return left + ' '.repeat(pad) + right;
}

/** Money the way the on-screen receipt shows it: "GHS 1,234.50". */
function money(pesewas: number): string {
  return formatMoneyWithCurrency(pesewas);
}

/** "29 Nov 2026, 12:19" in local time, as the on-screen receipt shows it.
 *  Spelled out by hand so a till without full ICU data prints the same. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function receiptDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Quantity column, as wide as the on-screen receipt's: "1  ", "12 ". */
const QTY_COL = 3;

/** One sale line in monospace, laid out like the on-screen receipt:
 *    1  Club Beer 625ml                    GHS 30.00
 *       @ GHS 15.00                       (only when qty > 1)
 *  A long name wraps under itself, and the total sits on its first row. */
function formatItem(item: { qty: string; name: string; total: string; unit: string | null }): string[] {
  const qty = item.qty.padEnd(QTY_COL - 1) + ' ';
  const nameWidth = Math.max(8, W - QTY_COL - item.total.length - 1);
  const rows: string[] = [];
  let row = '';
  for (const word of item.name.split(/\s+/)) {
    for (let w = word; w.length > 0; w = w.slice(nameWidth)) {
      const piece = w.slice(0, nameWidth);
      const next = row ? `${row} ${piece}` : piece;
      if (next.length <= nameWidth) row = next;
      else {
        rows.push(row);
        row = piece;
      }
    }
  }
  rows.push(row);
  const indent = ' '.repeat(QTY_COL);
  const out = rows.map((r, i) => (i === 0 ? leftRight(qty + r, item.total) : indent + r));
  if (item.unit) out.push(indent + item.unit);
  return out;
}

export type ReceiptBlock =
  | { kind: 'title'; text: string }
  | { kind: 'center'; text: string }
  | { kind: 'rule' }
  | { kind: 'notice'; lines: string[] }
  | { kind: 'row'; left: string; right: string; total?: boolean }
  | { kind: 'item'; qty: string; name: string; total: string; unit: string | null }
  | { kind: 'blank' };

// The printed receipt follows the on-screen one (ReceiptBody in
// ReceiptPrintModal.tsx), which is what Settings → Receipt previews: same
// rows, same labels, same order, amounts in GHS, rules between blocks.
export function receiptBlocks(r: SaleReceipt): ReceiptBlock[] {
  const out: ReceiptBlock[] = [];

  out.push({ kind: 'title', text: r.shopName });
  for (const extra of [r.shopSubtitle, r.headerLine3, r.headerLine4]) {
    if (extra) out.push({ kind: 'center', text: extra });
  }
  out.push({ kind: 'rule' });

  if (r.statusNotice) {
    // Status notices use an em dash to separate the decision from its
    // consequence. Each clause gets its own line so a door checker reads the
    // state at a glance.
    out.push({ kind: 'notice', lines: r.statusNotice.split(/\s+—\s+/) });
  }
  if (r.correctedFromReceiptId) {
    out.push({ kind: 'center', text: '*** CORRECTED ***' });
    out.push({ kind: 'center', text: `supersedes #${r.correctedFromReceiptId.slice(-8)}` });
  }

  out.push({ kind: 'row', left: 'Date', right: receiptDateTime(r.saleAt) });
  out.push({ kind: 'row', left: 'Receipt', right: `#${r.receiptId.slice(-8)}` });
  if (r.showCashier !== false) out.push({ kind: 'row', left: 'Cashier', right: r.workerName });
  if (r.showChannel !== false && r.channel !== 'WALK_IN') {
    out.push({ kind: 'row', left: 'Channel', right: r.channel.replace('_', ' ').toLowerCase() });
  }
  if (r.showCustomer !== false && r.customerName) {
    out.push({ kind: 'row', left: 'Customer', right: r.customerName });
  }
  out.push({ kind: 'rule' });

  for (const line of r.lines) {
    out.push({
      kind: 'item',
      qty: String(line.quantity),
      name: line.name.trim(),
      total: money(line.lineTotalPesewas),
      unit: line.quantity > 1 ? `@ ${money(line.unitPricePesewas)}` : null,
    });
  }
  out.push({ kind: 'rule' });

  out.push({ kind: 'row', left: 'Subtotal', right: money(r.subtotalPesewas) });
  if (r.discountPesewas > 0) {
    out.push({ kind: 'row', left: 'Discount', right: `-${money(r.discountPesewas)}` });
  }
  out.push({ kind: 'row', left: 'TOTAL', right: money(r.totalPesewas), total: true });

  // VAT breakdown (Ghana, Act 1151). Inclusive prices, so this is informational:
  // it shows the tax already contained in TOTAL. Printed only when there is VAT
  // to show (VAT build); the no-VAT build leaves these 0 and prints nothing.
  const vatPesewas = r.vatPesewas ?? 0;
  const nhilPesewas = r.nhilPesewas ?? 0;
  const getfundPesewas = r.getfundPesewas ?? 0;
  if (r.showVatBreakdown !== false && (vatPesewas > 0 || nhilPesewas > 0 || getfundPesewas > 0)) {
    out.push({ kind: 'center', text: 'TOTAL includes VAT' });
    out.push({ kind: 'row', left: 'Taxable (excl)', right: money(r.taxablePesewas ?? 0) });
    out.push({ kind: 'row', left: 'VAT 15%', right: money(vatPesewas) });
    out.push({ kind: 'row', left: 'NHIL 2.5%', right: money(nhilPesewas) });
    out.push({ kind: 'row', left: 'GETFund 2.5%', right: money(getfundPesewas) });
    if (r.vatRegistrationNumber) out.push({ kind: 'row', left: 'VAT Reg', right: r.vatRegistrationNumber });
  }
  out.push({ kind: 'rule' });

  // Payment: one row per tender with its amount, then cash given and change.
  const tenders: ReceiptTender[] = (r.payments && r.payments.length > 0)
    ? r.payments
    : [{
        method: r.payment.method,
        amountPesewas: r.totalPesewas,
        reference: r.payment.reference ?? null,
        cashGivenPesewas: r.payment.cashGivenPesewas ?? null,
        changePesewas: r.payment.changePesewas ?? null,
      }];
  for (const t of tenders) {
    const label = t.reference ? `${paymentLabel(t.method)} (${t.reference})` : paymentLabel(t.method);
    out.push({ kind: 'row', left: label, right: money(t.amountPesewas) });
  }
  const cashTenders = tenders.filter((t) => t.method === 'CASH' && t.cashGivenPesewas != null);
  const cashGiven = cashTenders.reduce((sum, t) => sum + (t.cashGivenPesewas ?? 0), 0);
  const change = cashTenders.reduce((sum, t) => sum + Math.max(0, (t.cashGivenPesewas ?? 0) - t.amountPesewas), 0);
  if (cashGiven > 0) {
    out.push({ kind: 'row', left: 'Cash given', right: money(cashGiven) });
    if (change > 0) out.push({ kind: 'row', left: 'Change', right: money(change) });
  }
  out.push({ kind: 'rule' });

  if (r.printerFailedNotice) {
    out.push({ kind: 'center', text: '** REPRINT — PRINTER FAILED **' });
    out.push({ kind: 'blank' });
  }
  // Wrapped, never cut: a footer is the shop's own words ("Goods sold are not
  // returnable after 24 hours") and losing its end changes what it says.
  const footer = (r.footerText ?? 'Thank you. Come again.').trim();
  if (footer) out.push({ kind: 'center', text: footer });

  return out;
}

export function formatReceipt(r: SaleReceipt, opts: ReceiptFormatOptions = {}): string[] {
  return formatReceiptRows(r, opts).lines;
}

/** The receipt as monospace text lines, for the printer's built-in font. */
export function formatReceiptRows(r: SaleReceipt, opts: ReceiptFormatOptions = {}): FormattedReceipt {
  const previous = W;
  W = Math.max(24, Math.floor(opts.columns ?? RECEIPT_COLUMNS));
  try {
    const lines: string[] = [];
    const emphasis = new Set<number>();
    const plain = new Set<number>();
    for (const b of receiptBlocks(r)) {
      switch (b.kind) {
        case 'title':
          emphasis.add(lines.length);
          lines.push(center(b.text.slice(0, W)));
          break;
        case 'center':
          for (const row of wrapWords(b.text)) lines.push(center(row));
          break;
        case 'rule':
          lines.push(divider());
          break;
        case 'notice':
          lines.push(divider('!'));
          for (const clause of b.lines) for (const row of wrapWords(clause)) lines.push(center(row));
          lines.push(divider('!'));
          break;
        case 'row':
          if (b.total) emphasis.add(lines.length);
          lines.push(leftRight(b.left, b.right));
          break;
        case 'item':
          for (const row of formatItem(b)) { plain.add(lines.length); lines.push(row); }
          break;
        case 'blank':
          lines.push('');
          break;
      }
    }
    return { lines, emphasis, plain };
  } finally {
    W = previous;
  }
}

function paymentLabel(method: string): string {
  switch (method) {
    case 'CASH': return 'Cash';
    case 'MOMO_MTN': return 'MTN MoMo';
    case 'MOMO_VODAFONE': return 'Telecel Cash';
    case 'MOMO_AIRTELTIGO': return 'AirtelTigo';
    case 'BANK_TRANSFER': return 'Bank xfer';
    case 'CREDIT': return 'On account';
    default: return method;
  }
}

/** Renders the receipt as a single string, useful for logging/dev. */
export function renderReceiptText(r: SaleReceipt): string {
  return formatReceipt(r).join('\n');
}

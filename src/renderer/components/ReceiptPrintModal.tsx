// ReceiptPrintModal — on-screen receipt preview with a Print button. With a
// receipt printer set in Settings (and a senior signed in) Print sends the
// receipt to it; otherwise it opens the OS print dialog via window.print().
//
// The shape is configurable via ReceiptConfig (paper width, side margin,
// density, font weight, header/footer text, visibility toggles). The print
// CSS uses `@page { size: <width>mm auto; margin: 0 }` so the OS treats the
// output as a continuous roll — no page break in the middle of the
// receipt, no fixed page margins eating paper.
//
// ReceiptBody is the pure renderer; the AppearanceTab preview reuses it.

import { PrinterIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type SaleReceipt } from '../../shared/lib/receipt';
import { formatMoneyWithCurrency } from '../../shared/lib/money';
import { counter } from '../lib/ipc';
import { useSession } from '../store/session';
import type { ReceiptConfigResponse } from '../../shared/types/ipc';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';

const FALLBACK_CONFIG: ReceiptConfigResponse = {
  shopName: 'COUNTER SHOP',
  shopSubtitle: null,
  headerLine3: null,
  headerLine4: null,
  footerText: 'Thank you. Come again.',
  counterPrinterInterface: null,
  doorPrinterInterface: null,
  autoPrint: true,
  paperWidthMm: 80,
  sideMarginMm: 2,
  density: 'normal',
  bold: true,
  showCashier: true,
  showChannel: true,
  showCustomer: true,
  showVatBreakdown: true,
  vatRegistrationNumber: null,
};

interface Props {
  receipt: SaleReceipt;
  onClose: () => void;
  amountPaidPesewas?: number | null;
  amountOutstandingPesewas?: number | null;
  /** Optional override — when omitted, fetches via IPC on mount. */
  config?: ReceiptConfigResponse;
}

function paymentLabel(method: string): string {
  switch (method) {
    case 'CASH': return 'Cash';
    case 'MOMO_MTN': return 'MTN MoMo';
    case 'MOMO_VODAFONE': return 'Telecel Cash';
    case 'MOMO_AIRTELTIGO': return 'AirtelTigo';
    case 'BANK_TRANSFER': return 'Bank transfer';
    case 'CREDIT': return 'On account';
    default: return method;
  }
}

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

interface DensityTokens {
  rowGap: string;       // gap between meta rows
  sectionGap: string;   // margin between sections
  itemRow: string;      // padding between item rows
  headerGap: string;    // gap below the shop header
  lineHeight: string;
}

function densityTokens(d: ReceiptConfigResponse['density']): DensityTokens {
  switch (d) {
    case 'compact':
      return { rowGap: '1px', sectionGap: '4px', itemRow: '1px', headerGap: '4px', lineHeight: '1.15' };
    case 'spacious':
      return { rowGap: '5px', sectionGap: '14px', itemRow: '5px', headerGap: '12px', lineHeight: '1.45' };
    case 'normal':
    default:
      return { rowGap: '3px', sectionGap: '8px', itemRow: '3px', headerGap: '8px', lineHeight: '1.3' };
  }
}

/** Receipt content — used inside the modal and inside the AppearanceTab preview. */
export function ReceiptBody({
  receipt, config, amountPaidPesewas, amountOutstandingPesewas,
}: {
  receipt: SaleReceipt;
  config: ReceiptConfigResponse;
  amountPaidPesewas?: number | null;
  amountOutstandingPesewas?: number | null;
}): JSX.Element {
  const tokens = densityTokens(config.density);
  const baseWeight = config.bold ? 700 : 500;
  const strongWeight = config.bold ? 800 : 700;

  const tenders = receipt.payments && receipt.payments.length > 0
    ? receipt.payments
    : [{
        method: receipt.payment.method,
        amountPesewas: receipt.totalPesewas,
        reference: receipt.payment.reference ?? null,
        cashGivenPesewas: receipt.payment.cashGivenPesewas ?? null,
        changePesewas: receipt.payment.changePesewas ?? null,
      }];

  const totalCashGiven = tenders.reduce(
    (sum, t) => sum + (t.method === 'CASH' && t.cashGivenPesewas != null ? t.cashGivenPesewas : 0),
    0,
  );
  const totalChange = tenders.reduce(
    (sum, t) => sum + (t.method === 'CASH' && t.cashGivenPesewas != null
      ? Math.max(0, t.cashGivenPesewas - t.amountPesewas)
      : 0),
    0,
  );

  return (
    <div
      className="receipt-print-body text-black"
      style={{
        padding: `${tokens.sectionGap} ${config.sideMarginMm}mm`,
        fontFamily: 'Verdana, "DejaVu Sans", Tahoma, Arial, sans-serif', // the printed receipt's font
        fontWeight: baseWeight,
        fontSize: '12pt',
        lineHeight: tokens.lineHeight,
      }}
    >
      {/* Shop header */}
      <div style={{ textAlign: 'center', marginBottom: tokens.headerGap }}>
        <div style={{ fontSize: '15pt', fontWeight: 900, letterSpacing: '0.5px' }}>
          {config.shopName || receipt.shopName}
        </div>
        {(config.shopSubtitle ?? receipt.shopSubtitle) && (
          <div style={{ fontWeight: baseWeight }}>{config.shopSubtitle ?? receipt.shopSubtitle}</div>
        )}
        {config.headerLine3 && <div style={{ fontWeight: baseWeight }}>{config.headerLine3}</div>}
        {config.headerLine4 && <div style={{ fontWeight: baseWeight }}>{config.headerLine4}</div>}
      </div>

      <Hr />

      {receipt.statusNotice && (
        <div style={{ margin: `${tokens.sectionGap} 0`, padding: '6px 2px', textAlign: 'center', border: '2px solid #000', fontWeight: 900 }}>
          {receipt.statusNotice}
        </div>
      )}

      {/* Meta block */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.rowGap, marginTop: tokens.rowGap, marginBottom: tokens.sectionGap }}>
        <Row left="Date" right={fmtDateTime(receipt.saleAt)} weight={baseWeight} />
        <Row left="Receipt" right={`#${receipt.receiptId.slice(-8)}`} weight={baseWeight} mono />
        {config.showCashier && <Row left="Cashier" right={receipt.workerName} weight={baseWeight} />}
        {config.showChannel && receipt.channel !== 'WALK_IN' && (
          <Row left="Channel" right={receipt.channel.replace('_', ' ').toLowerCase()} weight={baseWeight} />
        )}
        {config.showCustomer && receipt.customerName && (
          <Row left="Customer" right={receipt.customerName} weight={baseWeight} />
        )}
      </div>

      <Hr />

      {/* Items — no column header to save space; price-per-unit shown inline */}
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: tokens.rowGap, marginBottom: tokens.sectionGap, fontWeight: baseWeight }}>
        <tbody>
          {receipt.lines.map((line, i) => (
            <tr key={i} style={{ verticalAlign: 'top' }}>
              <td style={{ padding: `${tokens.itemRow} 4px ${tokens.itemRow} 0`, width: '2em', fontVariantNumeric: 'tabular-nums' }}>
                {line.quantity}
              </td>
              <td style={{ padding: `${tokens.itemRow} 4px` }}>
                <div style={{ fontWeight: 400 }}>{line.name}</div>
                {line.quantity > 1 && (
                  <div style={{ fontSize: '10pt', fontWeight: 500 }}>
                    @ {formatMoneyWithCurrency(line.unitPricePesewas)}
                  </div>
                )}
              </td>
              <td style={{ padding: `${tokens.itemRow} 0 ${tokens.itemRow} 4px`, textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', fontWeight: strongWeight }}>
                {formatMoneyWithCurrency(line.lineTotalPesewas)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <Hr />

      {/* Totals */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.rowGap, marginTop: tokens.rowGap }}>
        <Row left="Subtotal" right={formatMoneyWithCurrency(receipt.subtotalPesewas)} weight={baseWeight} mono />
        {receipt.discountPesewas > 0 && (
          <Row left="Discount" right={`−${formatMoneyWithCurrency(receipt.discountPesewas)}`} weight={baseWeight} mono />
        )}
        <Row
          left="TOTAL"
          right={formatMoneyWithCurrency(receipt.totalPesewas)}
          weight={900}
          fontSize="13pt"
          mono
        />
        {/* VAT breakdown (Ghana, Act 1151). Inclusive prices — informational.
            Rendered only when there is VAT to show (VAT build). */}
        {config.showVatBreakdown && ((receipt.vatPesewas ?? 0) > 0 ||
          (receipt.nhilPesewas ?? 0) > 0 ||
          (receipt.getfundPesewas ?? 0) > 0) && (
          <>
            <Row left="Taxable (excl)" right={formatMoneyWithCurrency(receipt.taxablePesewas ?? 0)} weight={baseWeight} mono />
            <Row left="VAT 15%" right={formatMoneyWithCurrency(receipt.vatPesewas ?? 0)} weight={baseWeight} mono />
            <Row left="NHIL 2.5%" right={formatMoneyWithCurrency(receipt.nhilPesewas ?? 0)} weight={baseWeight} mono />
            <Row left="GETFund 2.5%" right={formatMoneyWithCurrency(receipt.getfundPesewas ?? 0)} weight={baseWeight} mono />
            {receipt.vatRegistrationNumber && (
              <Row left="VAT Reg" right={receipt.vatRegistrationNumber} weight={baseWeight} mono />
            )}
          </>
        )}
      </div>

      <Hr />

      {/* Payment block */}
      <div style={{ marginTop: tokens.rowGap, display: 'flex', flexDirection: 'column', gap: tokens.rowGap }}>
        {tenders.map((t, i) => (
          <Row
            key={i}
            left={`${paymentLabel(t.method)}${t.reference ? ` · ${t.reference}` : ''}`}
            right={formatMoneyWithCurrency(t.amountPesewas)}
            weight={strongWeight}
            mono
          />
        ))}
        {totalCashGiven > 0 && (
          <>
            <Row left="Cash given" right={formatMoneyWithCurrency(totalCashGiven)} weight={baseWeight} mono />
            {totalChange > 0 && (
              <Row left="Change" right={formatMoneyWithCurrency(totalChange)} weight={strongWeight} mono />
            )}
          </>
        )}
      </div>

      {/* Credit status (only shown when reviewing a past sale) */}
      {amountOutstandingPesewas != null && (
        <>
          <Hr />
          <div style={{ marginTop: tokens.rowGap, display: 'flex', flexDirection: 'column', gap: tokens.rowGap }}>
            <Row left="Paid" right={formatMoneyWithCurrency(amountPaidPesewas ?? 0)} weight={baseWeight} mono />
            <Row
              left="Outstanding"
              right={formatMoneyWithCurrency(amountOutstandingPesewas)}
              weight={strongWeight}
              mono
            />
          </div>
        </>
      )}

      <Hr />

      {/* Footer */}
      <div style={{ textAlign: 'center', marginTop: tokens.sectionGap, fontWeight: baseWeight }}>
        {config.footerText}
      </div>
    </div>
  );
}

function Hr(): JSX.Element {
  return (
    <div
      aria-hidden
      style={{ borderTop: '1px dashed #000', margin: '0' }}
    />
  );
}

function Row({
  left, right, weight, mono, fontSize,
}: { left: string; right: string; weight: number; mono?: boolean; fontSize?: string }): JSX.Element {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '6px', fontWeight: weight, fontSize }}>
      <span>{left}</span>
      <span style={mono ? { fontVariantNumeric: 'tabular-nums' } : undefined}>{right}</span>
    </div>
  );
}

export function ReceiptPrintModal({ receipt, onClose, amountPaidPesewas, amountOutstandingPesewas, config: configProp }: Props): JSX.Element {
  const [config, setConfig] = useState<ReceiptConfigResponse>(configProp ?? FALLBACK_CONFIG);
  const [configLoaded, setConfigLoaded] = useState<boolean>(!!configProp);

  useEffect(() => {
    if (configProp) {
      setConfig(configProp);
      setConfigLoaded(true);
      return;
    }
    let cancelled = false;
    void (async () => {
      const r = await counter.receiptGetConfig();
      if (cancelled) return;
      if (r.success) setConfig(r.data);
      setConfigLoaded(true);
    })();
    return () => { cancelled = true; };
  }, [configProp]);

  // With a receipt printer set up in Settings, Print sends the receipt
  // straight to it (the same picture a sale prints, audited as an on-demand
  // reprint). Main allows that for supervisors, owners and founders; anyone
  // else, or a till with no printer set, gets the OS print dialog.
  const role = useSession((s) => s.workerRole);
  const senior = role === 'SUPERVISOR' || role === 'OWNER' || role === 'FOUNDER';
  const printerSet = Boolean(config.counterPrinterInterface || config.doorPrinterInterface);
  const direct = senior && printerSet;
  const [printing, setPrinting] = useState(false);
  const [printStatus, setPrintStatus] = useState<{ ok: boolean; text: string } | null>(null);

  async function doPrint(): Promise<void> {
    if (!direct) {
      window.print();
      return;
    }
    if (printing) return;
    setPrinting(true);
    setPrintStatus(null);
    try {
      const r = await counter.reprintSaleReceipt(receipt.receiptId);
      if (!r.success) setPrintStatus({ ok: false, text: r.error });
      else if (r.data.ok) setPrintStatus({ ok: true, text: 'Sent to the receipt printer.' });
      else setPrintStatus({ ok: false, text: `Did not print: ${r.data.error ?? 'printer error'}` });
    } finally {
      setPrinting(false);
    }
  }

  // Print CSS — continuous-roll page sized to the paper width, zero
  // margin so the OS doesn't break the receipt into separate pages.
  const printCss = `
    @media print {
      @page { size: ${config.paperWidthMm}mm auto; margin: 0; }
      html, body { background: white !important; margin: 0 !important; padding: 0 !important; }
      /* The dialog's portal is a direct child of <body>, so every OTHER
         top-level node can be removed from layout outright. This MUST be
         display:none, not visibility:hidden — visibility hides pixels but
         keeps the box, so the whole app's height was still being laid out and
         printed as a long blank leader before the receipt. That was the
         "white space before the receipt" bug. */
      body > *:not(.receipt-print-overlay) { display: none !important; }
      .receipt-print-overlay {
        position: static !important;
        display: block !important;
      }
      /* The scrim and focus guards beside the card. */
      .receipt-print-overlay > :not(.receipt-print-card) { display: none !important; }
      .receipt-print-card {
        position: static !important;
        translate: none !important;
        transform: none !important;
        inset: auto !important;
        box-shadow: none !important;
        border: none !important;
        border-radius: 0 !important;
        max-height: none !important;
        max-width: none !important;
        width: ${config.paperWidthMm}mm !important;
        background: white !important;
        color: black !important;
        overflow: visible !important;
      }
      .receipt-print-card > div { width: 100% !important; max-width: 100% !important; margin: 0 !important; }
      .receipt-print-controls { display: none !important; }
      .receipt-print-body { color: black !important; }
      .receipt-print-body * { color: black !important; }
    }
  `;

  // Screen preview width — approximate the paper roll in CSS px (96dpi → ~3.78 px/mm).
  const previewPx = Math.round(config.paperWidthMm * 3.78);

  // The portal goes straight into <body> — even when this opens from inside
  // another dialog — so the print stylesheet can display:none every sibling.
  // Nested inside the app tree there is no selector that removes the
  // ancestors' layout without also removing the receipt.
  return (
    <Dialog onClose={onClose} onShortcut={(key) => { if (key === 'F8') void doPrint(); }}>
      <DialogContent
        aria-label="Receipt preview"
        showCloseButton={false}
        portalProps={{ container: document.body, className: 'receipt-print-overlay' }}
        className="receipt-print-card max-h-[90vh] w-auto max-w-[calc(100%-2rem)] gap-0 overflow-auto bg-white p-0 text-gray-900"
        style={{ width: `${previewPx + 20}px` }}
      >
        <style>{printCss}</style>
        {/* Toolbar (hidden on print). Themed like the app; the paper below
            stays white in every theme. */}
        <div className="receipt-print-controls sticky top-0 z-10 flex items-center justify-between gap-3 px-4 py-3 border-b border-border bg-bg-surface text-text-primary">
          <span className="text-xs font-mono uppercase tracking-wider text-text-secondary">
            Receipt #{receipt.receiptId.slice(-8)}
          </span>
          <div className="flex gap-2">
            <Button variant="primary" size="sm" onClick={() => void doPrint()} disabled={!configLoaded || printing}>
              <PrinterIcon aria-hidden="true" />{printing ? 'Printing…' : 'Print'}
            </Button>
            {direct && (
              <Button size="sm" onClick={() => window.print()} title="Print through the computer's print dialog instead">
                Other printer…
              </Button>
            )}
            <Button size="sm" onClick={onClose}>Close</Button>
          </div>
        </div>

        {printStatus && (
          <div role="status" className={`receipt-print-controls px-4 py-2 text-xs border-b border-border ${printStatus.ok ? 'bg-bg-surface text-success' : 'bg-bg-surface text-danger'}`}>
            {printStatus.text}
          </div>
        )}

        {/* Receipt body — width capped to the paper roll so the preview
            matches what prints. */}
        <div style={{ width: `${previewPx}px`, margin: '0 auto', background: 'white' }}>
          <ReceiptBody
            receipt={receipt}
            config={config}
            amountPaidPesewas={amountPaidPesewas}
            amountOutstandingPesewas={amountOutstandingPesewas}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

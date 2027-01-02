// SaleScreen: keyboard-first product search + cart + payment.
//
// Keyboard map:
//   type            search products (debounced ~150ms)
//   ↑ / ↓           move selection in results list
//   Enter           add 1 of selected product to cart
//   F4              Cash payment
//   F5              MoMo payment (modal asks for reference)
//   F6              Credit payment (modal asks for customer)
//   Backspace       delete query char (focus stays on search)
//   Esc             clear cart + payment
//   F2              complete sale (when payment is ready)
//   F9              go back to home

import { ChevronDownIcon, CircleCheckIcon, FlashlightIcon, KeyboardIcon, PlusIcon, ScanBarcodeIcon, Trash2Icon, TriangleAlertIcon, Undo2Icon, XIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BrowserMultiFormatOneDReader,
  type IScannerControls,
} from '@zxing/browser';
import { CustomerCreateModal } from '../components/CustomerCreateModal';
import { ReceiptPrintModal } from '../components/ReceiptPrintModal';
import { SplitPaymentModal, type SplitPaymentResult } from '../components/SplitPaymentModal';
import type { SaleReceipt } from '../../shared/lib/receipt';
import { counter } from '../lib/ipc';
import { useSession } from '../store/session';
import { useCart, type CartLine, type PaymentMethod } from '../store/cart';
import { Badge } from '../components/ui/badge';
import { AppHeader } from '../components/AppHeader';
import { useNavGuard } from '../store/shell';
import {
  formatMoney, formatMoneyWithCurrency, parseCedisToPesewas,
} from '../../shared/lib/money';
import {
  DISCOUNT_ABS_THRESHOLD_PESEWAS, DISCOUNT_PERCENT_THRESHOLD_BPS,
} from '../../shared/lib/constants';
import { SupervisorPinModal } from '../components/SupervisorPinModal';
import { TouchCheckoutSheet } from '../components/TouchCheckoutSheet';
import { QuantityPadDialog } from '../components/QuantityPadDialog';
import { QUICK_PICK_COUNT, QuickPicks, quickPickIndex } from '../components/QuickPicks';
import { SaleKeysDialog } from '../components/SaleKeysDialog';
import { FeedbackBanner } from '../components/FeedbackBanner';
import { Button } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { useIsTablet, useIsTouch } from '../hooks/useIsTouch';
import { chimeSuccess, chimeWarning, flashBody } from '../lib/feedback';
import { FRIENDLY_UI_ENABLED } from '../../shared/lib/buildFlags';
import { TaskIllustration } from '../components/friendly/TaskIllustration';
import { Segmented } from '../components/ui/segmented';
import { useBusiness, useCategoryLabel, useVocabulary } from '../store/business';
import { EditSaleSaveDialog, editChanges } from '../components/EditSaleModal';
import { withArticle } from '../../shared/lib/businessProfile';

/** Door-printer failure on a phone sale: the cashier must walk the customer to
 *  the counter for the exit-token before they leave. Blocking + can't-miss on
 *  purpose — a queued-receipt toast is too easy to miss on a phone, and the
 *  door-check has nothing to match against until the paper exists. The sale is
 *  already saved and queued for reprint. */
function alertDoorReceiptFailure(printerError?: string): void {
  window.alert(
    '⚠ RECEIPT FAILED — send the customer to the counter to collect their '
    + 'receipt before they leave.\n\n'
    + `Reason: ${printerError ?? 'door printer offline'}\n\n`
    + 'The sale is saved and queued for reprint.',
  );
}

/** If this cart was loaded by accepting a WhatsApp pending order, stamp the
 *  order FULFILLED with the sale that just completed — best-effort. The sale
 *  itself already succeeded and is not rolled back if this fails; a failure
 *  here just means the order stays CONFIRMED in the queue for a cashier to
 *  notice and retry, not a lost or duplicated sale. */
async function writeBackOrderFulfilment(saleId: string): Promise<void> {
  const orderId = useCart.getState().fulfillingOrderId;
  if (!orderId) return;
  const r = await counter.pendingOrderMarkFulfilled(orderId, saleId);
  if (!r.success) {
    // eslint-disable-next-line no-console
    console.error(`[whatsapp-order] failed to mark ${orderId} fulfilled by sale ${saleId}:`, r.error);
  }
}

/** Paper receipts opened at the till are only drafts until checkout succeeds.
 *  Once completeSale returns, stamp the original receipt as POSTED so the paper
 *  receipt queue shows that it has been processed. */
async function writeBackPaperReceiptPosted(saleId: string): Promise<void> {
  const draftId = useCart.getState().sourcePaperReceiptId;
  if (!draftId) return;
  const r = await counter.paperReceiptMarkPostedFromTill(draftId, saleId);
  if (!r.success) {
    // eslint-disable-next-line no-console
    console.error(`[paper-receipt] failed to mark ${draftId} posted by sale ${saleId}:`, r.error);
  }
}

/** Quick picks per `${shiftId}:${channel}`, kept for the life of the shift. */
const quickPickCache = new Map<string, ProductHit[]>();

interface ProductHit {
  id: string; sku: string; barcode: string | null; name: string; brand: string | null;
  category: string; unitPricePesewas: number; costPricePesewas: number;
  unitsOnHand: number; isReturnable: boolean;
  defaultUnitId: string | null; defaultUnitName: string; defaultUnitFactor: number;
  canonicalChannelPricePesewas: number;
}

export default function SaleScreen({ onExit }: { onExit: () => void }) {
  const words = useVocabulary();
  // One selling price per product unless the shop uses price lists. A cart
  // that already carries another list (a duplicated wholesale sale) keeps
  // the switch so the cashier can see and change it.
  const priceListsInUse = useBusiness((s) => s.priceListsInUse);
  const categoryLabel = useCategoryLabel();
  const shiftId = useSession((s) => s.shiftId)!;
  const workerRole = useSession((s) => s.workerRole);
  // Supervisors, owners and founders can type a line's price (up or down).
  const canSetPrice = workerRole === 'SUPERVISOR' || workerRole === 'OWNER' || workerRole === 'FOUNDER';
  const setLinePrice = useCart((s) => s.setLinePrice);
  const channel = useCart((s) => s.channel);
  const lines = useCart((s) => s.lines);
  const paymentMethod = useCart((s) => s.paymentMethod);
  const paymentReference = useCart((s) => s.paymentReference);
  const cashGiven = useCart((s) => s.cashGivenPesewas);
  const customer = useCart((s) => s.customer);
  const fulfillingOrderId = useCart((s) => s.fulfillingOrderId);
  const sourcePaperReceiptId = useCart((s) => s.sourcePaperReceiptId);
  const subtotal = useCart((s) => s.subtotalPesewas)();
  const total = useCart((s) => s.totalPesewas)();
  const vat = useCart((s) => s.vatBreakdown)();
  const discount = useCart((s) => s.discountPesewas);
  const addLine = useCart((s) => s.addLine);
  const removeLine = useCart((s) => s.removeLine);
  const bumpQuantity = useCart((s) => s.bumpQuantity);
  const setQuantity = useCart((s) => s.setQuantity);
  const setPaymentMethod = useCart((s) => s.setPaymentMethod);
  const setChannel = useCart((s) => s.setChannel);
  const setPaymentReference = useCart((s) => s.setPaymentReference);
  const setCashGivenPesewas = useCart((s) => s.setCashGivenPesewas);
  const setCustomer = useCart((s) => s.setCustomer);
  const clearCart = useCart((s) => s.clear);
  // A rung sale opened from Recent sales → Edit. The cart is changed as usual;
  // F2 / Save changes opens EditSaleSaveDialog instead of taking payment.
  const editing = useCart((s) => s.editing);
  const putBackLine = useCart((s) => s.putBackLine);
  const edit = editing ? editChanges(editing, lines) : null;
  const [showEditSave, setShowEditSave] = useState(false);

  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ProductHit[]>([]);
  const [hitIdx, setHitIdx] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completedToast, setCompletedToast] = useState<string | null>(null);
  // Structured copy of the last completion for the Friendly build's
  // "Sale complete" panel (the standard build shows completedToast).
  const [completedInfo, setCompletedInfo] = useState<{ changePesewas: number | null; printerFailed: boolean; printerError?: string; title?: string; message?: string } | null>(null);
  // Synchronous guard against a second tap/F2 landing before React re-renders
  // with submitting=true — both would otherwise post the same cart twice.
  const submitLockRef = useRef(false);
  useNavGuard(submitting);
  const completionTimerRef = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(completionTimerRef.current), []);
  function scheduleCompletionClear() {
    clearTimeout(completionTimerRef.current);
    if (!FRIENDLY_UI_ENABLED) completionTimerRef.current = setTimeout(() => {
      setCompletedToast(null); setCompletedInfo(null);
    }, 5000);
  }
  function nextSale() {
    setCompletedInfo(null); setCompletedToast(null);
    focusSearch();
  }
  async function persistSale(input: Parameters<typeof counter.completeSale>[0]) {
    try {
      return await counter.completeSale(input);
    } catch {
      const message = 'We could not confirm whether the sale was saved. Check Recent sales before trying again.';
      setError(message); setSplitError(message);
      return null;
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  }
  // Last completed sale's receipt — kept after the toast clears so the cashier
  // can still hit F8 / the Print button to bring up the OS print dialog.
  // Reset when a new line is added to start the next sale.
  const [lastReceipt, setLastReceipt] = useState<SaleReceipt | null>(null);
  const [showReceiptPrint, setShowReceiptPrint] = useState(false);
  // Printing set to manual (Settings → Look & printers): the last sale or edit
  // whose receipt nobody has printed yet. Print receipt then sends it straight
  // to the receipt printer; otherwise it opens the preview.
  const [unprinted, setUnprinted] = useState<{ saleId: string; error?: string } | null>(null);
  const [printing, setPrinting] = useState(false);
  const [printedNote, setPrintedNote] = useState(false);
  const printLockRef = useRef(false);
  const latestSaleRef = useRef<string | null>(null);
  function noteUnprinted(saleId: string | null) {
    latestSaleRef.current = saleId;
    setUnprinted(saleId ? { saleId } : null);
    setPrintedNote(false);
  }
  async function printReceipt() {
    if (!unprinted) { if (lastReceipt) setShowReceiptPrint(true); return; }
    if (printLockRef.current) return;
    printLockRef.current = true;
    setPrinting(true);
    const { saleId } = unprinted;
    let error: string | undefined;
    try {
      const r = await counter.reprintSaleReceipt(saleId);
      if (!r.success) error = r.error;
      else if (!r.data.ok) error = r.data.error ?? 'printer error';
    } catch {
      error = 'Counter did not answer';
    } finally {
      printLockRef.current = false;
      setPrinting(false);
    }
    // A newer sale may have been rung while the printer was slow to answer.
    if (latestSaleRef.current !== saleId) return;
    setUnprinted(error ? { saleId, error } : null);
    setPrintedNote(!error);
  }
  const [allowUnrecordedStock, setAllowUnrecordedStock] = useState(false);
  useEffect(() => { if (lines.length === 0) setAllowUnrecordedStock(false); }, [lines.length]);
  const [discountRaw, setDiscountRaw] = useState('');
  const [discountReason, setDiscountReason] = useState('');
  const setDiscount = useCart((s) => s.setDiscount);
  const [needsDiscountSupervisor, setNeedsDiscountSupervisor] = useState(false);
  const [pendingSupervisor, setPendingSupervisor] = useState<{ id: string; pin: string } | null>(null);
  const [swapUnitFor, setSwapUnitFor] = useState<{ productId: string; unitId: string | null } | null>(null);
  const [channelSwitchBanner, setChannelSwitchBanner] = useState<'WALK_IN' | 'WHOLESALE' | 'ROUTE' | null>(null);
  const [showCustomerPicker, setShowCustomerPicker] = useState(false);
  const swapUnit = useCart((s) => s.swapUnit);
  const repriceLines = useCart((s) => s.repriceLines);

  async function attemptChannelChange(next: 'WALK_IN' | 'WHOLESALE' | 'ROUTE') {
    if (next === channel) return;
    // Re-price each existing line for the new channel BEFORE flipping the
    // channel flag — that way subtotals don't briefly render with stale
    // pricing. Empty cart? Just flip.
    if (lines.length > 0) {
      const r = await counter.repriceLines({
        channel: next,
        lines: lines.map((l) => ({ productId: l.productId, unitId: l.unitId })),
      });
      if (!r.success) {
        setError(`Channel switch failed: ${r.error}`);
        return;
      }
      repriceLines(r.data.lines);
    }
    setChannel(next);
    setChannelSwitchBanner(null);
  }

  // When the picked customer has a preferredChannel that differs from the
  // current cart channel, surface a banner offering to switch.
  useEffect(() => {
    const pref = (customer as { preferredChannel?: 'WALK_IN' | 'WHOLESALE' | 'ROUTE' | null } | null)?.preferredChannel ?? null;
    if (priceListsInUse && pref && pref !== channel) {
      setChannelSwitchBanner(pref);
    } else {
      setChannelSwitchBanner(null);
    }
  }, [customer, channel, priceListsInUse]);
  const [showPaymentModal, setShowPaymentModal] = useState<PaymentMethod | null>(null);
  const isTouch = useIsTouch();
  // Two panes, a pinned Total and number pads (docs/design-system.md, "Tablets").
  const isTablet = useIsTablet();
  const [quantityFor, setQuantityFor] = useState<CartLine | null>(null);
  const [showCartOptions, setShowCartOptions] = useState(false);
  // The key list behind the header's Help button (F1).
  const [showKeys, setShowKeys] = useState(false);
  // The search side's scroll area; arrow keys keep the highlighted result in
  // view inside it (set by searchKey, so a first render never scrolls the
  // quick picks away).
  const resultsRef = useRef<HTMLDivElement>(null);
  const scrollHitIntoView = useRef(false);
  const [showTouchSheet, setShowTouchSheet] = useState(false);
  const [checkoutInitialMethod, setCheckoutInitialMethod] = useState<PaymentMethod>('CASH');
  const [showBarcodeScanner, setShowBarcodeScanner] = useState(false);

  // Close the touch sheet when the cart empties — i.e. a sale completed (any
  // path, including the supervisor-PIN re-submit) cleared it. Keeps the sheet
  // open on validation/server failure (cart not cleared) so the error shows.
  useEffect(() => {
    if (showTouchSheet && lines.length === 0) setShowTouchSheet(false);
  }, [lines.length, showTouchSheet]);
  const [showSplit, setShowSplit] = useState(false);
  const [splitError, setSplitError] = useState<string | null>(null);
  // The Friendly build offers the touch checkout on every device (hybrid
  // touchscreen PCs), alongside the F4/F5/F6 keyboard flow.
  const checkoutSheetAvailable = isTouch || FRIENDLY_UI_ENABLED;

  const searchRef = useRef<HTMLInputElement>(null);
  // Ready for the next item. Not on a touch device: focus there brings up the
  // on-screen keyboard over half the screen.
  function focusSearch() {
    if (isTouch) searchRef.current?.blur();
    else searchRef.current?.focus();
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { focusSearch(); }, []);

  // So on touch, typing goes to search from anywhere: a Bluetooth scanner or
  // keyboard paired with the tablet works without tapping the box first.
  useEffect(() => {
    if (!isTouch) return;
    function onType(e: KeyboardEvent) {
      if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('[data-counter-dialog]:not([data-closed])')) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.matches('input, textarea, select, [contenteditable]')) return;
      const search = searchRef.current;
      if (!search || search.matches(':disabled')) return;
      // Selected, so a new scan replaces the last one instead of joining it.
      search.focus();
      search.select();
    }
    window.addEventListener('keydown', onType, true);
    return () => window.removeEventListener('keydown', onType, true);
  }, [isTouch]);

  // Push discount input to the cart store
  useEffect(() => {
    const p = parseCedisToPesewas(discountRaw);
    setDiscount(p ?? 0, discountReason);
  }, [discountRaw, discountReason, setDiscount]);

  // Clear stale submit errors when the cart composition changes (item added
  // or removed) — that's a meaningfully different submission. Don't clear
  // on quantity-only edits, customer swaps, or channel switches, since the
  // user is often remediating exactly what the error flagged and silently
  // wiping the message hides whether they fixed it. All submit paths
  // already clear the error at start (see submit handlers), so a successful
  // re-submit will clear it too.
  useEffect(() => {
    setError(null);
  }, [lines.length]);


  // Debounced product search
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const res = await counter.searchProducts(query, channel, isTouch ? 60 : 12);
      if (cancelled) return;
      if (res.success) {
        setHits(res.data.products);
        setHitIdx(0);
      }
    }, 150);
    return () => { cancelled = true; clearTimeout(t); };
  }, [query, channel, isTouch]);

  function addProductHitToCart(hit: ProductHit) {
    addLine({
      productId: hit.id,
      sku: hit.sku,
      name: hit.name,
      unitId: hit.defaultUnitId,
      unitName: hit.defaultUnitName,
      factor: hit.defaultUnitFactor,
      basePricePesewas: hit.unitPricePesewas,
      unitPricePesewas: hit.unitPricePesewas,
      appliedTierId: null,
      appliedTierMinQuantity: null,
      unitsOnHand: hit.unitsOnHand,
    });
    // Keep query so user can keep adding or clear with backspace.
  }

  // Quick picks: fetched once per shift and channel, then held (see
  // QuickPicks.tsx) so tiles and their Alt keys don't move mid-shift.
  const [quickPicks, setQuickPicks] = useState<ProductHit[]>(() => quickPickCache.get(`${shiftId}:${channel}`) ?? []);
  useEffect(() => {
    const key = `${shiftId}:${channel}`;
    const cached = quickPickCache.get(key);
    if (cached) { setQuickPicks(cached); return; }
    let cancelled = false;
    void counter.topSellers(channel, QUICK_PICK_COUNT).then((r) => {
      if (cancelled || !r?.success) return;
      // An empty list isn't held: a new shop's picks appear once it sells.
      if (r.data.products.length > 0) quickPickCache.set(key, r.data.products);
      setQuickPicks(r.data.products);
    });
    return () => { cancelled = true; };
  }, [shiftId, channel]);

  const addQuickPick = useRef<(index: number) => void>(() => {});
  addQuickPick.current = (index: number) => {
    const pick = quickPicks[index];
    if (pick && !submitLockRef.current) { addProductHitToCart(pick); if (isTouch) searchRef.current?.blur(); }
  };
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const index = quickPickIndex(e);
      if (index === null) return;
      // Dialogs only catch Escape and F-keys; Alt+digit must not reach the
      // cart behind an open one.
      if (document.querySelector('[data-counter-dialog]:not([data-closed])')) return;
      e.preventDefault();
      addQuickPick.current(index);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function addHitToCart(idx: number) {
    const hit = hits[idx];
    if (!hit) return;
    addProductHitToCart(hit);
  }

  async function addBarcodeToCart(raw: string): Promise<boolean> {
    const code = raw.trim();
    if (!code) return false;
    const candidates = code.length === 13 && code.startsWith('0')
      ? [code, code.slice(1)]
      : [code];

    for (const candidate of candidates) {
      const r = await counter.searchProducts(candidate, channel, 8);
      if (!r.success) {
        setError(r.error);
        return false;
      }
      const exact = r.data.products.find((p) => p.barcode === candidate);
      if (exact) {
        setQuery(candidate);
        setHits([exact]);
        setHitIdx(0);
        addProductHitToCart(exact);
        setError(null);
        return true;
      }
    }

    setQuery(code);
    setHits([]);
    setHitIdx(0);
    setError(`No product has barcode ${code}. Add it in Settings -> Products, then scan again.`);
    return false;
  }

  // Tier auto-application: when a cart line's quantity changes, fetch the
  // best applicable tier for the current channel and apply (or revert).
  const applyTier = useCart((s) => s.applyTier);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const line of lines) {
        const canonicalQty = line.quantity * line.factor;
        const r = await counter.getBestPricingTier(line.productId, channel === 'WHOLESALE' ? 'WHOLESALE' : channel === 'ROUTE' ? 'ROUTE' : 'WALK_IN', canonicalQty, line.unitId);
        if (cancelled) return;
        if (r.success) {
          const tier = r.data.tier;
          // Tier price is per-canonical. Compare to per-unit base price after × factor.
          const tierUnitPrice = tier ? tier.unitPricePesewas * line.factor : null;
          if (tier && tierUnitPrice != null && tierUnitPrice < line.basePricePesewas) {
            applyTier(line.productId, { id: tier.id, unitPricePesewas: tier.unitPricePesewas, minQuantity: tier.minQuantity }, line.unitId);
          } else if (line.appliedTierId !== null) {
            applyTier(line.productId, null, line.unitId);
          }
        }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines.map((l) => `${l.productId}:${l.unitId}:${l.factor}:${l.quantity}:${l.basePricePesewas}`).join('|'), channel]);

  // Global keyboard shortcuts
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // The checkout sheet handles its own keys (and Esc must close it, not
      // clear the cart underneath).
      if (submitLockRef.current || submitting || document.querySelector('[data-counter-dialog]')) return;
      if (showTouchSheet || showSplit || showCustomerPicker || swapUnitFor || needsDiscountSupervisor || showReceiptPrint || showBarcodeScanner || showEditSave || quantityFor) return;
      // Don't intercept while a modal is open and an input is focused
      if (showPaymentModal && document.activeElement?.tagName === 'INPUT') return;

      if (e.key === 'F4') { e.preventDefault(); openPayment('CASH'); }
      else if (e.key === 'F5') { e.preventDefault(); openPayment('MOMO_MTN'); }
      else if (e.key === 'F6') { e.preventDefault(); openPayment('CREDIT'); }
      else if (e.key === 'F2') { e.preventDefault(); if (FRIENDLY_UI_ENABLED) openPayment(paymentMethod ?? 'CASH'); else void submitSale(); }
      else if (e.key === 'F8') { e.preventDefault(); void printReceipt(); }
      else if (e.key === 'F9') { e.preventDefault(); onExit(); }
      else if (e.key === 'F1') { e.preventDefault(); setShowKeys(true); }
      else if (e.key === 'Escape') {
        e.preventDefault();
        if (showPaymentModal) setShowPaymentModal(null);
        else { clearCart(); setError(null); }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPaymentModal, showTouchSheet, showSplit, showCustomerPicker, swapUnitFor, needsDiscountSupervisor, showReceiptPrint, showBarcodeScanner, showEditSave, quantityFor, editing, submitting, paymentMethod, paymentReference, cashGiven, customer, lines.length, lastReceipt, unprinted, allowUnrecordedStock]);

  useEffect(() => {
    if (!scrollHitIntoView.current) return;
    scrollHitIntoView.current = false;
    resultsRef.current?.querySelector('[data-active]')?.scrollIntoView?.({ block: 'nearest' });
  }, [hitIdx]);

  function openPayment(method: PaymentMethod) {
    if (submitLockRef.current) return;
    if (editing) { openEditSave(); return; }
    if (lines.length === 0) {
      setError('Add items before choosing payment.');
      return;
    }
    if (method === 'CREDIT' && customer?.cashOnly) {
      setError(`${customer.displayName} is marked cash-only. Use cash, MoMo, or remove the customer.`);
      return;
    }
    setError(null);
    if (FRIENDLY_UI_ENABLED) {
      setCheckoutInitialMethod(method);
      setShowTouchSheet(true);
    } else {
      setPaymentMethod(method);
      setShowPaymentModal(method);
    }
  }

  async function submitWithSplit(result: SplitPaymentResult): Promise<void> {
    if (submitLockRef.current) return;
    // The split dialog stays open until the sale is saved, so a refusal keeps
    // every tender the cashier typed. Errors show inside the dialog.
    const fail = (message: string) => { setSubmitting(false); setError(message); setSplitError(message); };
    setSubmitting(true);
    setError(null);
    setSplitError(null);
    if (result.payments.some((p) => p.method === 'CREDIT') && customer?.cashOnly) {
      fail(`${customer.displayName} is marked cash-only. Credit tender is blocked.`);
      return;
    }
    const sup = pendingSupervisor;
    if (discount > 0 && discount > Math.max(Math.floor((subtotal * DISCOUNT_PERCENT_THRESHOLD_BPS) / 10000), DISCOUNT_ABS_THRESHOLD_PESEWAS)) {
      if (!sup) {
        fail('Discount above threshold needs a supervisor PIN.');
        return;
      }
      if (!discountReason.trim()) {
        fail('Discount needs a reason.');
        return;
      }
    }
    submitLockRef.current = true;
    const res = await persistSale({
      shiftId,
      channel,
      lines: lines.map((l) => ({
        productId: l.productId, quantity: l.quantity, unitPricePesewas: l.unitPricePesewas,
        unitId: l.unitId, priceSet: l.priceSet === true,
      })),
      allowUnrecordedStock,
      discountPesewas: discount,
      discountReason: discount > 0 ? discountReason : null,
      supervisorWorkerId: sup?.id ?? null,
      supervisorPin: sup?.pin ?? null,
      payments: result.payments,
      customerId: customer?.id ?? null,
    });
    if (!res) return;
    if (!res.success) { fail(res.error); return; }
    setSubmitting(false);
    setShowSplit(false);
    const { saleId, changePesewas, printerFailed, printerError, printSkipped, receipt, station } = res.data;
    if (printerFailed) {
      chimeWarning(); flashBody('flash-warning');
      if (station === 'door') alertDoorReceiptFailure(printerError);
    } else { chimeSuccess(); flashBody('flash-success'); }
    let toast = `Sale ${saleId.slice(-8)} complete.`;
    if (changePesewas != null && changePesewas > 0) toast += ` Change: ${formatMoneyWithCurrency(changePesewas)}.`;
    if (printerFailed) toast += ` Receipt queued — ${printerError ?? 'printer offline'}.`;
    setCompletedToast(toast);
    setCompletedInfo({ changePesewas: changePesewas ?? null, printerFailed, printerError });
    setLastReceipt(receipt);
    noteUnprinted(printSkipped ? saleId : null);
    void writeBackOrderFulfilment(saleId);
    void writeBackPaperReceiptPosted(saleId);
    clearCart();
    setDiscountRaw('');
    setDiscountReason('');
    setPendingSupervisor(null);
    setQuery('');
    setHits([]);
    setShowPaymentModal(null);
    scheduleCompletionClear();
    focusSearch();
  }

  function openEditSave() {
    // Read the store, not this render's values: the key handler that calls
    // this keeps an older closure while only quantities change.
    const cart = useCart.getState();
    if (!cart.editing || !editChanges(cart.editing, cart.lines).changed) { setError('Change something in the cart first, or press Cancel edit.'); return; }
    setError(null);
    setShowEditSave(true);
  }

  async function submitSale(supervisorOverride?: { id: string; pin: string }) {
    if (editing) { openEditSave(); return; }
    if (submitting || submitLockRef.current) return;
    // Read payment fields fresh from the store. The touch checkout sheet sets
    // these and submits in the same tick, where the captured render selectors
    // would be stale. On desktop the state is already settled before F2/Complete,
    // so these equal the captured values — behaviour-neutral for the desktop flow.
    const { paymentMethod, paymentReference, cashGivenPesewas: cashGiven, customer } = useCart.getState();
    if (lines.length === 0) { setError('Cart is empty.'); return; }
    if (!paymentMethod) { setError('Pick a payment method (F4/F5/F6).'); return; }
    if (paymentMethod.startsWith('MOMO_') && paymentReference.trim() === '') {
      setError('MoMo needs a transaction reference.');
      setShowPaymentModal(paymentMethod);
      return;
    }
    if (paymentMethod === 'CASH' && (cashGiven == null || cashGiven < total)) {
      setError('Cash given must be at least the total.');
      setShowPaymentModal('CASH');
      return;
    }
    if (paymentMethod === 'CREDIT' && !customer) {
      setError('Pick a customer for credit.');
      setShowPaymentModal('CREDIT');
      return;
    }
    if (paymentMethod === 'CREDIT' && customer?.cashOnly) {
      setError(`${customer.displayName} is marked cash-only. Use another payment method.`);
      return;
    }

    // Discount supervisor gate
    const sup = supervisorOverride ?? pendingSupervisor;
    if (discount > 0) {
      const percentLimit = Math.floor((subtotal * DISCOUNT_PERCENT_THRESHOLD_BPS) / 10000);
      const limit = Math.max(percentLimit, DISCOUNT_ABS_THRESHOLD_PESEWAS);
      if (discount > limit && !sup) {
        setNeedsDiscountSupervisor(true);
        return;
      }
      if (discount > 0 && !discountReason.trim()) {
        setError('Discount needs a reason.');
        return;
      }
    }

    setSubmitting(true);
    submitLockRef.current = true;
    setError(null);
    const res = await persistSale({
      shiftId,
      channel,
      lines: lines.map((l) => ({
        productId: l.productId, quantity: l.quantity, unitPricePesewas: l.unitPricePesewas,
        unitId: l.unitId, priceSet: l.priceSet === true,
      })),
      allowUnrecordedStock,
      discountPesewas: discount,
      discountReason: discount > 0 ? discountReason : null,
      supervisorWorkerId: sup?.id ?? null,
      supervisorPin: sup?.pin ?? null,
      paymentMethod,
      paymentReference: paymentMethod.startsWith('MOMO_') ? paymentReference : null,
      cashGivenPesewas: paymentMethod === 'CASH' ? cashGiven : null,
      customerId: customer?.id ?? null,
    });
    if (!res) return;
    if (!res.success) { setError(res.error); return; }
    const { saleId, changePesewas, printerFailed, printerError, printSkipped, receipt, station } = res.data;
    if (printerFailed) {
      chimeWarning();
      flashBody('flash-warning');
      if (station === 'door') alertDoorReceiptFailure(printerError);
    } else {
      chimeSuccess();
      flashBody('flash-success');
    }
    let toast = `Sale ${saleId.slice(-8)} complete.`;
    if (changePesewas != null) toast += ` Change: ${formatMoneyWithCurrency(changePesewas)}.`;
    if (printerFailed) toast += ` Receipt queued — ${printerError ?? 'printer offline'}.`;
    setCompletedToast(toast);
    setCompletedInfo({ changePesewas: changePesewas ?? null, printerFailed, printerError });
    setLastReceipt(receipt);
    noteUnprinted(printSkipped ? saleId : null);
    void writeBackOrderFulfilment(saleId);
    void writeBackPaperReceiptPosted(saleId);
    clearCart();
    setDiscountRaw('');
    setDiscountReason('');
    setPendingSupervisor(null);
    setQuery('');
    setHits([]);
    setShowPaymentModal(null);
    scheduleCompletionClear();
    focusSearch();
  }

  // Barcode-scanner detection. USB scanners type ~ms-fast digit bursts
  // ending with Enter. If the gap between keystrokes since the previous
  // digit is < 30ms AND we've seen 6+ digits in this burst, treat the
  // Enter as a barcode submission and look up the exact match.
  const lastKeyAtRef = useRef<number>(0);
  const burstLenRef = useRef<number>(0);
  async function tryBarcodeSubmit(): Promise<boolean> {
    const text = query.trim();
    if (text.length < 6) return false;
    if (!/^\d+$/.test(text)) return false;
    return addBarcodeToCart(text);
  }

  function searchKey(e: React.KeyboardEvent<HTMLInputElement>) {
    const now = performance.now();
    const gap = now - lastKeyAtRef.current;
    if (e.key.length === 1 && /\d/.test(e.key)) {
      if (gap < 30) burstLenRef.current += 1; else burstLenRef.current = 1;
      lastKeyAtRef.current = now;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      scrollHitIntoView.current = true;
      setHitIdx((i) => Math.min(i + 1, hits.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      scrollHitIntoView.current = true;
      setHitIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // Puts the on-screen keyboard away; the next scan starts afresh.
      if (isTouch) e.currentTarget.blur();
      // If we just received a fast digit burst, try the barcode path first.
      if (burstLenRef.current >= 6) {
        burstLenRef.current = 0;
        void (async () => {
          const handled = await tryBarcodeSubmit();
          if (!handled) addHitToCart(hitIdx);
        })();
      } else {
        addHitToCart(hitIdx);
      }
    }
  }

  // Read-only enforcement (activation.ts). Main refuses the sale channel
  // regardless — this exists so the cashier gets a readable explanation and the
  // machine code to act on, instead of a failure at the end of a rung-up cart.
  const [salesBlocked, setSalesBlocked] = useState<{ machineCode: string; reason: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const r = await counter.activationStatus();
      if (cancelled || !r.success) return; // fail open
      if (r.data.salesBlocked) {
        setSalesBlocked({
          machineCode: r.data.machineCode,
          reason:
            r.data.state === 'UNACTIVATED'
              ? 'This copy of Counter has not been activated.'
              : 'The activation key no longer matches this PC, and the grace period has run out.',
        });
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (salesBlocked) {
    return (
      <div className="min-h-screen bg-bg-deep text-text-primary flex items-center justify-center p-6">
        <div className="w-full max-w-lg bg-bg-elevated rounded-lg shadow-lg p-8 space-y-4">
          <h1 className="text-xl font-bold text-danger">Counter is read-only</h1>
          <p className="text-sm text-text-secondary">
            {salesBlocked.reason} New sales are paused until a replacement key is
            entered. Closing the shift, reports and export all still work.
          </p>
          <div className="bg-bg-deep border border-border-strong rounded p-4 text-center">
            <div className="text-sm text-text-secondary mb-1">
              Machine code — send this to your supplier
            </div>
            <div className="font-mono text-xl font-bold tracking-widest">
              {salesBlocked.machineCode}
            </div>
          </div>
          <Button variant="primary" size="lg" className="w-full"
            type="button"
            onClick={onExit}>
            Back
          </Button>
        </div>
      </div>
    );
  }


  // Dialogs that can open on top of another dialog. Base UI stacks dialogs
  // by React nesting, so each renders inside whichever dialog is under it:
  // supervisor approval over the checkout, the receipt over Sale complete.
  const supervisorDialog = needsDiscountSupervisor && (
    <SupervisorPinModal
      title={`Approve discount of ${formatMoneyWithCurrency(discount)}`}
      onCancel={() => setNeedsDiscountSupervisor(false)}
      onApprove={(supId, pin) => {
        setPendingSupervisor({ id: supId, pin });
        setNeedsDiscountSupervisor(false);
        void submitSale({ id: supId, pin });
      }}
    />
  );
  const printStatus = unprinted?.error ? (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-warning">
      <span>The receipt did not print ({unprinted.error}). The sale is saved.</span>
      {lastReceipt && <Button size="sm" onClick={() => setShowReceiptPrint(true)}>Use another printer</Button>}
    </div>
  ) : printedNote ? <div role="status" className="text-success">Receipt sent to the printer.</div> : null;
  const receiptDialog = showReceiptPrint && lastReceipt && (
    <ReceiptPrintModal receipt={lastReceipt} onClose={() => setShowReceiptPrint(false)} />
  );
  const cartOptionsInUse = discountRaw.trim() !== '' || discount > 0 || allowUnrecordedStock || error !== null;
  const cartOptionsOpen = !isTablet || showCartOptions || cartOptionsInUse;
  return (
    // The cashier (often standing, in low warehouse light) reported text was
    // too small to read at a glance. `sale-type` runs this screen's type one
    // notch above the fluid scale on counter-PC widths (styles/index.css).
    // From lg up the screen is exactly the window's height and the search
    // side and the cart scroll separately; on a phone it is one long page.
    <div className={`${isTablet ? 'h-dvh overflow-hidden' : 'min-h-screen lg:h-dvh lg:overflow-hidden'} bg-bg-deep text-text-primary flex flex-col ${FRIENDLY_UI_ENABLED ? '' : 'sale-type'}`}>
      <AppHeader
        subtitle={FRIENDLY_UI_ENABLED ? `Sell ${words.items}` : 'sale'}
        onBack={() => { if (!submitLockRef.current) onExit(); }}
        backDisabled={submitting}
        actions={!isTablet && (FRIENDLY_UI_ENABLED || !isTouch) && (
          <Button
            size="sm"
            shortcut="F1"
            className="hidden min-h-10 text-text-secondary sm:inline-flex"
            onClick={() => setShowKeys(true)}
            title="Keyboard shortcuts (F1)"
          >
            <KeyboardIcon aria-hidden="true" className="size-4" />
            Help
          </Button>
        )}
      />
      {editing && (
        <div className="bg-accent/10 border-b border-accent px-4 py-2 text-sm flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          <span className="text-accent">
            Editing sale #{editing.saleId.slice(-6)} · was {formatMoneyWithCurrency(editing.totalPesewas)}
            {editing.quantitiesOnly ? ' · change quantities, then Save changes' : ' · change it like any cart, then Save changes'}
          </span>
          <Button size="sm" variant="secondary" onClick={() => { clearCart(); setError(null); }}>Cancel edit</Button>
        </div>
      )}
      {fulfillingOrderId && (
        <div className="bg-accent/10 border-b border-accent px-4 py-2 text-accent text-sm text-center">
          Ringing WhatsApp order #{fulfillingOrderId.slice(-8)} — quoted prices loaded
        </div>
      )}
      {sourcePaperReceiptId && (
        <div className="bg-accent/10 border-b border-accent px-4 py-2 text-accent text-sm text-center">
          Ringing paper receipt #{sourcePaperReceiptId.slice(-6)} — queue will update after sale is saved
        </div>
      )}
      {/* One column on phones (LAN access), two panes on tablets and desktop. */}
      <main className={isTablet ? 'flex-1 grid min-h-0 grid-cols-2 min-[700px]:grid-cols-[minmax(0,1fr)_minmax(20rem,40%)] grid-rows-[minmax(0,1fr)]' : `flex-1 grid grid-cols-1 gap-0 lg:min-h-0 lg:grid-rows-[minmax(0,1fr)] ${FRIENDLY_UI_ENABLED ? "lg:grid-cols-[3fr_2fr]" : "lg:grid-cols-[2fr_1fr]"}`}>
        <fieldset disabled={submitting} className="contents">
        {/* Left: search + results */}
        <section className={`@container border-border flex flex-col ${isTablet ? 'min-h-0 border-r' : 'border-b lg:border-b-0 lg:border-r lg:min-h-0'}`}>
          <div className={`${FRIENDLY_UI_ENABLED ? 'px-5 py-3' : 'px-6 py-4'} ${isTablet ? '@max-sm:px-3' : ''} border-b border-border bg-bg-surface`}>
            {FRIENDLY_UI_ENABLED && !isTablet && (
              <label htmlFor="sale-search" className="flex items-center gap-2.5 mb-2">
                <TaskIllustration name="sell" size={40} />
                <span className="text-xl font-semibold">Find {withArticle(words.item)}</span>
              </label>
            )}
            {editing?.quantitiesOnly && (
              <p className="text-sm text-text-secondary mb-2">
                You can change how many of each item. Extra items are a new sale after you save.
              </p>
            )}
            <div className="flex gap-2">
              <Input
                id="sale-search"
                disabled={editing?.quantitiesOnly}
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={searchKey}
                aria-label={isTablet ? `Find ${withArticle(words.item)}` : undefined}
                placeholder={isTablet ? `Find ${withArticle(words.item)}` : FRIENDLY_UI_ENABLED ? 'Name or barcode' : 'Search by SKU, name, or barcode...'}
                className={FRIENDLY_UI_ENABLED
                  ? 'flex-1 h-14 border-2 rounded-xl px-4 text-xl'
                  : 'flex-1 h-12 px-4 text-lg'}
              />
              {isTouch && query !== '' && (
                <Button size="lg" className="min-h-12 w-14 shrink-0 px-0" aria-label="Clear search"
                  onClick={() => { setQuery(''); searchRef.current?.blur(); }}>
                  <XIcon aria-hidden="true" className="size-6" />
                </Button>
              )}
              {isTouch && (
                <Button size="lg" className={`shrink-0 ${isTablet ? '@max-sm:min-h-12 @max-sm:w-13 @max-sm:px-0' : ''}`}
                  type="button"
                  onClick={() => setShowBarcodeScanner(true)}
                 
                  aria-label="Scan barcode with camera"
                  title="Scan barcode">
                  {isTablet && <ScanBarcodeIcon aria-hidden="true" className="size-6 @sm:hidden" />}
                  <span className={isTablet ? '@max-sm:hidden' : ''}>Scan</span>
                </Button>
              )}
            </div>
          </div>
          {/* Quick picks and results scroll together under the search box. */}
          <div ref={resultsRef} className={isTablet ? 'flex flex-1 min-h-0 flex-col overflow-y-auto overscroll-contain' : 'flex flex-col lg:flex-1 lg:min-h-0 lg:overflow-y-auto'}>
          {!editing?.quantitiesOnly && <QuickPicks picks={quickPicks} onPick={(i) => addQuickPick.current(i)} announceKeys={!isTouch} tablet={isTablet} />}
          <ul className={isTablet ? undefined : 'overflow-y-auto max-h-[45vh] lg:max-h-none lg:overflow-visible'}>
            {hits.length === 0 && (
              <li className={FRIENDLY_UI_ENABLED ? 'px-5 py-5 text-lg text-text-secondary' : 'px-6 py-4 text-text-tertiary'}>{FRIENDLY_UI_ENABLED ? (query.trim() === '' ? `Type ${withArticle(words.item)} name above to find it.` : `No ${words.items} match. Check the spelling, or try fewer letters.`) : 'No products match.'}</li>
            )}
            {hits.map((p, i) => {
              const active = i === hitIdx;
              const lowStock = p.unitsOnHand <= 0;
              return (
                <li key={p.id} data-active={active || undefined}>
                  {FRIENDLY_UI_ENABLED ? (
                    <button
                      type="button"
                      onClick={() => { setHitIdx(i); addHitToCart(i); if (isTouch) searchRef.current?.blur(); }}
                      aria-label={`Add ${p.name}, per ${p.defaultUnitName.toLowerCase()}, ${formatMoneyWithCurrency(p.unitPricePesewas)}`}
                      className={[
                        'w-full min-h-16 text-left px-5 py-2.5 flex items-center gap-3 border-b border-border',
                        isTablet ? '@max-sm:px-3 @max-sm:gap-2' : '',
                        active ? 'bg-bg-elevated shadow-[inset_4px_0_0_rgb(var(--c-accent))]' : 'bg-bg-surface hover:bg-bg-elevated',
                      ].join(' ')}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-lg font-semibold text-text-primary leading-snug wrap-break-word">{p.name}</div>
                        <div className="text-base text-text-secondary">
                          per {p.defaultUnitName.toLowerCase()}
                          <span className={lowStock ? 'text-danger font-semibold' : ''}> · {p.unitsOnHand < 0 ? `${-p.unitsOnHand} units awaiting restock entry` : <>{p.unitsOnHand} <span className={isTablet ? '@max-sm:hidden' : ''}>recorded </span>in stock</>}</span>
                        </div>
                      </div>
                      <div className="font-mono tnum text-xl font-semibold text-text-primary">{formatMoney(p.unitPricePesewas)}</div>
                      <span aria-hidden className="shrink-0 size-10 rounded-full bg-accent text-ink text-2xl leading-none flex items-center justify-center">+</span>
                    </button>
                  ) : (
                  <button
                    type="button"
                    onClick={() => { setHitIdx(i); addHitToCart(i); if (isTouch) searchRef.current?.blur(); }}
                    className={[
                      'w-full text-left px-6 py-3 grid grid-cols-[1fr_auto_auto] gap-4 items-baseline border-b border-border',
                      active ? 'bg-bg-elevated' : 'bg-bg-surface hover:bg-bg-elevated',
                    ].join(' ')}
                  >
                    <div className="min-w-0">
                      <div className="text-text-primary truncate">{p.name}</div>
                      <div className="text-text-tertiary text-xs">{p.sku} · {categoryLabel(p.category)}</div>
                    </div>
                    <div className={`tnum text-sm ${lowStock ? 'text-danger' : 'text-text-secondary'}`}>
                      {p.unitsOnHand} on hand
                    </div>
                    <div className="font-mono tnum text-text-primary">{formatMoney(p.unitPricePesewas)}</div>
                  </button>
                  )}
                </li>
              );
            })}
          </ul>
          </div>
        </section>

        {/* Right: cart + totals + payment. One scroll area of its own. */}
        <section aria-label="Cart" className={`flex flex-col bg-bg-surface ${isTablet ? '@container min-h-0' : 'lg:min-h-0 lg:overflow-y-auto'}`}>
          <div className={`${isTablet ? 'px-4 py-3 gap-2.5 @max-xs:px-3 short:py-1.5' : FRIENDLY_UI_ENABLED ? 'px-5 py-3 gap-2.5' : 'px-6 py-4 gap-3'} border-b border-border flex flex-col`}>
            {!isTablet && <div className={FRIENDLY_UI_ENABLED ? 'text-xl font-semibold' : 'text-base font-semibold text-text-primary'}>Cart</div>}
            {!editing && (priceListsInUse || channel !== 'WALK_IN') && <div>
              {!isTablet && <div className={FRIENDLY_UI_ENABLED ? 'text-sm text-text-secondary mb-1' : 'text-text-secondary text-xs mb-1'}>{FRIENDLY_UI_ENABLED ? 'Price type' : 'Channel'}</div>}
              <Segmented
                label={FRIENDLY_UI_ENABLED ? 'Price type' : 'Channel'}
                size={FRIENDLY_UI_ENABLED ? 'lg' : 'md'}
                fill
                value={channel}
                onChange={attemptChannelChange}
                options={[
                  { value: 'WALK_IN', label: 'Walk-in' },
                  { value: 'WHOLESALE', label: 'Wholesale' },
                  { value: 'ROUTE', label: 'Route' },
                ]}
              />
            </div>}
            {!editing && <div>
              {!isTablet && <div className={FRIENDLY_UI_ENABLED ? 'text-sm text-text-secondary mb-1' : 'text-text-secondary text-xs mb-1'}>Customer</div>}
              {customer ? (
                <div className="rounded-lg flex items-baseline justify-between gap-2 bg-bg-deep border border-border px-3 py-1.5">
                  <div className="min-w-0">
                    <div className="text-text-primary text-sm truncate">{customer.displayName}</div>
                    <div className="text-text-tertiary text-xs truncate">
                      {customer.phone} · bal {formatMoneyWithCurrency(customer.currentBalancePesewas)}
                      {customer.cashOnly ? ' · cash only' : ''}
                    </div>
                  </div>
                  <div className="flex gap-2 shrink-0">
                    <Button variant="link" className="text-accent hover:text-accent-light no-underline hover:underline text-xs"
                      type="button"
                      onClick={() => setShowCustomerPicker(true)}>change</Button>
                    <Button variant="link" className="text-text-tertiary hover:text-danger no-underline hover:underline text-xs"
                      type="button"
                      onClick={() => setCustomer(null)}>clear</Button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowCustomerPicker(true)}
                  className={FRIENDLY_UI_ENABLED
                    ? 'w-full min-h-11 px-4 py-2 border-2 border-border rounded-xl bg-bg-deep text-text-primary hover:bg-bg-elevated text-base text-left'
                    : isTablet ? 'w-full min-h-11 px-4 py-2 border border-border rounded-lg bg-bg-deep text-text-primary text-base text-left'
                    : 'w-full px-3 py-1.5 border border-border bg-bg-deep text-text-primary hover:bg-bg-elevated text-xs text-left'}>
                  {FRIENDLY_UI_ENABLED ? '+ Add a customer (optional)' : '+ Attach customer (optional)'}
                </button>
              )}
            </div>}
            {channelSwitchBanner && !editing && (
              <div className="rounded-lg bg-bg-deep border border-warning px-3 py-2 text-warning text-xs flex items-center justify-between gap-2">
                <span>{customer?.displayName} prefers <span className="font-semibold">{channelSwitchBanner.replace('_', ' ')}</span> pricing.</span>
                <Button variant="warning" size="sm" className="h-7 px-2"
                  onClick={() => attemptChannelChange(channelSwitchBanner)}>
                  Switch
                </Button>
              </div>
            )}
            {error && (
              <FeedbackBanner className="sticky top-0 z-10">
                {error}
              </FeedbackBanner>
            )}
          </div>
          <ul className={`flex-1 overflow-y-auto ${isTablet ? 'min-h-0 overscroll-contain' : 'max-h-[40vh] lg:max-h-none lg:overflow-visible'}`}>
            {lines.length === 0 && (
              <li className={FRIENDLY_UI_ENABLED ? 'px-5 py-5 text-lg text-text-secondary' : 'px-6 py-6 text-text-tertiary'}>{FRIENDLY_UI_ENABLED ? `The cart is empty. Tap ${withArticle(words.item)} to add it.` : 'Empty.'}</li>
            )}
            {/* LIFO: newest line at the top. Visual only — submit/receipt keep
                scan order. Reverse a copy so the store array isn't mutated. */}
            {[...lines].reverse().map((l) => isTablet ? (
              <TabletCartLine key={`${l.productId}:${l.unitId}`} line={l} canSetPrice={canSetPrice}
                canSwapUnit={!editing?.quantitiesOnly}
                onBump={(delta) => bumpQuantity(l.productId, delta, l.unitId)}
                onQuantity={() => setQuantityFor(l)}
                onSwapUnit={() => setSwapUnitFor({ productId: l.productId, unitId: l.unitId })}
                onSetPrice={(pesewas) => setLinePrice(l.productId, l.unitId, pesewas)}
                onRemove={() => removeLine(l.productId, l.unitId)} />
            ) : FRIENDLY_UI_ENABLED ? (
              <li key={`${l.productId}:${l.unitId}`} className="px-5 py-3 border-b border-border animate-cart-line-in">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-lg font-semibold text-text-primary wrap-break-word min-w-0">{l.name}<EditNote line={l} /></span>
                  <span key={l.quantity} className="inline-block font-mono tnum text-xl font-semibold animate-value-bump">{formatMoney(l.unitPricePesewas * l.quantity)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  <Button className="size-12 rounded-xl border-2 text-2xl"
                    type="button"
                    onClick={() => bumpQuantity(l.productId, -1, l.unitId)}
                   
                    aria-label={`One less ${l.name}`}>−</Button>
                  <QuantityInput
                    productId={l.productId}
                    quantity={l.quantity}
                    onCommit={(n) => setQuantity(l.productId, n, l.unitId)}
                    onRemove={() => removeLine(l.productId, l.unitId)}
                    label={`How many ${l.name}`}
                    large
                  />
                  <Button className="size-12 rounded-xl border-2 text-2xl"
                    type="button"
                    onClick={() => bumpQuantity(l.productId, +1, l.unitId)}
                   
                    aria-label={`One more ${l.name}`}>+</Button>
                  {!editing?.quantitiesOnly && <Button size="lg" className="min-h-12 rounded-xl border-2 px-4"
                    type="button"
                    onClick={() => setSwapUnitFor({ productId: l.productId, unitId: l.unitId })}
                   
                    title="Change unit">{l.unitName.toLowerCase()} <ChevronDownIcon aria-hidden="true" className="inline size-4 align-middle" /></Button>}
                  <LinePrice line={l} canSet={canSetPrice} large
                    onSet={(pesewas) => setLinePrice(l.productId, l.unitId, pesewas)} />
                  {l.appliedTierId && l.appliedTierMinQuantity != null && (
                    <span className="bg-accent-dim text-ink px-2 py-0.5 rounded text-sm">bulk price</span>
                  )}
                  <Button variant="link" className="ml-auto min-h-12 rounded-xl text-base text-text-secondary hover:text-danger"
                    type="button"
                    onClick={() => removeLine(l.productId, l.unitId)}>Remove</Button>
                </div>
              </li>
            ) : (
              <li key={`${l.productId}:${l.unitId}`} className="px-6 py-3 border-b border-border animate-cart-line-in">
                <div className="flex items-baseline justify-between">
                  <span className="text-text-primary truncate">{l.name}<EditNote line={l} /></span>
                  <span key={l.quantity} className="inline-block font-mono tnum animate-value-bump">{formatMoney(l.unitPricePesewas * l.quantity)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-1 text-text-tertiary text-xs">
                  <Button size="icon-sm" className="size-7"
                    onClick={() => bumpQuantity(l.productId, -1, l.unitId)}
                   
                    aria-label="Decrease quantity">−</Button>
                  <QuantityInput
                    productId={l.productId}
                    quantity={l.quantity}
                    onCommit={(n) => setQuantity(l.productId, n, l.unitId)}
                    onRemove={() => removeLine(l.productId, l.unitId)}
                  />
                  <Button size="icon-sm" className="size-7"
                    onClick={() => bumpQuantity(l.productId, +1, l.unitId)}
                   
                    aria-label="Increase quantity">+</Button>
                  {editing?.quantitiesOnly
                    ? <span className="text-xs px-2">{l.unitName}</span>
                    : <Button size="sm" className="text-xs h-7 px-2"
                    onClick={() => setSwapUnitFor({ productId: l.productId, unitId: l.unitId })}
                   
                    title="Swap unit">{l.unitName}</Button>}
                  <LinePrice line={l} canSet={canSetPrice}
                    onSet={(pesewas) => setLinePrice(l.productId, l.unitId, pesewas)} />
                  {l.appliedTierId && l.appliedTierMinQuantity != null && (
                    <span className="bg-accent-dim text-ink px-1.5 py-0.5 text-xs">
                      ≥ {l.appliedTierMinQuantity} tier
                    </span>
                  )}
                  <Button variant="link" className="ml-auto text-text-tertiary hover:text-danger no-underline hover:underline"
                    onClick={() => removeLine(l.productId, l.unitId)}>remove</Button>
                </div>
              </li>
            ))}
            {edit?.removed.map((l) => (
              <li key={`removed:${l.saleLineId}`} className={`${FRIENDLY_UI_ENABLED ? 'px-5 py-3 text-base' : 'px-6 py-3 text-sm'} border-b border-border bg-bg-elevated/40 flex items-center justify-between gap-3`}>
                <span className="min-w-0">
                  <span className="line-through text-text-tertiary">{l.name}</span>
                  <span className="block text-xs text-text-tertiary">Removed — was {l.quantity} × {formatMoney(l.unitPricePesewas)}</span>
                </span>
                <Button size={FRIENDLY_UI_ENABLED ? 'lg' : 'sm'} onClick={() => putBackLine(l.saleLineId!)}>
                  <Undo2Icon aria-hidden="true" />Put back
                </Button>
              </li>
            ))}
          </ul>

          <div className={`border-t border-border ${isTablet ? 'shrink-0 px-4 py-3 shadow-card @max-xs:px-3 short:gap-0 short:py-1.5' : FRIENDLY_UI_ENABLED ? 'px-5 py-3' : 'px-6 py-4'} flex flex-col gap-2`}>
            {editing && edit ? (<>
              <Row label="Was" value={formatMoney(editing.totalPesewas)} />
              {FRIENDLY_UI_ENABLED ? (
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 mt-1 pt-2 border-t-2 border-border">
                  <span className="text-xl font-semibold">Now</span>
                  <span className="inline-block font-mono tnum text-3xl font-bold text-accent whitespace-nowrap">{formatMoneyWithCurrency(edit.newTotalPesewas)}</span>
                </div>
              ) : (
                <Row label="Now" value={formatMoney(edit.newTotalPesewas)} large />
              )}
              <div className="text-sm text-text-secondary">
                {edit.deltaPesewas > 0 ? <>Collect <span className="font-mono tnum text-text-primary">{formatMoneyWithCurrency(edit.deltaPesewas)}</span> more</>
                  : edit.deltaPesewas < 0 ? <>Give back <span className="font-mono tnum text-text-primary">{formatMoneyWithCurrency(-edit.deltaPesewas)}</span></>
                  : edit.changed ? 'Same total' : 'Nothing changed yet'}
              </div>
              <Button variant="primary" size="lg" className={FRIENDLY_UI_ENABLED ? 'mt-2 min-h-16 rounded-2xl text-xl font-bold' : 'mt-2'}
                onClick={openEditSave} disabled={!edit.changed || lines.length === 0}>
                Save changes <span className="kbd">F2</span>
              </Button>
              <Button className={FRIENDLY_UI_ENABLED ? 'min-h-12 rounded-xl border-2' : ''}
                onClick={() => { clearCart(); setError(null); }}>
                Cancel edit
              </Button>
            </>) : (<>
            {/* On a tablet the discount and restock boxes fold away so the cart
                keeps the room. They stay open while in use, and open when a
                sale is refused, since the fix is often one of them. */}
            {isTablet && !cartOptionsInUse && (
              <Button variant="ghost" className="min-h-11 justify-between px-1 text-base" aria-expanded={showCartOptions}
                onClick={() => setShowCartOptions((open) => !open)}>
                Discount or restock
                <ChevronDownIcon aria-hidden="true" className={`size-5 transition-transform ${showCartOptions ? 'rotate-180' : ''}`} />
              </Button>
            )}
            {/* Scrolls by itself on a short tablet, so Total and pay stay put. */}
            {cartOptionsOpen && (<div className={isTablet ? 'flex max-h-[26dvh] flex-col gap-2 overflow-y-auto' : 'contents'}>
            <Row label="Subtotal" value={formatMoney(subtotal)} />

            <div className="grid grid-cols-[1fr_2fr] gap-2 items-baseline">
              <span className="text-text-secondary text-sm">Discount</span>
              <Input aria-label="Discount" inputMode="decimal" className={`font-mono tnum text-right px-2 ${isTablet ? 'h-11 text-lg' : 'h-8'}`}
                value={discountRaw}
                onChange={(e) => setDiscountRaw(e.target.value)}
                placeholder="0.00" />
            </div>
            {discount > 0 && (
              <div className="grid grid-cols-[1fr_2fr] gap-2 items-baseline">
                <span className="text-text-secondary text-sm">Reason</span>
                <Input aria-label="Discount reason" className={`px-2 ${isTablet ? 'h-11 text-base' : 'h-8'}`}
                  value={discountReason}
                  onChange={(e) => setDiscountReason(e.target.value)}
                  placeholder="why? (e.g. regular customer)" />
              </div>
            )}
            {/* A sale may take recorded stock below zero only when staff say
                the goods are physically here and the delivery isn't entered
                yet. Per sale; it clears for the next one. */}
            <label className={`flex items-start gap-3 ${FRIENDLY_UI_ENABLED ? 'py-2 text-base' : 'py-1 text-sm'}`}>
              <Checkbox className={FRIENDLY_UI_ENABLED ? 'mt-0.5 size-6' : 'mt-0.5'} checked={allowUnrecordedStock}
                disabled={submitting} onCheckedChange={(checked) => setAllowUnrecordedStock(checked === true)} />
              <span>Restock not recorded yet
                <small className="block text-xs text-text-secondary">The goods are here. Record the full delivery later; earlier sales will already be deducted.</small>
              </span>
            </label>
            </div>)}
            {discount > 0 && (() => {
              const limit = Math.max(Math.floor((subtotal * DISCOUNT_PERCENT_THRESHOLD_BPS) / 10000), DISCOUNT_ABS_THRESHOLD_PESEWAS);
              return discount > limit ? (
                <div className="text-warning text-xs">
                  Above {formatMoney(limit)} — supervisor PIN required at completion.
                </div>
              ) : null;
            })()}
            {FRIENDLY_UI_ENABLED ? (
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 mt-1 pt-2 border-t-2 border-border short:mt-0 short:pt-1">
                <span className="text-xl font-semibold">Total</span>
                <span key={total} className="inline-block font-mono tnum text-3xl @max-xs:text-2xl font-bold text-accent whitespace-nowrap animate-value-bump">{formatMoneyWithCurrency(total)}</span>
              </div>
            ) : (
            <Row label="TOTAL" value={formatMoney(total)} large />
            )}
            {vat && total > 0 && (
              <div className="text-text-tertiary text-xs flex justify-between">
                <span>incl. VAT 15% + NHIL 2.5% + GETFund 2.5%</span>
                <span className="font-mono tnum">
                  {formatMoney(vat.vatPesewas + vat.nhilPesewas + vat.getfundPesewas)}
                </span>
              </div>
            )}

            {paymentMethod && !isTablet && (
              <div className="text-text-secondary text-xs mt-2">
                Payment: <span className="text-text-primary">{paymentMethod}</span>
                {paymentMethod.startsWith('MOMO_') && paymentReference && (
                  <> · ref <span className="font-mono">{paymentReference}</span></>
                )}
                {paymentMethod === 'CASH' && cashGiven != null && (
                  <> · cash <span className="font-mono tnum">{formatMoney(cashGiven)}</span> · change <span className="font-mono tnum">{formatMoney(Math.max(0, cashGiven - total))}</span></>
                )}
                {paymentMethod === 'CREDIT' && customer && (
                  <> · {customer.displayName}{customer.cashOnly ? ' · cash-only' : ''}</>
                )}
              </div>
            )}

            {FRIENDLY_UI_ENABLED ? (
              <>
                <button
                  type="button"
                  onClick={() => { if (FRIENDLY_UI_ENABLED) openPayment('CASH'); else if (lines.length > 0) setShowTouchSheet(true); }}
                  disabled={lines.length === 0 || submitting}
                  className="mt-2 min-h-16 short:mt-1 short:min-h-12 w-full flex items-center justify-center gap-3 rounded-2xl bg-accent text-ink text-xl font-bold whitespace-nowrap px-3 hover:bg-accent-light disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <TaskIllustration name="cash" size={40} />
                  Take payment
                </button>
                {!isTablet && (<>
                <div className="mt-1 text-sm text-text-secondary">Or choose with the keyboard:</div>
                <div className="grid grid-cols-3 gap-2">
                  <PayBtn label="Cash" hot="F4" illustration="cash" onClick={() => openPayment('CASH')} active={paymentMethod === 'CASH'} />
                  <PayBtn label="MoMo" hot="F5" illustration="momo" onClick={() => openPayment('MOMO_MTN')} active={paymentMethod?.startsWith('MOMO_') ?? false} />
                  <PayBtn label="Credit" hot="F6" illustration="credit" onClick={() => openPayment('CREDIT')} active={paymentMethod === 'CREDIT'} />
                </div>
                <Button size="lg" className="min-h-12 gap-2.5 rounded-xl border-2"
                  type="button"
                  onClick={() => { if (lines.length > 0) { setSplitError(null); setShowSplit(true); } }}
                  disabled={lines.length === 0}>
                  <TaskIllustration name="split" size={28} />
                  Split payment
                </Button>
                </>)}
              </>
            ) : isTouch ? (
              <Button variant="primary" size="lg" className="text-lg rounded-lg mt-2"
                onClick={() => { if (FRIENDLY_UI_ENABLED) openPayment('CASH'); else if (lines.length > 0) setShowTouchSheet(true); }}
                disabled={lines.length === 0}>
                Checkout
              </Button>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-2 mt-2">
                  <PayBtn label="Cash" hot="F4" onClick={() => openPayment('CASH')} active={paymentMethod === 'CASH'} />
                  <PayBtn label="MoMo" hot="F5" onClick={() => openPayment('MOMO_MTN')} active={paymentMethod?.startsWith('MOMO_') ?? false} />
                  <PayBtn label="Credit" hot="F6" onClick={() => openPayment('CREDIT')} active={paymentMethod === 'CREDIT'} />
                </div>
                <Button className="mt-1"
                  onClick={() => { if (lines.length > 0) { setSplitError(null); setShowSplit(true); } }}
                  disabled={lines.length === 0}>
                  Split payment (cash + MoMo, etc.)
                </Button>
                <Button variant="primary" size="lg" className="mt-2"
                  onClick={() => void submitSale()}
                  disabled={submitting || lines.length === 0 || !paymentMethod}>
                  {submitting ? 'Completing…' : 'Complete sale'} <span className="kbd">F2</span>
                </Button>
              </>
            )}
            </>)}

            {!FRIENDLY_UI_ENABLED && completedToast && (
              <div className={`rounded-lg border px-4 py-2 text-sm flex items-center justify-between gap-3 ${completedInfo?.printerFailed ? 'border-warning bg-warning/10 text-warning' : 'border-success bg-success/10 text-success'}`}>
                <span className="flex items-center gap-2">
                  {completedInfo?.printerFailed
                    ? <TriangleAlertIcon aria-hidden="true" className="size-4 shrink-0" />
                    : <CircleCheckIcon aria-hidden="true" className="size-4 shrink-0" />}
                  {completedToast}
                </span>
                {(unprinted || lastReceipt) && (
                  <Button variant="success" size="sm"
                    type="button"
                    disabled={printing}
                    onClick={() => void printReceipt()}>
                    {printing ? 'Printing…' : 'Print receipt'} <span className="kbd">F8</span>
                  </Button>
                )}
              </div>
            )}
            {!FRIENDLY_UI_ENABLED && printStatus}
            {!completedToast && (unprinted || lastReceipt) && (
              <Button variant="link" shortcut="F8" disabled={printing} onClick={() => void printReceipt()}
                className="self-start text-xs text-text-tertiary no-underline hover:text-text-secondary hover:underline">
                {unprinted ? 'Print' : 'Reprint'} last sale #{(unprinted?.saleId ?? lastReceipt!.receiptId).slice(-8)}
              </Button>
            )}
          </div>
        </section>
        </fieldset>
      </main>

      {showEditSave && editing && (
        <EditSaleSaveDialog
          editing={editing}
          lines={lines}
          onCancel={() => setShowEditSave(false)}
          onDone={(msg, printerFailed, unprintedSaleId) => {
            setShowEditSave(false);
            clearCart();
            setLastReceipt(null);
            noteUnprinted(unprintedSaleId);
            setError(null);
            setCompletedToast(msg);
            setCompletedInfo({ changePesewas: null, printerFailed, title: 'Sale edited', message: msg });
            scheduleCompletionClear();
          }}
        />
      )}

      {showKeys && (
        <SaleKeysDialog quickPickCount={Math.min(quickPicks.length, QUICK_PICK_COUNT)} onClose={() => setShowKeys(false)} />
      )}

            {FRIENDLY_UI_ENABLED && completedInfo && (
              <CompletionDialog onPrint={() => void printReceipt()} stacked={receiptDialog}>
                <div className="flex items-center gap-3">
                  <TaskIllustration name="check" size={52} />
                  <span className="text-2xl font-bold text-success">{completedInfo.title ?? 'Sale complete'}</span>
                </div>
                {completedInfo.message && <p className="text-lg">{completedInfo.message}</p>}
                {completedInfo.changePesewas != null && (
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="text-xl font-semibold">Change to give</span>
                    <span className="font-mono tnum text-3xl font-bold whitespace-nowrap">{formatMoneyWithCurrency(completedInfo.changePesewas)}</span>
                  </div>
                )}
                {completedInfo.printerFailed && (
                  <div className="text-lg text-warning">The receipt did not print ({completedInfo.printerError ?? 'printer offline'}). The sale is saved. Use Print receipt to try again.</div>
                )}
                <Button type="button" variant="primary" size="xl" onClick={nextSale} className="rounded-xl text-xl">Next sale</Button>
                {printStatus}
                {(unprinted || lastReceipt) && (
                  <Button
                    type="button"
                    variant="success"
                    size="xl"
                    shortcut="F8"
                    disabled={printing}
                    onClick={() => void printReceipt()}
                    className="rounded-xl border-2 text-lg text-text-primary">
                    {printing ? 'Printing…' : 'Print receipt'}
                  </Button>
                )}
              </CompletionDialog>
            )}

      {!(FRIENDLY_UI_ENABLED && completedInfo) && receiptDialog}

      {showSplit && (
        <SplitPaymentModal
          totalPesewas={total}
          hasCustomer={!!customer}
          customerCashOnly={customer?.cashOnly}
          submitting={submitting}
          submitError={splitError}
          onCancel={() => { if (!submitting) setShowSplit(false); }}
          onConfirm={(r) => void submitWithSplit(r)}
        />
      )}

      {showPaymentModal && (
        <PaymentModal
          method={showPaymentModal}
          totalPesewas={total}
          onClose={() => setShowPaymentModal(null)}
          onConfirm={() => setShowPaymentModal(null)}
          paymentReference={paymentReference}
          setPaymentReference={setPaymentReference}
          setPaymentMethod={setPaymentMethod}
          cashGiven={cashGiven}
          setCashGivenPesewas={setCashGivenPesewas}
          customer={customer}
          setCustomer={setCustomer}
        />
      )}
      {checkoutSheetAvailable && showTouchSheet && (
        <TouchCheckoutSheet
          initialMethod={checkoutInitialMethod}
          keyboardShortcuts={FRIENDLY_UI_ENABLED}
          totalPesewas={total}
          paymentReference={paymentReference}
          setPaymentReference={setPaymentReference}
          setPaymentMethod={setPaymentMethod}
          setCashGivenPesewas={setCashGivenPesewas}
          customer={customer}
          setCustomer={setCustomer}
          submitting={submitting}
          error={error}
          onSubmit={() => void submitSale()}
          onClose={() => { if (!submitLockRef.current) setShowTouchSheet(false); }}
          onOpenSplit={() => { if (submitLockRef.current) return; setShowTouchSheet(false); if (lines.length > 0) { setSplitError(null); setShowSplit(true); } }}
        >
          {supervisorDialog}
        </TouchCheckoutSheet>
      )}
      {isTouch && showBarcodeScanner && (
        <BarcodeScannerModal
          onCancel={() => setShowBarcodeScanner(false)}
          onDetected={(code) => {
            void (async () => {
              await addBarcodeToCart(code);
              setShowBarcodeScanner(false);
              focusSearch();
            })();
          }}
        />
      )}
      {!(checkoutSheetAvailable && showTouchSheet) && supervisorDialog}
      {showCustomerPicker && (
        <CustomerPickerModal
          currentId={customer?.id ?? null}
          onCancel={() => setShowCustomerPicker(false)}
          onPick={(c) => {
            setCustomer(c);
            setShowCustomerPicker(false);
          }}
          onClear={() => {
            setCustomer(null);
            setShowCustomerPicker(false);
          }}
        />
      )}
      {quantityFor && (
        <QuantityPadDialog name={quantityFor.name} unitName={quantityFor.unitName} quantity={quantityFor.quantity}
          onCommit={(n) => setQuantity(quantityFor.productId, n, quantityFor.unitId)}
          onClose={() => setQuantityFor(null)} />
      )}
      {swapUnitFor && (
        <UnitSwapModal
          productId={swapUnitFor.productId}
          currentUnitId={swapUnitFor.unitId}
          onCancel={() => setSwapUnitFor(null)}
          onPick={(u) => {
            swapUnit(swapUnitFor.productId, u, swapUnitFor.unitId);
            setSwapUnitFor(null);
          }}
        />
      )}
    </div>
  );
}

function barcodeCameraErrorMessage(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera permission was blocked. On phones, barcode scanning needs HTTPS phone access, then allow camera permission.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera was found on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'The camera is already in use by another app.';
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return 'This camera could not satisfy the requested scan settings.';
  }
  return err instanceof Error ? err.message : 'Could not start the camera.';
}

function BarcodeScannerModal({
  onCancel, onDetected,
}: {
  onCancel: () => void;
  onDetected: (code: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const onDetectedRef = useRef(onDetected);
  const detectedRef = useRef(false);
  const [status, setStatus] = useState('Starting camera...');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [hasTorch, setHasTorch] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  useEffect(() => {
    onDetectedRef.current = onDetected;
  }, [onDetected]);

  useEffect(() => {
    let cancelled = false;

    async function startScanner(): Promise<void> {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('This browser does not allow camera scanning here. Type the barcode below instead.');
        setStatus('Camera unavailable');
        return;
      }

      try {
        const reader = new BrowserMultiFormatOneDReader(undefined, {
          delayBetweenScanAttempts: 80,
          delayBetweenScanSuccess: 500,
          tryPlayVideoTimeout: 5000,
        });
        const controls = await reader.decodeFromConstraints(
          {
            audio: false,
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
          },
          videoRef.current ?? undefined,
          (result, _error, controlsFromCallback) => {
            if (cancelled || detectedRef.current || !result) return;
            const text = result.getText().trim();
            if (!text) return;
            detectedRef.current = true;
            controlsFromCallback.stop();
            onDetectedRef.current(text);
          },
        );
        if (cancelled || detectedRef.current) {
          controls.stop();
          return;
        }
        controlsRef.current = controls;
        setHasTorch(typeof controls.switchTorch === 'function');
        setStatus('Point camera at a product barcode.');
      } catch (err) {
        if (cancelled) return;
        setCameraError(barcodeCameraErrorMessage(err));
        setStatus('Camera unavailable');
      }
    }

    void startScanner();

    return () => {
      cancelled = true;
      controlsRef.current?.stop();
      controlsRef.current = null;
    };
  }, []);

  async function toggleTorch(): Promise<void> {
    const controls = controlsRef.current;
    if (!controls?.switchTorch) return;
    const next = !torchOn;
    try {
      await controls.switchTorch(next);
      setTorchOn(next);
    } catch {
      setHasTorch(false);
      setTorchOn(false);
    }
  }

  function submitManual(): void {
    const code = manualCode.trim();
    if (!code) return;
    detectedRef.current = true;
    controlsRef.current?.stop();
    onDetectedRef.current(code);
  }

  return (
    <Dialog onClose={onCancel}>
      <DialogContent showCloseButton={false} className="w-[min(32rem,calc(100%-2rem))] max-h-[92vh] gap-0 p-0">
        <header className="px-5 py-4 border-b border-border flex items-center justify-between gap-3">
          <div>
            <DialogTitle>Barcode scanner</DialogTitle>
            <DialogDescription className="text-xs mt-1">{status}</DialogDescription>
          </div>
          <Button variant="ghost" size="icon-sm" onClick={onCancel} aria-label="Close scanner"><XIcon aria-hidden="true" /></Button>
        </header>

        <div className="p-4 flex flex-col gap-3 overflow-y-auto">
          <div className="relative bg-black rounded-lg border border-border aspect-video overflow-hidden">
            <video
              ref={videoRef}
              className="w-full h-full object-cover"
              muted
              playsInline
            />
            <div className="absolute inset-x-8 top-1/2 -translate-y-1/2 border-y-2 border-accent h-20 pointer-events-none" />
          </div>

          {cameraError && (
            <FeedbackBanner>{cameraError}</FeedbackBanner>
          )}

          <div className="flex gap-2">
            <Input
              aria-label="Barcode"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submitManual();
                }
              }}
              placeholder="Type barcode if camera cannot read it"
              inputMode="numeric"
              className="h-12 flex-1 font-mono"
            />
            <Button size="lg" onClick={submitManual} disabled={!manualCode.trim()}>Add</Button>
          </div>

          <div className="flex justify-between gap-2">
            {hasTorch ? (
              <Button
                variant={torchOn ? 'primary' : 'secondary'}
                aria-pressed={torchOn}
                onClick={() => void toggleTorch()}
              >
                <FlashlightIcon aria-hidden="true" />Torch
              </Button>
            ) : <span />}
            <Button onClick={onCancel}>Cancel</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface UnitOption {
  id: string; productId: string; unitName: string;
  conversionFactor: number; pricePesewas: number;
  isPurchaseUnit: boolean; isSaleUnit: boolean;
  displayOrder: number; active: boolean; notes: string | null;
}

function CustomerPickerModal({
  currentId, onCancel, onPick, onClear,
}: {
  currentId: string | null;
  onCancel: () => void;
  onPick: (c: NonNullable<ReturnType<typeof useCart.getState>['customer']>) => void;
  onClear: () => void;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<NonNullable<ReturnType<typeof useCart.getState>['customer']>[]>([]);
  const [showCreate, setShowCreate] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      const res = await counter.searchCustomers(query, 10);
      if (cancelled) return;
      if (res.success) {
        setHits(res.data.customers as NonNullable<ReturnType<typeof useCart.getState>['customer']>[]);
      }
    }, 150);
    return () => { cancelled = true; clearTimeout(t); };
  }, [query]);

  return (
    <Dialog onClose={onCancel}>
      <DialogContent showCloseButton={false} className="w-[min(32rem,calc(100%-2rem))] gap-3">
        <DialogTitle>Pick customer</DialogTitle>
        <Input
          autoFocus
          aria-label="Search customers"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by customer, company, or phone…"
          className="h-12 text-base"
        />
        <Button variant="link" className="self-start" onClick={() => setShowCreate(true)}>
          <PlusIcon aria-hidden="true" />New customer
        </Button>
        <ul className="flex flex-col max-h-72 overflow-y-auto rounded-lg border border-border">
          {hits.length === 0 && (
            <li className="text-text-tertiary text-sm px-3 py-3">
              {query.length > 0 ? 'No matches.' : 'Start typing to search.'}
            </li>
          )}
          {hits.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                aria-pressed={currentId === c.id}
                onClick={() => onPick({
                  id: c.id,
                  displayName: c.displayName,
                  businessName: c.businessName,
                  phone: c.phone,
                  currentBalancePesewas: c.currentBalancePesewas,
                  cashOnly: c.cashOnly,
                  preferredChannel: (c as { preferredChannel?: 'WALK_IN' | 'WHOLESALE' | 'ROUTE' | null }).preferredChannel ?? null,
                })}
                className={[
                  'w-full text-left px-4 py-3 border-b border-border-subtle',
                  currentId === c.id ? 'bg-accent/10' : 'bg-bg-elevated hover:bg-bg-surface',
                ].join(' ')}>
                <div className="text-text-primary">{c.displayName}</div>
                {c.businessName && <div className="text-text-secondary text-xs">{c.businessName}</div>}
                <div className="text-text-tertiary text-xs">
                  {c.phone} · balance <span className="font-mono tnum">{formatMoneyWithCurrency(c.currentBalancePesewas)}</span>
                  {c.cashOnly ? ' · cash only' : ''}
                </div>
              </button>
            </li>
          ))}
        </ul>
        <div className="flex justify-between items-center mt-1">
          {currentId ? (
            <Button variant="ghost" className="text-danger" onClick={onClear}>Remove customer</Button>
          ) : <span />}
          <Button onClick={onCancel} shortcut="Esc">Cancel</Button>
        </div>
        {showCreate && (
          <CustomerCreateModal
            initialPhone={/^[0+\d]/.test(query) ? query : ''}
            onCancel={() => setShowCreate(false)}
            onCreated={(c) => {
              setShowCreate(false);
              onPick({
                id: c.id,
                displayName: c.displayName,
                businessName: c.businessName,
                phone: c.phone,
                currentBalancePesewas: c.currentBalancePesewas,
                cashOnly: c.cashOnly,
                preferredChannel: null,
              });
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function UnitSwapModal({
  productId, currentUnitId, onCancel, onPick,
}: {
  productId: string;
  currentUnitId: string | null;
  onCancel: () => void;
  onPick: (u: { id: string; unitName: string; conversionFactor: number; pricePesewas: number }) => void;
}) {
  const [units, setUnits] = useState<UnitOption[]>([]);
  useEffect(() => {
    void (async () => {
      const r = await counter.listProductUnits(productId, true);
      if (r.success) setUnits(r.data.units.filter((u: UnitOption) => u.isSaleUnit));
    })();
  }, [productId]);

  return (
    <Dialog onClose={onCancel}>
      <DialogContent showCloseButton={false} className="w-[min(28rem,calc(100%-2rem))] gap-3">
        <DialogTitle>Sellable units</DialogTitle>
        {units.length === 0 && <div className="text-text-tertiary text-sm">No sellable units defined.</div>}
        <ul className="flex flex-col gap-1.5">
          {units.map((u) => {
            const active = u.id === currentUnitId;
            return (
              <li key={u.id}>
                <button
                  type="button"
                  onClick={() => onPick({ id: u.id, unitName: u.unitName, conversionFactor: u.conversionFactor, pricePesewas: u.pricePesewas })}
                  disabled={active}
                  aria-current={active ? 'true' : undefined}
                  className={[
                    'w-full rounded-lg px-4 py-3 text-left border flex items-center justify-between',
                    active ? 'border-accent bg-accent/10' : 'border-border bg-bg-elevated hover:bg-bg-surface',
                  ].join(' ')}>
                  <div>
                    <div className="text-text-primary">{u.unitName}</div>
                    <div className="text-text-tertiary text-xs font-mono">× {u.conversionFactor}</div>
                  </div>
                  <span className="font-mono tnum">{formatMoney(u.pricePesewas)}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <Button className="self-end" onClick={onCancel} shortcut="Esc">Cancel</Button>
      </DialogContent>
    </Dialog>
  );
}

// Editable per-line quantity. Owns a local string buffer so the cashier can
// type "50" naturally (intermediate empty / partial states are fine — the
// store only updates on Enter / blur with a valid positive integer). Esc
// cancels; backspace into empty + blur removes the line, matching the spirit
// of `setQuantity(0)` in the store.
function QuantityInput({
  productId, quantity, onCommit, onRemove, label, large = false,
}: {
  productId: string;
  quantity: number;
  onCommit: (n: number) => void;
  onRemove: () => void;
  label?: string;
  large?: boolean;
}) {
  const [raw, setRaw] = useState(String(quantity));
  const [focused, setFocused] = useState(false);

  // Sync local buffer back to the line's quantity when it changes externally
  // (e.g. +/- buttons, tier reload) and we aren't currently editing.
  useEffect(() => {
    if (!focused) setRaw(String(quantity));
  }, [quantity, focused]);

  function commit() {
    const trimmed = raw.trim();
    if (trimmed === '') { onRemove(); return; }
    const n = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(n) || n <= 0) { setRaw(String(quantity)); return; }
    if (n !== quantity) onCommit(n);
    else setRaw(String(quantity));
  }

  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      value={raw}
      onChange={(e) => setRaw(e.target.value.replace(/[^\d]/g, ''))}
      onFocus={(e) => { setFocused(true); e.target.select(); }}
      onBlur={() => { setFocused(false); commit(); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); (e.currentTarget as HTMLInputElement).blur(); }
        else if (e.key === 'Escape') {
          e.preventDefault();
          setRaw(String(quantity));
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
      aria-label={label ?? `Quantity for ${productId}`}
      className={large
        ? 'font-mono tnum text-text-primary w-16 h-12 text-xl text-center bg-bg-input border-2 border-border-strong rounded-xl focus:border-accent focus:outline-hidden'
        : 'font-mono tnum text-text-primary w-14 text-center bg-bg-input border border-border hover:border-border-strong focus:border-accent focus:outline-hidden px-1 py-0.5'}
    />
  );
}

// A cart line's price each. Cashiers just see it; a supervisor, owner or
// founder clicks it to type another price, up or down. Enter keeps it, Esc
// cancels, and blank goes back to the catalog price. A changed price is
// marked so nobody mistakes it for the catalog's.
function LinePrice({ line, canSet, onSet, large = false, tablet = false }: {
  line: CartLine; canSet: boolean; onSet: (pesewas: number | null) => void; large?: boolean; tablet?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [raw, setRaw] = useState('');
  const [bad, setBad] = useState(false);
  const shown = (
    <>
      × {formatMoney(line.unitPricePesewas)}
      {line.priceSet && (
        <Badge tone="warning" className={`ml-1.5 ${large ? 'text-sm' : 'text-xs'}`}>Price changed</Badge>
      )}
    </>
  );
  if (!canSet) return <span className={large ? 'text-base text-text-secondary' : undefined}>{shown}</span>;
  if (!editing) {
    return (
      <button type="button"
        className={`${large ? 'min-h-12 text-base' : tablet ? 'min-h-11 pr-3' : ''} text-text-secondary underline decoration-dotted underline-offset-4 hover:text-text-primary`}
        aria-label={`Change price of ${line.name}, now ${formatMoney(line.unitPricePesewas)} each`}
        onClick={() => { setRaw(formatMoney(line.unitPricePesewas).replace(/,/g, '')); setBad(false); setEditing(true); }}>
        {shown}
      </button>
    );
  }
  function commit() {
    if (raw.trim() === '') { onSet(null); setEditing(false); return; }
    const pesewas = parseCedisToPesewas(raw);
    if (pesewas == null) { setBad(true); return; }
    onSet(pesewas === line.basePricePesewas && !line.appliedTierId ? null : pesewas);
    setEditing(false);
  }
  return (
    <span className="inline-flex items-center gap-1">
      ×
      <input autoFocus type="text" inputMode="decimal" value={raw}
        aria-label={`Price each of ${line.name}`} aria-invalid={bad || undefined}
        title={`Catalog ${formatMoney(line.basePricePesewas)}. Blank goes back to it.`}
        onChange={(e) => { setRaw(e.target.value); setBad(false); }}
        onFocus={(e) => e.target.select()}
        onBlur={() => { if (parseCedisToPesewas(raw) != null || raw.trim() === '') commit(); else setEditing(false); }}
        onKeyDown={(e) => {
          // Kept here: Esc must not clear the cart, Enter must not pay.
          if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(false); }
        }}
        className={`font-mono tnum text-text-primary text-right bg-bg-input border focus:border-accent focus:outline-hidden ${bad ? 'border-danger' : 'border-border-strong'} ${large || tablet ? 'w-24 h-12 text-xl rounded-xl border-2 px-2' : 'w-20 px-1 py-0.5'}`}
      />
    </span>
  );
}

/** A cart line for fingers: every target is 44px or more, and a line is two
 *  short rows, so four or five fit above the pinned Total. */
function TabletCartLine({ line: l, canSetPrice, canSwapUnit, onBump, onQuantity, onSwapUnit, onSetPrice, onRemove }: {
  line: CartLine; canSetPrice: boolean; canSwapUnit: boolean;
  onBump: (delta: number) => void; onQuantity: () => void; onSwapUnit: () => void;
  onSetPrice: (pesewas: number | null) => void; onRemove: () => void;
}) {
  return (
    <li className="relative px-4 py-2.5 border-b border-border animate-cart-line-in @max-xs:px-3">
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 text-base font-semibold leading-snug text-text-primary wrap-break-word">{l.name}<EditNote line={l} /></span>
        <span key={l.quantity} className="shrink-0 inline-block font-mono tnum text-lg font-semibold leading-snug animate-value-bump">{formatMoney(l.unitPricePesewas * l.quantity)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 text-sm text-text-secondary @max-xs:min-h-11 @max-xs:pr-11">
        <LinePrice line={l} canSet={canSetPrice} onSet={onSetPrice} tablet />
        {l.appliedTierId && l.appliedTierMinQuantity != null && (
          <span className="bg-accent-dim text-ink px-2 py-0.5 rounded text-xs">bulk price</span>
        )}
      </div>
      <div className="flex items-center gap-1.5 mt-1">
        <Button className="size-11 min-h-11 px-0 rounded-xl text-2xl" onClick={() => onBump(-1)} aria-label={`One less ${l.name}`}>−</Button>
        <Button className="h-11 min-h-11 min-w-12 px-2 rounded-xl bg-bg-input font-mono text-xl tnum" onClick={onQuantity} aria-label={`How many ${l.name}, now ${l.quantity}`}>{l.quantity}</Button>
        <Button className="size-11 min-h-11 px-0 rounded-xl text-2xl" onClick={() => onBump(1)} aria-label={`One more ${l.name}`}>+</Button>
        {canSwapUnit ? (
          <Button className="h-11 min-h-11 min-w-0 shrink px-2 gap-0.5 rounded-xl text-base" onClick={onSwapUnit} aria-label={`Change unit of ${l.name}, now ${l.unitName.toLowerCase()}`}>
            <span className="truncate">{l.unitName.toLowerCase()}</span><ChevronDownIcon aria-hidden="true" />
          </Button>
        ) : <span className="min-w-0 truncate px-1 text-base text-text-secondary">{l.unitName.toLowerCase()}</span>}
        <Button variant="ghost" className="ml-auto size-11 min-h-11 px-0 rounded-xl @max-xs:absolute @max-xs:right-1.5 @max-xs:bottom-15" onClick={onRemove} aria-label={`Remove ${l.name}`}>
          <Trash2Icon aria-hidden="true" className="size-5" />
        </Button>
      </div>
    </li>
  );
}

/** In an edited sale: what a line was, or that it was added. */
function EditNote({ line }: { line: CartLine }) {
  const editing = useCart((s) => s.editing);
  if (!editing) return null;
  if (!line.saleLineId) return <span className="block text-xs text-accent font-normal">Added</span>;
  const orig = editing.originalLines.find((o) => o.saleLineId === line.saleLineId);
  if (!orig || (orig.quantity === line.quantity && orig.unitPricePesewas === line.unitPricePesewas)) return null;
  return <span className="block text-xs text-accent font-normal">Was {orig.quantity} × {formatMoney(orig.unitPricePesewas)}</span>;
}

function Row({ label, value, large }: { label: string; value: string; large?: boolean }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className={`text-text-secondary ${large ? 'text-sm' : 'text-xs'}`}>{label}</span>
      {/* The large figure (the total) bumps when it changes. */}
      <span key={large ? value : undefined} className={`font-mono tnum ${large ? 'inline-block text-2xl text-accent animate-value-bump' : 'text-text-primary'}`}>{value}</span>
    </div>
  );
}

function PayBtn({ label, hot, onClick, active, illustration }: {
  label: string; hot: string; onClick: () => void; active: boolean;
  illustration?: 'cash' | 'momo' | 'credit';
}) {
  if (illustration) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={active}
        aria-label={`${label} (${hot})`}
        className={[
          'min-h-12 px-2 py-1.5 rounded-xl border-2 flex flex-col items-center gap-0.5 text-base font-semibold',
          active ? 'bg-bg-elevated border-accent text-text-primary' : 'border-border bg-bg-deep hover:bg-bg-elevated text-text-primary',
        ].join(' ')}
      >
        <TaskIllustration name={illustration} size={28} />
        <span>{label}</span>
        <span className="kbd">{hot}</span>
      </button>
    );
  }
  return (
    <button
      onClick={onClick}
      className={[
        'px-3 py-3 border text-sm flex flex-col items-center gap-1',
        active ? 'bg-bg-elevated border-accent text-accent' : 'border-border bg-bg-deep hover:bg-bg-elevated text-text-primary',
      ].join(' ')}
    >
      <span>{label}</span>
      <span className="kbd">{hot}</span>
    </button>
  );
}

interface PaymentModalProps {
  method: PaymentMethod;
  totalPesewas: number;
  onClose: () => void;
  onConfirm: () => void;
  paymentReference: string;
  setPaymentReference: (s: string) => void;
  setPaymentMethod: (m: PaymentMethod | null) => void;
  cashGiven: number | null;
  setCashGivenPesewas: (n: number | null) => void;
  customer: ReturnType<typeof useCart.getState>['customer'];
  setCustomer: (c: ReturnType<typeof useCart.getState>['customer']) => void;
}

function PaymentModal(p: PaymentModalProps) {
  const isMomo = p.method.startsWith('MOMO_');
  const isCash = p.method === 'CASH';
  const isCredit = p.method === 'CREDIT';

  const [cashRaw, setCashRaw] = useState(p.cashGiven != null ? formatMoney(p.cashGiven) : formatMoney(p.totalPesewas));
  const [refRaw, setRefRaw] = useState(p.paymentReference);
  const [showCreate, setShowCreate] = useState(false);
  const [custQuery, setCustQuery] = useState('');
  const [custHits, setCustHits] = useState<NonNullable<ReturnType<typeof useCart.getState>['customer']>[]>([]);
  const [momoProvider, setMomoProvider] = useState<PaymentMethod>(isMomo ? p.method : 'MOMO_MTN');

  const cashPesewas = useMemo(() => parseCedisToPesewas(cashRaw), [cashRaw]);
  const change = cashPesewas != null ? cashPesewas - p.totalPesewas : null;

  // Customer search
  useEffect(() => {
    if (!isCredit) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      const res = await counter.searchCustomers(custQuery, 8);
      if (cancelled) return;
      if (res.success) setCustHits(res.data.customers as NonNullable<ReturnType<typeof useCart.getState>['customer']>[]);
    }, 150);
    return () => { cancelled = true; clearTimeout(t); };
  }, [custQuery, isCredit]);

  function confirm() {
    if (isCash) {
      if (cashPesewas == null || cashPesewas < p.totalPesewas) return;
      p.setCashGivenPesewas(cashPesewas);
    } else if (isMomo) {
      if (refRaw.trim() === '') return;
      p.setPaymentMethod(momoProvider);
      p.setPaymentReference(refRaw.trim());
    } else if (isCredit) {
      if (!p.customer) return;
      if (p.customer.cashOnly) return;
    }
    p.onConfirm();
  }

  return (
    <Dialog onClose={p.onClose}>
      <DialogContent showCloseButton={false} className="w-[min(28rem,calc(100%-2rem))] gap-5 p-8">
        {FRIENDLY_UI_ENABLED ? (
          <DialogTitle className="flex items-center gap-3 text-2xl font-bold">
            <TaskIllustration name={isCash ? 'cash' : isMomo ? 'momo' : 'credit'} size={48} />
            {isCash && 'Cash'}
            {isMomo && 'MoMo'}
            {isCredit && 'Pay later (credit)'}
          </DialogTitle>
        ) : (
        <DialogTitle className="text-xl">
          {isCash && 'Cash'}
          {isMomo && 'MoMo'}
          {isCredit && 'Credit (on account)'}
        </DialogTitle>
        )}

        {isCash && FRIENDLY_UI_ENABLED && (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-2xl font-semibold">Total</span>
              <span className="font-mono tnum text-3xl font-bold text-accent">{formatMoneyWithCurrency(p.totalPesewas)}</span>
            </div>
            <label htmlFor="payment-cash-received" className="text-xl font-semibold">Money received</label>
            <Input
              id="payment-cash-received"
              autoFocus
              value={cashRaw}
              onChange={(e) => setCashRaw(e.target.value)}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => { if (e.key === 'Enter') confirm(); }}
              inputMode="decimal"
              className="h-auto border-2 rounded-xl px-4 py-3 text-4xl font-mono tnum text-right"
            />
            {cashPesewas != null && change != null && change >= 0 && (
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-2xl font-semibold">Change to give</span>
                <span className="font-mono tnum text-3xl font-bold">{formatMoneyWithCurrency(change)}</span>
              </div>
            )}
            {cashPesewas != null && change != null && change < 0 && (
              <div className="text-danger text-xl font-semibold">Not enough money: {formatMoneyWithCurrency(-change)} more needed.</div>
            )}
          </>
        )}

        {isCash && !FRIENDLY_UI_ENABLED && (
          <>
            <div className="text-text-tertiary text-sm">Total due: <span className="font-mono tnum text-text-primary">{formatMoneyWithCurrency(p.totalPesewas)}</span></div>
            <label className="flex flex-col gap-1.5 text-sm text-text-secondary">
              Cash given
              <Input
                autoFocus
                value={cashRaw}
                onChange={(e) => setCashRaw(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') confirm(); }}
                inputMode="decimal"
                className="h-14 text-2xl font-mono tnum text-right"
              />
            </label>
            {cashPesewas != null && change != null && change >= 0 && (
              <div className="text-text-secondary text-sm">Change due: <span className="font-mono tnum text-text-primary">{formatMoneyWithCurrency(change)}</span></div>
            )}
            {cashPesewas != null && change != null && change < 0 && (
              <div className="text-danger text-sm">Short by {formatMoneyWithCurrency(-change)}.</div>
            )}
          </>
        )}

        {isMomo && (
          <>
            <div role="group" aria-label="MoMo network" className="grid grid-cols-3 gap-2">
              {(['MOMO_MTN', 'MOMO_VODAFONE', 'MOMO_AIRTELTIGO'] as const).map((m) => (
                <button key={m}
                  type="button"
                  aria-pressed={m === momoProvider}
                  onClick={() => setMomoProvider(m)}
                  className={[
                    'rounded-lg px-3 py-2 border text-sm font-semibold',
                    m === momoProvider ? 'bg-accent/10 border-accent text-accent' : 'border-border bg-bg-elevated text-text-primary hover:bg-bg-surface',
                  ].join(' ')}>
                  {m === 'MOMO_MTN' ? 'MTN' : m === 'MOMO_VODAFONE' ? 'Telecel' : 'AirtelTigo'}
                </button>
              ))}
            </div>
            <label className="flex flex-col gap-1.5 text-sm text-text-secondary">
              Transaction reference
              <Input
                autoFocus
                value={refRaw}
                onChange={(e) => setRefRaw(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') confirm(); }}
                placeholder="e.g. 7812345678"
                className="h-12 font-mono"
              />
            </label>
            <div className="text-text-tertiary text-xs">
              Required (invariant 10). Hubtel auto-reconciliation matches this in Week 8.
            </div>
          </>
        )}

        {isCredit && (
          <>
            <Input
              autoFocus
              aria-label="Find customer"
              value={custQuery}
              onChange={(e) => setCustQuery(e.target.value)}
              placeholder="Search customer, company, or phone"
              className="h-12"
            />
            <Button variant="link" className="self-start" onClick={() => setShowCreate(true)}>
              <PlusIcon aria-hidden="true" />New customer
            </Button>
            <ul className="flex flex-col max-h-64 overflow-y-auto rounded-lg border border-border">
              {custHits.length === 0 && custQuery.length > 0 && (
                <li className="text-text-tertiary text-sm px-2 py-2">No matches.</li>
              )}
              {custHits.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    aria-pressed={p.customer?.id === c.id}
                    onClick={() => p.setCustomer({
                      id: c.id, displayName: c.displayName, businessName: c.businessName, phone: c.phone,
                      currentBalancePesewas: c.currentBalancePesewas,
                      cashOnly: c.cashOnly,
                      preferredChannel: (c as { preferredChannel?: 'WALK_IN' | 'WHOLESALE' | 'ROUTE' | null }).preferredChannel ?? null,
                    })}
                    className={[
                      'w-full text-left px-4 py-3 border-b border-border-subtle',
                      p.customer?.id === c.id ? 'bg-accent/10' : 'bg-bg-elevated hover:bg-bg-surface',
                    ].join(' ')}>
                    <div className="text-text-primary">{c.displayName}</div>
                    {c.businessName && <div className="text-text-secondary text-xs">{c.businessName}</div>}
                    <div className="text-text-tertiary text-xs">
                      {c.phone} · balance {formatMoneyWithCurrency(c.currentBalancePesewas)}
                      {c.cashOnly ? ' · cash only' : ''}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
            {p.customer && (
              <div className="text-text-secondary text-sm">
                Selected: <span className="text-text-primary">{p.customer.displayName}</span>
                {p.customer.cashOnly && <span className="text-danger ml-2">cash-only</span>}
              </div>
            )}
            {showCreate && (
              <CustomerCreateModal
                initialPhone={/^[0+\d]/.test(custQuery) ? custQuery : ''}
                onCancel={() => setShowCreate(false)}
                onCreated={(c) => {
                  setShowCreate(false);
                  p.setCustomer({
                    id: c.id,
                    displayName: c.displayName,
                    phone: c.phone,
                    currentBalancePesewas: c.currentBalancePesewas,
                    cashOnly: c.cashOnly,
                  });
                }}
              />
            )}
          </>
        )}

        <div className="flex gap-3 mt-2">
          <Button size={FRIENDLY_UI_ENABLED ? 'xl' : 'lg'} className={FRIENDLY_UI_ENABLED ? 'rounded-xl border-2 border-border text-lg' : undefined} onClick={p.onClose}>Cancel</Button>
          <Button
            variant="primary"
            size={FRIENDLY_UI_ENABLED ? 'xl' : 'lg'}
            onClick={confirm}
            disabled={
              (isCash && (cashPesewas == null || cashPesewas < p.totalPesewas)) ||
              (isMomo && refRaw.trim() === '') ||
              (isCredit && (!p.customer || p.customer.cashOnly))
            }
            className={FRIENDLY_UI_ENABLED ? 'flex-1 rounded-xl text-lg' : undefined}
          >
            {FRIENDLY_UI_ENABLED ? 'Use this payment' : 'Confirm'}
          </Button>
        </div>
        {isCredit && p.customer?.cashOnly && (
          <div className="text-danger text-sm">This customer is cash-only. Use cash, MoMo, or clear the customer.</div>
        )}
      </DialogContent>
    </Dialog>
  );
}


/** Stays up until Next sale: Escape and clicks outside do nothing, so the
 *  change to give can't vanish while the cashier is counting it out. */
function CompletionDialog({ onPrint, stacked, children }: {
  onPrint: () => void;
  /** The receipt preview, stacked on top when open. */
  stacked?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Dialog disablePointerDismissal onShortcut={(key) => { if (key === 'F8') onPrint(); }}>
      <DialogContent
        aria-label="Sale complete"
        showCloseButton={false}
        className="w-[min(32rem,calc(100%-2rem))] max-h-[94dvh] gap-4 border-2 border-success p-5"
      >
        {children}
        {stacked}
      </DialogContent>
    </Dialog>
  );
}

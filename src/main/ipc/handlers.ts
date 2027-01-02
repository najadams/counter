// IPC handler registration.

import type { App } from 'electron';
import type { Database as DB } from 'better-sqlite3';
import type { IpcRegistrar } from './registry.js';
import { currentDeviceId, currentSession, currentStation, requestSession, setGlobalSession, type Session } from './session.js';
import { getAccessInfo } from '../http/server.js';
import { httpStatus, setHttp } from '../http/manager.js';
import { getSyncStatus } from '../sync/status.js';
import { readSyncConfig, readSyncConfigView, writeSyncConfig } from '../sync/config.js';
import { getState } from '../sync/state.js';
import { addShopToCentral } from '../sync/httpTransport.js';
import { makeThisTillHq } from '../sync/hq.js';
import {
  IPC_CHANNELS,
  type BreakageListRecentResponse, type BreakageReportRequest, type BreakageReportResponse,
  type ConsumptionGetUsageRequest, type ConsumptionGetUsageResponse,
  type ConsumptionLogRequest, type ConsumptionLogResponse,
  type CustomerSearchRequest, type CustomerSearchResponse,
  type AccessInfoResponse, type HttpStatusResponse, type HttpSetRequest,
  type GetDeviceIdResponse, type IpcResponse,
  type ListLoginCandidatesResponse, type PingRequest, type PingResponse,
  type ProductGetStockRequest, type ProductGetStockResponse,
  type ProductSearchRequest, type ProductSearchResponse, type ProductTopSellersRequest,
  type SaleCompleteRequest, type SaleCompleteResponse,
  type SaleRepriceLinesRequest, type SaleRepriceLinesResponse,
  type PaperReceiptCreateRequest, type PaperReceiptCreateResponse,
  type PaperReceiptListRequest, type PaperReceiptListResponse,
  type PaperReceiptGetRequest, type PaperReceiptGetResponse,
  type PaperReceiptUpdateRequest, type PaperReceiptSimpleResponse,
  type PaperReceiptResolveForCartRequest, type PaperReceiptResolveForCartResponse,
  type PaperReceiptMarkPostedFromTillRequest,
  type PaperReceiptPostRequest, type PaperReceiptPostResponse,
  type PaperReceiptDiscardRequest,
  type SaleListRecentRequest, type SaleListRecentResponse,
  type SaleVoidRequestCreateRequest, type SaleVoidRequestDetail,
  type SaleVoidRequestListRequest, type SaleVoidRequestListResponse,
  type SaleVoidRequestGetRequest, type SaleVoidRequestReviewRequest,
  type SaleVoidRequestWithdrawRequest, type SaleVoidRequestPendingCountResponse,
  type SaleCorrectRequest, type SaleCorrectResponse,
  type SaleEditRequest, type SaleEditResponse,
  type DirectActionListRequest, type DirectActionListResponse, type DirectActionCheckRequest,
  type DirectActionRow, type DirectActionUncheckedCountResponse,
  type ShiftCloseRequest, type ShiftCloseResponse,
  type ShiftGetOpenResponse, type ShiftOpenRequest, type ShiftOpenResponse,
  type ShiftSubmitCountRequest, type ShiftSubmitCountResponse,
  type StockReceiptRequestCreateRequest, type StockReceiptRequestDetail,
  type StockReceiptRequestListRequest, type StockReceiptRequestListResponse,
  type StockReceiptRequestGetRequest, type StockReceiptRequestReviewRequest,
  type StockReceiptRequestWithdrawRequest, type StockReceiptRequestPendingCountResponse,
  type SupplierListResponse,
  type WorkerAddRequest, type WorkerAddResponse,
  type WorkerAdminListResponse,
  type WorkerChangePinRequest,
  type WorkerDeactivateRequest, type WorkerGetCurrentResponse,
  type WorkerLoginRequest, type WorkerLoginResponse, type WorkerLogoutResponse,
  type WorkerReactivateRequest, type WorkerResetPinRequest,
  type WorkerVerifyCurrentPinRequest, type WorkerVerifyCurrentPinResponse,
  type WorkerSimpleResponse, type WorkerTerminateRequest,
  type VarianceCaseCreateRequest, type VarianceCaseListRequest, type VarianceCaseListResponse,
  type VarianceCaseGetRequest, type VarianceCaseGetResponse, type VarianceCaseUpdateRequest,
  type VarianceCaseRow, type VarianceCaseEvidenceRequest, type VarianceCasePendingCountResponse,
  type VarianceCaseSettings, type VarianceCaseSettingsUpdateRequest,
  type IntelligenceBrief, type IntelligenceGetItemRequest, type IntelligenceGetItemResponse,
  type IntelligenceHealth, type IntelligenceItem, type IntelligenceListRequest,
  type IntelligenceListResponse, type IntelligenceRefreshRequest,
  type IntelligenceRefreshResponse, type IntelligenceTransitionRequest,
} from '../../shared/types/ipc.js';
import { maybeRunShiftCloseBackup, findBackupRunner } from '../lib/shiftCloseBackup.js';
import { backUpIfDue, currentCloudBackupStatus, DUE_AFTER_SHIFT_CLOSE_MS } from '../services/cloudBackup.js';
import { listLoginCandidates, verifyPin } from '../services/workers.js';
import {
  computeAndCloseShift, getOpenShift, listOpenShiftsOnOrBefore, openShift,
  ownerCloseShift, submitClosingCount,
} from '../services/shifts.js';
import { getShiftSettings, setShiftSettings, lastUncountedClose } from '../services/autoCloseShifts.js';
import { completeSale, receiptPrintRefusal, getShopHeader, searchProducts, topSellingProducts } from '../services/sales.js';
import {
  createPaperReceiptDraft,
  discardPaperReceiptDraft,
  getPaperReceiptDraft,
  listPaperReceiptDrafts,
  markPaperReceiptDraftPostedFromTill,
  openPaperReceiptDraftAtTill,
  postPaperReceiptDraft,
  reparsePaperReceiptDraft,
  updatePaperReceiptDraft,
} from '../services/paperReceipts.js';
import { priceForUnit } from '../services/productUnits.js';
import { searchCustomers } from '../services/customers.js';
import { unitsOnHand } from '../services/stockMovements.js';
import {
  getSaleVoidRequest,
  searchSales,
  listSaleWorkers,
  listSaleVoidRequests,
  pendingSaleVoidRequestCount,
  reviewSaleVoidRequest,
  withdrawSaleVoidRequest,
} from '../services/voids.js';
import { correctSale, editSale } from '../services/correctSale.js';
import {
  checkDirectAction, listDirectActions, submitSaleVoid, submitStockReceipt, uncheckedDirectActionCount,
} from '../services/directActions.js';
import { listRecentBreakage, reportBreakage } from '../services/breakage.js';
import { getMonthlyUsage, recordConsumption } from '../services/consumption.js';
import { listActiveSuppliers } from '../services/stockReceipts.js';
import {
  addWorker, changePin, deactivateWorker, listWorkersForAdmin,
  reactivateWorker, resetPin, terminateWorker,
} from '../services/workerAdmin.js';
import { DEFAULT_LOCATION_ID } from '../../shared/lib/constants.js';
import { logAudit } from '../db/audit.js';
import {
  getStockReceiptRequest, listStockReceiptRequests,
  reviewStockReceiptRequest, stockReceiptRequestPendingCount, withdrawStockReceiptRequest,
} from '../services/stockReceiptRequests.js';
import {
  addVarianceCaseEvidence, createManualVarianceCase, getVarianceCase,
  getVarianceCaseSettings, listVarianceCases, requireVarianceSenior,
  updateVarianceCase, updateVarianceCaseSettings, varianceCasePendingCount,
} from '../services/varianceCases.js';
import {
  getIntelligenceBrief, getIntelligenceHealth, getIntelligenceItem,
  listIntelligenceItems, refreshIntelligence, transitionIntelligenceItem,
} from '../services/intelligence.js';

// Session state lives in ./session.ts so both transports share it. These thin
// re-exports preserve the legacy handler/test surface; they drive the desktop
// (global) session — the HTTP transport sets its session via request scope.
export function _setSession(session: Session) { setGlobalSession(session); }
export function _getSession(): Session { return currentSession(); }

export function wrap<Req, Res>(
  fn: (req: Req) => Promise<Res> | Res,
  channel: string,
): (_event: unknown, req: Req) => Promise<IpcResponse<Res>> {
  return async (_event, req) => {
    try {
      const data = await fn(req);
      return { success: true, data };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // eslint-disable-next-line no-console
      console.error(`[ipc:${channel}] ${message}`, err);
      return { success: false, error: message };
    }
  };
}

function requireWorker(): { workerId: string; fullName: string; role: string } {
  const session = currentSession();
  if (!session) throw new Error('Not authenticated. Log in first.');
  return session;
}

/** The backups that follow every shift close, by a person or by itself. */
export function afterShiftClose(
  db: DB, app: { getPath(name: 'userData'): string } | undefined, workerId: string, deviceId: string,
): ShiftCloseResponse['backup'] {
  // Auto-backup hook (runs on 'last close of the day'). Returns a
  // structured result; NEVER throws — a backup failure must not
  // unwind the shift close, since the close already committed.
  const userDataDir = app?.getPath('userData') ?? process.cwd();
  const cfg = getBackupConfig(db);
  let backup: ShiftCloseResponse['backup'];
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const betterSqlite3Path = require.resolve('better-sqlite3');
    // Probe the configured target first. If the dir is unwritable (USB
    // unplugged, network share down, etc.) we fall back to the local
    // ~/CounterBackups so the cashier never gets stranded without ANY
    // copy of today's data. The result flags fellBackToDefault so the
    // UI can warn the owner to plug the USB back in.
    let target = cfg.targetDir;
    let fellBackToDefault = false;
    try {
      const fsmod = require('node:fs') as typeof import('node:fs');
      if (!fsmod.existsSync(target)) fsmod.mkdirSync(target, { recursive: true });
      fsmod.accessSync(target, fsmod.constants.W_OK);
    } catch {
      target = defaultBackupTarget();
      fellBackToDefault = cfg.targetDir !== target;
    }
    const raw = maybeRunShiftCloseBackup({ userDataDir, targetDir: target, betterSqlite3Path });
    backup = fellBackToDefault && raw.ran ? { ...raw, fellBackToDefault: true } : raw;
    // Audit log for the auto-backup, if it actually ran.
    if (raw.ran) {
      logAudit(db, {
        workerId: workerId,
        action: raw.ok ? 'BACKUP_RAN_AUTO' : 'BACKUP_FAILED',
        entityType: 'backup',
        entityId: 'auto-shift-close',
        afterValue: raw.ok
          ? { trigger: 'auto-shift-close', target, dbDest: raw.dbDest, sizeBytes: raw.sizeBytes, fellBackToDefault, configuredTarget: cfg.targetDir }
          : { trigger: 'auto-shift-close', target, error: raw.error, fellBackToDefault, configuredTarget: cfg.targetDir },
        deviceId,
      });
    }
  } catch (err) {
    backup = {
      ran: true,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } as const;
  }
  // The online copy too, in the background: it must never hold up or
  // fail a shift close (cloudBackup.ts).
  void backUpIfDue(DUE_AFTER_SHIFT_CLOSE_MS);
  return backup;
}

function requireOpenShift(db: DB): { shiftId: string; locationId: string } {
  const w = requireWorker();
  const s = getOpenShift(db, w.workerId);
  if (!s) throw new Error('No open shift. Open a shift before using this action.');
  return { shiftId: s.id, locationId: s.locationId };
}

function refreshExactIntelligenceNonFatal(db: DB, workerId: string, deviceId: string): void {
  try {
    refreshIntelligence(db, { actorWorkerId: workerId, deviceId, trigger: 'EVENT', exactOnly: true });
  } catch (error) {
    // Intelligence is advisory. Never unwind the committed source action.
    // eslint-disable-next-line no-console
    console.error('[intelligence:event] refresh failed (non-fatal)', error);
  }
}

export function registerIpcHandlers(
  ipcMain: IpcRegistrar,
  db: DB,
  deviceId: string,
  /** Used by photo storage to know where userData lives. Optional for tests. */
  app?: Pick<App, 'getPath'>,
): void {
  // --- system ------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.PING, wrap<PingRequest, PingResponse>(
    (req) => ({ pong: true, echo: req?.echo, serverTime: new Date().toISOString() }),
    IPC_CHANNELS.PING,
  ));
  ipcMain.handle(IPC_CHANNELS.GET_DEVICE_ID, wrap<unknown, GetDeviceIdResponse>(
    () => ({ deviceId }), IPC_CHANNELS.GET_DEVICE_ID,
  ));
  ipcMain.handle(IPC_CHANNELS.NET_HTTP_STATUS, wrap<unknown, HttpStatusResponse>(
    () => { requireWorker(); return httpStatus(); },
    IPC_CHANNELS.NET_HTTP_STATUS,
  ));
  ipcMain.handle(IPC_CHANNELS.NET_HTTP_SET, wrap<HttpSetRequest, HttpStatusResponse>(
    async (req) => {
      const w = requireWorker();
      if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
        throw new Error('Only OWNER or FOUNDER can change phone access.');
      }
      return await setHttp(req.enabled, req.lan ?? true);
    },
    IPC_CHANNELS.NET_HTTP_SET,
  ));
  ipcMain.handle(IPC_CHANNELS.NET_ACCESS_INFO, wrap<unknown, AccessInfoResponse>(
    () => getAccessInfo() ?? { exposed: false, scheme: 'http', port: 0, urls: [] },
    IPC_CHANNELS.NET_ACCESS_INFO,
  ));

  // --- auth --------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.WORKER_LIST_FOR_LOGIN, wrap<unknown, ListLoginCandidatesResponse>(
    () => ({ workers: listLoginCandidates(db) }), IPC_CHANNELS.WORKER_LIST_FOR_LOGIN,
  ));
  ipcMain.handle(IPC_CHANNELS.WORKER_LOGIN, wrap<WorkerLoginRequest, WorkerLoginResponse>(
    (req) => {
      const result = verifyPin(db, req.workerId, req.pin, deviceId);
      if (result.ok) {
        setGlobalSession({ workerId: result.workerId, fullName: result.fullName, role: result.role });
        if (result.role === 'SUPERVISOR' || result.role === 'OWNER' || result.role === 'FOUNDER') {
          // First senior login is a second chance if the boot refresh failed.
          // Defer it so authentication remains fast; daily-run gating makes a
          // successful boot refresh a no-op here.
          setTimeout(() => {
            try {
              refreshIntelligence(db, { actorWorkerId: result.workerId,
                deviceId: currentDeviceId(deviceId), trigger: 'LOGIN' });
            } catch (error) {
              // eslint-disable-next-line no-console
              console.error('[intelligence:login] refresh failed (non-fatal)', error);
            }
          }, 0);
        }
      }
      return result;
    },
    IPC_CHANNELS.WORKER_LOGIN,
  ));
  ipcMain.handle(IPC_CHANNELS.WORKER_VERIFY_CURRENT_PIN, wrap<WorkerVerifyCurrentPinRequest, WorkerVerifyCurrentPinResponse>(
    (req) => {
      const w = requireWorker();
      return verifyPin(db, w.workerId, req.pin, currentDeviceId(deviceId));
    },
    IPC_CHANNELS.WORKER_VERIFY_CURRENT_PIN,
  ));
  ipcMain.handle(IPC_CHANNELS.WORKER_LOGOUT, wrap<unknown, WorkerLogoutResponse>(
    () => {
      const current = currentSession();
      if (current) revokeReportAccessForSession(db, current.workerId, currentDeviceId(deviceId));
      setGlobalSession(null);
      return { ok: true };
    },
    IPC_CHANNELS.WORKER_LOGOUT,
  ));
  ipcMain.handle(IPC_CHANNELS.WORKER_GET_CURRENT, wrap<unknown, WorkerGetCurrentResponse>(
    () => {
      const s = currentSession();
      return s ? { workerId: s.workerId, fullName: s.fullName, role: s.role } : { workerId: null };
    },
    IPC_CHANNELS.WORKER_GET_CURRENT,
  ));

  // --- shifts ------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.SHIFT_OPEN, wrap<ShiftOpenRequest, ShiftOpenResponse>(
    (req) => {
      const w = requireWorker();
      const { shiftId } = openShift(db, {
        workerId: w.workerId, locationId: DEFAULT_LOCATION_ID,
        shiftType: req.shiftType, openingCashPesewas: req.openingCashPesewas, deviceId,
      });
      return { shiftId };
    },
    IPC_CHANNELS.SHIFT_OPEN,
  ));
  ipcMain.handle(IPC_CHANNELS.SHIFT_GET_OPEN, wrap<unknown, ShiftGetOpenResponse>(
    () => {
      const w = requireWorker();
      const s = getOpenShift(db, w.workerId);
      if (!s) return { open: false, closedUncountedAt: lastUncountedClose(db, w.workerId) };
      return { open: true, shiftId: s.id, openedAt: s.openedAt, openingCashPesewas: s.openingCashPesewas, totalSalesPesewas: s.totalSalesPesewas };
    },
    IPC_CHANNELS.SHIFT_GET_OPEN,
  ));
  ipcMain.handle(IPC_CHANNELS.SHIFT_SUBMIT_COUNT, wrap<ShiftSubmitCountRequest, ShiftSubmitCountResponse>(
    (req) => {
      const w = requireWorker();
      return submitClosingCount(db, req.shiftId, req.countedPesewas, w.workerId, deviceId);
    },
    IPC_CHANNELS.SHIFT_SUBMIT_COUNT,
  ));
  ipcMain.handle(IPC_CHANNELS.SHIFT_CLOSE, wrap<ShiftCloseRequest, ShiftCloseResponse>(
    (req) => {
      const w = requireWorker();
      const closed = computeAndCloseShift(db, req.shiftId, w.workerId, deviceId);
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      const backup = afterShiftClose(db, app, w.workerId, deviceId);
      return { ...closed, backup };
    },
    IPC_CHANNELS.SHIFT_CLOSE,
  ));

  // --- sales -------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.PRODUCT_SEARCH, wrap<ProductSearchRequest, ProductSearchResponse>(
    (req) => { requireWorker(); return { products: searchProducts(db, req.query, req.channel, DEFAULT_LOCATION_ID, req.limit) }; },
    IPC_CHANNELS.PRODUCT_SEARCH,
  ));
  ipcMain.handle(IPC_CHANNELS.PRODUCT_TOP_SELLERS, wrap<ProductTopSellersRequest, ProductSearchResponse>(
    (req) => { requireWorker(); return { products: topSellingProducts(db, req.channel, DEFAULT_LOCATION_ID, { limit: Math.min(req.limit ?? 8, 12) }) }; },
    IPC_CHANNELS.PRODUCT_TOP_SELLERS,
  ));
  ipcMain.handle(IPC_CHANNELS.PRODUCT_GET_STOCK, wrap<ProductGetStockRequest, ProductGetStockResponse>(
    (req) => { requireWorker(); return { unitsOnHand: unitsOnHand(db, req.productId, DEFAULT_LOCATION_ID) }; },
    IPC_CHANNELS.PRODUCT_GET_STOCK,
  ));
  ipcMain.handle(IPC_CHANNELS.CUSTOMER_SEARCH, wrap<CustomerSearchRequest, CustomerSearchResponse>(
    (req) => { requireWorker(); return { customers: searchCustomers(db, req.query, req.limit) }; },
    IPC_CHANNELS.CUSTOMER_SEARCH,
  ));
  ipcMain.handle(IPC_CHANNELS.SALE_COMPLETE, wrap<SaleCompleteRequest, SaleCompleteResponse>(
    async (req) => {
      const w = requireWorker();
      // Read-only enforcement lives here rather than in the UI: LAN phones ring
      // up sales through this same channel over HTTP, so a renderer-only check
      // would leave the transport wide open. Narrow by design — only NEW sales
      // are refused; shift close, reports and export are untouched.
      assertSalesAllowed(db, app?.getPath('userData'));
      const header = getShopHeader(db);
      const sale = await completeSale(db, {
        shiftId: req.shiftId, workerId: w.workerId, workerName: w.fullName,
        locationId: DEFAULT_LOCATION_ID, channel: req.channel, lines: req.lines,
        discountPesewas: req.discountPesewas, discountReason: req.discountReason,
        supervisorWorkerId: req.supervisorWorkerId, supervisorPin: req.supervisorPin,
        payments: req.payments,
        allowUnrecordedStock: req.allowUnrecordedStock,
        paymentMethod: req.paymentMethod, paymentReference: req.paymentReference,
        cashGivenPesewas: req.cashGivenPesewas, customerId: req.customerId,
        deviceId, shopName: header.shopName, shopSubtitle: header.shopSubtitle,
        station: currentStation(),
      });
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      return sale;
    },
    IPC_CHANNELS.SALE_COMPLETE,
  ));

  ipcMain.handle(IPC_CHANNELS.SALE_REPRICE_LINES,
    wrap<SaleRepriceLinesRequest, SaleRepriceLinesResponse>(
      (req) => {
        requireWorker();
        const lines = req.lines.map((l) => ({
          productId: l.productId,
          unitId: l.unitId,
          unitPricePesewas: priceForUnit(db, l.productId, l.unitId, req.channel),
        }));
        return { channel: req.channel, lines };
      },
      IPC_CHANNELS.SALE_REPRICE_LINES,
    ),
  );

  ipcMain.handle(IPC_CHANNELS.PAPER_RECEIPT_CREATE, wrap<PaperReceiptCreateRequest, PaperReceiptCreateResponse>(
    (req) => {
      const w = requireWorker();
      const { shiftId, locationId } = requireOpenShift(db);
      const userDataDir = app?.getPath('userData') ?? process.cwd();
      return createPaperReceiptDraft(db, {
        shiftId,
        workerId: w.workerId,
        locationId,
        photoBytes: Buffer.from(req.photoBase64, 'base64'),
        photoExtension: req.photoExtension,
        userDataDir,
        ocrText: req.ocrText,
        channel: req.channel,
        paymentMethod: req.paymentMethod as never,
        paymentReference: req.paymentReference ?? null,
        cashGivenPesewas: req.cashGivenPesewas ?? null,
        customerId: req.customerId ?? null,
        deviceId,
      });
    },
    IPC_CHANNELS.PAPER_RECEIPT_CREATE,
  ));
  ipcMain.handle(IPC_CHANNELS.PAPER_RECEIPT_LIST, wrap<PaperReceiptListRequest, PaperReceiptListResponse>(
    (req) => { requireWorker(); return { drafts: listPaperReceiptDrafts(db, req?.limit ?? 50) }; },
    IPC_CHANNELS.PAPER_RECEIPT_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS.PAPER_RECEIPT_GET, wrap<PaperReceiptGetRequest, PaperReceiptGetResponse>(
    (req) => {
      requireWorker();
      const userDataDir = app?.getPath('userData') ?? process.cwd();
      return getPaperReceiptDraft(db, req.draftId, userDataDir);
    },
    IPC_CHANNELS.PAPER_RECEIPT_GET,
  ));
  ipcMain.handle(IPC_CHANNELS.PAPER_RECEIPT_UPDATE, wrap<PaperReceiptUpdateRequest, PaperReceiptSimpleResponse>(
    (req) => {
      const w = requireWorker();
      updatePaperReceiptDraft(db, {
        draftId: req.draftId,
        workerId: w.workerId,
        ocrText: req.ocrText,
        channel: req.channel,
        paymentMethod: req.paymentMethod as never,
        paymentReference: req.paymentReference ?? null,
        cashGivenPesewas: req.cashGivenPesewas ?? null,
        customerId: req.customerId ?? null,
        lines: req.lines,
        deviceId,
      });
      return { ok: true };
    },
    IPC_CHANNELS.PAPER_RECEIPT_UPDATE,
  ));
  ipcMain.handle(IPC_CHANNELS.PAPER_RECEIPT_REPARSE, wrap<Omit<PaperReceiptUpdateRequest, 'lines'>, PaperReceiptSimpleResponse>(
    (req) => {
      const w = requireWorker();
      reparsePaperReceiptDraft(db, {
        draftId: req.draftId,
        workerId: w.workerId,
        ocrText: req.ocrText,
        channel: req.channel,
        paymentMethod: req.paymentMethod as never,
        paymentReference: req.paymentReference ?? null,
        cashGivenPesewas: req.cashGivenPesewas ?? null,
        customerId: req.customerId ?? null,
        deviceId,
      });
      return { ok: true };
    },
    IPC_CHANNELS.PAPER_RECEIPT_REPARSE,
  ));
  ipcMain.handle(IPC_CHANNELS.PAPER_RECEIPT_RESOLVE_FOR_CART, wrap<PaperReceiptResolveForCartRequest, PaperReceiptResolveForCartResponse>(
    (req) => {
      const w = requireWorker();
      const { locationId } = requireOpenShift(db);
      return openPaperReceiptDraftAtTill(db, req.draftId, locationId, w.workerId, deviceId);
    },
    IPC_CHANNELS.PAPER_RECEIPT_RESOLVE_FOR_CART,
  ));
  ipcMain.handle(IPC_CHANNELS.PAPER_RECEIPT_MARK_POSTED_FROM_TILL, wrap<PaperReceiptMarkPostedFromTillRequest, PaperReceiptSimpleResponse>(
    (req) => {
      const w = requireWorker();
      markPaperReceiptDraftPostedFromTill(db, req.draftId, req.saleId, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS.PAPER_RECEIPT_MARK_POSTED_FROM_TILL,
  ));
  ipcMain.handle(IPC_CHANNELS.PAPER_RECEIPT_POST, wrap<PaperReceiptPostRequest, PaperReceiptPostResponse>(
    async (req) => {
      const w = requireWorker();
      const header = getShopHeader(db);
      return await postPaperReceiptDraft(db, {
        draftId: req.draftId,
        workerId: w.workerId,
        workerName: w.fullName,
        shopName: header.shopName,
        shopSubtitle: header.shopSubtitle,
        deviceId,
        station: currentStation(),
      });
    },
    IPC_CHANNELS.PAPER_RECEIPT_POST,
  ));
  ipcMain.handle(IPC_CHANNELS.PAPER_RECEIPT_DISCARD, wrap<PaperReceiptDiscardRequest, PaperReceiptSimpleResponse>(
    (req) => {
      const w = requireWorker();
      discardPaperReceiptDraft(db, req.draftId, req.reason, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS.PAPER_RECEIPT_DISCARD,
  ));

  // --- voids -------------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.SALE_LIST_RECENT, wrap<SaleListRecentRequest, SaleListRecentResponse>(
    (req) => {
      requireWorker();
      const { sales, hasMore } = searchSales(db, { ...(req ?? {}), limit: req?.limit ?? 25 });
      return req?.includeWorkers
        ? { sales, hasMore, workers: listSaleWorkers(db) }
        : { sales, hasMore };
    },
    IPC_CHANNELS.SALE_LIST_RECENT,
  ));
  ipcMain.handle(IPC_CHANNELS.SALE_VOID_REQUEST_CREATE, wrap<SaleVoidRequestCreateRequest, SaleVoidRequestDetail>(
    (req) => {
      const w = requireWorker();
      // A senior's void takes effect now; a cashier's waits for approval.
      const created = submitSaleVoid(db, {
        saleId: req.saleId,
        reason: req.reason,
        requesterWorkerId: w.workerId,
        deviceId: currentDeviceId(deviceId),
        refundCash: req.refundCash,
      });
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      return created;
    },
    IPC_CHANNELS.SALE_VOID_REQUEST_CREATE,
  ));
  ipcMain.handle(IPC_CHANNELS.SALE_VOID_REQUEST_LIST, wrap<SaleVoidRequestListRequest, SaleVoidRequestListResponse>(
    (req) => {
      const w = requireWorker();
      return { requests: listSaleVoidRequests(db, { ...req, actorWorkerId: w.workerId }) };
    },
    IPC_CHANNELS.SALE_VOID_REQUEST_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS.SALE_VOID_REQUEST_GET, wrap<SaleVoidRequestGetRequest, SaleVoidRequestDetail>(
    (req) => {
      const w = requireWorker();
      return getSaleVoidRequest(db, req.requestId, w.workerId);
    },
    IPC_CHANNELS.SALE_VOID_REQUEST_GET,
  ));
  ipcMain.handle(IPC_CHANNELS.SALE_VOID_REQUEST_REVIEW, wrap<SaleVoidRequestReviewRequest, SaleVoidRequestDetail>(
    (req) => {
      const w = requireWorker();
      const reviewed = reviewSaleVoidRequest(db, {
        ...req,
        reviewerWorkerId: w.workerId,
        deviceId: currentDeviceId(deviceId),
      });
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      return reviewed;
    },
    IPC_CHANNELS.SALE_VOID_REQUEST_REVIEW,
  ));
  ipcMain.handle(IPC_CHANNELS.SALE_VOID_REQUEST_WITHDRAW, wrap<SaleVoidRequestWithdrawRequest, SaleVoidRequestDetail>(
    (req) => {
      const w = requireWorker();
      return withdrawSaleVoidRequest(db, {
        requestId: req.requestId,
        requesterWorkerId: w.workerId,
        deviceId: currentDeviceId(deviceId),
      });
    },
    IPC_CHANNELS.SALE_VOID_REQUEST_WITHDRAW,
  ));
  ipcMain.handle(IPC_CHANNELS.SALE_VOID_REQUEST_PENDING_COUNT, wrap<unknown, SaleVoidRequestPendingCountResponse>(
    () => {
      const w = requireWorker();
      const senior = w.role === 'SUPERVISOR' || w.role === 'OWNER' || w.role === 'FOUNDER';
      const shift = getOpenShift(db, w.workerId);
      return {
        minePendingCount: pendingSaleVoidRequestCount(db, w.workerId),
        reviewablePendingCount: senior ? pendingSaleVoidRequestCount(db) : 0,
        currentShiftPendingCount: shift
          ? (db.prepare("SELECT COUNT(*) AS n FROM sale_void_requests WHERE shift_id = ? AND status = 'PENDING'").get(shift.id) as { n: number }).n
          : 0,
      };
    },
    IPC_CHANNELS.SALE_VOID_REQUEST_PENDING_COUNT,
  ));
  ipcMain.handle(IPC_CHANNELS.SALE_CORRECT, wrap<SaleCorrectRequest, SaleCorrectResponse>(
    async (req) => {
      const w = requireWorker();
      // A correction rings a new sale, so the read-only licence gate applies
      // here too (see SALE_COMPLETE).
      assertSalesAllowed(db, app?.getPath('userData'));
      const header = getShopHeader(db);
      const r = await correctSale(db, {
        originalSaleId: req.originalSaleId,
        addedLines: req.addedLines,
        extraPayment: req.extraPayment,
        correctorShiftId: getOpenShift(db, w.workerId)?.id ?? null,
        allowUnrecordedStock: req.allowUnrecordedStock,
        workerId: w.workerId, workerName: w.fullName,
        deviceId, shopName: header.shopName, shopSubtitle: header.shopSubtitle,
        station: currentStation(),
      });
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      // Receipt struct stays main-side; renderer reads it back via getSaleReceipt
      // if it wants to reprint. Return the scalar result + routing.
      return {
        originalSaleId: r.originalSaleId, newSaleId: r.newSaleId,
        totalPesewas: r.totalPesewas, deltaPesewas: r.deltaPesewas,
        changePesewas: r.changePesewas, printerFailed: r.printerFailed,
        printerError: r.printerError, printSkipped: r.printSkipped, station: r.station,
      };
    },
    IPC_CHANNELS.SALE_CORRECT,
  ));
  ipcMain.handle(IPC_CHANNELS.SALE_EDIT, wrap<SaleEditRequest, SaleEditResponse>(
    async (req) => {
      const w = requireWorker();
      assertSalesAllowed(db, app?.getPath('userData'));
      const header = getShopHeader(db);
      const r = await editSale(db, {
        originalSaleId: req.originalSaleId,
        lineChanges: req.lineChanges ?? [],
        addedLines: req.addedLines ?? [],
        extraPayment: req.extraPayment ?? null,
        reason: req.reason,
        allowUnrecordedStock: req.allowUnrecordedStock,
        workerId: w.workerId, workerName: w.fullName,
        deviceId: currentDeviceId(deviceId), shopName: header.shopName, shopSubtitle: header.shopSubtitle,
        station: currentStation(),
      });
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      return {
        originalSaleId: r.originalSaleId, newSaleId: r.newSaleId,
        totalPesewas: r.totalPesewas, deltaPesewas: r.deltaPesewas,
        changePesewas: r.changePesewas, printerFailed: r.printerFailed,
        printerError: r.printerError, printSkipped: r.printSkipped, station: r.station,
        cashBackPesewas: r.cashBackPesewas, creditReducedPesewas: r.creditReducedPesewas,
      };
    },
    IPC_CHANNELS.SALE_EDIT,
  ));
  ipcMain.handle(IPC_CHANNELS.DIRECT_ACTION_LIST, wrap<DirectActionListRequest, DirectActionListResponse>(
    (req) => {
      const w = requireWorker();
      return { actions: listDirectActions(db, { actorWorkerId: w.workerId, status: req.status, limit: req.limit }) };
    },
    IPC_CHANNELS.DIRECT_ACTION_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS.DIRECT_ACTION_CHECK, wrap<DirectActionCheckRequest, DirectActionRow>(
    (req) => {
      const w = requireWorker();
      return checkDirectAction(db, { id: req.id, actorWorkerId: w.workerId, deviceId: currentDeviceId(deviceId) });
    },
    IPC_CHANNELS.DIRECT_ACTION_CHECK,
  ));
  ipcMain.handle(IPC_CHANNELS.DIRECT_ACTION_UNCHECKED_COUNT, wrap<unknown, DirectActionUncheckedCountResponse>(
    () => {
      const w = requireWorker();
      // Only owners see the list; everyone else counts none.
      return { count: ['OWNER', 'FOUNDER'].includes(w.role) ? uncheckedDirectActionCount(db) : 0 };
    },
    IPC_CHANNELS.DIRECT_ACTION_UNCHECKED_COUNT,
  ));

  // --- variance investigations ------------------------------------------
  ipcMain.handle(IPC_CHANNELS.VARIANCE_CASE_CREATE, wrap<VarianceCaseCreateRequest, { caseId: string; created: boolean }>(
    (req) => {
      const w = requireWorker();
      return createManualVarianceCase(db, { ...req, actorWorkerId: w.workerId, deviceId: currentDeviceId(deviceId) });
    }, IPC_CHANNELS.VARIANCE_CASE_CREATE,
  ));
  ipcMain.handle(IPC_CHANNELS.VARIANCE_CASE_LIST, wrap<VarianceCaseListRequest, VarianceCaseListResponse>(
    (req) => { const w = requireWorker(); return listVarianceCases(db, { ...req, actorWorkerId: w.workerId }); },
    IPC_CHANNELS.VARIANCE_CASE_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS.VARIANCE_CASE_GET, wrap<VarianceCaseGetRequest, VarianceCaseGetResponse>(
    (req) => { const w = requireWorker(); return getVarianceCase(db, req.caseId, w.workerId) as VarianceCaseGetResponse; },
    IPC_CHANNELS.VARIANCE_CASE_GET,
  ));
  ipcMain.handle(IPC_CHANNELS.VARIANCE_CASE_UPDATE, wrap<VarianceCaseUpdateRequest, VarianceCaseRow>(
    (req) => { const w = requireWorker(); return updateVarianceCase(db, { ...req, actorWorkerId: w.workerId, deviceId: currentDeviceId(deviceId) }); },
    IPC_CHANNELS.VARIANCE_CASE_UPDATE,
  ));
  ipcMain.handle(IPC_CHANNELS.VARIANCE_CASE_EVIDENCE_ADD, wrap<VarianceCaseEvidenceRequest, { ok: true }>(
    (req) => { const w = requireWorker(); addVarianceCaseEvidence(db, { ...req, actorWorkerId: w.workerId, deviceId: currentDeviceId(deviceId) }); return { ok: true }; },
    IPC_CHANNELS.VARIANCE_CASE_EVIDENCE_ADD,
  ));
  ipcMain.handle(IPC_CHANNELS.VARIANCE_CASE_PENDING_COUNT, wrap<unknown, VarianceCasePendingCountResponse>(
    () => { const w = requireWorker(); return varianceCasePendingCount(db, w.workerId); },
    IPC_CHANNELS.VARIANCE_CASE_PENDING_COUNT,
  ));
  ipcMain.handle(IPC_CHANNELS.VARIANCE_CASE_SETTINGS_GET, wrap<unknown, VarianceCaseSettings>(
    () => { const w = requireWorker(); requireVarianceSenior(db, w.workerId); return getVarianceCaseSettings(db); },
    IPC_CHANNELS.VARIANCE_CASE_SETTINGS_GET,
  ));
  ipcMain.handle(IPC_CHANNELS.VARIANCE_CASE_SETTINGS_UPDATE, wrap<VarianceCaseSettingsUpdateRequest, VarianceCaseSettings>(
    (req) => { const w = requireWorker(); return updateVarianceCaseSettings(db, { ...req, actorWorkerId: w.workerId, deviceId: currentDeviceId(deviceId) }); },
    IPC_CHANNELS.VARIANCE_CASE_SETTINGS_UPDATE,
  ));

  // --- breakage ----------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.BREAKAGE_REPORT, wrap<BreakageReportRequest, BreakageReportResponse>(
    (req) => {
      const w = requireWorker();
      const { shiftId, locationId } = requireOpenShift(db);
      const userDataDir = app?.getPath('userData') ?? process.cwd();
      const bytes = Buffer.from(req.photoBase64, 'base64');
      const r = reportBreakage(db, {
        shiftId, workerId: w.workerId, locationId,
        productId: req.productId, quantity: req.quantity,
        cause: req.cause, causeDescription: req.causeDescription,
        photoBytes: bytes, photoExtension: req.photoExtension,
        userDataDir,
        deductedFromWages: req.deductedFromWages,
        supervisorApprovalId: req.supervisorApprovalId,
        deviceId,
      });
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      return {
        breakageId: r.breakageId, stockMovementId: r.stockMovementId,
        photoRelativePath: r.photoRelativePath, totalLossPesewas: r.totalLossPesewas,
      };
    },
    IPC_CHANNELS.BREAKAGE_REPORT,
  ));
  ipcMain.handle(IPC_CHANNELS.BREAKAGE_LIST_RECENT, wrap<unknown, BreakageListRecentResponse>(
    () => { requireWorker(); return { breakages: listRecentBreakage(db) }; },
    IPC_CHANNELS.BREAKAGE_LIST_RECENT,
  ));

  // --- consumption -------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.CONSUMPTION_GET_USAGE, wrap<ConsumptionGetUsageRequest, ConsumptionGetUsageResponse>(
    (req) => {
      const w = requireWorker();
      const target = req?.workerId ?? w.workerId;
      return getMonthlyUsage(db, target);
    },
    IPC_CHANNELS.CONSUMPTION_GET_USAGE,
  ));
  ipcMain.handle(IPC_CHANNELS.CONSUMPTION_LOG, wrap<ConsumptionLogRequest, ConsumptionLogResponse>(
    (req) => {
      const w = requireWorker();
      const { shiftId, locationId } = requireOpenShift(db);
      const recorded = recordConsumption(db, {
        shiftId, workerId: w.workerId, locationId,
        productId: req.productId, quantity: req.quantity,
        supervisorApprovalId: req.supervisorApprovalId, deviceId,
      });
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      return recorded;
    },
    IPC_CHANNELS.CONSUMPTION_LOG,
  ));

  // --- stock receipts ----------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.SUPPLIER_LIST, wrap<unknown, SupplierListResponse>(
    () => { requireWorker(); return { suppliers: listActiveSuppliers(db) }; },
    IPC_CHANNELS.SUPPLIER_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS.STOCK_RECEIPT_REQUEST_CREATE, wrap<StockReceiptRequestCreateRequest, StockReceiptRequestDetail>(
    (req) => {
      const w = requireWorker();
      // A senior's delivery posts now; a cashier's waits for approval.
      const created = submitStockReceipt(db, { ...req, locationId: DEFAULT_LOCATION_ID,
        requesterWorkerId: w.workerId, deviceId: currentDeviceId(deviceId) });
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      return created;
    },
    IPC_CHANNELS.STOCK_RECEIPT_REQUEST_CREATE,
  ));
  ipcMain.handle(IPC_CHANNELS.STOCK_RECEIPT_REQUEST_LIST, wrap<StockReceiptRequestListRequest, StockReceiptRequestListResponse>(
    (req) => { const w = requireWorker(); return { requests: listStockReceiptRequests(db, { ...req, actorWorkerId: w.workerId }) }; },
    IPC_CHANNELS.STOCK_RECEIPT_REQUEST_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS.STOCK_RECEIPT_REQUEST_GET, wrap<StockReceiptRequestGetRequest, StockReceiptRequestDetail>(
    (req) => { const w = requireWorker(); return getStockReceiptRequest(db, req.requestId, w.workerId); },
    IPC_CHANNELS.STOCK_RECEIPT_REQUEST_GET,
  ));
  ipcMain.handle(IPC_CHANNELS.STOCK_RECEIPT_REQUEST_REVIEW, wrap<StockReceiptRequestReviewRequest, StockReceiptRequestDetail>(
    (req) => {
      const w = requireWorker();
      const reviewed = reviewStockReceiptRequest(db, { ...req,
        reviewerWorkerId: w.workerId, deviceId: currentDeviceId(deviceId) });
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      return reviewed;
    },
    IPC_CHANNELS.STOCK_RECEIPT_REQUEST_REVIEW,
  ));
  ipcMain.handle(IPC_CHANNELS.STOCK_RECEIPT_REQUEST_WITHDRAW, wrap<StockReceiptRequestWithdrawRequest, StockReceiptRequestDetail>(
    (req) => { const w = requireWorker(); return withdrawStockReceiptRequest(db, { requestId: req.requestId,
      requesterWorkerId: w.workerId, deviceId: currentDeviceId(deviceId) }); },
    IPC_CHANNELS.STOCK_RECEIPT_REQUEST_WITHDRAW,
  ));
  ipcMain.handle(IPC_CHANNELS.STOCK_RECEIPT_REQUEST_PENDING_COUNT, wrap<unknown, StockReceiptRequestPendingCountResponse>(
    () => { const w = requireWorker(); return stockReceiptRequestPendingCount(db, w.workerId); },
    IPC_CHANNELS.STOCK_RECEIPT_REQUEST_PENDING_COUNT,
  ));

  // --- worker admin ------------------------------------------------------
  ipcMain.handle(IPC_CHANNELS.WORKER_ADMIN_LIST, wrap<unknown, WorkerAdminListResponse>(
    () => { requireWorker(); return { workers: listWorkersForAdmin(db) }; },
    IPC_CHANNELS.WORKER_ADMIN_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS.WORKER_ADD, wrap<WorkerAddRequest, WorkerAddResponse>(
    (req) => {
      const w = requireWorker();
      return addWorker(db, { ...req, actorWorkerId: w.workerId, deviceId });
    },
    IPC_CHANNELS.WORKER_ADD,
  ));
  ipcMain.handle(IPC_CHANNELS.WORKER_DEACTIVATE, wrap<WorkerDeactivateRequest, WorkerSimpleResponse>(
    (req) => {
      const w = requireWorker();
      deactivateWorker(db, req.workerId, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS.WORKER_DEACTIVATE,
  ));
  ipcMain.handle(IPC_CHANNELS.WORKER_REACTIVATE, wrap<WorkerReactivateRequest, WorkerSimpleResponse>(
    (req) => {
      const w = requireWorker();
      reactivateWorker(db, req.workerId, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS.WORKER_REACTIVATE,
  ));
  ipcMain.handle(IPC_CHANNELS.WORKER_TERMINATE, wrap<WorkerTerminateRequest, WorkerSimpleResponse>(
    (req) => {
      const w = requireWorker();
      terminateWorker(db, req.workerId, req.reason, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS.WORKER_TERMINATE,
  ));
  ipcMain.handle(IPC_CHANNELS.WORKER_CHANGE_PIN, wrap<WorkerChangePinRequest, WorkerSimpleResponse>(
    (req) => {
      const w = requireWorker();
      changePin(db, w.workerId, req.oldPin, req.newPin, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS.WORKER_CHANGE_PIN,
  ));
  ipcMain.handle(IPC_CHANNELS.WORKER_RESET_PIN, wrap<WorkerResetPinRequest, WorkerSimpleResponse>(
    (req) => {
      const w = requireWorker();
      resetPin(db, req.workerId, req.newPin, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS.WORKER_RESET_PIN,
  ));
}

export function registerIntelligenceHandlers(ipcMain: IpcRegistrar, db: DB, deviceId: string): void {
  const actor = () => {
    const worker = requireWorker();
    return { workerId: worker.workerId, role: worker.role };
  };
  ipcMain.handle(IPC_CHANNELS.INTELLIGENCE_GET_BRIEF, wrap<unknown, IntelligenceBrief>(
    () => getIntelligenceBrief(db, actor(), currentDeviceId(deviceId)),
    IPC_CHANNELS.INTELLIGENCE_GET_BRIEF,
  ));
  ipcMain.handle(IPC_CHANNELS.INTELLIGENCE_LIST, wrap<IntelligenceListRequest, IntelligenceListResponse>(
    (req) => listIntelligenceItems(db, actor(), currentDeviceId(deviceId), req ?? {}),
    IPC_CHANNELS.INTELLIGENCE_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS.INTELLIGENCE_GET_ITEM, wrap<IntelligenceGetItemRequest, IntelligenceGetItemResponse>(
    (req) => getIntelligenceItem(db, actor(), req.itemId),
    IPC_CHANNELS.INTELLIGENCE_GET_ITEM,
  ));
  ipcMain.handle(IPC_CHANNELS.INTELLIGENCE_TRANSITION, wrap<IntelligenceTransitionRequest, IntelligenceItem>(
    (req) => transitionIntelligenceItem(db, actor(), currentDeviceId(deviceId), req),
    IPC_CHANNELS.INTELLIGENCE_TRANSITION,
  ));
  ipcMain.handle(IPC_CHANNELS.INTELLIGENCE_REFRESH, wrap<IntelligenceRefreshRequest, IntelligenceRefreshResponse>(
    (req) => {
      const worker = actor();
      if (!['SUPERVISOR', 'OWNER', 'FOUNDER'].includes(worker.role)) {
        throw new Error('Supervisor, owner, or founder access required');
      }
      return refreshIntelligence(db, { actorWorkerId: worker.workerId,
        deviceId: currentDeviceId(deviceId), trigger: req?.trigger ?? 'MANUAL' });
    }, IPC_CHANNELS.INTELLIGENCE_REFRESH,
  ));
  ipcMain.handle(IPC_CHANNELS.INTELLIGENCE_GET_HEALTH, wrap<unknown, IntelligenceHealth>(
    () => getIntelligenceHealth(db, actor()), IPC_CHANNELS.INTELLIGENCE_GET_HEALTH,
  ));
  // The HQ transport replaces this local cached response when central sync is
  // configured. Keeping the handler available makes offline fallback explicit.
  ipcMain.handle(IPC_CHANNELS.INTELLIGENCE_GET_COMPANY_BRIEF, wrap<unknown, IntelligenceBrief>(
    () => {
      const worker = actor();
      if (worker.role !== 'OWNER' && worker.role !== 'FOUNDER') throw new Error('Owner or founder access required');
      const cfg = readSyncConfigView(db);
      if (cfg.role !== 'HQ' || !cfg.shopId || !cfg.centralUrl || !cfg.hasToken) {
        throw new Error('Company intelligence is only available on a provisioned HQ install');
      }
      const brief = getIntelligenceBrief(
        db, worker, currentDeviceId(deviceId), DEFAULT_LOCATION_ID, 'COMPANY',
      );
      const lastPull = getState(db, 'company_intelligence_last_pull_at') ?? null;
      const rawShops = getState(db, 'company_intelligence_shops_json');
      let shops: IntelligenceBrief['companyShops'] = [];
      try { shops = rawShops ? JSON.parse(rawShops) as IntelligenceBrief['companyShops'] : []; } catch { shops = []; }
      return {
        ...brief,
        companyLastRefreshAt: lastPull,
        companyShops: shops,
        stale: !lastPull || Date.now() - new Date(lastPull).getTime() > 24 * 60 * 60 * 1000,
      };
    }, IPC_CHANNELS.INTELLIGENCE_GET_COMPANY_BRIEF,
  ));
}

// ============================================================================
// Session 5 channels (registered by registerSession5Handlers, called below)
// ============================================================================

import {
  IPC_CHANNELS_S5,
  type CashDropGetExpectedRequest, type CashDropGetExpectedResponse,
  type CashDropListRequest, type CashDropListResponse,
  type CashDropRecordRequest, type CashDropRecordResponse,
  type DailySummaryGenerateRequest, type DailySummaryGenerateResponse,
  type DailySummaryGetRequest, type DailySummaryGetResponse,
  type DailySummaryListRequest, type DailySummaryListResponse,
  type DrawingPolicyListResponse, type DrawingPolicyUpsertRequest, type DrawingPolicyUpsertResponse,
  type DrawingReportRequest, type DrawingReportResponse,
  type StocktakeCancelRequest, type StocktakeCancelResponse,
  type StocktakeCompleteRequest, type StocktakeCompleteResponse,
  type StocktakeGetActiveResponse,
  type StocktakeGetWithLinesRequest, type StocktakeGetWithLinesResponse,
  type StocktakeListRecentResponse,
  type StocktakeRecordLineRequest, type StocktakeRecordLineResponse,
  type StocktakeStartResponse,
} from '../../shared/types/ipc.js';
import {
  cancelStocktake, completeStocktake, getActiveStocktake,
  getStocktakeWithLines, listRecentStocktakes, recordStocktakeCount, startStocktake,
} from '../services/stocktake.js';
import {
  getCurrentExpectedCash, getDrawingReport, listCashDropsForShift,
  listDrawingPolicies, recordCashDrop, upsertDrawingPolicy,
} from '../services/cashDrops.js';
import {
  listMoneyOnTheWay, listMovesFromShift, moneyMovePlaces, moveMoney, settleMoneyOnTheWay,
} from '../services/moneyMoves.js';
import type {
  MoneyMovePlacesRequest, MoneyMovePlacesResponse, MoneyMoveRecordRequest, MoneyMoveRecordResponse,
  MoneyMoveSettleRequest, MoneyMoveSettleResponse, MoneyOnTheWayResponse,
} from '../../shared/types/ipc.js';
import {
  generateDailySummary, getDailySummary, listRecentDailySummaries,
} from '../services/dailySummaries.js';

export function registerSession5Handlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S5.STOCKTAKE_START, wrap<{ countClass?: 'A' | 'B' | 'C' | null }, StocktakeStartResponse>(
    (req) => {
      const w = requireWorker();
      return startStocktake(db, {
        locationId: DEFAULT_LOCATION_ID, workerId: w.workerId, deviceId,
        countClass: req?.countClass ?? null,
      });
    },
    IPC_CHANNELS_S5.STOCKTAKE_START,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.STOCKTAKE_GET_ACTIVE, wrap<unknown, StocktakeGetActiveResponse>(
    () => { requireWorker(); return { active: getActiveStocktake(db, DEFAULT_LOCATION_ID) }; },
    IPC_CHANNELS_S5.STOCKTAKE_GET_ACTIVE,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.STOCKTAKE_RECORD_LINE, wrap<StocktakeRecordLineRequest, StocktakeRecordLineResponse>(
    (req) => {
      const w = requireWorker();
      return recordStocktakeCount(db, req.eventId, req.productId, req.countedQty, w.workerId, deviceId, req.unitId ?? null);
    },
    IPC_CHANNELS_S5.STOCKTAKE_RECORD_LINE,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.STOCKTAKE_COMPLETE, wrap<StocktakeCompleteRequest, StocktakeCompleteResponse>(
    (req) => {
      const w = requireWorker();
      const completed = completeStocktake(db, {
        eventId: req.eventId, workerId: w.workerId,
        supervisorWorkerId: req.supervisorWorkerId, supervisorPin: req.supervisorPin,
        notes: req.notes, deviceId,
      });
      refreshExactIntelligenceNonFatal(db, w.workerId, currentDeviceId(deviceId));
      return completed;
    },
    IPC_CHANNELS_S5.STOCKTAKE_COMPLETE,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.STOCKTAKE_CANCEL, wrap<StocktakeCancelRequest, StocktakeCancelResponse>(
    (req) => {
      const w = requireWorker();
      cancelStocktake(db, req.eventId, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS_S5.STOCKTAKE_CANCEL,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.STOCKTAKE_LIST_RECENT, wrap<unknown, StocktakeListRecentResponse>(
    () => { requireWorker(); return { events: listRecentStocktakes(db) }; },
    IPC_CHANNELS_S5.STOCKTAKE_LIST_RECENT,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.STOCKTAKE_GET_WITH_LINES, wrap<StocktakeGetWithLinesRequest, StocktakeGetWithLinesResponse>(
    (req) => { requireWorker(); return getStocktakeWithLines(db, req.eventId); },
    IPC_CHANNELS_S5.STOCKTAKE_GET_WITH_LINES,
  ));

  ipcMain.handle(IPC_CHANNELS_S5.CASH_DROP_RECORD, wrap<CashDropRecordRequest, CashDropRecordResponse>(
    (req) => {
      const w = requireWorker();
      return recordCashDrop(db, {
        shiftId: req.shiftId, workerId: w.workerId,
        amountPesewas: req.amountPesewas, recipient: req.recipient,
        category: req.category, drawingPolicyId: req.drawingPolicyId ?? null,
        notes: req.notes,
        supervisorWorkerId: req.supervisorWorkerId, supervisorPin: req.supervisorPin, deviceId,
      });
    },
    IPC_CHANNELS_S5.CASH_DROP_RECORD,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.CASH_DROP_LIST, wrap<CashDropListRequest, CashDropListResponse>(
    (req) => { requireWorker(); return { drops: listCashDropsForShift(db, req.shiftId) }; },
    IPC_CHANNELS_S5.CASH_DROP_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.CASH_DROP_GET_EXPECTED, wrap<CashDropGetExpectedRequest, CashDropGetExpectedResponse>(
    (req) => { requireWorker(); return { expectedCashPesewas: getCurrentExpectedCash(db, req.shiftId) }; },
    IPC_CHANNELS_S5.CASH_DROP_GET_EXPECTED,
  ));
  // Moving till cash to the safe or the bank, and confirming deposits. A cashier
  // may be signed in; the supervisor or owner approving gives their own PIN. No
  // balances go out on these, only names.
  ipcMain.handle(IPC_CHANNELS_S5.MONEY_MOVE_PLACES, wrap<MoneyMovePlacesRequest, MoneyMovePlacesResponse>(
    (req) => {
      requireWorker();
      return {
        ...moneyMovePlaces(db, { shiftId: req.shiftId }),
        moves: req.shiftId ? listMovesFromShift(db, req.shiftId) : [],
        ownerCash: req.shiftId ? listTillCash(db, req.shiftId) : [],
      };
    },
    IPC_CHANNELS_S5.MONEY_MOVE_PLACES,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.MONEY_MOVE_RECORD, wrap<MoneyMoveRecordRequest, MoneyMoveRecordResponse>(
    (req) => {
      const w = requireWorker();
      const own = getOpenShift(db, w.workerId);
      const till = moneyMovePlaces(db, { shiftId: own?.id ?? null }).till;
      if (!own || !till) throw new Error('Open a shift on this till first.');
      const moved = moveMoney(db, {
        fromFinancialAccountId: till.id, toFinancialAccountId: req.toFinancialAccountId,
        amountPesewas: req.amountPesewas, carriedBy: req.carriedBy, notes: req.notes,
        actorWorkerId: req.supervisorWorkerId, pin: req.supervisorPin,
        signedInWorkerId: w.workerId, deviceId: currentDeviceId(deviceId),
      });
      return { transferId: moved.transferId, status: moved.status, expectedCashPesewas: getCurrentExpectedCash(db, own.id) };
    },
    IPC_CHANNELS_S5.MONEY_MOVE_RECORD,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.MONEY_ON_THE_WAY, wrap<unknown, MoneyOnTheWayResponse>(
    () => {
      const w = requireWorker();
      return { moves: ['SUPERVISOR', 'OWNER', 'FOUNDER'].includes(w.role) ? listMoneyOnTheWay(db) : [] };
    },
    IPC_CHANNELS_S5.MONEY_ON_THE_WAY,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.MONEY_MOVE_SETTLE, wrap<MoneyMoveSettleRequest, MoneyMoveSettleResponse>(
    (req) => {
      requireWorker();
      const { missingPesewas } = settleMoneyOnTheWay(db, {
        transferId: req.transferId, outcome: req.outcome, arrivedPesewas: req.arrivedPesewas,
        returnedToFinancialAccountId: req.returnedToFinancialAccountId,
        reference: req.reference, notes: req.notes,
        actorWorkerId: req.supervisorWorkerId, pin: req.supervisorPin, deviceId: currentDeviceId(deviceId),
      });
      return { missingPesewas };
    },
    IPC_CHANNELS_S5.MONEY_MOVE_SETTLE,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.DRAWING_POLICY_LIST, wrap<unknown, DrawingPolicyListResponse>(
    () => { requireWorker(); return { policies: listDrawingPolicies(db) }; },
    IPC_CHANNELS_S5.DRAWING_POLICY_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.DRAWING_POLICY_UPSERT, wrap<DrawingPolicyUpsertRequest, DrawingPolicyUpsertResponse>(
    (req) => {
      const w = requireWorker();
      return upsertDrawingPolicy(db, { ...req, workerId: w.workerId, deviceId });
    },
    IPC_CHANNELS_S5.DRAWING_POLICY_UPSERT,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.DRAWING_REPORT, wrap<DrawingReportRequest, DrawingReportResponse>(
    (req) => {
      const w = requireWorker();
      requireReportAccess({
        accessToken: req.reportAccessToken,
        workerId: w.workerId,
        deviceId: currentDeviceId(deviceId),
        scope: 'OWNER',
        db,
      });
      return { rows: getDrawingReport(db, req) };
    },
    IPC_CHANNELS_S5.DRAWING_REPORT,
  ));

  ipcMain.handle(IPC_CHANNELS_S5.DAILY_SUMMARY_GENERATE, wrap<DailySummaryGenerateRequest, DailySummaryGenerateResponse>(
    (req) => {
      const w = requireWorker();
      const r = generateDailySummary(db, {
        date: req.date, locationId: req.locationId ?? DEFAULT_LOCATION_ID,
        workerId: w.workerId, deviceId,
      });
      return r;
    },
    IPC_CHANNELS_S5.DAILY_SUMMARY_GENERATE,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.DAILY_SUMMARY_GET, wrap<DailySummaryGetRequest, DailySummaryGetResponse>(
    (req) => {
      requireWorker();
      return getDailySummary(db, req.date, req.locationId ?? DEFAULT_LOCATION_ID);
    },
    IPC_CHANNELS_S5.DAILY_SUMMARY_GET,
  ));
  ipcMain.handle(IPC_CHANNELS_S5.DAILY_SUMMARY_LIST, wrap<DailySummaryListRequest, DailySummaryListResponse>(
    (req) => { requireWorker(); return { summaries: listRecentDailySummaries(db, req?.limit) }; },
    IPC_CHANNELS_S5.DAILY_SUMMARY_LIST,
  ));
}

// ============================================================================
// Session 6 channels (products + customers admin)
// ============================================================================

import {
  IPC_CHANNELS_S6,
  type CustomerBlockRequest, type CustomerCreateRequest, type CustomerCreateResponse,
  type CustomerSimpleResponse, type CustomerUnblockRequest, type CustomerUpdateRequest,
  type ProductAddRequest, type ProductAddResponse, type ProductAdminListResponse,
  type ProductSimpleRequest, type ProductSimpleResponse,
  type ProductUpdateRequest, type ProductUpdateResponse,
} from '../../shared/types/ipc.js';
import {
  addProduct, deactivateProduct, listProductsForAdmin, reactivateProduct, updateProduct,
} from '../services/productsAdmin.js';
import {
  blockCustomer, createCustomer, unblockCustomer, updateCustomer,
} from '../services/customersAdmin.js';

export function registerSession6Handlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S6.PRODUCT_ADMIN_LIST, wrap<unknown, ProductAdminListResponse>(
    () => { requireWorker(); return { products: listProductsForAdmin(db, DEFAULT_LOCATION_ID) }; },
    IPC_CHANNELS_S6.PRODUCT_ADMIN_LIST,
  ));
  ipcMain.handle(IPC_CHANNELS_S6.PRODUCT_ADD, wrap<ProductAddRequest, ProductAddResponse>(
    (req) => {
      const w = requireWorker();
      return addProduct(db, { ...req, actorWorkerId: w.workerId, deviceId });
    },
    IPC_CHANNELS_S6.PRODUCT_ADD,
  ));
  ipcMain.handle(IPC_CHANNELS_S6.PRODUCT_UPDATE, wrap<ProductUpdateRequest, ProductUpdateResponse>(
    (req) => {
      const w = requireWorker();
      return updateProduct(db, { ...req, actorWorkerId: w.workerId, deviceId });
    },
    IPC_CHANNELS_S6.PRODUCT_UPDATE,
  ));
  ipcMain.handle(IPC_CHANNELS_S6.PRODUCT_DEACTIVATE, wrap<ProductSimpleRequest, ProductSimpleResponse>(
    (req) => {
      const w = requireWorker();
      deactivateProduct(db, req.productId, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS_S6.PRODUCT_DEACTIVATE,
  ));
  ipcMain.handle(IPC_CHANNELS_S6.PRODUCT_REACTIVATE, wrap<ProductSimpleRequest, ProductSimpleResponse>(
    (req) => {
      const w = requireWorker();
      reactivateProduct(db, req.productId, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS_S6.PRODUCT_REACTIVATE,
  ));

  ipcMain.handle(IPC_CHANNELS_S6.CUSTOMER_CREATE, wrap<CustomerCreateRequest, CustomerCreateResponse>(
    (req) => {
      const w = requireWorker();
      return createCustomer(db, { ...req, actorWorkerId: w.workerId, deviceId });
    },
    IPC_CHANNELS_S6.CUSTOMER_CREATE,
  ));
  ipcMain.handle(IPC_CHANNELS_S6.CUSTOMER_UPDATE, wrap<CustomerUpdateRequest, CustomerSimpleResponse>(
    (req) => {
      const w = requireWorker();
      updateCustomer(db, { ...req, actorWorkerId: w.workerId, deviceId });
      return { ok: true };
    },
    IPC_CHANNELS_S6.CUSTOMER_UPDATE,
  ));
  ipcMain.handle(IPC_CHANNELS_S6.CUSTOMER_BLOCK, wrap<CustomerBlockRequest, CustomerSimpleResponse>(
    (req) => {
      const w = requireWorker();
      blockCustomer(db, req.customerId, req.reason, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS_S6.CUSTOMER_BLOCK,
  ));
  ipcMain.handle(IPC_CHANNELS_S6.CUSTOMER_UNBLOCK, wrap<CustomerUnblockRequest, CustomerSimpleResponse>(
    (req) => {
      const w = requireWorker();
      unblockCustomer(db, req.customerId, w.workerId, deviceId);
      return { ok: true };
    },
    IPC_CHANNELS_S6.CUSTOMER_UNBLOCK,
  ));
}

// ============================================================================
// Session 7 channels (pricing tiers + sale relookup for duplicate-as-new)
// ============================================================================

import {
  IPC_CHANNELS_S7,
  type PricingTierAddRequest, type PricingTierAddResponse,
  type PricingTierGetBestRequest, type PricingTierGetBestResponse,
  type PricingTierIdRequest,
  type PricingTierListForProductRequest, type PricingTierListForProductResponse,
  type PricingTierSimpleResponse, type PricingTierUpdateRequest,
  type SaleGetLinesRequest, type SaleGetLinesResponse,
} from '../../shared/types/ipc.js';
import {
  addTier, bestTierFor, deactivateTier, listTiersForProduct,
  reactivateTier, updateTier,
} from '../services/pricingTiers.js';
import { getSaleWithLines } from '../services/sales.js';

export function registerSession7Handlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S7.PRICING_TIER_LIST_FOR_PRODUCT,
    wrap<PricingTierListForProductRequest, PricingTierListForProductResponse>(
      (req) => { requireWorker(); return { tiers: listTiersForProduct(db, req.productId) }; },
      IPC_CHANNELS_S7.PRICING_TIER_LIST_FOR_PRODUCT,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S7.PRICING_TIER_ADD,
    wrap<PricingTierAddRequest, PricingTierAddResponse>(
      (req) => { const w = requireWorker(); return addTier(db, { ...req, actorWorkerId: w.workerId, deviceId }); },
      IPC_CHANNELS_S7.PRICING_TIER_ADD,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S7.PRICING_TIER_UPDATE,
    wrap<PricingTierUpdateRequest, PricingTierSimpleResponse>(
      (req) => {
        const w = requireWorker();
        updateTier(db, { ...req, actorWorkerId: w.workerId, deviceId });
        return { ok: true };
      },
      IPC_CHANNELS_S7.PRICING_TIER_UPDATE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S7.PRICING_TIER_DEACTIVATE,
    wrap<PricingTierIdRequest, PricingTierSimpleResponse>(
      (req) => {
        const w = requireWorker();
        deactivateTier(db, req.tierId, w.workerId, deviceId);
        return { ok: true };
      },
      IPC_CHANNELS_S7.PRICING_TIER_DEACTIVATE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S7.PRICING_TIER_REACTIVATE,
    wrap<PricingTierIdRequest, PricingTierSimpleResponse>(
      (req) => {
        const w = requireWorker();
        reactivateTier(db, req.tierId, w.workerId, deviceId);
        return { ok: true };
      },
      IPC_CHANNELS_S7.PRICING_TIER_REACTIVATE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S7.PRICING_TIER_GET_BEST,
    wrap<PricingTierGetBestRequest, PricingTierGetBestResponse>(
      (req) => {
        requireWorker();
        return { tier: bestTierFor(db, req.productId, req.channel, req.quantity, req.unitId ?? null) };
      },
      IPC_CHANNELS_S7.PRICING_TIER_GET_BEST,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S7.SALE_GET_LINES,
    wrap<SaleGetLinesRequest, SaleGetLinesResponse>(
      (req) => { requireWorker(); return getSaleWithLines(db, req.saleId); },
      IPC_CHANNELS_S7.SALE_GET_LINES,
    ),
  );
}

// ============================================================================
// Session 8 channels (customer credit + debt tracking)
// ============================================================================

import {
  IPC_CHANNELS_S8,
  type CustomerAgingSummaryResponse,
  type CustomerListByOutstandingRequest, type CustomerListByOutstandingResponse,
  type CustomerOpenSalesRequest, type CustomerOpenSalesResponse,
  type CustomerOverviewRequest, type CustomerOverviewResponse,
  type CustomerReconcileRequest, type CustomerReconcileResponse,
  type CustomerRecordPaymentRequest, type CustomerRecordPaymentResponse,
  type DebtCollectionGetRequest, type DebtCollectionGetResponse,
  type DebtCollectionQueueRequest, type DebtCollectionQueueResponse,
  type DebtFollowupRecordRequest, type DebtFollowupRecordResponse,
  type DebtSimpleResponse, type DebtStatusSetRequest,
  type PaymentPromiseUpdateRequest,
  type CustomerActivityList, type CustomerProductInsights, type CustomerProductInsightsRequest,
  type DebtChaseList, type DebtReminderRequest, type DebtReminderPreview,
  type DebtReminderSendRequest, type DebtReminderSendResponse,
  type DebtReminderTemplateResponse, type DebtReminderTemplateSetRequest,
} from '../../shared/types/ipc.js';
import { getCustomerProductInsights, listCustomerActivity } from '../services/customerActivity.js';
import {
  getAgingSummary, getCustomerOverview, listCustomersByOutstanding,
  listOpenSalesForCustomer, recordCustomerPayment, reconcileCustomerBalance,
} from '../services/customerCredit.js';
import {
  buildReminder, DEFAULT_REMINDER_TEMPLATE, getCustomerDebtCollection, getReminderTemplate,
  listDebtChaseList, listDebtCollectionQueue, recordDebtFollowUp, recordReminderSent,
  setReminderTemplate, setSaleDebtStatus, updatePaymentPromiseStatus,
} from '../services/debtCollection.js';

export function registerSession8Handlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
  host: { openExternal?: (url: string) => Promise<void> } = {},
): void {
  // Reminder links open on the shop PC only; a phone on the LAN opens its own.
  const onShopPc = () => !requestSession.getStore() && !!host.openExternal;
  ipcMain.handle(IPC_CHANNELS_S8.CUSTOMER_OVERVIEW,
    wrap<CustomerOverviewRequest, CustomerOverviewResponse>(
      (req) => { requireWorker(); return getCustomerOverview(db, req.customerId); },
      IPC_CHANNELS_S8.CUSTOMER_OVERVIEW,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.CUSTOMER_OPEN_SALES,
    wrap<CustomerOpenSalesRequest, CustomerOpenSalesResponse>(
      (req) => { requireWorker(); return { sales: listOpenSalesForCustomer(db, req.customerId) }; },
      IPC_CHANNELS_S8.CUSTOMER_OPEN_SALES,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.CUSTOMER_RECORD_PAYMENT,
    wrap<CustomerRecordPaymentRequest, CustomerRecordPaymentResponse>(
      (req) => {
        const w = requireWorker();
        // The service works out whose drawer cash went into; a client can't name one.
        return recordCustomerPayment(db, { ...req, shiftId: null, workerId: w.workerId, deviceId });
      },
      IPC_CHANNELS_S8.CUSTOMER_RECORD_PAYMENT,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.CUSTOMER_LIST_BY_OUTSTANDING,
    wrap<CustomerListByOutstandingRequest, CustomerListByOutstandingResponse>(
      (req) => { requireWorker(); return { customers: listCustomersByOutstanding(db, req ?? {}) }; },
      IPC_CHANNELS_S8.CUSTOMER_LIST_BY_OUTSTANDING,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.CUSTOMER_AGING_SUMMARY,
    wrap<unknown, CustomerAgingSummaryResponse>(
      () => { requireWorker(); return getAgingSummary(db); },
      IPC_CHANNELS_S8.CUSTOMER_AGING_SUMMARY,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.CUSTOMER_RECONCILE,
    wrap<CustomerReconcileRequest, CustomerReconcileResponse>(
      (req) => {
        const w = requireWorker();
        return reconcileCustomerBalance(db, req.customerId, {
          actorWorkerId: w.workerId,
          deviceId: currentDeviceId(deviceId),
        });
      },
      IPC_CHANNELS_S8.CUSTOMER_RECONCILE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.CUSTOMER_ACTIVITY_LIST,
    wrap<unknown, CustomerActivityList>(
      () => { requireWorker(); return listCustomerActivity(db); },
      IPC_CHANNELS_S8.CUSTOMER_ACTIVITY_LIST,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.CUSTOMER_PRODUCT_INSIGHTS,
    wrap<CustomerProductInsightsRequest, CustomerProductInsights>(
      (req) => { requireWorker(); return getCustomerProductInsights(db, req.customerId, { days: req.days ?? null }); },
      IPC_CHANNELS_S8.CUSTOMER_PRODUCT_INSIGHTS,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.DEBT_COLLECTION_GET,
    wrap<DebtCollectionGetRequest, DebtCollectionGetResponse>(
      (req) => { requireWorker(); return getCustomerDebtCollection(db, req.customerId); },
      IPC_CHANNELS_S8.DEBT_COLLECTION_GET,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.DEBT_COLLECTION_QUEUE,
    wrap<DebtCollectionQueueRequest, DebtCollectionQueueResponse>(
      (req) => {
        requireWorker();
        return { rows: listDebtCollectionQueue(db, req ?? {}) };
      },
      IPC_CHANNELS_S8.DEBT_COLLECTION_QUEUE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.DEBT_FOLLOWUP_RECORD,
    wrap<DebtFollowupRecordRequest, DebtFollowupRecordResponse>(
      (req) => {
        const w = requireWorker();
        return recordDebtFollowUp(db, { ...req, workerId: w.workerId, deviceId });
      },
      IPC_CHANNELS_S8.DEBT_FOLLOWUP_RECORD,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.DEBT_STATUS_SET,
    wrap<DebtStatusSetRequest, DebtSimpleResponse>(
      (req) => {
        const w = requireWorker();
        setSaleDebtStatus(db, { ...req, workerId: w.workerId, deviceId });
        return { ok: true };
      },
      IPC_CHANNELS_S8.DEBT_STATUS_SET,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.PAYMENT_PROMISE_UPDATE,
    wrap<PaymentPromiseUpdateRequest, DebtSimpleResponse>(
      (req) => {
        const w = requireWorker();
        updatePaymentPromiseStatus(db, { ...req, workerId: w.workerId, deviceId });
        return { ok: true };
      },
      IPC_CHANNELS_S8.PAYMENT_PROMISE_UPDATE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.DEBT_CHASE_LIST,
    wrap<unknown, DebtChaseList>(
      () => { requireWorker(); return listDebtChaseList(db, currentDeviceId(deviceId)); },
      IPC_CHANNELS_S8.DEBT_CHASE_LIST,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.DEBT_REMINDER_PREVIEW,
    wrap<DebtReminderRequest, DebtReminderPreview>(
      (req) => {
        requireWorker();
        const { payBy: _payBy, ...preview } = buildReminder(db, req.customerId);
        return { ...preview, canOpenOnHost: onShopPc() };
      },
      IPC_CHANNELS_S8.DEBT_REMINDER_PREVIEW,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.DEBT_REMINDER_SEND,
    wrap<DebtReminderSendRequest, DebtReminderSendResponse>(
      async (req) => {
        const w = requireWorker();
        const sent = recordReminderSent(db, {
          customerId: req.customerId, channel: req.channel, workerId: w.workerId, deviceId: currentDeviceId(deviceId),
        });
        // The URL is built in main from the customer's stored number: only wa.me or sms: ever opens.
        const opened = onShopPc();
        if (opened) await host.openExternal!(sent.url);
        return { followupId: sent.followupId, opened, nextFollowUpAt: sent.nextFollowUpAt };
      },
      IPC_CHANNELS_S8.DEBT_REMINDER_SEND,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.DEBT_REMINDER_TEMPLATE_GET,
    wrap<unknown, DebtReminderTemplateResponse>(
      () => { requireWorker(); return { template: getReminderTemplate(db), defaultTemplate: DEFAULT_REMINDER_TEMPLATE }; },
      IPC_CHANNELS_S8.DEBT_REMINDER_TEMPLATE_GET,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S8.DEBT_REMINDER_TEMPLATE_SET,
    wrap<DebtReminderTemplateSetRequest, DebtReminderTemplateResponse>(
      (req) => {
        const w = requireOwnerOrFounder('change the reminder message');
        const template = setReminderTemplate(db, {
          template: req?.template ?? null, workerId: w.workerId, deviceId: currentDeviceId(deviceId),
        });
        return { template, defaultTemplate: DEFAULT_REMINDER_TEMPLATE };
      },
      IPC_CHANNELS_S8.DEBT_REMINDER_TEMPLATE_SET,
    ),
  );
}

// ============================================================================
// Session 9b channels (product units UI surface)
// ============================================================================

import {
  IPC_CHANNELS_S9,
  type ProductUnitAddRequest, type ProductUnitAddResponse,
  type ProductUnitIdRequest, type ProductUnitListRequest, type ProductUnitListResponse,
  type ProductUnitSimpleResponse, type ProductUnitUpdateRequest,
} from '../../shared/types/ipc.js';
import {
  addUnit, deactivateUnit, listUnitsForProduct, reactivateUnit, updateUnit,
} from '../services/productUnits.js';

export function registerSession9Handlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S9.PRODUCT_UNIT_LIST_FOR_PRODUCT,
    wrap<ProductUnitListRequest, ProductUnitListResponse>(
      (req) => {
        requireWorker();
        return { units: listUnitsForProduct(db, req.productId, { activeOnly: req.activeOnly }) };
      },
      IPC_CHANNELS_S9.PRODUCT_UNIT_LIST_FOR_PRODUCT,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S9.PRODUCT_UNIT_ADD,
    wrap<ProductUnitAddRequest, ProductUnitAddResponse>(
      (req) => { const w = requireWorker(); return addUnit(db, { ...req, actorWorkerId: w.workerId, deviceId }); },
      IPC_CHANNELS_S9.PRODUCT_UNIT_ADD,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S9.PRODUCT_UNIT_UPDATE,
    wrap<ProductUnitUpdateRequest, ProductUnitSimpleResponse>(
      (req) => {
        const w = requireWorker();
        updateUnit(db, { ...req, actorWorkerId: w.workerId, deviceId });
        return { ok: true };
      },
      IPC_CHANNELS_S9.PRODUCT_UNIT_UPDATE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S9.PRODUCT_UNIT_DEACTIVATE,
    wrap<ProductUnitIdRequest, ProductUnitSimpleResponse>(
      (req) => {
        const w = requireWorker();
        deactivateUnit(db, req.unitId, w.workerId, deviceId);
        return { ok: true };
      },
      IPC_CHANNELS_S9.PRODUCT_UNIT_DEACTIVATE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S9.PRODUCT_UNIT_REACTIVATE,
    wrap<ProductUnitIdRequest, ProductUnitSimpleResponse>(
      (req) => {
        const w = requireWorker();
        reactivateUnit(db, req.unitId, w.workerId, deviceId);
        return { ok: true };
      },
      IPC_CHANNELS_S9.PRODUCT_UNIT_REACTIVATE,
    ),
  );
}

// --- Session 11: first-run setup ------------------------------------------

import { assertSalesAllowed } from '../services/activation.js';
import { createFirstOwner, needsOwnerSetup } from '../services/setup.js';
import { isLedgerActive, startBooksForNewShop, tradingHistory } from '../services/ledger.js';
import {
  IPC_CHANNELS_S11,
  type SetupBooksOptionsResponse,
  type SetupCreateOwnerRequest, type SetupCreateOwnerResponse,
  type SetupNeedsOwnerResponse,
  type SetupStartBooksRequest, type SetupStartBooksResponse,
} from '../../shared/types/ipc.js';

export function registerSession11Handlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S11.SETUP_NEEDS_OWNER,
    wrap<void, SetupNeedsOwnerResponse>(
      () => ({ needsOwner: needsOwnerSetup(db) }),
      IPC_CHANNELS_S11.SETUP_NEEDS_OWNER,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_S11.SETUP_CREATE_OWNER,
    wrap<SetupCreateOwnerRequest, SetupCreateOwnerResponse>(
      (req) => {
        const { workerId, recoveryCode } = createFirstOwner(db, { ...req, deviceId });
        // Auto-login the new OWNER so the wizard hands them straight to the
        // open-shift screen.
        _setSession({ workerId, fullName: req.fullName.trim(), role: 'OWNER' });
        return { workerId, fullName: req.fullName.trim(), role: 'OWNER', recoveryCode };
      },
      IPC_CHANNELS_S11.SETUP_CREATE_OWNER,
    ),
  );

  // Straight after the first owner exists: start the books with whatever
  // money the shop opens with, so its reports are real from the first sale.
  ipcMain.handle(IPC_CHANNELS_S11.SETUP_BOOKS_OPTIONS,
    wrap<void, SetupBooksOptionsResponse>(
      () => {
        const w = requireWorker();
        if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
          throw new Error('Only OWNER or FOUNDER can start the books.');
        }
        const history = tradingHistory(db);
        const reason = isLedgerActive(db)
          ? 'The books are already running.'
          : history.length > 0
            ? `This shop already has ${history.join(', ')}. Start the books from Reports → Owner Summary.`
            : null;
        return {
          canStart: reason == null,
          reason,
          bankInUse: getPaymentSettings(db).bankInUse,
          accounts: listFinancialAccounts(db).filter((account) => !account.inTransit).map((account) => ({
            id: account.id, name: account.name, kind: account.kind,
          })),
        };
      },
      IPC_CHANNELS_S11.SETUP_BOOKS_OPTIONS,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_S11.SETUP_START_BOOKS,
    wrap<SetupStartBooksRequest, SetupStartBooksResponse>(
      (req) => {
        const w = requireWorker();
        const started = startBooksForNewShop(db, {
          startingMoney: req.startingMoney,
          actorWorkerId: w.workerId,
          deviceId,
        });
        const before = getPaymentSettings(db);
        if (before.bankInUse !== req.bankInUse) {
          const after = setPaymentSettings(db, { bankInUse: req.bankInUse });
          logAudit(db, {
            workerId: w.workerId,
            action: 'PAYMENT_SETTINGS_CHANGED',
            entityType: 'device_config',
            entityId: 'payments',
            beforeValue: before,
            afterValue: after,
            deviceId,
          });
        }
        return { cutoverDate: started.cutoverDate, openingEquityPesewas: started.openingEquityPesewas };
      },
      IPC_CHANNELS_S11.SETUP_START_BOOKS,
    ),
  );
}

// --- Session 11: suppliers admin ------------------------------------------

import {
  IPC_CHANNELS_S11_SUP,
  type SupplierAddRequest, type SupplierAddResponse,
  type SupplierAdminListResponse,
  type SupplierIdRequest, type SupplierSimpleResponse,
  type SupplierUpdateRequest,
} from '../../shared/types/ipc.js';
import {
  addSupplier, deactivateSupplier, listSuppliersForAdmin,
  reactivateSupplier, updateSupplier,
} from '../services/suppliersAdmin.js';

export function registerSession11SuppliersHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S11_SUP.SUPPLIER_ADMIN_LIST,
    wrap<void, SupplierAdminListResponse>(
      () => { requireWorker(); return { suppliers: listSuppliersForAdmin(db) }; },
      IPC_CHANNELS_S11_SUP.SUPPLIER_ADMIN_LIST,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S11_SUP.SUPPLIER_ADD,
    wrap<SupplierAddRequest, SupplierAddResponse>(
      (req) => { const w = requireWorker(); return addSupplier(db, { ...req, actorWorkerId: w.workerId, deviceId }); },
      IPC_CHANNELS_S11_SUP.SUPPLIER_ADD,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S11_SUP.SUPPLIER_UPDATE,
    wrap<SupplierUpdateRequest, SupplierSimpleResponse>(
      (req) => {
        const w = requireWorker();
        updateSupplier(db, { ...req, actorWorkerId: w.workerId, deviceId });
        return { ok: true };
      },
      IPC_CHANNELS_S11_SUP.SUPPLIER_UPDATE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S11_SUP.SUPPLIER_DEACTIVATE,
    wrap<SupplierIdRequest, SupplierSimpleResponse>(
      (req) => {
        const w = requireWorker();
        deactivateSupplier(db, req.supplierId, w.workerId, deviceId);
        return { ok: true };
      },
      IPC_CHANNELS_S11_SUP.SUPPLIER_DEACTIVATE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S11_SUP.SUPPLIER_REACTIVATE,
    wrap<SupplierIdRequest, SupplierSimpleResponse>(
      (req) => {
        const w = requireWorker();
        reactivateSupplier(db, req.supplierId, w.workerId, deviceId);
        return { ok: true };
      },
      IPC_CHANNELS_S11_SUP.SUPPLIER_REACTIVATE,
    ),
  );
}

// --- Session 12: audit log viewer -----------------------------------------

import {
  IPC_CHANNELS_S12_AUDIT,
  type AuditListActionsResponse, type AuditListEntityTypesResponse,
  type AuditListRequest, type AuditListResponse,
} from '../../shared/types/ipc.js';
import {
  listAuditDistinctActions, listAuditDistinctEntityTypes, listAuditEntries,
} from '../services/auditQuery.js';

export function registerSession12AuditHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  _deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S12_AUDIT.AUDIT_LIST,
    wrap<AuditListRequest, AuditListResponse>(
      (req) => {
        const w = requireWorker();
        return listAuditEntries(db, w.workerId, req);
      },
      IPC_CHANNELS_S12_AUDIT.AUDIT_LIST,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S12_AUDIT.AUDIT_LIST_ACTIONS,
    wrap<void, AuditListActionsResponse>(
      () => {
        const w = requireWorker();
        return { actions: listAuditDistinctActions(db, w.workerId) };
      },
      IPC_CHANNELS_S12_AUDIT.AUDIT_LIST_ACTIONS,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S12_AUDIT.AUDIT_LIST_ENTITY_TYPES,
    wrap<void, AuditListEntityTypesResponse>(
      () => {
        const w = requireWorker();
        return { entityTypes: listAuditDistinctEntityTypes(db, w.workerId) };
      },
      IPC_CHANNELS_S12_AUDIT.AUDIT_LIST_ENTITY_TYPES,
    ),
  );
}

// --- Session 12: breakage photo review -----------------------------------

import {
  IPC_CHANNELS_S12_BREAK,
  type BreakagePhotoRequest, type BreakagePhotoResponse,
  type BreakageReviewCausesResponse,
  type BreakageReviewListRequest, type BreakageReviewListResponse,
} from '../../shared/types/ipc.js';
import {
  listBreakageDistinctCauses, listBreakageForReview,
} from '../services/breakage.js';
import { readPhotoAsDataUri } from '../db/photos.js';

export function registerSession12BreakageHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  _deviceId: string,
  app: import('electron').App,
): void {
  ipcMain.handle(IPC_CHANNELS_S12_BREAK.BREAKAGE_REVIEW_LIST,
    wrap<BreakageReviewListRequest, BreakageReviewListResponse>(
      (req) => {
        const w = requireWorker();
        return listBreakageForReview(db, w.workerId, req);
      },
      IPC_CHANNELS_S12_BREAK.BREAKAGE_REVIEW_LIST,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S12_BREAK.BREAKAGE_REVIEW_CAUSES,
    wrap<void, BreakageReviewCausesResponse>(
      () => {
        const w = requireWorker();
        return { causes: listBreakageDistinctCauses(db, w.workerId) };
      },
      IPC_CHANNELS_S12_BREAK.BREAKAGE_REVIEW_CAUSES,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S12_BREAK.BREAKAGE_PHOTO_DATA,
    wrap<BreakagePhotoRequest, BreakagePhotoResponse>(
      (req) => {
        requireWorker();
        const result = readPhotoAsDataUri(app.getPath('userData'), req.relativePath);
        if (!result) return { found: false };
        return { found: true, dataUri: result.dataUri, bytes: result.bytes };
      },
      IPC_CHANNELS_S12_BREAK.BREAKAGE_PHOTO_DATA,
    ),
  );
}

// --- Session 12: pending receipt reprints --------------------------------

import {
  IPC_CHANNELS_S12_REPRINT,
  type ReprintDiscardRequest, type ReprintListResponse,
  type ReprintPendingCountResponse,
  type ReprintRetryRequest, type ReprintRetryResponse,
  type ReprintSimpleResponse,
} from '../../shared/types/ipc.js';
import {
  buildSaleReceiptForReprint, discardReprint, listPendingReprints,
  markReprintResolved, pendingReprintCount,
} from '../services/reprintQueue.js';
import { getPrinter } from '../printer/printer.js';

export function registerSession12ReprintHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S12_REPRINT.REPRINT_LIST,
    wrap<void, ReprintListResponse>(
      () => {
        const w = requireWorker();
        return { reprints: listPendingReprints(db, w.workerId) };
      },
      IPC_CHANNELS_S12_REPRINT.REPRINT_LIST,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_S12_REPRINT.REPRINT_RETRY,
    wrap<ReprintRetryRequest, ReprintRetryResponse>(
      async (req) => {
        const w = requireWorker();
        // Locate the queued reprint to fetch its sale_id.
        const row = db.prepare(
          'SELECT sale_id, station_id, resolved_at FROM pending_receipt_reprints WHERE id = ?',
        ).get(req.reprintId) as
          { sale_id: string; station_id: string; resolved_at: string | null } | undefined;
        if (!row) throw new Error(`reprint ${req.reprintId} not found`);
        if (row.resolved_at) throw new Error('reprint already resolved');

        const receipt = buildSaleReceiptForReprint(db, row.sale_id);
        if (!receipt) throw new Error(`sale ${row.sale_id} not found`);

        // Retry on the SAME station it failed at, so a door-sale receipt
        // doesn't surface at the counter (and vice versa).
        const printer = getPrinter(row.station_id === 'door' ? 'door' : 'counter');
        const result = await printer.print(receipt);
        if (result.ok) {
          markReprintResolved(db, req.reprintId, 'manual reprint succeeded', w.workerId, deviceId);
          return { ok: true, printed: true };
        }
        return { ok: false, printed: false, error: `${result.reason}: ${result.message}` };
      },
      IPC_CHANNELS_S12_REPRINT.REPRINT_RETRY,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_S12_REPRINT.REPRINT_DISCARD,
    wrap<ReprintDiscardRequest, ReprintSimpleResponse>(
      (req) => {
        const w = requireWorker();
        discardReprint(db, req.reprintId, req.reason, w.workerId, deviceId);
        return { ok: true };
      },
      IPC_CHANNELS_S12_REPRINT.REPRINT_DISCARD,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_S12_REPRINT.REPRINT_PENDING_COUNT,
    wrap<void, ReprintPendingCountResponse>(
      () => {
        requireWorker();
        return { count: pendingReprintCount(db) };
      },
      IPC_CHANNELS_S12_REPRINT.REPRINT_PENDING_COUNT,
    ),
  );
}

// --- Session 12: stock movement history -----------------------------------

import {
  IPC_CHANNELS_S12_STOCK,
  type StockHistoryRequest, type StockHistoryResponse,
} from '../../shared/types/ipc.js';
import { listStockHistoryForProduct } from '../services/stockHistory.js';

export function registerSession12StockHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  _deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S12_STOCK.STOCK_HISTORY_FOR_PRODUCT,
    wrap<StockHistoryRequest, StockHistoryResponse>(
      (req) => {
        const w = requireWorker();
        return listStockHistoryForProduct(db, w.workerId, req.productId, req.limit);
      },
      IPC_CHANNELS_S12_STOCK.STOCK_HISTORY_FOR_PRODUCT,
    ),
  );
}

// --- Session 14: on-demand receipt reprint --------------------------------

import {
  IPC_CHANNELS_S14_REPRINT,
  type SaleReprintRequest, type SaleReprintResponse,
  type SaleGetReceiptRequest, type SaleGetReceiptResponse,
} from '../../shared/types/ipc.js';

export function registerSession14ReprintHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S14_REPRINT.SALE_REPRINT_RECEIPT,
    wrap<SaleReprintRequest, SaleReprintResponse>(
      async (req) => {
        const w = requireWorker();
        // Seniors only, except a cashier's first copy of their own sale when
        // printing is manual (receiptPrintRefusal).
        const refusal = receiptPrintRefusal(db, req.saleId, w);
        if (refusal) throw new Error(refusal);

        const receipt = buildSaleReceiptForReprint(db, req.saleId);
        if (!receipt) throw new Error(`sale ${req.saleId} not found`);

        // On-demand reprint prints where the request came from: a phone
        // reprints at the door, the desktop at the counter.
        const printer = getPrinter(currentStation());
        const result = await printer.print(receipt);

        // Audit every reprint regardless of outcome — this is a forensic surface.
        logAudit(db, {
          workerId: w.workerId,
          action: 'RECEIPT_REPRINTED_ON_DEMAND',
          entityType: 'sales',
          entityId: req.saleId,
          afterValue: { printed: result.ok, error: result.ok ? null : result.message },
          deviceId,
        });

        if (result.ok) return { ok: true, printed: true };
        return { ok: false, printed: false, error: `${result.reason}: ${result.message}` };
      },
      IPC_CHANNELS_S14_REPRINT.SALE_REPRINT_RECEIPT,
    ),
  );

  // Read-only receipt fetch — used by the customer-detail screen to show the
  // line items behind a credit sale, and by any "Print again" flow that wants
  // to render the receipt in the renderer (OS print dialog) rather than fire
  // the thermal printer. Available to any logged-in worker.
  ipcMain.handle(IPC_CHANNELS_S14_REPRINT.SALE_GET_RECEIPT,
    wrap<SaleGetReceiptRequest, SaleGetReceiptResponse>(
      (req) => {
        requireWorker();
        const receipt = buildSaleReceiptForReprint(db, req.saleId);
        if (!receipt) throw new Error(`sale ${req.saleId} not found`);
        const voidRequest = db.prepare(
          `SELECT vr.status, vr.reason, vr.requested_at AS requestedAt,
                  requester.full_name AS requesterName,
                  reviewer.full_name AS reviewerName,
                  vr.reviewed_at AS reviewedAt, vr.review_note AS reviewNote
             FROM sale_void_requests vr
             JOIN workers requester ON requester.id = vr.requested_by
             LEFT JOIN workers reviewer ON reviewer.id = vr.reviewed_by
            WHERE vr.sale_id = ?
            ORDER BY vr.requested_at DESC, vr.id DESC LIMIT 1`,
        ).get(req.saleId) as SaleGetReceiptResponse['voidRequest'];

        // Was the sale on credit at all? If not, there's no "outstanding"
        // concept — the till took payment at sale time and that's the end
        // of it. customer_payment_allocations is only populated for
        // credit-debt payoffs, so its absence isn't evidence of unpaid
        // money on a cash sale.
        const flags = db.prepare(
          'SELECT is_credit FROM sales WHERE id = ?'
        ).get(req.saleId) as { is_credit: number } | undefined;
        if (!flags || flags.is_credit === 0) {
          return {
            receipt,
            voidRequest: voidRequest ?? null,
            amountOutstandingPesewas: null,
            amountPaidPesewas: receipt.totalPesewas,
          };
        }

        // Credit sale: combine any cash/MoMo portion taken at sale time
        // (sale_payments where method != 'CREDIT') with later allocations.
        const tenderRow = db.prepare(
          `SELECT COALESCE(SUM(amount_pesewas), 0) AS paid
             FROM sale_payments
            WHERE sale_id = ? AND payment_method != 'CREDIT'`
        ).get(req.saleId) as { paid: number };
        const allocRow = db.prepare(
          `SELECT COALESCE(SUM(amount_pesewas), 0) AS paid
             FROM customer_payment_allocations
            WHERE sale_id = ?`
        ).get(req.saleId) as { paid: number };
        const amountPaidPesewas = tenderRow.paid + allocRow.paid;
        const amountOutstandingPesewas = Math.max(0, receipt.totalPesewas - amountPaidPesewas);
        return { receipt, voidRequest: voidRequest ?? null, amountOutstandingPesewas, amountPaidPesewas };
      },
      IPC_CHANNELS_S14_REPRINT.SALE_GET_RECEIPT,
    ),
  );
}

// --- Session 15: period close --------------------------------------------

import {
  IPC_CHANNELS_S15_PERIOD,
  type PeriodGetActiveCloseRequest, type PeriodGetActiveCloseResponse,
  type PeriodListClosesResponse,
  type PeriodCloseOpenShiftRequest, type PeriodCloseOpenShiftResponse,
  type PeriodListOpenShiftsRequest, type PeriodListOpenShiftsResponse,
  type PeriodReopenRequest, type PeriodReopenResponse,
  type PeriodSealRequest, type PeriodSealResponse,
} from '../../shared/types/ipc.js';
import {
  getActiveClose, listClosesForLocation, reopenDay, sealDay,
} from '../services/periods.js';

export function registerSession15PeriodHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S15_PERIOD.PERIOD_GET_ACTIVE_CLOSE,
    wrap<PeriodGetActiveCloseRequest, PeriodGetActiveCloseResponse>(
      (req) => {
        requireWorker();
        return { close: getActiveClose(db, DEFAULT_LOCATION_ID, req.businessDate) };
      },
      IPC_CHANNELS_S15_PERIOD.PERIOD_GET_ACTIVE_CLOSE,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S15_PERIOD.PERIOD_LIST_CLOSES,
    wrap<void, PeriodListClosesResponse>(
      () => {
        requireWorker();
        return { closes: listClosesForLocation(db, DEFAULT_LOCATION_ID) };
      },
      IPC_CHANNELS_S15_PERIOD.PERIOD_LIST_CLOSES,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S15_PERIOD.PERIOD_SEAL,
    wrap<PeriodSealRequest, PeriodSealResponse>(
      (req) => {
        const w = requireWorker();
        return sealDay(db, {
          locationId: DEFAULT_LOCATION_ID,
          businessDate: req.businessDate,
          actorWorkerId: w.workerId, deviceId,
        });
      },
      IPC_CHANNELS_S15_PERIOD.PERIOD_SEAL,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S15_PERIOD.PERIOD_REOPEN,
    wrap<PeriodReopenRequest, PeriodReopenResponse>(
      (req) => {
        const w = requireWorker();
        return reopenDay(db, {
          locationId: DEFAULT_LOCATION_ID,
          businessDate: req.businessDate,
          reason: req.reason,
          actorWorkerId: w.workerId, deviceId,
        });
      },
      IPC_CHANNELS_S15_PERIOD.PERIOD_REOPEN,
    ),
  );

  // Sealing refuses while a shift is open, because an open shift means no
  // blind count has happened yet. These two let an OWNER do that count
  // themselves — the cashier may be long gone — rather than letting the seal
  // skip it, which would throw the control away.
  ipcMain.handle(IPC_CHANNELS_S15_PERIOD.PERIOD_LIST_OPEN_SHIFTS,
    wrap<PeriodListOpenShiftsRequest, PeriodListOpenShiftsResponse>(
      (req) => {
        requireWorker();
        return { shifts: listOpenShiftsOnOrBefore(db, DEFAULT_LOCATION_ID, req.businessDate) };
      },
      IPC_CHANNELS_S15_PERIOD.PERIOD_LIST_OPEN_SHIFTS,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S15_PERIOD.PERIOD_CLOSE_OPEN_SHIFT,
    wrap<PeriodCloseOpenShiftRequest, PeriodCloseOpenShiftResponse>(
      (req) => {
        const w = requireWorker();
        const closed = ownerCloseShift(db, {
          shiftId: req.shiftId,
          countedPesewas: req.countedPesewas,
          reason: req.reason,
          actorWorkerId: w.workerId,
          deviceId,
        });
        return {
          shiftId: closed.shiftId,
          countedPesewas: closed.countedPesewas,
          expectedPesewas: closed.expectedPesewas,
          variancePesewas: closed.variancePesewas,
        };
      },
      IPC_CHANNELS_S15_PERIOD.PERIOD_CLOSE_OPEN_SHIFT,
    ),
  );
}

// --- Session 15: exception reports ---------------------------------------

import {
  IPC_CHANNELS_S15_EXC,
  type ExcDateRangeRequest,
  type ExcDiscountsByCashierResponse, type ExcLargeDiscountsResponse,
  type ExcNegativeStockRequest, type ExcNegativeStockResponse,
  type ExcPostSaleEditsResponse, type ExcRepeatedSkuVoidsResponse,
  type ExcUnderpricedLinesResponse, type ExcVoidsByCashierResponse,
} from '../../shared/types/ipc.js';
import {
  discountsByCashier, largeDiscounts, negativeStock, postSaleEdits,
  repeatedSkuVoids, underpricedLines, voidsByCashier,
} from '../services/exceptionReports.js';

export function registerSession15ExcHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  _deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S15_EXC.EXC_VOIDS_BY_CASHIER,
    wrap<ExcDateRangeRequest, ExcVoidsByCashierResponse>(
      (req) => { const w = requireWorker(); return { rows: voidsByCashier(db, w.workerId, req.fromDate, req.toDate) }; },
      IPC_CHANNELS_S15_EXC.EXC_VOIDS_BY_CASHIER,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S15_EXC.EXC_DISCOUNTS_BY_CASHIER,
    wrap<ExcDateRangeRequest, ExcDiscountsByCashierResponse>(
      (req) => { const w = requireWorker(); return { rows: discountsByCashier(db, w.workerId, req.fromDate, req.toDate) }; },
      IPC_CHANNELS_S15_EXC.EXC_DISCOUNTS_BY_CASHIER,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S15_EXC.EXC_POST_SALE_EDITS,
    wrap<ExcDateRangeRequest, ExcPostSaleEditsResponse>(
      (req) => { const w = requireWorker(); return { rows: postSaleEdits(db, w.workerId, req.fromDate, req.toDate) }; },
      IPC_CHANNELS_S15_EXC.EXC_POST_SALE_EDITS,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S15_EXC.EXC_REPEATED_SKU_VOIDS,
    wrap<ExcDateRangeRequest, ExcRepeatedSkuVoidsResponse>(
      (req) => { const w = requireWorker(); return { rows: repeatedSkuVoids(db, w.workerId, req.fromDate, req.toDate) }; },
      IPC_CHANNELS_S15_EXC.EXC_REPEATED_SKU_VOIDS,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S15_EXC.EXC_LARGE_DISCOUNTS,
    wrap<ExcDateRangeRequest, ExcLargeDiscountsResponse>(
      (req) => { const w = requireWorker(); return { rows: largeDiscounts(db, w.workerId, req.fromDate, req.toDate) }; },
      IPC_CHANNELS_S15_EXC.EXC_LARGE_DISCOUNTS,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S15_EXC.EXC_UNDERPRICED_LINES,
    wrap<ExcDateRangeRequest, ExcUnderpricedLinesResponse>(
      (req) => { const w = requireWorker(); return { rows: underpricedLines(db, w.workerId, req.fromDate, req.toDate) }; },
      IPC_CHANNELS_S15_EXC.EXC_UNDERPRICED_LINES,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S15_EXC.EXC_NEGATIVE_STOCK,
    wrap<ExcNegativeStockRequest, ExcNegativeStockResponse>(
      (req) => { const w = requireWorker(); return { rows: negativeStock(db, w.workerId, req?.locationId) }; },
      IPC_CHANNELS_S15_EXC.EXC_NEGATIVE_STOCK,
    ),
  );
}

// --- Session 16: reorder PO suggestions ----------------------------------

import {
  IPC_CHANNELS_S16_REORDER,
  type ReorderCreateDraftPORequest, type ReorderCreateDraftPOResponse,
  type ReorderListDraftsResponse,
  type ReorderSuggestRequest, type ReorderSuggestResponse,
} from '../../shared/types/ipc.js';
import {
  createDraftPO, listDraftPOs, suggestReorders,
} from '../services/reorderSuggestions.js';

export function registerSession16ReorderHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_S16_REORDER.REORDER_SUGGEST,
    wrap<ReorderSuggestRequest, ReorderSuggestResponse>(
      (req) => {
        const w = requireWorker();
        const supplierId = Object.prototype.hasOwnProperty.call(req, 'supplierId')
          ? req.supplierId : undefined;
        return {
          suggestions: suggestReorders(db, {
            locationId: DEFAULT_LOCATION_ID,
            supplierId,
            safetyMultiplier: req.safetyMultiplier,
            actorWorkerId: w.workerId,
          }),
        };
      },
      IPC_CHANNELS_S16_REORDER.REORDER_SUGGEST,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S16_REORDER.REORDER_CREATE_DRAFT_PO,
    wrap<ReorderCreateDraftPORequest, ReorderCreateDraftPOResponse>(
      (req) => {
        const w = requireWorker();
        return createDraftPO(db, {
          supplierId: req.supplierId,
          locationId: DEFAULT_LOCATION_ID,
          lines: req.lines,
          notes: req.notes,
          expectedDeliveryDate: req.expectedDeliveryDate,
          actorWorkerId: w.workerId, deviceId,
        });
      },
      IPC_CHANNELS_S16_REORDER.REORDER_CREATE_DRAFT_PO,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S16_REORDER.REORDER_LIST_DRAFTS,
    wrap<void, ReorderListDraftsResponse>(
      () => {
        const w = requireWorker();
        return { drafts: listDraftPOs(db, w.workerId, DEFAULT_LOCATION_ID) };
      },
      IPC_CHANNELS_S16_REORDER.REORDER_LIST_DRAFTS,
    ),
  );
}

// --- Session 17: petty cash expenses -------------------------------------

import {
  IPC_CHANNELS_S17_EXPENSES,
  type ExpenseListForShiftResponse, type ExpenseRecordRequest, type ExpenseRecordResponse,
  type ExpenseTotalsForShiftResponse,
} from '../../shared/types/ipc.js';
import {
  expenseTotalsForShift, listExpensesForShift, recordExpense,
  EXPENSE_PHOTO_THRESHOLD_PESEWAS, EXPENSE_SUPERVISOR_THRESHOLD_PESEWAS,
} from '../services/expenses.js';
import { savePhoto } from '../db/photos.js';

export function registerSession17ExpenseHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
  app: import('electron').App,
): void {
  ipcMain.handle(IPC_CHANNELS_S17_EXPENSES.EXPENSE_RECORD,
    wrap<ExpenseRecordRequest, ExpenseRecordResponse>(
      async (req) => {
        const w = requireWorker();
        const { shiftId, locationId } = requireOpenShift(db);

        // Verify supervisor PIN if present (or required by amount).
        let supervisorApprovalId: string | null = null;
        if (req.supervisorWorkerId) {
          if (!req.supervisorPin) throw new Error('Supervisor PIN required.');
          const auth = verifyPin(db, req.supervisorWorkerId, req.supervisorPin, deviceId);
          if (!auth.ok) {
            throw new Error(
              auth.reason === 'LOCKED_OUT'
                ? `Supervisor locked out until ${auth.lockedUntil}.`
                : `Supervisor PIN check failed (${auth.reason}).`,
            );
          }
          const supRow = db.prepare('SELECT role FROM workers WHERE id = ?')
            .get(req.supervisorWorkerId) as { role: string } | undefined;
          if (!supRow || !['SUPERVISOR', 'OWNER', 'FOUNDER'].includes(supRow.role)) {
            throw new Error('Supervisor must have role SUPERVISOR, OWNER, or FOUNDER.');
          }
          supervisorApprovalId = req.supervisorWorkerId;
        }

        // Save the photo if present.
        let photoUrl: string | null = null;
        if (req.photoBase64 && req.photoExtension) {
          const buf = Buffer.from(req.photoBase64, 'base64');
          const saved = savePhoto({
            bytes: buf,
            extension: req.photoExtension,
            kind: 'misc',
            userDataDir: app.getPath('userData'),
          });
          photoUrl = saved.relativePath;
        }

        return recordExpense(db, {
          shiftId, locationId, workerId: w.workerId,
          amountPesewas: req.amountPesewas,
          category: req.category,
          payee: req.payee, photoUrl, notes: req.notes,
          supervisorApprovalId, deviceId,
        });
      },
      IPC_CHANNELS_S17_EXPENSES.EXPENSE_RECORD,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S17_EXPENSES.EXPENSE_LIST_FOR_SHIFT,
    wrap<{ shiftId: string }, ExpenseListForShiftResponse>(
      (req) => {
        requireWorker();
        return { rows: listExpensesForShift(db, req.shiftId) };
      },
      IPC_CHANNELS_S17_EXPENSES.EXPENSE_LIST_FOR_SHIFT,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_S17_EXPENSES.EXPENSE_TOTALS_FOR_SHIFT,
    wrap<{ shiftId: string }, ExpenseTotalsForShiftResponse>(
      (req) => {
        requireWorker();
        return expenseTotalsForShift(db, req.shiftId);
      },
      IPC_CHANNELS_S17_EXPENSES.EXPENSE_TOTALS_FOR_SHIFT,
    ),
  );
  // Expose constants too — renderer can read these to gate the UI.
  void EXPENSE_PHOTO_THRESHOLD_PESEWAS;
  void EXPENSE_SUPERVISOR_THRESHOLD_PESEWAS;
}

// --- Session 18: OWNER recovery code -------------------------------------

import {
  IPC_CHANNELS_S18_RECOVERY,
  type RecoveryListOwnersResponse,
  type RecoveryRegenerateResponse,
  type RecoveryResetPinRequest, type RecoveryResetPinResponse,
} from '../../shared/types/ipc.js';
import {
  generateRecoveryCode, listOwnersForRecovery, resetOwnerPinWithCode,
} from '../services/recovery.js';

export function registerSession18RecoveryHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  // No auth — login screen needs this BEFORE the user logs in.
  ipcMain.handle(IPC_CHANNELS_S18_RECOVERY.RECOVERY_LIST_OWNERS,
    wrap<void, RecoveryListOwnersResponse>(
      () => ({ owners: listOwnersForRecovery(db) }),
      IPC_CHANNELS_S18_RECOVERY.RECOVERY_LIST_OWNERS,
    ),
  );

  // No auth — this IS the recovery flow.
  ipcMain.handle(IPC_CHANNELS_S18_RECOVERY.RECOVERY_RESET_PIN,
    wrap<RecoveryResetPinRequest, RecoveryResetPinResponse>(
      (req) => {
        const r = resetOwnerPinWithCode(db, req.workerId, req.recoveryCode, req.newPin, deviceId);
        const w = db.prepare('SELECT full_name FROM workers WHERE id = ?')
          .get(req.workerId) as { full_name: string } | undefined;
        return {
          workerId: req.workerId,
          fullName: w?.full_name ?? '',
          newRecoveryCode: r.newRecoveryCode,
        };
      },
      IPC_CHANNELS_S18_RECOVERY.RECOVERY_RESET_PIN,
    ),
  );

  // Authenticated — only an OWNER can regenerate their OWN code from Settings.
  ipcMain.handle(IPC_CHANNELS_S18_RECOVERY.RECOVERY_REGENERATE,
    wrap<void, RecoveryRegenerateResponse>(
      () => {
        const w = requireWorker();
        const { code } = generateRecoveryCode(db, w.workerId, 'REGENERATE', deviceId);
        return { newRecoveryCode: code };
      },
      IPC_CHANNELS_S18_RECOVERY.RECOVERY_REGENERATE,
    ),
  );
}

// --- Wave B.2: Off-site backup heartbeat ---------------------------------

import {
  IPC_CHANNELS_BACKUP,
  type BackupHeartbeat,
  IPC_CHANNELS_SYNC, type SyncStatus, type SyncConfigView, type SyncSetConfigRequest,
  type AddShopRequest, type AddShopResult, type SyncMakeHqResult,
  type BackupConfigResponse,
  type BackupSetConfigRequest,
  type BackupRunNowResponse,
  type BackupTestTargetRequest,
  type BackupTestTargetResponse,
  type BackupListHistoryResponse,
  type BackupRevealTargetRequest,
  type BackupRevealTargetResponse,
} from '../../shared/types/ipc.js';
import { getBackupConfig, setBackupConfig, defaultBackupTarget } from '../db/backupConfig.js';

export function registerBackupHandlers(
  ipcMain: IpcRegistrar,
  app: Pick<import('electron').App, 'getPath'>,
  db: DB,
  deviceId: string,
): void {
  // No auth — the banner shows on login screen too. The heartbeat path is
  // <userData>/last_backup.json, written by scripts/backup.cjs after a
  // successful nightly backup.
  ipcMain.handle(IPC_CHANNELS_BACKUP.BACKUP_GET_HEARTBEAT,
    wrap<void, BackupHeartbeat>(
      () => {
        const fs = require('node:fs') as typeof import('node:fs');
        const path = require('node:path') as typeof import('node:path');
        const file = path.join(app.getPath('userData'), 'last_backup.json');
        if (!fs.existsSync(file)) {
          return { lastBackupAt: null, target: null, usedVacuum: null, neverBackedUp: true };
        }
        try {
          const raw = fs.readFileSync(file, 'utf8');
          const parsed = JSON.parse(raw) as { timestamp?: string; target?: string; usedVacuum?: boolean };
          return {
            lastBackupAt: parsed.timestamp ?? null,
            target: parsed.target ?? null,
            usedVacuum: typeof parsed.usedVacuum === 'boolean' ? parsed.usedVacuum : null,
            neverBackedUp: false,
          };
        } catch {
          // Corrupt heartbeat file — treat as never backed up so we still warn.
          return { lastBackupAt: null, target: null, usedVacuum: null, neverBackedUp: true };
        }
      },
      IPC_CHANNELS_BACKUP.BACKUP_GET_HEARTBEAT,
    ),
  );

  // backup:get-config — anyone signed in can read; the BackupsTab uses it
  // to pre-fill the form. Returns defaults if nothing is saved yet.
  ipcMain.handle(IPC_CHANNELS_BACKUP.BACKUP_GET_CONFIG,
    wrap<void, BackupConfigResponse>(
      () => {
        requireWorker();
        return getBackupConfig(db);
      },
      IPC_CHANNELS_BACKUP.BACKUP_GET_CONFIG,
    ),
  );

  // backup:set-config — OWNER only. Validates absolute path + enum, writes
  // device_config, audit-logs BACKUP_CONFIG_CHANGED.
  ipcMain.handle(IPC_CHANNELS_BACKUP.BACKUP_SET_CONFIG,
    wrap<BackupSetConfigRequest, BackupConfigResponse>(
      (req) => {
        const w = requireWorker();
        if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
          throw new Error('Only OWNER or FOUNDER can change backup settings.');
        }
        const before = getBackupConfig(db);
        setBackupConfig(db, { targetDir: req.targetDir, locationClass: req.locationClass });
        const after = getBackupConfig(db);
        logAudit(db, {
          workerId: w.workerId,
          action: 'BACKUP_CONFIG_CHANGED',
          entityType: 'device_config',
          entityId: 'backup',
          beforeValue: { targetDir: before.targetDir, locationClass: before.locationClass },
          afterValue: { targetDir: after.targetDir, locationClass: after.locationClass },
          deviceId,
        });
        return after;
      },
      IPC_CHANNELS_BACKUP.BACKUP_SET_CONFIG,
    ),
  );

  // backup:run-now — manual trigger. Anyone signed in can run; audited
  // with the actor. Bypasses cutover/dedup gates of the auto-trigger.
  ipcMain.handle(IPC_CHANNELS_BACKUP.BACKUP_RUN_NOW,
    wrap<void, BackupRunNowResponse>(
      () => {
        const w = requireWorker();
        const cfg = getBackupConfig(db);
        const userDataDir = app.getPath('userData');
        // findBackupRunner walks up to scripts/lib/backup-runner.cjs, so source
        // layout (src/main/ipc/) and bundled layout (dist-electron/main/ in
        // app.asar) both resolve. It's imported statically — a runtime
        // require('../lib/shiftCloseBackup.js') breaks in the bundle, where that
        // module is folded into index.js and no longer exists as its own file.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const runner = require(findBackupRunner()) as {
          runBackup: (opts: {
            sourceDir: string; target: string; betterSqlite3Path?: string;
            logger?: { log: (m: string) => void; warn: (m: string) => void };
          }) => { ok: true; dbDest: string; sizeBytes: number; usedVacuum: boolean; timestamp: string }
            | { ok: false; error: string; code?: string };
        };
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const betterSqlite3Path = require.resolve('better-sqlite3');
        const result = runner.runBackup({
          sourceDir: userDataDir,
          target: cfg.targetDir,
          betterSqlite3Path,
          logger: { log: () => {}, warn: () => {} },
        });
        logAudit(db, {
          workerId: w.workerId,
          action: result.ok ? 'BACKUP_RAN_MANUAL' : 'BACKUP_FAILED',
          entityType: 'backup',
          entityId: 'manual',
          afterValue: result.ok
            ? { trigger: 'manual', target: cfg.targetDir, dbDest: result.dbDest, sizeBytes: result.sizeBytes, usedVacuum: result.usedVacuum }
            : { trigger: 'manual', target: cfg.targetDir, error: result.error, code: result.code },
          deviceId,
        });
        if (!result.ok) {
          return { ok: false, error: result.error };
        }
        return {
          ok: true,
          dbDest: result.dbDest,
          sizeBytes: result.sizeBytes,
          usedVacuum: result.usedVacuum,
          timestamp: result.timestamp,
        };
      },
      IPC_CHANNELS_BACKUP.BACKUP_RUN_NOW,
    ),
  );

  // backup:test-target — write a tiny probe file to the target dir, read it
  // back, delete it. Used by the Settings tab to verify a path before
  // saving config, and to verify a USB stick is currently writable.
  ipcMain.handle(IPC_CHANNELS_BACKUP.BACKUP_TEST_TARGET,
    wrap<BackupTestTargetRequest, BackupTestTargetResponse>(
      (req) => {
        requireWorker();
        const fs = require('node:fs') as typeof import('node:fs');
        const path = require('node:path') as typeof import('node:path');
        const targetDir = (req && req.targetDir && req.targetDir.trim()) ||
          getBackupConfig(db).targetDir;
        const preexisted = fs.existsSync(targetDir);
        try {
          if (!preexisted) fs.mkdirSync(targetDir, { recursive: true });
          const probe = path.join(targetDir, '.counter-probe-' + Date.now());
          fs.writeFileSync(probe, 'counter-probe');
          const read = fs.readFileSync(probe, 'utf8');
          fs.unlinkSync(probe);
          if (read !== 'counter-probe') {
            return { ok: false, targetDir, preexisted, error: 'probe content mismatch (filesystem corruption?)' };
          }
          return { ok: true, targetDir, preexisted };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return { ok: false, targetDir, preexisted, error: msg };
        }
      },
      IPC_CHANNELS_BACKUP.BACKUP_TEST_TARGET,
    ),
  );

  // backup:list-history — read the configured target dir and list recent
  // counter-*.db files (newest first). Used by the BackupsTab to confirm
  // backups are actually accumulating.
  ipcMain.handle(IPC_CHANNELS_BACKUP.BACKUP_LIST_HISTORY,
    wrap<void, BackupListHistoryResponse>(
      () => {
        requireWorker();
        const fs = require('node:fs') as typeof import('node:fs');
        const path = require('node:path') as typeof import('node:path');
        const cfg = getBackupConfig(db);
        const targetDir = cfg.targetDir;
        if (!fs.existsSync(targetDir)) {
          return { targetDir, entries: [], reason: 'no-such-dir' };
        }
        let names: string[];
        try {
          names = fs.readdirSync(targetDir);
        } catch (err) {
          return {
            targetDir,
            entries: [],
            reason: 'unreadable',
            errorDetail: err instanceof Error ? err.message : String(err),
          };
        }
        const re = /^counter-\d{4}-\d{2}-\d{2}\.db$/;
        const now = Date.now();
        const entries = names
          .filter((n) => re.test(n))
          .map((filename) => {
            const fullPath = path.join(targetDir, filename);
            try {
              const st = fs.statSync(fullPath);
              return {
                filename,
                fullPath,
                sizeBytes: st.size,
                mtime: st.mtime.toISOString(),
                ageMs: now - st.mtimeMs,
              };
            } catch {
              return null;
            }
          })
          .filter((e): e is NonNullable<typeof e> => e !== null)
          .sort((a, b) => b.mtime.localeCompare(a.mtime));
        if (entries.length === 0) {
          return { targetDir, entries: [], reason: 'no-backups-yet' };
        }
        return { targetDir, entries };
      },
      IPC_CHANNELS_BACKUP.BACKUP_LIST_HISTORY,
    ),
  );

  // backup:reveal-target — open the target dir (or a specific file) in
  // the OS file browser. Electron handles cross-platform dispatch.
  ipcMain.handle(IPC_CHANNELS_BACKUP.BACKUP_REVEAL_TARGET,
    wrap<BackupRevealTargetRequest, BackupRevealTargetResponse>(
      async (req) => {
        requireWorker();
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { shell } = require('electron') as typeof import('electron');
        const fs = require('node:fs') as typeof import('node:fs');
        const target = (req && req.path && req.path.trim()) || getBackupConfig(db).targetDir;
        if (!fs.existsSync(target)) {
          return { ok: false, path: target, error: 'Path does not exist (no backups taken yet?).' };
        }
        const st = fs.statSync(target);
        // shell.openPath opens directories directly; for files, use
        // showItemInFolder so the file is selected in Finder/Explorer.
        if (st.isDirectory()) {
          const err = await shell.openPath(target);
          if (err) return { ok: false, path: target, error: err };
        } else {
          shell.showItemInFolder(target);
        }
        return { ok: true, path: target };
      },
      IPC_CHANNELS_BACKUP.BACKUP_REVEAL_TARGET,
    ),
  );
}

// --- Wave C.1: Printable customer statement -------------------------------

import {
  IPC_CHANNELS_STATEMENT,
  type CustomerStatementRequest, type CustomerStatementResponse,
} from '../../shared/types/ipc.js';
import { buildCustomerStatement } from '../services/customerStatement.js';

export function registerStatementHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
): void {
  ipcMain.handle(IPC_CHANNELS_STATEMENT.CUSTOMER_STATEMENT,
    wrap<CustomerStatementRequest, CustomerStatementResponse>(
      (req) => {
        requireWorker();
        return buildCustomerStatement(db, req);
      },
      IPC_CHANNELS_STATEMENT.CUSTOMER_STATEMENT,
    ),
  );
}

// --- Wave C.2: Per-customer price overrides ------------------------------

import {
  IPC_CHANNELS_CPO,
  type CpoListRequest, type CpoListResponse,
  type CpoAddRequest, type CpoAddResponse,
  type CpoUpdateRequest, type CpoUpdateResponse,
  type CpoDeactivateRequest, type CpoDeactivateResponse,
} from '../../shared/types/ipc.js';
import {
  addOverride, deactivateOverride, listOverridesForCustomer, updateOverride,
} from '../services/customerPriceOverrides.js';

function requireOwnerLike() {
  const w = requireWorker();
  if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
    throw new Error('OWNER role required for price-override admin.');
  }
  return w;
}

export function registerCpoHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_CPO.CPO_LIST_FOR_CUSTOMER,
    wrap<CpoListRequest, CpoListResponse>(
      (req) => {
        requireWorker(); // any role can read
        return { rows: listOverridesForCustomer(db, req.customerId) };
      },
      IPC_CHANNELS_CPO.CPO_LIST_FOR_CUSTOMER,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_CPO.CPO_ADD,
    wrap<CpoAddRequest, CpoAddResponse>(
      (req) => {
        const w = requireOwnerLike();
        return addOverride(db, {
          customerId: req.customerId, productId: req.productId,
          appliesToUnitId: req.appliesToUnitId, channel: req.channel,
          pricePesewas: req.pricePesewas, notes: req.notes ?? null,
          workerId: w.workerId, deviceId,
        });
      },
      IPC_CHANNELS_CPO.CPO_ADD,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_CPO.CPO_UPDATE,
    wrap<CpoUpdateRequest, CpoUpdateResponse>(
      (req) => {
        const w = requireOwnerLike();
        updateOverride(db, {
          id: req.id, pricePesewas: req.pricePesewas, notes: req.notes,
          workerId: w.workerId, deviceId,
        });
        return { ok: true };
      },
      IPC_CHANNELS_CPO.CPO_UPDATE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_CPO.CPO_DEACTIVATE,
    wrap<CpoDeactivateRequest, CpoDeactivateResponse>(
      (req) => {
        const w = requireOwnerLike();
        deactivateOverride(db, req.id, w.workerId);
        return { ok: true };
      },
      IPC_CHANNELS_CPO.CPO_DEACTIVATE,
    ),
  );
}

// --- Wave C.3: Customer returns ------------------------------------------

import {
  IPC_CHANNELS_RETURNS,
  type ReturnRecordRequest, type ReturnRecordResponse,
  type ReturnListRequest, type ReturnListResponse,
} from '../../shared/types/ipc.js';
import {
  recordCustomerReturn, listReturnsForCustomer,
} from '../services/customerReturns.js';

export function registerReturnsHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_RETURNS.RETURN_RECORD,
    wrap<ReturnRecordRequest, ReturnRecordResponse>(
      (req) => {
        const w = requireWorker();
        const shift = (() => {
          try { return requireOpenShift(db); } catch { return null; }
        })();
        return recordCustomerReturn(db, {
          customerId: req.customerId,
          originalSaleId: req.originalSaleId ?? null,
          locationId: shift?.locationId ?? 'loc-main-counter',
          workerId: w.workerId,
          shiftId: shift?.shiftId ?? null,
          supervisorWorkerId: req.supervisorWorkerId,
          supervisorPin: req.supervisorPin,
          refundMethod: req.refundMethod,
          reason: req.reason,
          notes: req.notes ?? null,
          lines: req.lines,
          deviceId,
        });
      },
      IPC_CHANNELS_RETURNS.RETURN_RECORD,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_RETURNS.RETURN_LIST_FOR_CUSTOMER,
    wrap<ReturnListRequest, ReturnListResponse>(
      (req) => {
        requireWorker();
        return { rows: listReturnsForCustomer(db, req.customerId, req.limit) };
      },
      IPC_CHANNELS_RETURNS.RETURN_LIST_FOR_CUSTOMER,
    ),
  );
}

// --- Supplier payments admin ----------------------------------------------

import {
  IPC_CHANNELS_SUP_PAY,
  type SupplierInvoiceListRequest, type SupplierInvoiceListResponse,
  type SupplierPaymentListRequest, type SupplierPaymentListResponse,
  type SupplierPaymentRecordRequest, type SupplierPaymentRecordResponse,
  type SupplierStatementLinesRequest, type SupplierStatementLinesResponse,
  type SupplierStatementsListRequest, type SupplierStatementsListResponse,
} from '../../shared/types/ipc.js';
import {
  getSupplierStatementLines, listSupplierInvoices,
  listSupplierPayments, listSupplierStatements, recordSupplierPayment,
} from '../services/supplierPaymentsAdmin.js';
import { listTillCash, supplierCashPlaces } from '../services/tillCash.js';
import { isLedgerPostingEnabled } from '../services/ledger.js';
import type { SupplierCashPlacesResponse } from '../../shared/types/ipc.js';

export function registerSupplierPaymentsHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_SUP_PAY.SUPPLIER_PAYMENT_LIST,
    wrap<SupplierPaymentListRequest, SupplierPaymentListResponse>(
      (req) => { requireWorker(); return listSupplierPayments(db, req ?? {}); },
      IPC_CHANNELS_SUP_PAY.SUPPLIER_PAYMENT_LIST,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_SUP_PAY.SUPPLIER_CASH_PLACES,
    wrap<unknown, SupplierCashPlacesResponse>(
      () => {
        requireWorker();
        return {
          booksStarted: isLedgerPostingEnabled(db, DEFAULT_LOCATION_ID),
          places: supplierCashPlaces(db, DEFAULT_LOCATION_ID),
        };
      },
      IPC_CHANNELS_SUP_PAY.SUPPLIER_CASH_PLACES,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_SUP_PAY.SUPPLIER_PAYMENT_RECORD,
    wrap<SupplierPaymentRecordRequest, SupplierPaymentRecordResponse>(
      (req) => {
        const w = requireWorker();
        return recordSupplierPayment(db, {
          supplierId: req.supplierId,
          amountPesewas: req.amountPesewas,
          paymentMethod: req.paymentMethod,
          paymentReference: req.paymentReference ?? null,
          paidAt: req.paidAt ?? null,
          allocations: req.allocations,
          notes: req.notes ?? null,
          cashFromAccountId: req.cashFromAccountId ?? null,
          cashFromShiftId: req.cashFromShiftId ?? null,
          actorWorkerId: w.workerId,
          deviceId,
        });
      },
      IPC_CHANNELS_SUP_PAY.SUPPLIER_PAYMENT_RECORD,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_SUP_PAY.SUPPLIER_STATEMENTS_LIST,
    wrap<SupplierStatementsListRequest, SupplierStatementsListResponse>(
      (req) => {
        requireWorker();
        return { rows: listSupplierStatements(db, req?.includeInactive ?? false) };
      },
      IPC_CHANNELS_SUP_PAY.SUPPLIER_STATEMENTS_LIST,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_SUP_PAY.SUPPLIER_INVOICE_LIST,
    wrap<SupplierInvoiceListRequest, SupplierInvoiceListResponse>(
      (req) => {
        requireWorker();
        return { invoices: listSupplierInvoices(db, req ?? {}) };
      },
      IPC_CHANNELS_SUP_PAY.SUPPLIER_INVOICE_LIST,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_SUP_PAY.SUPPLIER_STATEMENT_LINES,
    wrap<SupplierStatementLinesRequest, SupplierStatementLinesResponse>(
      (req) => {
        requireWorker();
        return { rows: getSupplierStatementLines(db, req.supplierId, req.includePaid ?? false) };
      },
      IPC_CHANNELS_SUP_PAY.SUPPLIER_STATEMENT_LINES,
    ),
  );
}

// --- Reports / dashboard --------------------------------------------------

import {
  IPC_CHANNELS_REPORTS,
  type ReportsAccessUnlockRequest, type ReportsAccessUnlockResponse,
  type ReportsAccessTokenRequest, type ReportsAccessLockRequest, type ReportsAccessTouchResponse,
  type ReportsAccessStatusResponse,
  type ReportsAccessActionRequest,
  type ReportReadAccess,
  type ReportsOverviewRequest, type ReportsOverviewResponse,
  type ReportsSalesRequest, type ReportsSalesResponse,
  type ReportsGraphsRequest, type ReportsGraphsResponse,
  type ReportsMarginRequest, type ReportsMarginResponse,
  type ReportsInventoryRequest, type ReportsInventoryResponse,
  type ReportsPriceHistoryRequest, type ReportsPriceHistoryResponse,
  type ReportsPriceIntelligenceResponse,
  type ReportsLandedCostsRequest, type ReportsLandedCostsResponse,
  type ReportsCustomerIntelligenceRequest, type ReportsCustomerIntelligenceResponse,
  type ReportsTaxesRequest, type ReportsTaxesResponse,
  type ReportsTaxPaymentRecordRequest, type ReportsTaxPaymentRecordResponse,
  type ReportsBalanceSheetRequest, type ReportsBalanceSheetResponse,
  type ReportsCashflowRequest, type ReportsCashflowResponse,
  type ManagementAccountsListRequest, type ManagementAccountsListResponse,
  type ManagementAccountCreateRequest, type ManagementFinancialAccount,
  type ManagementAccountUpdateRequest,
  type ManagementAccountMapRequest,
  type ManagementAccountReconcileRequest, type ManagementAccountReconcileResponse,
  type ManagementAccountTransferRequest, type ManagementAccountTransferResponse,
  type ManagementCutoverRequest, type ManagementCutoverPreviewResponse,
  type ManagementCutoverActivateRequest, type ManagementCutoverActivateResponse,
  type ManagementShadowRequest, type ManagementShadowSetRequest, type ManagementShadowResponse,
  type ManagementReportRangeRequest, type ManagementAsOfRequest,
  type ManagementIncomeStatementResponse, type ManagementPositionResponse,
  type ManagementCashflowResponse, type ManagementObligationsResponse,
  type ManagementConcentrationResponse,
  type ManagementDownsideRequest, type ManagementDownsideResponse,
  type ManagementDataQuality,
  type ManagementExpenseCreateRequest, type ManagementExpenseCreateResponse,
  type ManagementLoanCreateRequest, type ManagementLoanCreateResponse,
  type ManagementObligationPayRequest, type ManagementObligationPayResponse,
  type ManagementObligationUpdateRequest,
  type ManagementFixedAssetCreateRequest, type ManagementFixedAssetCreateResponse,
  type ManagementFixedAssetsListRequest, type ManagementFixedAssetsListResponse,
  type ManagementFixedAssetDepreciateRequest, type ManagementFixedAssetDepreciateResponse,
  type ManagementFixedAssetDisposeRequest, type ManagementFixedAssetDisposeResponse,
  type ManagementThresholdUpdateRequest,
  type ManagementRiskConfigRequest, type ManagementRiskConfigResponse,
  type ManagementRiskAssumptionSaveRequest, type ManagementRiskAssumption,
  type ManagementScenarioSaveRequest, type ManagementSavedScenario,
  type ManagementDrilldownRequest, type ManagementDrilldownResponse,
  type ManagementOwnerContributionRequest, type ManagementOwnerContributionResponse,
  type ManagementHomeWarningsResponse,
} from '../../shared/types/ipc.js';
import {
  getReportsOverview, getSalesReport, getGraphsReport, getMarginReport, getInventoryReport, getTaxesReport,
  getBalanceSheetReport, getCashflowReport,
} from '../services/reports.js';
import {
  getLandedCostAllocations, getPriceHistory, getPriceIntelligence,
} from '../services/priceIntelligence.js';
import { getCustomerIntelligence } from '../services/customerIntelligence.js';
import { recordTaxPayment } from '../services/taxPayments.js';
import {
  activateFinancialCutover,
  authorizeFinancialAccess,
  createBusinessExpense,
  createFinancialAccount,
  updateFinancialAccount,
  createLiabilityAgreement,
  getFinancialDataQuality,
  listFinancialAccounts,
  listLedgerAccounts,
  previewFinancialCutover,
  payObligation,
  updateObligation,
  reconcileFinancialAccount,
  registerFixedAsset,
  listFixedAssets,
  depreciateFixedAsset,
  disposeFixedAsset,
  recordOwnerContribution,
  setPaymentAccountMapping,
  setLedgerShadowMode,
  verifyLedgerShadow,
  updateRiskThreshold,
  listRiskConfiguration,
  upsertRiskAssumption,
  saveScenario,
} from '../services/ledger.js';
import {
  getConcentrationReport,
  getDebtMaturity,
  getIncomeStatement,
  getManagementBalanceSheet,
  getManagementCashflow,
  getManagementDrilldown,
  runDownsideScenario,
  suggestedOpeningBalances,
} from '../services/managementReports.js';
import {
  lockReportAccess,
  reportAccessStatus,
  requireReportAccess,
  revokeReportAccessForSession,
  touchReportAccess,
  unlockReportAccess,
} from '../services/reportAccess.js';

export function registerReportsHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  _deviceId: string,
): void {
  const authorizeRead = (
    workerId: string,
    accessToken: string,
    scope: 'OPERATIONAL' | 'OWNER' = 'OPERATIONAL',
  ) => requireReportAccess({
    accessToken,
    workerId,
    deviceId: currentDeviceId(_deviceId),
    scope,
    db,
  });

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_ACCESS_UNLOCK,
    wrap<ReportsAccessUnlockRequest, ReportsAccessUnlockResponse>(
      (req) => {
        const w = requireWorker();
        return unlockReportAccess(db, {
          workerId: w.workerId, pin: req.pin, deviceId: currentDeviceId(_deviceId),
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_ACCESS_UNLOCK,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_ACCESS_TOUCH,
    wrap<ReportsAccessTokenRequest, ReportsAccessTouchResponse>(
      (req) => {
        const w = requireWorker();
        return touchReportAccess({
          accessToken: req.accessToken, workerId: w.workerId,
          deviceId: currentDeviceId(_deviceId),
          db,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_ACCESS_TOUCH,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_ACCESS_STATUS,
    wrap<ReportsAccessTokenRequest, ReportsAccessStatusResponse>(
      (req) => {
        const w = requireWorker();
        return reportAccessStatus({
          accessToken: req.accessToken, workerId: w.workerId,
          deviceId: currentDeviceId(_deviceId),
          db,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_ACCESS_STATUS,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_ACCESS_LOCK,
    wrap<ReportsAccessLockRequest, { ok: true }>(
      (req) => {
        const w = requireWorker();
        lockReportAccess(db, {
          accessToken: req.accessToken, workerId: w.workerId,
          deviceId: currentDeviceId(_deviceId), reason: req.reason ?? 'MANUAL',
        });
        return { ok: true };
      },
      IPC_CHANNELS_REPORTS.REPORTS_ACCESS_LOCK,
    ),
  );
  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_ACCESS_ACTION,
    wrap<ReportsAccessActionRequest, { ok: true }>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        logAudit(db, {
          workerId: w.workerId,
          action: `REPORT_${req.action}`,
          entityType: 'reports',
          entityId: req.report,
          afterValue: { report: req.report },
          deviceId: currentDeviceId(_deviceId),
        });
        return { ok: true };
      },
      IPC_CHANNELS_REPORTS.REPORTS_ACCESS_ACTION,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_OVERVIEW,
    wrap<ReportsOverviewRequest, ReportsOverviewResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken);
        return getReportsOverview(db, {
          actorWorkerId: w.workerId,
          locationId: req?.locationId,
          asOfDateISO: req?.asOfDateISO,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_OVERVIEW,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_SALES,
    wrap<ReportsSalesRequest, ReportsSalesResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken);
        return getSalesReport(db, {
          actorWorkerId: w.workerId,
          fromDate: req.fromDate,
          toDate: req.toDate,
          groupBy: req.groupBy,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_SALES,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_GRAPHS,
    wrap<ReportsGraphsRequest, ReportsGraphsResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken);
        return getGraphsReport(db, {
          actorWorkerId: w.workerId,
          fromDate: req.fromDate,
          toDate: req.toDate,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_GRAPHS,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_MARGIN,
    wrap<ReportsMarginRequest, ReportsMarginResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken);
        return getMarginReport(db, {
          actorWorkerId: w.workerId,
          fromDate: req.fromDate,
          toDate: req.toDate,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_MARGIN,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_INVENTORY,
    wrap<ReportsInventoryRequest, ReportsInventoryResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken);
        return getInventoryReport(db, {
          actorWorkerId: w.workerId,
          locationId: req?.locationId,
          velocityWindowDays: req?.velocityWindowDays,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_INVENTORY,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_PRICE_INTELLIGENCE,
    wrap<ReportReadAccess, ReportsPriceIntelligenceResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken);
        return getPriceIntelligence(db, { actorWorkerId: w.workerId });
      },
      IPC_CHANNELS_REPORTS.REPORTS_PRICE_INTELLIGENCE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_PRICE_HISTORY,
    wrap<ReportsPriceHistoryRequest, ReportsPriceHistoryResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken);
        return getPriceHistory(db, {
          actorWorkerId: w.workerId,
          fromDate: req?.fromDate,
          toDate: req?.toDate,
          productId: req?.productId,
          limit: req?.limit,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_PRICE_HISTORY,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_LANDED_COSTS,
    wrap<ReportsLandedCostsRequest, ReportsLandedCostsResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken);
        return getLandedCostAllocations(db, {
          actorWorkerId: w.workerId,
          fromDate: req?.fromDate,
          toDate: req?.toDate,
          supplierId: req?.supplierId,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_LANDED_COSTS,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_CUSTOMER_INTELLIGENCE,
    wrap<ReportsCustomerIntelligenceRequest, ReportsCustomerIntelligenceResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken);
        return getCustomerIntelligence(db, {
          actorWorkerId: w.workerId,
          asOfDateISO: req?.asOfDateISO,
          inactiveDays: req?.inactiveDays,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_CUSTOMER_INTELLIGENCE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_TAXES,
    wrap<ReportsTaxesRequest, ReportsTaxesResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken);
        return getTaxesReport(db, {
          actorWorkerId: w.workerId,
          fromDate: req.fromDate,
          toDate: req.toDate,
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_TAXES,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_TAX_PAYMENT_RECORD,
    wrap<ReportsTaxPaymentRecordRequest, ReportsTaxPaymentRecordResponse>(
      (req) => {
        const w = requireWorker();
        const auth = verifyPin(db, w.workerId, req.pin, currentDeviceId(_deviceId));
        if (!auth.ok) throw new Error(auth.reason === 'LOCKED_OUT'
          ? `tax payment PIN locked until ${auth.lockedUntil}`
          : `tax payment PIN verification failed (${auth.reason})`);
        const openShift = req.paymentMethod === 'CASH' ? requireOpenShift(db) : null;
        return recordTaxPayment(db, {
          actorWorkerId: w.workerId,
          locationId: openShift?.locationId ?? DEFAULT_LOCATION_ID,
          shiftId: openShift?.shiftId ?? null,
          taxPeriodFrom: req.taxPeriodFrom,
          taxPeriodTo: req.taxPeriodTo,
          amountPesewas: req.amountPesewas,
          paymentMethod: req.paymentMethod,
          paymentReference: req.paymentReference ?? null,
          paidAt: req.paidAt ?? null,
          notes: req.notes ?? null,
          deviceId: currentDeviceId(_deviceId),
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_TAX_PAYMENT_RECORD,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_BALANCE_SHEET,
    wrap<ReportsBalanceSheetRequest, ReportsBalanceSheetResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return getBalanceSheetReport(db, {
          actorWorkerId: w.workerId,
          asOfDate: req.asOfDate,
          locationId: req.locationId,
          deviceId: currentDeviceId(_deviceId),
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_BALANCE_SHEET,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.REPORTS_CASHFLOW,
    wrap<ReportsCashflowRequest, ReportsCashflowResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return getCashflowReport(db, {
          actorWorkerId: w.workerId,
          fromDate: req.fromDate,
          toDate: req.toDate,
          locationId: req.locationId,
          deviceId: currentDeviceId(_deviceId),
        });
      },
      IPC_CHANNELS_REPORTS.REPORTS_CASHFLOW,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNTS_LIST,
    wrap<ManagementAccountsListRequest, ManagementAccountsListResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        const locationId = req.locationId ?? DEFAULT_LOCATION_ID;
        logAudit(db, {
          workerId: w.workerId,
          action: 'MANAGEMENT_REPORT_VIEWED',
          entityType: 'financial_accounts',
          entityId: locationId,
          afterValue: { view: 'MONEY_LOCATION_ACCOUNTS' },
          deviceId: _deviceId,
        });
        return {
          accounts: listFinancialAccounts(db, locationId, true).map((account) => ({
            ...account,
            ledgerAccountCode: account.ledgerCode,
          })),
          ledgerAccounts: listLedgerAccounts(db, locationId),
          dataQuality: getFinancialDataQuality(db, { locationId }),
        };
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNTS_LIST,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNT_CREATE,
    wrap<ManagementAccountCreateRequest, ManagementFinancialAccount>(
      (req) => {
        const w = requireWorker();
        authorizeFinancialAccess(db, w.workerId, req.pin, _deviceId);
        const account = createFinancialAccount(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
        return { ...account, ledgerAccountCode: account.ledgerCode };
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNT_CREATE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNT_UPDATE,
    wrap<ManagementAccountUpdateRequest, ManagementFinancialAccount>(
      (req) => {
        const w = requireWorker();
        authorizeFinancialAccess(db, w.workerId, req.pin, _deviceId);
        const account = updateFinancialAccount(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
        return { ...account, ledgerAccountCode: account.ledgerCode };
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNT_UPDATE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNT_MAP,
    wrap<ManagementAccountMapRequest, { ok: boolean }>(
      (req) => {
        const w = requireWorker();
        authorizeFinancialAccess(db, w.workerId, req.pin, _deviceId);
        setPaymentAccountMapping(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
        return { ok: true };
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNT_MAP,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNT_RECONCILE,
    wrap<ManagementAccountReconcileRequest, ManagementAccountReconcileResponse>(
      (req) => {
        const w = requireWorker();
        const reconciled = reconcileFinancialAccount(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
        refreshExactIntelligenceNonFatal(db, w.workerId, _deviceId);
        return reconciled;
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNT_RECONCILE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNT_TRANSFER,
    wrap<ManagementAccountTransferRequest, ManagementAccountTransferResponse>(
      (req) => {
        const w = requireWorker();
        return moveMoney(db, { ...req, actorWorkerId: w.workerId, deviceId: _deviceId });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_ACCOUNT_TRANSFER,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_CUTOVER_PREVIEW,
    wrap<ManagementCutoverRequest, ManagementCutoverPreviewResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        const preview = previewFinancialCutover(db, {
          locationId: req.locationId,
          cutoverDate: req.cutoverDate,
          balances: req.balances,
        });
        return { ...preview, suggestedBalances: suggestedOpeningBalances(db, preview) };
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_CUTOVER_PREVIEW,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_CUTOVER_ACTIVATE,
    wrap<ManagementCutoverActivateRequest, ManagementCutoverActivateResponse>(
      (req) => {
        const w = requireWorker();
        return activateFinancialCutover(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_CUTOVER_ACTIVATE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_SHADOW_STATUS,
    wrap<ManagementShadowRequest, ManagementShadowResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return verifyLedgerShadow(db, req.locationId ?? DEFAULT_LOCATION_ID);
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_SHADOW_STATUS,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_SHADOW_SET,
    wrap<ManagementShadowSetRequest, ManagementShadowResponse>(
      (req) => {
        const w = requireWorker();
        return setLedgerShadowMode(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_SHADOW_SET,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_DATA_QUALITY,
    wrap<ManagementAccountsListRequest, ManagementDataQuality>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return getFinancialDataQuality(db, { locationId: req.locationId });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_DATA_QUALITY,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_INCOME_STATEMENT,
    wrap<ManagementReportRangeRequest, ManagementIncomeStatementResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return getIncomeStatement(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId, basis: 'ACCRUAL',
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_INCOME_STATEMENT,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_POSITION,
    wrap<ManagementAsOfRequest, ManagementPositionResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return getManagementBalanceSheet(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_POSITION,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_CASHFLOW,
    wrap<ManagementReportRangeRequest, ManagementCashflowResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        const report = getManagementCashflow(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
        return {
          ...report,
          accounts: report.accounts.map((account) => ({
            ...account,
            ledgerAccountCode: account.ledgerCode,
          })),
        };
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_CASHFLOW,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_OBLIGATIONS,
    wrap<ManagementAsOfRequest, ManagementObligationsResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return getDebtMaturity(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_OBLIGATIONS,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_CONCENTRATION,
    wrap<ManagementReportRangeRequest, ManagementConcentrationResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return getConcentrationReport(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_CONCENTRATION,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_DOWNSIDE,
    wrap<ManagementDownsideRequest, ManagementDownsideResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        const result = runDownsideScenario(db, {
          actorWorkerId: w.workerId,
          deviceId: _deviceId,
          locationId: req.locationId,
          preset: req.preset,
          horizonDays: req.horizonDays,
          asOfDate: req.asOfDate,
          drivers: req.drivers,
        });
        return result;
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_DOWNSIDE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_EXPENSE_CREATE,
    wrap<ManagementExpenseCreateRequest, ManagementExpenseCreateResponse>(
      (req) => {
        const w = requireWorker();
        authorizeFinancialAccess(db, w.workerId, req.pin, _deviceId);
        return createBusinessExpense(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_EXPENSE_CREATE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_LOAN_CREATE,
    wrap<ManagementLoanCreateRequest, ManagementLoanCreateResponse>(
      (req) => {
        const w = requireWorker();
        authorizeFinancialAccess(db, w.workerId, req.pin, _deviceId);
        return createLiabilityAgreement(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_LOAN_CREATE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_OBLIGATION_PAY,
    wrap<ManagementObligationPayRequest, ManagementObligationPayResponse>(
      (req) => {
        const w = requireWorker();
        return payObligation(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_OBLIGATION_PAY,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_OBLIGATION_UPDATE,
    wrap<ManagementObligationUpdateRequest, { ok: boolean }>(
      (req) => {
        const w = requireWorker();
        updateObligation(db, { ...req, actorWorkerId: w.workerId, deviceId: _deviceId });
        return { ok: true };
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_OBLIGATION_UPDATE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_FIXED_ASSET_CREATE,
    wrap<ManagementFixedAssetCreateRequest, ManagementFixedAssetCreateResponse>(
      (req) => {
        const w = requireWorker();
        authorizeFinancialAccess(db, w.workerId, req.pin, _deviceId);
        return registerFixedAsset(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_FIXED_ASSET_CREATE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_FIXED_ASSETS_LIST,
    wrap<ManagementFixedAssetsListRequest, ManagementFixedAssetsListResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return { assets: listFixedAssets(db, req.locationId ?? DEFAULT_LOCATION_ID) };
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_FIXED_ASSETS_LIST,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_FIXED_ASSET_DEPRECIATE,
    wrap<ManagementFixedAssetDepreciateRequest, ManagementFixedAssetDepreciateResponse>(
      (req) => {
        const w = requireWorker();
        return depreciateFixedAsset(db, { ...req, actorWorkerId: w.workerId, deviceId: _deviceId });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_FIXED_ASSET_DEPRECIATE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_FIXED_ASSET_DISPOSE,
    wrap<ManagementFixedAssetDisposeRequest, ManagementFixedAssetDisposeResponse>(
      (req) => {
        const w = requireWorker();
        return disposeFixedAsset(db, { ...req, actorWorkerId: w.workerId, deviceId: _deviceId });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_FIXED_ASSET_DISPOSE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_THRESHOLD_UPDATE,
    wrap<ManagementThresholdUpdateRequest, { ok: boolean }>(
      (req) => {
        const w = requireWorker();
        updateRiskThreshold(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
        return { ok: true };
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_THRESHOLD_UPDATE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_RISK_CONFIG,
    wrap<ManagementRiskConfigRequest, ManagementRiskConfigResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return listRiskConfiguration(db, req.locationId ?? DEFAULT_LOCATION_ID);
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_RISK_CONFIG,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_RISK_ASSUMPTION_SAVE,
    wrap<ManagementRiskAssumptionSaveRequest, ManagementRiskAssumption>(
      (req) => {
        const w = requireWorker();
        return upsertRiskAssumption(db, { ...req, actorWorkerId: w.workerId, deviceId: _deviceId });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_RISK_ASSUMPTION_SAVE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_SCENARIO_SAVE,
    wrap<ManagementScenarioSaveRequest, ManagementSavedScenario>(
      (req) => {
        const w = requireWorker();
        return saveScenario(db, {
          ...req, drivers: { ...req.drivers }, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_SCENARIO_SAVE,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_DRILLDOWN,
    wrap<ManagementDrilldownRequest, ManagementDrilldownResponse>(
      (req) => {
        const w = requireWorker();
        authorizeRead(w.workerId, req.reportAccessToken, 'OWNER');
        return getManagementDrilldown(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_DRILLDOWN,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_OWNER_CONTRIBUTION,
    wrap<ManagementOwnerContributionRequest, ManagementOwnerContributionResponse>(
      (req) => {
        const w = requireWorker();
        return recordOwnerContribution(db, {
          ...req, actorWorkerId: w.workerId, deviceId: _deviceId,
        });
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_OWNER_CONTRIBUTION,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_REPORTS.MANAGEMENT_HOME_WARNINGS,
    wrap<unknown, ManagementHomeWarningsResponse>(
      () => {
        const w = requireWorker();
        if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
          throw new Error('obligation warnings require OWNER or FOUNDER');
        }
        const today = new Date().toISOString().slice(0, 10);
        return db.prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN due_date < ? THEN 1 ELSE 0 END), 0) AS overdueCount,
             COALESCE(SUM(CASE WHEN due_date < ?
                               THEN principal_pesewas + interest_pesewas - total_paid_pesewas
                               ELSE 0 END), 0) AS overduePesewas,
             COALESCE(SUM(CASE WHEN due_date >= ? AND due_date <= date(?, '+7 days')
                               THEN 1 ELSE 0 END), 0) AS dueNext7DaysCount,
             COALESCE(SUM(CASE WHEN due_date >= ? AND due_date <= date(?, '+7 days')
                               THEN principal_pesewas + interest_pesewas - total_paid_pesewas
                               ELSE 0 END), 0) AS dueNext7DaysPesewas,
             COALESCE(SUM(CASE WHEN due_date IS NULL THEN 1 ELSE 0 END), 0) AS missingDueDateCount
           FROM obligations
          WHERE location_id = ?
            AND status IN ('OPEN','PARTIALLY_PAID','DISPUTED')`,
        ).get(
          today, today, today, today, today, today, DEFAULT_LOCATION_ID,
        ) as ManagementHomeWarningsResponse;
      },
      IPC_CHANNELS_REPORTS.MANAGEMENT_HOME_WARNINGS,
    ),
  );
}

// --- Catalog data transfer (export / import) -----------------------------

import {
  IPC_CHANNELS_CATALOG,
  type CatalogExportRequest, type CatalogExportResponse,
  type CatalogImportPickResponse, type CatalogImportApplyRequest,
  type CatalogImportApplyResponse, type CatalogExportPayload,
} from '../../shared/types/ipc.js';
import { exportCatalog } from '../services/catalogExport.js';
import { applyCatalogImport } from '../services/catalogImport.js';

export function registerCatalogTransferHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  app: Pick<import('electron').App, 'getPath' | 'getVersion'>,
  deviceId: string,
): void {
  function requireOwner(): { workerId: string; fullName: string; role: string } {
    const w = requireWorker();
    if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
      throw new Error('Only OWNER or FOUNDER can export or import catalog data.');
    }
    return w;
  }

  // catalog:export — opens a save dialog, writes the JSON file, returns
  // the chosen path + counts.
  ipcMain.handle(IPC_CHANNELS_CATALOG.CATALOG_EXPORT,
    wrap<CatalogExportRequest, CatalogExportResponse>(
      async (req) => {
        const w = requireOwner();
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { dialog, BrowserWindow } = require('electron') as typeof import('electron');
        const fs = require('node:fs') as typeof import('node:fs');
        const path = require('node:path') as typeof import('node:path');

        const shop = getShopHeader(db);
        const payload = exportCatalog(db, {
          tables: req?.tables,
          includeInactive: req?.includeInactive === true,
          deviceId,
          shopName: shop.shopName ?? null,
          appVersion: app.getVersion?.() ?? null,
        });

        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const defaultName = `counter-catalog-${stamp}.json`;
        const focused = BrowserWindow.getFocusedWindow();
        const result = focused
          ? await dialog.showSaveDialog(focused, {
              title: 'Export catalog',
              defaultPath: path.join(app.getPath('documents'), defaultName),
              filters: [{ name: 'Counter catalog (JSON)', extensions: ['json'] }],
            })
          : await dialog.showSaveDialog({
              title: 'Export catalog',
              defaultPath: path.join(app.getPath('documents'), defaultName),
              filters: [{ name: 'Counter catalog (JSON)', extensions: ['json'] }],
            });
        if (result.canceled || !result.filePath) {
          return { filePath: '', sizeBytes: 0, counts: {}, cancelled: true };
        }

        const json = JSON.stringify(payload, null, 2);
        fs.writeFileSync(result.filePath, json, 'utf8');
        const counts: CatalogExportResponse['counts'] = {};
        for (const [key, rows] of Object.entries(payload.tables)) {
          if (Array.isArray(rows)) counts[key as keyof CatalogExportResponse['counts']] = rows.length;
        }
        logAudit(db, {
          workerId: w.workerId,
          action: 'CATALOG_EXPORTED',
          entityType: 'catalog',
          entityId: 'export',
          afterValue: { filePath: result.filePath, sizeBytes: json.length, counts },
          deviceId,
        });
        return { filePath: result.filePath, sizeBytes: json.length, counts };
      },
      IPC_CHANNELS_CATALOG.CATALOG_EXPORT,
    ),
  );

  // catalog:import-pick — opens an open dialog, parses the file, runs the
  // importer in dry-run mode, returns the report. Nothing is written.
  ipcMain.handle(IPC_CHANNELS_CATALOG.CATALOG_IMPORT_PICK,
    wrap<void, CatalogImportPickResponse>(
      async () => {
        const w = requireOwner();
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { dialog, BrowserWindow } = require('electron') as typeof import('electron');
        const fs = require('node:fs') as typeof import('node:fs');

        const focused = BrowserWindow.getFocusedWindow();
        const opts = {
          title: 'Import catalog',
          filters: [{ name: 'Counter catalog (JSON)', extensions: ['json'] }],
          properties: ['openFile' as const],
        };
        const r = focused
          ? await dialog.showOpenDialog(focused, opts)
          : await dialog.showOpenDialog(opts);
        if (r.canceled || r.filePaths.length === 0) return { cancelled: true };

        const filePath = r.filePaths[0]!;
        let raw: string;
        try {
          raw = fs.readFileSync(filePath, 'utf8');
        } catch (err) {
          return { error: `Could not read file: ${err instanceof Error ? err.message : String(err)}` };
        }
        let parsed: CatalogExportPayload;
        try {
          parsed = JSON.parse(raw) as CatalogExportPayload;
        } catch (err) {
          return { error: `File is not valid JSON: ${err instanceof Error ? err.message : String(err)}` };
        }
        if (typeof parsed !== 'object' || parsed === null || parsed.schemaVersion !== 1) {
          return { error: `Unsupported file format (expected schemaVersion 1, got ${(parsed as { schemaVersion?: unknown })?.schemaVersion}).` };
        }
        const dry = applyCatalogImport(db, parsed, {
          dryRun: true,
          updateExisting: false,
          actorWorkerId: w.workerId,
          deviceId,
        });
        const stat = fs.statSync(filePath);
        return {
          filePath,
          sizeBytes: stat.size,
          header: {
            schemaVersion: parsed.schemaVersion,
            exportedAt: parsed.exportedAt,
            source: parsed.source,
          },
          report: dry.report,
        };
      },
      IPC_CHANNELS_CATALOG.CATALOG_IMPORT_PICK,
    ),
  );

  // catalog:import-apply — read the previously-picked file, apply for real
  // inside a single transaction.
  ipcMain.handle(IPC_CHANNELS_CATALOG.CATALOG_IMPORT_APPLY,
    wrap<CatalogImportApplyRequest, CatalogImportApplyResponse>(
      (req) => {
        const w = requireOwner();
        const fs = require('node:fs') as typeof import('node:fs');
        let raw: string;
        try {
          raw = fs.readFileSync(req.filePath, 'utf8');
        } catch (err) {
          return {
            ok: false, report: [], durationMs: 0,
            error: `Could not read file: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        const parsed = JSON.parse(raw) as CatalogExportPayload;
        const t0 = Date.now();
        const result = applyCatalogImport(db, parsed, {
          dryRun: false,
          updateExisting: req.updateExisting === true,
          tables: req.tables,
          actorWorkerId: w.workerId,
          deviceId,
        });
        return { ok: true, report: result.report, durationMs: Date.now() - t0 };
      },
      IPC_CHANNELS_CATALOG.CATALOG_IMPORT_APPLY,
    ),
  );
}

// --- Receipt customization handlers --------------------------------------

import {
  IPC_CHANNELS_RECEIPT,
  type ReceiptConfigResponse, type ReceiptSetConfigRequest,
  type ReceiptTestPrinterRequest, type ReceiptTestPrinterResponse,
  type ReceiptListPrintersResponse, type ReceiptSetupUsbPrinterResponse,
} from '../../shared/types/ipc.js';
import { getReceiptConfig, setReceiptConfig } from '../services/receiptConfig.js';
import { setPrinterInterfaceSpecs } from '../printer/printer.js';
import { listSpoolerPrinters, setupWindowsUsbPrinter } from '../printer/spooler.js';

function receiptTestSlip(station: 'counter' | 'door'): import('../../shared/lib/receipt.js').SaleReceipt {
  return {
    shopName: 'COUNTER TEST PRINT',
    shopSubtitle: station === 'door' ? 'Door printer' : 'Counter printer',
    receiptId: `test-${station}`,
    workerName: 'Settings',
    saleAt: new Date().toISOString(),
    channel: 'WALK_IN',
    customerName: null,
    lines: [{ quantity: 1, name: 'Printer setup test', unitPricePesewas: 0, lineTotalPesewas: 0 }],
    subtotalPesewas: 0,
    discountPesewas: 0,
    totalPesewas: 0,
    showVatBreakdown: false,
    payment: { method: 'CASH' },
    payments: [{ method: 'CASH', amountPesewas: 0 }],
    footerText: 'If you can read this, setup works.',
  };
}

export function registerReceiptConfigHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  // Read — any signed-in worker. Cashier UIs may want it eventually (e.g.
  // to show the shop header in confirmation modals), and reading is harmless.
  ipcMain.handle(IPC_CHANNELS_RECEIPT.RECEIPT_GET_CONFIG,
    wrap<void, ReceiptConfigResponse>(
      () => {
        requireWorker();
        return getReceiptConfig(db);
      },
      IPC_CHANNELS_RECEIPT.RECEIPT_GET_CONFIG,
    ),
  );

  // Write — OWNER/FOUNDER only. Shop branding is owner-decided.
  ipcMain.handle(IPC_CHANNELS_RECEIPT.RECEIPT_SET_CONFIG,
    wrap<ReceiptSetConfigRequest, ReceiptConfigResponse>(
      (req) => {
        const w = requireWorker();
        if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
          throw new Error('Only OWNER or FOUNDER can change receipt settings.');
        }
        const before = getReceiptConfig(db);
        const after = setReceiptConfig(db, req);
        setPrinterInterfaceSpecs(after);
        logAudit(db, {
          workerId: w.workerId,
          action: 'RECEIPT_CONFIG_CHANGED',
          entityType: 'device_config',
          entityId: 'receipt',
          beforeValue: before,
          afterValue: after,
          deviceId,
        });
        return after;
      },
      IPC_CHANNELS_RECEIPT.RECEIPT_SET_CONFIG,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_RECEIPT.RECEIPT_TEST_PRINTER,
    wrap<ReceiptTestPrinterRequest, ReceiptTestPrinterResponse>(
      async (req) => {
        const w = requireWorker();
        if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
          throw new Error('Only OWNER or FOUNDER can test printer settings.');
        }
        const station = req.station === 'door' ? 'door' : 'counter';
        const result = await getPrinter(station).print(receiptTestSlip(station));
        if (result.ok) return { ok: true, printed: true };
        return { ok: false, printed: false, error: `${result.reason}: ${result.message}` };
      },
      IPC_CHANNELS_RECEIPT.RECEIPT_TEST_PRINTER,
    ),
  );

  // The printers installed on the host — phones print there too (§9), so a
  // phone looking at Settings sees the host's list.
  ipcMain.handle(IPC_CHANNELS_RECEIPT.RECEIPT_LIST_PRINTERS,
    wrap<void, ReceiptListPrintersResponse>(
      async () => {
        const w = requireWorker();
        if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
          throw new Error('Only OWNER or FOUNDER can change printer settings.');
        }
        const { printers, error } = await listSpoolerPrinters();
        return { printers, ...(error ? { error } : {}), canSetupUsb: process.platform === 'win32' };
      },
      IPC_CHANNELS_RECEIPT.RECEIPT_LIST_PRINTERS,
    ),
  );

  // Adds a "Counter Receipt" printer on a driver-less USB port. It raises a
  // Windows administrator prompt, so only someone at the host PC may start it:
  // a phone on the LAN would pop a prompt on a screen nobody is watching.
  ipcMain.handle(IPC_CHANNELS_RECEIPT.RECEIPT_SETUP_USB_PRINTER,
    wrap<void, ReceiptSetupUsbPrinterResponse>(
      async () => {
        const w = requireWorker();
        if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
          throw new Error('Only OWNER or FOUNDER can change printer settings.');
        }
        if (currentStation() !== 'counter') {
          return { ok: false, reason: 'NOT_ON_HOST', message: 'Set up the USB printer on the counter PC itself — Windows asks for permission on that screen.' };
        }
        const result = await setupWindowsUsbPrinter();
        logAudit(db, {
          workerId: w.workerId,
          action: 'PRINTER_USB_SETUP',
          entityType: 'device_config',
          entityId: 'receipt',
          beforeValue: null,
          afterValue: result,
          deviceId,
        });
        return result;
      },
      IPC_CHANNELS_RECEIPT.RECEIPT_SETUP_USB_PRINTER,
    ),
  );
}

// --- Payment settings handlers -------------------------------------------

import {
  IPC_CHANNELS_PAYMENT_SETTINGS,
  IPC_CHANNELS_SHIFT_SETTINGS,
  type ShiftSettingsResponse, type ShiftSettingsSetRequest,
  type PaymentSettingsResponse, type PaymentSettingsSetRequest,
} from '../../shared/types/ipc.js';
import { getPaymentSettings, setPaymentSettings } from '../services/paymentSettings.js';

export function registerPaymentSettingsHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  // Read — any signed-in worker: checkout needs to know whether to offer
  // Bank transfer.
  ipcMain.handle(IPC_CHANNELS_PAYMENT_SETTINGS.PAYMENT_SETTINGS_GET,
    wrap<void, PaymentSettingsResponse>(
      () => {
        requireWorker();
        return getPaymentSettings(db);
      },
      IPC_CHANNELS_PAYMENT_SETTINGS.PAYMENT_SETTINGS_GET,
    ),
  );

  // Write — OWNER/FOUNDER only. How the shop banks is the owner's call.
  ipcMain.handle(IPC_CHANNELS_PAYMENT_SETTINGS.PAYMENT_SETTINGS_SET,
    wrap<PaymentSettingsSetRequest, PaymentSettingsResponse>(
      (req) => {
        const w = requireWorker();
        if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
          throw new Error('Only OWNER or FOUNDER can change payment settings.');
        }
        const before = getPaymentSettings(db);
        const after = setPaymentSettings(db, { bankInUse: req.bankInUse });
        logAudit(db, {
          workerId: w.workerId,
          action: 'PAYMENT_SETTINGS_CHANGED',
          entityType: 'device_config',
          entityId: 'payments',
          beforeValue: before,
          afterValue: after,
          deviceId,
        });
        return after;
      },
      IPC_CHANNELS_PAYMENT_SETTINGS.PAYMENT_SETTINGS_SET,
    ),
  );
}

// --- Shift settings (closing forgotten shifts by themselves) --------------
export function registerShiftSettingsHandlers(ipcMain: IpcRegistrar, db: DB, deviceId: string): void {
  ipcMain.handle(IPC_CHANNELS_SHIFT_SETTINGS.SHIFT_SETTINGS_GET, wrap<void, ShiftSettingsResponse>(
    () => { requireWorker(); return getShiftSettings(db); },
    IPC_CHANNELS_SHIFT_SETTINGS.SHIFT_SETTINGS_GET,
  ));
  ipcMain.handle(IPC_CHANNELS_SHIFT_SETTINGS.SHIFT_SETTINGS_SET, wrap<ShiftSettingsSetRequest, ShiftSettingsResponse>(
    (req) => {
      const w = requireWorker();
      if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
        throw new Error('Only OWNER or FOUNDER can change shift settings.');
      }
      const before = getShiftSettings(db);
      const after = setShiftSettings(db, req);
      logAudit(db, {
        workerId: w.workerId, action: 'SHIFT_SETTINGS_CHANGED', entityType: 'device_config',
        entityId: 'shifts', beforeValue: before, afterValue: after, deviceId,
      });
      return after;
    },
    IPC_CHANNELS_SHIFT_SETTINGS.SHIFT_SETTINGS_SET,
  ));
}

// --- Sync provisioning + status (Phase 3 multi-shop) -----------------------
export function registerSyncHandlers(ipcMain: IpcRegistrar, db: DB, deviceId: string): void {
  ipcMain.handle(IPC_CHANNELS_SYNC.SYNC_GET_STATUS, wrap<void, SyncStatus>(
    () => { requireWorker(); return getSyncStatus(db); },
    IPC_CHANNELS_SYNC.SYNC_GET_STATUS,
  ));

  ipcMain.handle(IPC_CHANNELS_SYNC.SYNC_GET_CONFIG, wrap<void, SyncConfigView>(
    () => { requireWorker(); return readSyncConfigView(db); },
    IPC_CHANNELS_SYNC.SYNC_GET_CONFIG,
  ));

  // OWNER/FOUNDER only. Validates the URL, writes device_config, audit-logs.
  // Takes effect on next launch (the sync worker is started at boot).
  ipcMain.handle(IPC_CHANNELS_SYNC.SYNC_SET_CONFIG, wrap<SyncSetConfigRequest, SyncConfigView>(
    (req) => {
      const w = requireWorker();
      if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
        throw new Error('Only OWNER or FOUNDER can change sync settings.');
      }
      const url = (req.centralUrl ?? '').trim();
      if (url && !/^https?:\/\//i.test(url)) {
        throw new Error('Central URL must start with http:// or https://');
      }
      writeSyncConfig(db, {
        shopId: (req.shopId ?? '').trim(),
        centralUrl: url,
        token: req.token?.trim() || undefined,
        role: req.role === 'HQ' ? 'HQ' : 'SHOP',
      });
      logAudit(db, {
        workerId: w.workerId,
        action: 'SYNC_CONFIG_CHANGED',
        entityType: 'device_config',
        entityId: 'sync',
        deviceId,
        afterValue: { shopId: req.shopId, centralUrl: url, role: req.role, tokenSet: Boolean(req.token?.trim()) },
      });
      return readSyncConfigView(db);
    },
    IPC_CHANNELS_SYNC.SYNC_SET_CONFIG,
  ));

  // OWNER/FOUNDER only. Self-service branch onboarding: asks the central store
  // to mint a sibling shop under THIS install's OWN company (using this shop's
  // own token as proof of membership — see supabase/functions/add-shop). This
  // install must already be provisioned; the new branch's token is returned to
  // the renderer exactly once so the OWNER can copy it into that branch's own
  // Settings -> Sync. Nothing is persisted locally about the new shop.
  ipcMain.handle(IPC_CHANNELS_SYNC.SYNC_ADD_SHOP, wrap<AddShopRequest, AddShopResult>(
    async (req) => {
      const w = requireWorker();
      if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
        throw new Error('Only OWNER or FOUNDER can add a branch.');
      }
      const cfg = readSyncConfig(db);
      if (!cfg) {
        throw new Error(
          'This branch isn\'t connected to a central store yet. Configure Sync here first.',
        );
      }
      const newShopId = (req.shopId ?? '').trim();
      if (!newShopId) throw new Error('Shop code is required.');

      const result = await addShopToCentral(cfg.centralUrl, cfg.token, newShopId);

      logAudit(db, {
        workerId: w.workerId,
        action: 'SYNC_SHOP_ADDED',
        entityType: 'device_config',
        entityId: 'sync',
        deviceId,
        afterValue: { shopId: result.shopId, role: result.role },
      });
      return { ...result, centralUrl: cfg.centralUrl };
    },
    IPC_CHANNELS_SYNC.SYNC_ADD_SHOP,
  ));

  // OWNER/FOUNDER only. Makes this till its company's
  // HQ on the central store (the previous HQ becomes a branch), then queues
  // this till's whole catalog to send so branches can pull it (sync/hq.ts).
  ipcMain.handle(IPC_CHANNELS_SYNC.SYNC_MAKE_HQ, wrap<void, SyncMakeHqResult>(
    async () => {
      const w = requireWorker();
      if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
        throw new Error('Only OWNER or FOUNDER can choose the HQ.');
      }
      const cfg = readSyncConfig(db);
      if (!cfg) throw new Error('This till isn\'t connected to the central store yet.');
      const before = cfg.role;
      const r = await makeThisTillHq(db, cfg);
      logAudit(db, {
        workerId: w.workerId,
        action: 'SYNC_MADE_HQ',
        entityType: 'device_config',
        entityId: 'sync',
        deviceId,
        beforeValue: { role: before },
        afterValue: { role: 'HQ', shopId: cfg.shopId },
      });
      return { role: 'HQ', hqShopId: r.hqShopId };
    },
    IPC_CHANNELS_SYNC.SYNC_MAKE_HQ,
  ));
}

// --- Phase 4 workstream C: WhatsApp pending orders (accept/reject) --------

import {
  IPC_CHANNELS_PENDING_ORDERS,
  type PendingOrderGetRequest, type PendingOrderDetail,
  type PendingOrderCompleteDeliveryRequest, type PendingOrderCompleteDeliveryResponse,
  type PendingOrderMarkDispatchedRequest,
  type PendingOrderMarkFulfilledRequest,
  type PendingOrderMarkPackedRequest,
  type PendingOrderRejectRequest, type PendingOrdersListResponse,
  type ResolvedPendingOrder,
} from '../../shared/types/ipc.js';
import {
  completePendingOrderDelivery,
  getPendingOrder, listDeliveryOrders, listPendingOrders,
  markPendingOrderDispatched, markPendingOrderFulfilled, markPendingOrderPacked,
  rejectPendingOrder,
  resolvePendingOrderForCart,
} from '../services/pendingOrders.js';

export function registerPendingOrdersHandlers(
  ipcMain: IpcRegistrar,
  db: DB,
  deviceId: string,
): void {
  ipcMain.handle(IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_LIST, wrap<void, PendingOrdersListResponse>(
    () => { requireWorker(); return { orders: listPendingOrders(db) }; },
    IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_LIST,
  ));

  ipcMain.handle(IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_DELIVERY_LIST, wrap<void, PendingOrdersListResponse>(
    () => { requireWorker(); return { orders: listDeliveryOrders(db) }; },
    IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_DELIVERY_LIST,
  ));

  ipcMain.handle(IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_GET, wrap<PendingOrderGetRequest, PendingOrderDetail>(
    (req) => {
      requireWorker();
      const order = getPendingOrder(db, req.orderId);
      if (!order) throw new Error(`Order ${req.orderId} not found.`);
      return order;
    },
    IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_GET,
  ));

  ipcMain.handle(IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_RESOLVE_FOR_CART, wrap<PendingOrderGetRequest, ResolvedPendingOrder>(
    (req) => {
      requireWorker();
      return resolvePendingOrderForCart(db, req.orderId, DEFAULT_LOCATION_ID);
    },
    IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_RESOLVE_FOR_CART,
  ));

  ipcMain.handle(IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_REJECT, wrap<PendingOrderRejectRequest, void>(
    (req) => {
      const w = requireWorker();
      rejectPendingOrder(db, { orderId: req.orderId, reason: req.reason, workerId: w.workerId, deviceId });
    },
    IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_REJECT,
  ));

  // Called by the renderer right after completeSale succeeds for a cart that
  // was loaded from an accepted order — see SaleScreen's fulfilment writeback.
  ipcMain.handle(IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_MARK_FULFILLED, wrap<PendingOrderMarkFulfilledRequest, void>(
    (req) => {
      const w = requireWorker();
      markPendingOrderFulfilled(db, { orderId: req.orderId, saleId: req.saleId, workerId: w.workerId, deviceId });
    },
    IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_MARK_FULFILLED,
  ));

  ipcMain.handle(IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_MARK_PACKED, wrap<PendingOrderMarkPackedRequest, void>(
    (req) => {
      const w = requireWorker();
      markPendingOrderPacked(db, { orderId: req.orderId, workerId: w.workerId, deviceId });
    },
    IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_MARK_PACKED,
  ));

  ipcMain.handle(IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_MARK_DISPATCHED, wrap<PendingOrderMarkDispatchedRequest, void>(
    (req) => {
      const w = requireWorker();
      markPendingOrderDispatched(db, {
        orderId: req.orderId,
        driverId: req.driverId,
        deliveryFeePesewas: req.deliveryFeePesewas,
        deliveryCostPesewas: req.deliveryCostPesewas,
        workerId: w.workerId,
        deviceId,
      });
    },
    IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_MARK_DISPATCHED,
  ));

  ipcMain.handle(IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_COMPLETE_DELIVERY,
    wrap<PendingOrderCompleteDeliveryRequest, PendingOrderCompleteDeliveryResponse>(
      (req) => {
        const w = requireWorker();
        return completePendingOrderDelivery(db, {
          orderId: req.orderId,
          outcome: req.outcome,
          confirmationCode: req.confirmationCode,
          confirmationName: req.confirmationName,
          failureReason: req.failureReason,
          workerId: w.workerId,
          deviceId,
        });
      },
      IPC_CHANNELS_PENDING_ORDERS.PENDING_ORDERS_COMPLETE_DELIVERY,
    ),
  );
}

// --- Activation: machine-bound licence key ---------------------------------
//
// Deliberately NOT behind requireWorker(): activation happens before the
// first-run wizard, so there is no worker to require. It is also harmless —
// the only write it permits is storing a key the vendor signed.

import { activate as activateInstall, getActivationStatus } from '../services/activation.js';
import {
  IPC_CHANNELS_ACTIVATION,
  type ActivationActivateRequest, type ActivationActivateResponse,
  type ActivationStatusResponse,
} from '../../shared/types/ipc.js';

export function registerActivationHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
  userDataDir: string,
): void {
  ipcMain.handle(IPC_CHANNELS_ACTIVATION.ACTIVATION_STATUS,
    wrap<void, ActivationStatusResponse>(
      () => getActivationStatus(db, userDataDir),
      IPC_CHANNELS_ACTIVATION.ACTIVATION_STATUS,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_ACTIVATION.ACTIVATION_ACTIVATE,
    wrap<ActivationActivateRequest, ActivationActivateResponse>(
      (req) => activateInstall(db, req.key, deviceId, userDataDir),
      IPC_CHANNELS_ACTIVATION.ACTIVATION_ACTIVATE,
    ),
  );
}

// --- App version and updates ----------------------------------------------

import {
  IPC_CHANNELS_APP,
  type AppAboutResponse, type AppOpenDownloadPageResponse, type AppUpdateCheckResponse,
  type AppAutoUpdateSetRequest, type AppAutoUpdateSetResponse, type AppInstallUpdateNowResponse,
} from '../../shared/types/ipc.js';
import { RELEASES_PAGE, type Edition, type UpdateInfo } from '../services/updateCheck.js';
import type { AutoUpdater } from '../services/autoUpdate.js';

const EDITION_NAMES: Record<Edition, string> = {
  STANDARD: 'Counter', VAT: 'Counter VAT', FRIENDLY: 'Counter Friendly', COUNTERS: 'Counters',
};

/** Version, edition and update status. The checks run in updateCheck.ts and
 *  are passed in as `updates`; opening the download page is for the shop PC
 *  only (a phone on the LAN must not open a browser on the host). */
export function registerAppInfoHandlers(
  ipcMain: IpcRegistrar,
  info: {
    version: string;
    edition: Edition;
    platform: string;
    arch: string;
    updates: { current: () => UpdateInfo | null; checkNow: () => Promise<UpdateInfo | null> };
    openExternal?: (url: string) => Promise<void>;
    autoUpdater?: AutoUpdater;
  },
): void {
  const onShopPc = () => !requestSession.getStore() && !!info.openExternal;
  const requireOwner = (what: string) => {
    const w = requireWorker();
    if (w.role !== 'OWNER' && w.role !== 'FOUNDER') throw new Error(`Only OWNER or FOUNDER can ${what}.`);
    return w;
  };

  ipcMain.handle(IPC_CHANNELS_APP.APP_ABOUT, wrap<void, AppAboutResponse>(
    () => {
      requireWorker();
      return {
        version: info.version,
        edition: info.edition,
        editionName: EDITION_NAMES[info.edition],
        platform: info.platform,
        arch: info.arch,
        update: info.updates.current(),
        canOpenDownloadPage: onShopPc(),
        autoUpdate: info.autoUpdater?.state() ?? null,
        cloudBackup: currentCloudBackupStatus(),
      };
    },
    IPC_CHANNELS_APP.APP_ABOUT,
  ));

  ipcMain.handle(IPC_CHANNELS_APP.APP_UPDATE_CHECK, wrap<void, AppUpdateCheckResponse>(
    async () => {
      requireWorker();
      void info.autoUpdater?.checkNow();
      return info.updates.checkNow();
    },
    IPC_CHANNELS_APP.APP_UPDATE_CHECK,
  ));

  ipcMain.handle(IPC_CHANNELS_APP.APP_AUTO_UPDATE_SET, wrap<AppAutoUpdateSetRequest, AppAutoUpdateSetResponse>(
    (req) => {
      const w = requireOwner('change automatic updates');
      if (typeof req?.enabled !== 'boolean') throw new Error('enabled must be true or false');
      if (!info.autoUpdater) throw new Error('Automatic updates are not available here.');
      return info.autoUpdater.setEnabled(req.enabled, w.workerId);
    },
    IPC_CHANNELS_APP.APP_AUTO_UPDATE_SET,
  ));

  // The restart happens on the shop PC, so only from the shop PC: a phone
  // must not close the till under the person standing at it.
  ipcMain.handle(IPC_CHANNELS_APP.APP_INSTALL_UPDATE_NOW, wrap<void, AppInstallUpdateNowResponse>(
    () => {
      const w = requireOwner('install an update');
      if (!onShopPc()) throw new Error('Install the update on the shop PC');
      if (!info.autoUpdater) throw new Error('Automatic updates are not available here.');
      info.autoUpdater.installNow(w.workerId);
      return { installing: true };
    },
    IPC_CHANNELS_APP.APP_INSTALL_UPDATE_NOW,
  ));

  ipcMain.handle(IPC_CHANNELS_APP.APP_OPEN_DOWNLOAD_PAGE, wrap<void, AppOpenDownloadPageResponse>(
    async () => {
      requireWorker();
      if (!onShopPc()) throw new Error('Open the download page on the shop PC');
      const url = info.updates.current()?.releaseUrl ?? RELEASES_PAGE;
      // Only ever this project's releases, whatever the stored answer says.
      await info.openExternal!(url.startsWith(`${RELEASES_PAGE}/`) ? url : RELEASES_PAGE);
      return { opened: true };
    },
    IPC_CHANNELS_APP.APP_OPEN_DOWNLOAD_PAGE,
  ));
}

// --- Business profile and product category handlers ----------------------

import {
  IPC_CHANNELS_BUSINESS,
  type BusinessSettingsResponse, type BusinessSetSettingsRequest,
  type CategoryListResponse, type CategoryAddRequest, type CategoryUpdateRequest,
  type ProductCategoryItem,
} from '../../shared/types/ipc.js';
import {
  getBusinessSettings, setBusinessSettings,
  listProductCategories, addProductCategory, updateProductCategory,
} from '../services/businessProfile.js';

function requireOwnerOrFounder(what: string): { workerId: string; fullName: string; role: string } {
  const w = requireWorker();
  if (w.role !== 'OWNER' && w.role !== 'FOUNDER') {
    throw new Error(`Only OWNER or FOUNDER can ${what}.`);
  }
  return w;
}

export function registerBusinessHandlers(
  ipcMain: IpcRegistrar,
  db: import('better-sqlite3').Database,
  deviceId: string,
): void {
  // Read — any signed-in worker: every screen's wording depends on it.
  ipcMain.handle(IPC_CHANNELS_BUSINESS.BUSINESS_GET_SETTINGS,
    wrap<void, BusinessSettingsResponse>(
      () => {
        requireWorker();
        return getBusinessSettings(db);
      },
      IPC_CHANNELS_BUSINESS.BUSINESS_GET_SETTINGS,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_BUSINESS.BUSINESS_SET_SETTINGS,
    wrap<BusinessSetSettingsRequest, BusinessSettingsResponse>(
      (req) => {
        const w = requireOwnerOrFounder('change what the shop sells');
        const before = getBusinessSettings(db);
        const after = setBusinessSettings(db, req);
        logAudit(db, {
          workerId: w.workerId,
          action: 'BUSINESS_SETTINGS_CHANGED',
          entityType: 'device_config',
          entityId: 'business',
          beforeValue: before,
          afterValue: after,
          deviceId,
        });
        return after;
      },
      IPC_CHANNELS_BUSINESS.BUSINESS_SET_SETTINGS,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_BUSINESS.CATEGORY_LIST,
    wrap<void, CategoryListResponse>(
      () => {
        requireWorker();
        return { categories: listProductCategories(db) };
      },
      IPC_CHANNELS_BUSINESS.CATEGORY_LIST,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_BUSINESS.CATEGORY_ADD,
    wrap<CategoryAddRequest, ProductCategoryItem>(
      (req) => {
        const w = requireOwnerOrFounder('add product categories');
        const row = addProductCategory(db, { label: req.label, actorId: w.workerId });
        logAudit(db, {
          workerId: w.workerId,
          action: 'PRODUCT_CATEGORY_ADDED',
          entityType: 'product_categories',
          entityId: row.code,
          afterValue: row,
          deviceId,
        });
        return row;
      },
      IPC_CHANNELS_BUSINESS.CATEGORY_ADD,
    ),
  );

  ipcMain.handle(IPC_CHANNELS_BUSINESS.CATEGORY_UPDATE,
    wrap<CategoryUpdateRequest, ProductCategoryItem>(
      (req) => {
        const w = requireOwnerOrFounder('change product categories');
        const before = listProductCategories(db).find((c) => c.code === req.code) ?? null;
        const row = updateProductCategory(db, { ...req, actorId: w.workerId });
        logAudit(db, {
          workerId: w.workerId,
          action: 'PRODUCT_CATEGORY_CHANGED',
          entityType: 'product_categories',
          entityId: row.code,
          beforeValue: before,
          afterValue: row,
          deviceId,
        });
        return row;
      },
      IPC_CHANNELS_BUSINESS.CATEGORY_UPDATE,
    ),
  );
}

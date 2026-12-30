// Electron main entry. Boots the app, creates the BrowserWindow, wires IPC.

import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import log from 'electron-log/main';
import { COUNTERS_DECOY_ENABLED, FRIENDLY_UI_ENABLED } from '../shared/lib/buildFlags.js';
import { VAT_ENABLED } from '../shared/lib/vat.js';

log.initialize();
log.transports.file.level = 'info';
log.transports.console.level = 'debug';

const isDev = !app.isPackaged;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;
let countersDecoyRefreshTimer: ReturnType<typeof setInterval> | null = null;

if (COUNTERS_DECOY_ENABLED) {
  app.setName('Counters');
} else if (FRIENDLY_UI_ENABLED && app.isPackaged) {
  // The packaged app's package.json carries only `name: "counter"`, so without
  // this Electron resolves userData to the same folder as a development run —
  // the installed Friendly till would open the dev database. Must run before
  // anything calls app.getPath('userData'). Dev runs keep the dev database.
  app.setName('Counter Friendly');
}

function resolveMigrationsDir(defaultMigrationsDir: () => string): string {
  if (app.isPackaged) {
    // electron-builder extraResources puts migrations/ next to the asar
    // archive at process.resourcesPath/migrations.
    const packaged = path.join(process.resourcesPath, 'migrations');
    if (fs.existsSync(packaged)) return packaged;
  }
  return defaultMigrationsDir();
}

function resolveWindowIconPath(): string | undefined {
  // Linux X11 reads the taskbar / window-frame icon from BrowserWindow.icon.
  // macOS uses the .icns bundled into the .app and ignores this. Windows
  // picks the icon out of the embedded .ico in the .exe, so this is also a
  // no-op there at runtime — but providing the path is harmless.
  if (app.isPackaged) {
    const packaged = path.join(process.resourcesPath, 'icon.png');
    if (fs.existsSync(packaged)) return packaged;
  } else {
    const dev = path.join(__dirname, '../../build/icon.png');
    if (fs.existsSync(dev)) return dev;
  }
  return undefined;
}

function pickStartupBackground(): string {
  // The renderer reads the chosen theme from localStorage and applies the
  // matching CSS variables, but that happens *after* the window is shown.
  // For the brief pre-render moment, fall back to the OS-level preference
  // so we don't flash a wrong-coloured frame.
  return nativeTheme.shouldUseDarkColors ? '#0A0C10' : '#EDEDF3';
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 720,
    backgroundColor: pickStartupBackground(),
    icon: resolveWindowIconPath(),
    autoHideMenuBar: true,
    title: 'Counter',
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (isDev && process.env['VITE_DEV_SERVER_URL']) {
    mainWindow.loadURL(process.env['VITE_DEV_SERVER_URL']);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(async () => {
  const [
    connection,
    migrations,
    device,
    boot,
    registryModule,
    sessionModule,
    printerModule,
    receiptConfigModule,
    syncPush,
    syncPull,
    syncPullOrders,
    syncPullIntelligence,
    syncTransport,
    syncConfig,
    httpManager,
    handlers,
    intelligence,
  ] = await Promise.all([
    import('./db/connection.js'),
    import('./db/migrations.js'),
    import('./db/deviceId.js'),
    import('./services/boot.js'),
    import('./ipc/registry.js'),
    import('./ipc/session.js'),
    import('./printer/printer.js'),
    import('./services/receiptConfig.js'),
    import('./sync/push.js'),
    import('./sync/pull.js'),
    import('./sync/pullOrders.js'),
    import('./sync/pullIntelligence.js'),
    import('./sync/httpTransport.js'),
    import('./sync/config.js'),
    import('./http/manager.js'),
    import('./ipc/handlers.js'),
    import('./services/intelligence.js'),
  ]);

  // Console-print fallback is a dev convenience only. In the packaged app an
  // unconfigured/unreachable station must fail loud, never silently "succeed".
  printerModule.setPrinterDevMode(isDev);
  // Receipts print as a picture in Verdana (like the on-screen preview);
  // anything that stops the picture falls back to the printer's own font.
  if (process.env['COUNTER_RECEIPT_TEXT_ONLY'] !== '1') {
    const { renderReceiptBitmap } = await import('./printer/electronRaster.js');
    printerModule.setReceiptRasterizer(renderReceiptBitmap);
  }
  const userData = app.getPath('userData');
  const dbPath = connection.defaultDbPath(userData);
  log.info(`[main] DB path: ${dbPath}`);

  const db = connection.connect({ filePath: dbPath, verbose: isDev });
  const migrationsDir = resolveMigrationsDir(connection.defaultMigrationsDir);
  log.info(`[main] migrations dir: ${migrationsDir}`);
  const result = migrations.runMigrations(db, migrationsDir, {
    snapshotDir: path.join(userData, 'pre-migration-backups'),
  });
  if (result.snapshot?.ok) {
    log.info(`[main] pre-migration snapshot: ${result.snapshot.path} (${result.snapshot.sizeBytes} bytes, pruned ${result.snapshot.pruned})`);
  } else if (result.snapshot) {
    // Migrate anyway: refusing to start would stop the shop trading, and this
    // is no worse than before snapshots existed.
    log.error(`[main] pre-migration snapshot FAILED, migrating without one: ${result.snapshot.error}`);
  }
  log.info(`[main] migrations applied: ${result.applied.length}, already applied: ${result.alreadyApplied.length}`);

  const deviceId = device.getDeviceId(db);
  log.info(`[main] deviceId: ${deviceId}`);

  if (COUNTERS_DECOY_ENABLED) {
    log.info('[counters] decoy build enabled; using isolated Counters DB with synthetic low-volume data');
    const decoySeed = await import('./services/decoySeed.js');
    // Synthetic data must never keep the till from opening.
    try {
      decoySeed.ensureCountersDecoySeed(db, deviceId, userData);
    } catch (err) {
      log.error('[counters] decoy seed failed:', err);
    }
    countersDecoyRefreshTimer = setInterval(() => {
      try {
        decoySeed.refreshCountersDecoyData(db, deviceId);
      } catch (err) {
        log.error('[counters] decoy refresh failed:', err);
      }
    }, 10 * 60 * 1000);
    countersDecoyRefreshTimer.unref?.();
  }

  printerModule.setPrinterInterfaceSpecs(receiptConfigModule.getReceiptConfig(db));

  // Rehydrate persisted HTTP sessions so a reboot (e.g. load-shedding)
  // doesn't sign every LAN device out mid-shift. No-op for desktop IPC.
  sessionModule.initTokenStore(db);

  // Boot-time reconciliation: heal cached customer balances against truth.
  // Silent unless drift was found.
  try {
    const reconcile = boot.reconcileAllCustomersOnBoot(db, deviceId);
    if (reconcile.customersHealed > 0) {
      log.warn(
        `[main] reconcile: healed ${reconcile.customersHealed} of ${reconcile.customersScanned} customers ` +
        `(total drift ${reconcile.totalDriftPesewas} pesewas)`,
      );
      for (const d of reconcile.details) {
        log.info(`[main] reconcile: ${d.displayName} ${d.previousPesewas} -> ${d.newPesewas}`);
      }
    } else {
      log.info(`[main] reconcile: ${reconcile.customersScanned} customers, no drift`);
    }
  } catch (err) {
    // Reconcile failures should not block app startup — log and move on.
    log.error('[main] reconcile failed (non-fatal):', err);
  }

  // Payment promises past their date are broken; their sales show overdue again.
  try {
    const { expireBrokenPromises } = await import('./services/debtPromises.js');
    const broken = expireBrokenPromises(db, deviceId);
    if (broken.length) log.info(`[debt] ${broken.length} payment promise(s) marked broken`);
  } catch (err) {
    log.error('[debt] promise expiry failed (non-fatal):', err);
  }

  // Build the persisted daily brief before the renderer mounts. Failures are
  // advisory-only and must never prevent the till from starting.
  try {
    const intelligenceResult = intelligence.refreshIntelligence(db, {
      deviceId, trigger: 'BOOT',
    });
    log.info(`[intelligence] boot refresh ${intelligenceResult.skipped ? 'skipped' : 'complete'} ` +
      `(${intelligenceResult.generatedCount} new, ${intelligenceResult.updatedCount} refreshed, ` +
      `${intelligenceResult.resolvedCount} cleared, ${intelligenceResult.durationMs}ms)`);
  } catch (err) {
    log.error('[intelligence] boot refresh failed (non-fatal):', err);
  }

  // One registry tees every handler to the live ipcMain (desktop IPC) and
  // into a channel map the Phase 1 HTTP server can dispatch against.
  const registry = new registryModule.HandlerRegistry(ipcMain);
  handlers.registerIpcHandlers(registry, db, deviceId, app);
  handlers.registerSession5Handlers(registry, db, deviceId);
  handlers.registerSession6Handlers(registry, db, deviceId);
  handlers.registerSession7Handlers(registry, db, deviceId);
  handlers.registerSession8Handlers(registry, db, deviceId, { openExternal: (url) => shell.openExternal(url) });
  handlers.registerSession9Handlers(registry, db, deviceId);
  handlers.registerSession11Handlers(registry, db, deviceId);
  handlers.registerSession11SuppliersHandlers(registry, db, deviceId);
  handlers.registerSession12AuditHandlers(registry, db, deviceId);
  handlers.registerSession12BreakageHandlers(registry, db, deviceId, app);
  handlers.registerSession12ReprintHandlers(registry, db, deviceId);
  handlers.registerSession12StockHandlers(registry, db, deviceId);
  handlers.registerSession14ReprintHandlers(registry, db, deviceId);
  handlers.registerSession15PeriodHandlers(registry, db, deviceId);
  handlers.registerSession15ExcHandlers(registry, db, deviceId);
  handlers.registerSession16ReorderHandlers(registry, db, deviceId);
  handlers.registerSession17ExpenseHandlers(registry, db, deviceId, app);
  handlers.registerSession18RecoveryHandlers(registry, db, deviceId);
  handlers.registerBackupHandlers(registry, app, db, deviceId);
  handlers.registerStatementHandlers(registry, db);
  handlers.registerCpoHandlers(registry, db, deviceId);
  handlers.registerReturnsHandlers(registry, db, deviceId);
  handlers.registerSupplierPaymentsHandlers(registry, db, deviceId);
  handlers.registerReportsHandlers(registry, db, deviceId);
  handlers.registerCatalogTransferHandlers(registry, db, app, deviceId);
  handlers.registerReceiptConfigHandlers(registry, db, deviceId);
  handlers.registerPaymentSettingsHandlers(registry, db, deviceId);
  handlers.registerShiftSettingsHandlers(registry, db, deviceId);
  handlers.registerBusinessHandlers(registry, db, deviceId);
  handlers.registerSyncHandlers(registry, db, deviceId);
  handlers.registerPendingOrdersHandlers(registry, db, deviceId);
  handlers.registerIntelligenceHandlers(registry, db, deviceId);
  handlers.registerActivationHandlers(registry, db, deviceId, userData);

  // Version and update notice: which build this is, and whether GitHub has a
  // newer release (updateCheck.ts; nothing is downloaded).
  const updateCheck = await import('./services/updateCheck.js');
  const edition = COUNTERS_DECOY_ENABLED ? 'COUNTERS' as const
    : FRIENDLY_UI_ENABLED ? 'FRIENDLY' as const
    : VAT_ENABLED ? 'VAT' as const
    : 'STANDARD' as const;
  const appInfo = { version: app.getVersion(), edition, platform: process.platform, arch: process.arch };
  updateCheck.configureUpdateChecks({ currentVersion: appInfo.version, edition, platform: process.platform, arch: process.arch, userDataDir: userData });
  // Automatic updates (autoUpdate.ts): download in the background, install
  // only when no shift is open. Windows and Linux AppImage; not macOS (needs a
  // signed app) and not dev runs.
  const autoUpdateModule = await import('./services/autoUpdate.js');
  const autoUpdateOff = process.env['COUNTER_UPDATE_CHECK'] === '0' || process.env['COUNTER_AUTO_UPDATE'] === '0';
  const unsupportedReason = !app.isPackaged ? 'Not in a development run.'
    : process.platform === 'darwin' ? 'On a Mac, install updates from the download page (automatic updates need a signed app).'
    : process.platform === 'linux' && !process.env['APPIMAGE'] ? 'Only the AppImage updates itself on Linux.'
    : autoUpdateOff ? 'Switched off for this computer (COUNTER_AUTO_UPDATE=0).'
    : null;
  let updater: import('./services/autoUpdate.js').Updater | null = null;
  if (!unsupportedReason) {
    try {
      const { autoUpdater: eu } = await import('electron-updater');
      eu.logger = log;
      updater = eu as unknown as import('./services/autoUpdate.js').Updater;
    } catch (err) {
      log.warn(`[auto-update] updater unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const autoUpdater = new autoUpdateModule.AutoUpdater({
    db, deviceId, updater, unsupportedReason: unsupportedReason ?? (updater ? null : 'The updater could not start.'),
    log: (m) => log.info(m),
  });
  autoUpdater.start();
  handlers.registerAppInfoHandlers(registry, {
    ...appInfo,
    updates: { current: updateCheck.currentUpdateInfo, checkNow: updateCheck.checkForUpdateNow },
    openExternal: (url) => shell.openExternal(url),
    autoUpdater,
  });
  // Automatic online backup (cloudBackup.ts): a daily snapshot of the whole
  // database to the baked-in central store. Packaged, activated installs only.
  const cloudBackup = await import('./services/cloudBackup.js');
  const cloudForced = process.env['COUNTER_CLOUD_BACKUP'] === '1';
  const cloudOffReason = cloudBackup.cloudBackupSwitchedOff() ? 'Switched off for this computer (COUNTER_CLOUD_BACKUP=0).'
    : !app.isPackaged && !cloudForced ? 'Not in a development run.'
    : null;
  cloudBackup.configureCloudBackup({
    db, userDataDir: userData, deviceId, edition, appVersion: appInfo.version,
    enabled: !cloudOffReason, disabledReason: cloudOffReason,
    url: process.env['COUNTER_CLOUD_BACKUP_URL'] || undefined,
    log: (m) => log.info(m),
  });
  cloudBackup.startCloudBackups();
  // Forgotten shifts close at the shop's closing time, if the owner turned
  // that on (autoCloseShifts.ts). Checks now, then every five minutes.
  const autoClose = await import('./services/autoCloseShifts.js');
  autoClose.startAutoCloseShifts({
    db, deviceId, log: (m) => log.info(m),
    onClosed: () => { handlers.afterShiftClose(db, app, 'sys-system', deviceId); },
  });
  updateCheck.startUpdateChecks((u) => log.info(
    `[update] ${u.status}: running ${u.currentVersion}, latest ${u.latestVersion ?? 'unknown'}${u.error ? ` (${u.error})` : ''}`,
  ));
  log.info(`[main] IPC handlers registered: ${registry.handlers.size} channels`);

  // Activation: record (but never enforce) a key that has stopped matching this
  // machine. Warn-only by policy — a shop mid-shift must still be able to sell.
  try {
    const activation = await import('./services/activation.js');
    const st = activation.getActivationStatus(db, userData);
    if (!st.activated) {
      log.info('[activation] no key on file — first run will show the activation screen');
    } else if (st.machineMismatch) {
      log.warn(`[activation] key no longer valid on this machine: ${st.mismatchReason}`);
      activation.auditMismatchOnBoot(db, deviceId, userData);
    } else {
      log.info(`[activation] licensed to ${st.licensee} (machine ${st.machineCode})`);
    }
  } catch (err) {
    // Never let an activation problem stop the app booting.
    log.error('[activation] status check failed:', err);
  }

  // Embedded HTTP transport. Opt-in via COUNTER_HTTP=1 so production desktop
  // builds don't open a socket unless asked. Defaults to loopback; set
  // COUNTER_HTTP_HOST=0.0.0.0 to expose on the LAN. Optional TLS via
  // COUNTER_HTTPS_KEY / COUNTER_HTTPS_CERT (PEM file paths).
  // The LAN server is now a runtime toggle ("Phone access" in Settings),
  // persisted in device_config and managed by the http manager. The
  // COUNTER_HTTP / COUNTER_HTTP_HOST env vars still force it on (dev, kiosk),
  // and optional TLS is read here. autostartHttp() honours the persisted toggle.
  let tls: { key: Buffer; cert: Buffer } | undefined;
  const keyPath = process.env['COUNTER_HTTPS_KEY'];
  const certPath = process.env['COUNTER_HTTPS_CERT'];
  if (keyPath && certPath) {
    try {
      tls = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
    } catch (err) {
      log.error('[http] failed to read TLS key/cert; starting without TLS:', err);
    }
  }
  httpManager.initHttpManager({
    db,
    deviceId,
    registry,
    distDir: path.join(__dirname, '../../dist'),
    port: Number(process.env['COUNTER_HTTP_PORT'] ?? 4317),
    proxyTarget: isDev ? process.env['VITE_DEV_SERVER_URL'] : undefined,
    tls,
  }, db);
  httpManager.autostartHttp();

  // Background sync to the central store (Phase 3b). Every activated, packaged
  // till signs itself up (sync/enroll.ts) and then syncs; a shop set up by
  // hand in Settings -> Sync keeps its own settings.
  const startSyncWorkers = (syncCfg: import('./sync/config.js').SyncConfig): void => {
    const transport = syncTransport.createHttpTransport(syncCfg.centralUrl, syncCfg.token);
    syncPush.startSyncWorker(db, syncCfg.shopId, transport);
    // Shops pull the catalog; the worker idles while this till is HQ (the source),
    // so making a branch HQ from Settings -> Sync needs no restart.
    syncPull.startPullWorker(db, transport);
    // Orders pull runs on EVERY shop (including HQ) — unlike catalog, HQ has
    // no special role here; any branch can fulfil a WhatsApp order.
    syncPullOrders.startOrdersPullWorker(db, transport);
    if (syncCfg.role === 'HQ' && intelligence.getIntelligenceStage(db) === 'HQ') {
      syncPullIntelligence.startCompanyIntelligencePullWorker(db, transport, deviceId);
    }
    log.info(`[sync] workers started for ${syncCfg.role} ${syncCfg.shopId} -> ${syncCfg.centralUrl}`);
  };
  const syncEnroll = await import('./sync/enroll.js');
  const syncAutoOff = process.env['COUNTER_SYNC_AUTO'] === '0'
    || (!app.isPackaged && process.env['COUNTER_SYNC_AUTO'] !== '1');
  if (!syncAutoOff && syncEnroll.needsEnrolment(db)) {
    syncEnroll.startEnrolment(
      { db, deviceId, edition, enabled: true, log: (m) => log.info(m) },
      startSyncWorkers,
    );
  } else {
    const syncCfg = syncConfig.readSyncConfig(db);
    if (syncCfg) {
      // The central store says which till is HQ; a till that lost HQ while it
      // was off goes back to pulling the catalog. Offline: the role it had.
      const syncHq = await import('./sync/hq.js');
      void syncHq.refreshRoleFromCentral(db, syncCfg).then((r) => {
        if (r.changed) log.info(`[sync] central store has this till as ${r.config.role}`);
        if (r.error) log.warn(`[sync] role check failed, keeping ${syncCfg.role}: ${r.error}`);
        startSyncWorkers(r.config);
      });
    }
  }

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
}).catch(reportBootFailure);

/**
 * Boot failed before the window existed (the database wouldn't open, a
 * migration threw, a native module didn't load). Without this the rejection
 * went unhandled and the app sat running with no window and no message:
 * v0.4.0's arm64 Mac builds did exactly that. Say what happened, point at
 * the log, and quit so the next launch starts clean.
 */
function reportBootFailure(err: unknown): void {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
  log.error('[main] boot failed:', detail);
  const logFile = log.transports.file.getFile()?.path ?? 'the Counter log file';
  dialog.showErrorBox(
    `${app.getName()} could not start`,
    `${err instanceof Error ? err.message : String(err)}\n\n`
      + `The full details are in:\n${logFile}\n\n`
      + 'Send that file to your supplier. Nothing was sold or recorded.',
  );
  app.exit(1);
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (countersDecoyRefreshTimer) {
    clearInterval(countersDecoyRefreshTimer);
    countersDecoyRefreshTimer = null;
  }
});

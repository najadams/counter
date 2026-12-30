// AppearanceTab — theme switcher AND receipt customization.
//
// Theme persistence and the synchronous boot script that prevents FOUC live
// in src/renderer/store/theme.ts and index.html.
//
// Receipt customization is stored as a JSON blob in device_config
// (receipt_config) plus the existing shop_name / shop_subtitle keys. OWNER
// or FOUNDER only; cashiers see a read-only view with the same live
// preview.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { resolveChoice, useTheme } from '../../store/theme';
import { useSession } from '../../store/session';
import { counter } from '../../lib/ipc';
import { ReceiptBody } from '../../components/ReceiptPrintModal';
import type {
  ReceiptConfigResponse, ReceiptDensity, ReceiptInstalledPrinter, ReceiptPaperWidth,
} from '../../../shared/types/ipc';
import type { SaleReceipt } from '../../../shared/lib/receipt';
import { VAT_ENABLED, extractInclusiveVat } from '../../../shared/lib/vat';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';

export function AppearanceTab() {
  const choice = useTheme((s) => s.choice);
  const setChoice = useTheme((s) => s.setChoice);

  return (
    <div className="max-w-6xl flex flex-col gap-8">
      <section>
        <h2 className="text-text-secondary uppercase tracking-wider text-xs mb-3">Theme</h2>
        <div className="grid grid-cols-2 @6xl:grid-cols-4 gap-3">
          <ThemeCard
            label="Light"
            description="Calm off-white with a sea-teal accent."
            active={choice === 'light'}
            onClick={() => setChoice('light')}
            swatch={<Swatch bg="#F3F6F7" fg="#0F2A33" accent="#0B6E83" border="#B8C8CD" />}
          />
          <ThemeCard
            label="Dark"
            description="The same teal on deep blue-green, for dim shops."
            active={choice === 'dark'}
            onClick={() => setChoice('dark')}
            swatch={<Swatch bg="#0A1316" fg="#E4EDEF" accent="#3CB3C8" border="#34494F" />}
          />
          <ThemeCard
            label="High contrast"
            description="Strongest text and borders, for bright sun or low vision."
            active={choice === 'contrast'}
            onClick={() => setChoice('contrast')}
            swatch={<Swatch bg="#FFFFFF" fg="#06161B" accent="#005566" border="#0F2A33" />}
          />
          <ThemeCard
            label="System"
            description={`Follow OS · currently ${resolveChoice('system')}.`}
            active={choice === 'system'}
            onClick={() => setChoice('system')}
            swatch={<DiagonalSwatch />}
          />
        </div>
        <p className="text-xs text-text-tertiary mt-3">
          The choice is remembered on this device only. Printed receipts always use
          white paper with black ink, regardless of the screen theme.
        </p>
      </section>

      <ReceiptSection />
    </div>
  );
}

// --- Receipt customization section ---------------------------------------

const SAMPLE_RECEIPT: SaleReceipt = {
  shopName: 'COUNTER SHOP',
  shopSubtitle: 'Accra, Ghana',
  receiptId: 'sale-preview-7c4b9aa1',
  workerName: 'Beatrice',
  saleAt: new Date().toISOString(),
  channel: 'WALK_IN',
  customerName: null,
  lines: [
    { quantity: 1, name: '5star', unitPricePesewas: 4400, lineTotalPesewas: 4400 },
    { quantity: 1, name: '5star choco malt', unitPricePesewas: 4700, lineTotalPesewas: 4700 },
    { quantity: 2, name: '5star kids', unitPricePesewas: 3100, lineTotalPesewas: 6200 },
  ],
  subtotalPesewas: 15300,
  discountPesewas: 0,
  totalPesewas: 15300,
  showVatBreakdown: true,
  payment: {
    method: 'CASH',
    cashGivenPesewas: 15300,
    changePesewas: 0,
  },
  payments: [{
    method: 'CASH',
    amountPesewas: 15300,
    cashGivenPesewas: 15300,
    changePesewas: 0,
  }],
};

interface InlineMessage { kind: 'success' | 'danger'; text: string }

function ReceiptSection(): JSX.Element {
  const role = useSession((s) => s.workerRole);
  const isOwner = role === 'OWNER' || role === 'FOUNDER';

  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [config, setConfig] = useState<ReceiptConfigResponse | null>(null);
  const [draft, setDraft] = useState<ReceiptConfigResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingStation, setTestingStation] = useState<'counter' | 'door' | null>(null);
  const [message, setMessage] = useState<InlineMessage | null>(null);
  const [printers, setPrinters] = useState<PrinterList>({ loading: false, list: [], error: null, canSetupUsb: false });
  const [settingUpUsb, setSettingUpUsb] = useState(false);

  async function loadPrinters(): Promise<ReceiptInstalledPrinter[]> {
    setPrinters((p) => ({ ...p, loading: true }));
    const r = await counter.receiptListPrinters();
    if (!r.success) {
      setPrinters({ loading: false, list: [], error: r.error, canSetupUsb: false });
      return [];
    }
    setPrinters({ loading: false, list: r.data.printers, error: r.data.error ?? null, canSetupUsb: r.data.canSetupUsb });
    return r.data.printers;
  }

  useEffect(() => {
    if (isOwner) void loadPrinters();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOwner]);

  async function setupUsbPrinter() {
    setSettingUpUsb(true);
    setMessage(null);
    const r = await counter.receiptSetupUsbPrinter();
    setSettingUpUsb(false);
    if (!r.success) {
      setMessage({ kind: 'danger', text: r.error });
      return;
    }
    if (!r.data.ok) {
      setMessage({ kind: 'danger', text: r.data.message });
      return;
    }
    await loadPrinters();
    patch('counterPrinterInterface', `printer:${r.data.printerName}`);
    setMessage({
      kind: 'success',
      text: `"${r.data.printerName}" is ready on ${r.data.port}. Press Test print on the Counter printer.`,
    });
  }

  useEffect(() => {
    void (async () => {
      const r = await counter.receiptGetConfig();
      if (!r.success) {
        setLoadError(r.error);
        setLoaded(true);
        return;
      }
      setConfig(r.data);
      setDraft(r.data);
      setLoaded(true);
    })();
  }, []);

  const dirty = useMemo(
    () => !!config && !!draft && JSON.stringify(config) !== JSON.stringify(draft),
    [config, draft],
  );

  async function save() {
    if (!draft) return;
    setSaving(true);
    setMessage(null);
    const r = await counter.receiptSetConfig(draft);
    setSaving(false);
    if (!r.success) {
      setMessage({ kind: 'danger', text: r.error });
      return;
    }
    setConfig(r.data);
    setDraft(r.data);
    setMessage({ kind: 'success', text: 'Receipt settings saved.' });
  }

  async function testPrinter(station: 'counter' | 'door') {
    if (!draft) return;
    setSaving(true);
    setTestingStation(station);
    setMessage(null);

    if (dirty) {
      const saved = await counter.receiptSetConfig(draft);
      if (!saved.success) {
        setSaving(false);
        setTestingStation(null);
        setMessage({ kind: 'danger', text: saved.error });
        return;
      }
      setConfig(saved.data);
      setDraft(saved.data);
    }

    const r = await counter.receiptTestPrinter({ station });
    setSaving(false);
    setTestingStation(null);
    if (!r.success) {
      setMessage({ kind: 'danger', text: r.error });
      return;
    }
    if (!r.data.printed) {
      setMessage({ kind: 'danger', text: r.data.error ?? 'Printer test failed.' });
      return;
    }
    setMessage({ kind: 'success', text: `${station === 'door' ? 'Door' : 'Counter'} printer test sent.` });
  }

  function reset() {
    if (!config) return;
    setDraft(config);
    setMessage(null);
  }

  function patch<K extends keyof ReceiptConfigResponse>(key: K, value: ReceiptConfigResponse[K]) {
    setDraft((d) => (d ? { ...d, [key]: value } : d));
    setMessage(null);
  }

  if (!loaded) {
    return (
      <section className="border-t border-border-subtle pt-6">
        <h2 className="text-text-secondary uppercase tracking-wider text-xs mb-3">Receipts</h2>
        <p className="text-text-tertiary text-sm">Loading…</p>
      </section>
    );
  }
  if (loadError || !draft) {
    return (
      <section className="border-t border-border-subtle pt-6">
        <h2 className="text-text-secondary uppercase tracking-wider text-xs mb-3">Receipts</h2>
        <p className="text-rose-400 text-sm">Could not load receipt settings: {loadError ?? 'unknown error'}</p>
      </section>
    );
  }

  return (
    <section className="border-t border-border-subtle pt-6 space-y-4">
      <div>
        <h2 className="text-text-secondary uppercase tracking-wider text-xs">Receipts</h2>
        <p className="text-xs text-text-tertiary mt-1">
          Header, footer, layout — applied to every printed receipt and the on-screen reprint preview.
        </p>
      </div>

      <div className="grid grid-cols-1 @4xl:grid-cols-[minmax(0,1fr)_auto] gap-8 items-start">
        {/* Form */}
        <fieldset disabled={!isOwner} className="space-y-5 min-w-0">
          {/* Header */}
          <FormGroup label="Shop header">
            <TextField
              label="Shop name"
              value={draft.shopName}
              onChange={(v) => patch('shopName', v)}
              placeholder="My Shop"
            />
            <TextField
              label="Subtitle (line 2)"
              value={draft.shopSubtitle ?? ''}
              onChange={(v) => patch('shopSubtitle', v || null)}
              placeholder="Accra, Ghana"
            />
            <TextField
              label="Line 3 (e.g. phone)"
              value={draft.headerLine3 ?? ''}
              onChange={(v) => patch('headerLine3', v || null)}
              placeholder="0244-123456"
            />
            <TextField
              label="Line 4 (e.g. address)"
              value={draft.headerLine4 ?? ''}
              onChange={(v) => patch('headerLine4', v || null)}
              placeholder="Adabraka High St."
            />
          </FormGroup>

          {/* Footer */}
          <FormGroup label="Footer message">
            <TextField
              label="Bottom line"
              value={draft.footerText}
              onChange={(v) => patch('footerText', v)}
              placeholder="Thank you. Come again."
            />
          </FormGroup>

          {/* Printers */}
          <FormGroup label="Printers">
            <PrinterSetupField
              label="Counter printer"
              station="counter"
              value={draft.counterPrinterInterface ?? ''}
              onChange={(v) => patch('counterPrinterInterface', v || null)}
              onTest={() => void testPrinter('counter')}
              testing={testingStation === 'counter'}
              disabled={saving || settingUpUsb}
              printers={printers}
              onRefreshPrinters={() => void loadPrinters()}
              onSetupUsb={() => void setupUsbPrinter()}
              settingUpUsb={settingUpUsb}
            />
            <PrinterSetupField
              label="Door printer"
              station="door"
              value={draft.doorPrinterInterface ?? ''}
              onChange={(v) => patch('doorPrinterInterface', v || null)}
              onTest={() => void testPrinter('door')}
              testing={testingStation === 'door'}
              disabled={saving || settingUpUsb}
              printers={printers}
              onRefreshPrinters={() => void loadPrinters()}
              onSetupUsb={() => void setupUsbPrinter()}
              settingUpUsb={settingUpUsb}
            />
            <RadioRow
              label="After a sale or an edit"
              options={[
                { value: true, label: 'Print by itself', hint: 'Every receipt prints as soon as the sale is saved' },
                { value: false, label: 'Ask first', hint: 'Nothing prints until staff press Print receipt (F8)' },
              ]}
              value={draft.autoPrint}
              onChange={(v) => patch('autoPrint', v)}
            />
          </FormGroup>

          {/* VAT — only in the VAT build. */}
          {VAT_ENABLED && (
            <FormGroup label="VAT">
              <RadioRow
                label="Receipt VAT breakdown"
                options={[
                  { value: true, label: 'Show', hint: 'Print VAT/NHIL/GETFund lines' },
                  { value: false, label: 'Hide', hint: 'Keep receipts as simple totals' },
                ]}
                value={draft.showVatBreakdown}
                onChange={(v) => patch('showVatBreakdown', v)}
              />
              <TextField
                label="VAT registration number"
                value={draft.vatRegistrationNumber ?? ''}
                onChange={(v) => patch('vatRegistrationNumber', v || null)}
                placeholder="C0001234567"
              />
            </FormGroup>
          )}

          {/* Paper / layout */}
          <FormGroup label="Paper & layout">
            <RadioRow
              label="Paper width"
              options={[
                { value: 58, label: '58 mm', hint: 'Narrow roll' },
                { value: 80, label: '80 mm', hint: 'Standard roll' },
              ]}
              value={draft.paperWidthMm}
              onChange={(v) => patch('paperWidthMm', v as ReceiptPaperWidth)}
            />
            <NumberField
              label="Side margin"
              suffix="mm"
              min={0}
              max={6}
              value={draft.sideMarginMm}
              onChange={(v) => patch('sideMarginMm', v)}
              hint="0–6 mm. Smaller = more text width."
            />
            <RadioRow
              label="Density"
              options={[
                { value: 'compact', label: 'Compact', hint: 'Save paper' },
                { value: 'normal', label: 'Normal', hint: 'Recommended' },
                { value: 'spacious', label: 'Spacious', hint: 'Easier reading' },
              ]}
              value={draft.density}
              onChange={(v) => patch('density', v as ReceiptDensity)}
            />
            <Checkbox
              label="Use bold text"
              checked={draft.bold}
              onChange={(v) => patch('bold', v)}
              hint="Bolder ink — darker print on faint thermal paper."
            />
          </FormGroup>

          {/* Visibility */}
          <FormGroup label="Show on receipt">
            <Checkbox
              label="Cashier name"
              checked={draft.showCashier}
              onChange={(v) => patch('showCashier', v)}
            />
            <Checkbox
              label="Channel (wholesale / route)"
              checked={draft.showChannel}
              onChange={(v) => patch('showChannel', v)}
              hint="Walk-in sales never display the channel line."
            />
            <Checkbox
              label="Customer name"
              checked={draft.showCustomer}
              onChange={(v) => patch('showCustomer', v)}
              hint="Only shown for credit / named-customer sales."
            />
          </FormGroup>

          <div className="flex items-center gap-3 pt-2">
            <Button variant="primary"
              onClick={() => void save()}
              disabled={!isOwner || !dirty || saving}>
              {saving ? 'Saving…' : 'Save receipt settings'}
            </Button>
            <Button
              onClick={reset}
              disabled={!dirty || saving}>
              Revert
            </Button>
            {!isOwner && (
              <span className="text-xs text-text-tertiary">
                Only OWNER or FOUNDER can change receipt settings.
              </span>
            )}
          </div>
          {message && (
            <p className={`text-sm ${message.kind === 'success' ? 'text-emerald-400' : 'text-rose-400'}`}>
              {message.text}
            </p>
          )}
        </fieldset>

        {/* Live preview */}
        <div className="lg:sticky lg:top-4">
          <div className="text-text-secondary uppercase tracking-wider text-xs mb-2">
            Live preview · {draft.paperWidthMm} mm
          </div>
          <div
            className="bg-white shadow-2xl border border-border-strong"
            style={{ width: `${Math.round(draft.paperWidthMm * 3.78)}px` }}
          >
            <ReceiptBody
              receipt={{
                ...SAMPLE_RECEIPT,
                shopName: draft.shopName || SAMPLE_RECEIPT.shopName,
                shopSubtitle: draft.shopSubtitle ?? SAMPLE_RECEIPT.shopSubtitle,
                ...(VAT_ENABLED
                  ? {
                      ...extractInclusiveVat(SAMPLE_RECEIPT.totalPesewas),
                      showVatBreakdown: draft.showVatBreakdown,
                      vatRegistrationNumber: draft.showVatBreakdown ? draft.vatRegistrationNumber : null,
                    }
                  : {}),
              }}
              config={draft}
            />
          </div>
          <p className="text-[11px] text-text-tertiary mt-2 max-w-[80mm]">
            Preview at roll width. Actual paper output depends on the printer driver,
            but spacing and weight match.
          </p>
        </div>
      </div>
    </section>
  );
}

// --- small form primitives ----------------------------------------------

function FormGroup({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="space-y-2">
      <div className="text-text-secondary uppercase tracking-wider text-xs">{label}</div>
      <div className="space-y-3 pl-1">{children}</div>
    </div>
  );
}

function TextField({
  label, value, onChange, placeholder, hint,
}: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; hint?: string }): JSX.Element {
  return (
    <label className="block text-sm">
      <span className="text-text-secondary">{label}</span>
      <Input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="mt-1"
      />
      {hint && <span className="block text-xs text-text-tertiary mt-1">{hint}</span>}
    </label>
  );
}

type PrinterMode = 'same' | 'default' | 'network' | 'windows' | 'advanced';

interface PrinterList {
  loading: boolean;
  list: ReceiptInstalledPrinter[];
  error: string | null;
  canSetupUsb: boolean;
}

function defaultPrinterMode(station: 'counter' | 'door'): PrinterMode {
  // An empty Door printer prints on the Counter printer (main/printer.ts).
  return station === 'door' ? 'same' : 'windows';
}

function printerModeFor(value: string, station: 'counter' | 'door'): PrinterMode {
  if (value === 'printer:auto') return 'default';
  if (value.startsWith('tcp://')) return 'network';
  if (value.startsWith('printer:')) return 'windows';
  return value ? 'advanced' : defaultPrinterMode(station);
}

function printerOptionLabel(p: ReceiptInstalledPrinter): string {
  const tags = [p.usb ? 'USB' : null, p.isDefault ? 'default' : null, p.offline ? 'offline' : null].filter(Boolean);
  return tags.length ? `${p.name} · ${tags.join(' · ')}` : p.name;
}

function parseNetworkPrinter(value: string): { host: string; port: number } {
  if (!value.startsWith('tcp://')) return { host: '', port: 9100 };
  const withoutScheme = value.slice('tcp://'.length);
  const [host = '', rawPort = '9100'] = withoutScheme.split(':');
  const port = Number(rawPort);
  return { host, port: Number.isFinite(port) && port > 0 ? port : 9100 };
}

function parseWindowsPrinter(value: string): string {
  return value.startsWith('printer:') ? value.slice('printer:'.length) : '';
}

function PrinterSetupField({
  label, station, value, onChange, onTest, testing, disabled,
  printers, onRefreshPrinters, onSetupUsb, settingUpUsb,
}: {
  label: string;
  station: 'counter' | 'door';
  value: string;
  onChange: (v: string) => void;
  onTest: () => void;
  testing: boolean;
  disabled: boolean;
  printers: PrinterList;
  onRefreshPrinters: () => void;
  onSetupUsb: () => void;
  settingUpUsb: boolean;
}): JSX.Element {
  const [mode, setMode] = useState<PrinterMode>(() => printerModeFor(value, station));

  useEffect(() => {
    // A cleared field keeps the type being filled in (USB with nothing picked
    // yet, a network IP being retyped) instead of jumping to the default.
    setMode((m) => (value || m === 'same' || m === 'default' ? printerModeFor(value, station) : m));
  }, [station, value]);

  const net = parseNetworkPrinter(value);
  const windowsName = parseWindowsPrinter(value);

  function setNetwork(host: string, port = net.port) {
    const cleanHost = host.trim();
    onChange(cleanHost ? `tcp://${cleanHost}:${port || 9100}` : '');
  }

  function setPort(port: number) {
    setNetwork(net.host, port);
  }

  function setWindowsName(name: string) {
    const cleanName = name.trimStart();
    onChange(cleanName ? `printer:${cleanName}` : '');
  }

  return (
    <div className="border border-border bg-bg-surface p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm text-text-secondary">{label}</div>
          <div className="text-xs text-text-tertiary">
            {station === 'door' ? 'Phone sales print here.' : 'Desktop sales print here.'}
          </div>
        </div>
        <Button size="sm"
          type="button"
          onClick={onTest}
          disabled={disabled || testing || (!value.trim() && station === 'counter')}>
          {testing ? 'Testing…' : 'Test print'}
        </Button>
      </div>

      <RadioRow
        label={`${label} type`}
        value={mode}
        onChange={(next) => {
          setMode(next);
          if (next === 'default') onChange('printer:auto');
          if (next === 'same') onChange('');
          if (next === 'windows' && !value.startsWith('printer:')) {
            // One printer on this computer, or one plugged in by USB: pick it.
            const usb = printers.list.filter((p) => p.usb);
            const only = usb.length === 1 ? usb[0] : printers.list.length === 1 ? printers.list[0] : undefined;
            onChange(only ? `printer:${only.name}` : '');
          }
        }}
        options={[
          ...(station === 'door'
            ? [{ value: 'same' as const, label: 'Same as Counter', hint: 'One printer for the shop' }]
            : []),
          { value: 'windows', label: 'USB / installed', hint: 'Plugged into this computer' },
          { value: 'network', label: 'Network IP', hint: 'Ethernet or Wi‑Fi printer' },
          { value: 'default', label: 'Default', hint: "This computer's default printer" },
          { value: 'advanced', label: 'Advanced', hint: 'Raw interface' },
        ]}
      />

      {mode === 'same' && (
        <div className="text-xs text-text-tertiary border border-border-subtle bg-bg-deep px-3 py-2">
          Phone and tablet sales print on the Counter printer. Choose another type only if the door has its own printer.
        </div>
      )}

      {mode === 'default' && (
        <div className="text-xs text-text-tertiary border border-border-subtle bg-bg-deep px-3 py-2">
          Uses the default printer of the computer running Counter. Phones and tablets print here too:
          their receipts come out of this computer's printer. Install the printer's driver, set it as
          the default printer, then use Test print.
        </div>
      )}

      {mode === 'network' && (
        <div className="grid grid-cols-1 @xl:grid-cols-[minmax(0,1fr)_8rem] gap-3">
          <TextField
            label="Printer IP address"
            value={net.host}
            onChange={(v) => setNetwork(v)}
            placeholder="192.168.1.50"
            hint="Reserve this IP on the router so it does not change."
          />
          <NumberField
            label="Port"
            value={net.port}
            min={1}
            max={65535}
            onChange={setPort}
            hint="Usually 9100"
          />
        </div>
      )}

      {mode === 'windows' && (
        <InstalledPrinterPicker
          station={station}
          name={windowsName}
          onPick={setWindowsName}
          printers={printers}
          onRefresh={onRefreshPrinters}
          onSetupUsb={onSetupUsb}
          settingUpUsb={settingUpUsb}
          disabled={disabled}
        />
      )}

      {mode === 'advanced' && (
        <TextField
          label="Interface"
          value={value}
          onChange={onChange}
          placeholder={station === 'door' ? 'tcp://192.168.1.50:9100' : 'printer:Counter'}
          hint="Examples: tcp://192.168.1.50:9100 or printer:Counter"
        />
      )}
    </div>
  );
}

function InstalledPrinterPicker({
  station, name, onPick, printers, onRefresh, onSetupUsb, settingUpUsb, disabled,
}: {
  station: 'counter' | 'door';
  name: string;
  onPick: (name: string) => void;
  printers: PrinterList;
  onRefresh: () => void;
  onSetupUsb: () => void;
  settingUpUsb: boolean;
  disabled: boolean;
}): JSX.Element {
  const known = printers.list.some((p) => p.name === name);
  const hasUsb = printers.list.some((p) => p.usb);
  return (
    <div className="space-y-2">
      <label className="block text-sm">
        <span className="text-text-secondary">Printer on this computer</span>
        <div className="mt-1 flex gap-2">
          <NativeSelect
            aria-label={`${station === 'door' ? 'Door' : 'Counter'} printer on this computer`}
            value={name}
            onChange={(e) => onPick(e.target.value)}
            disabled={disabled || printers.loading}
            className="flex-1 min-w-0"
          >
            <option value="">{printers.loading ? 'Looking for printers…' : 'Choose a printer…'}</option>
            {printers.list.map((p) => (
              <option key={p.name} value={p.name}>{printerOptionLabel(p)}</option>
            ))}
            {name && !known && !printers.loading && (
              <option value={name}>{name} · not found on this computer</option>
            )}
          </NativeSelect>
          <Button size="sm" type="button" variant="secondary" onClick={onRefresh} disabled={disabled || printers.loading}>
            Refresh
          </Button>
        </div>
        <span className="block text-xs text-text-tertiary mt-1">
          Counter prints straight to this printer. It doesn't need to be the default. Phone sales print here too.
        </span>
      </label>

      {printers.error && (
        <div className="text-xs text-rose-400">Couldn't list printers: {printers.error}</div>
      )}

      {!printers.loading && !hasUsb && (
        <div className="text-xs text-text-tertiary border border-border-subtle bg-bg-deep px-3 py-2 space-y-2">
          <div>
            {printers.list.length === 0 ? 'No printers are installed on this computer.' : 'No USB printer is installed.'}{' '}
            {printers.canSetupUsb
              ? 'Plug in the receipt printer, switch it on, then set it up here — no driver needed. Windows will ask for permission once.'
              : 'Plug in the receipt printer and add it in this computer\'s printer settings, then press Refresh.'}
          </div>
          {printers.canSetupUsb && (
            <Button size="sm" type="button" onClick={onSetupUsb} disabled={disabled || settingUpUsb}>
              {settingUpUsb ? 'Waiting for Windows…' : 'Set up USB receipt printer'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function NumberField({
  label, value, onChange, min, max, suffix, hint,
}: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; suffix?: string; hint?: string }): JSX.Element {
  return (
    <label className="block text-sm">
      <span className="text-text-secondary">{label}</span>
      <div className="mt-1 flex items-center gap-2">
        <Input
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n)) onChange(Math.max(min, Math.min(max, n)));
          }}
          className="w-24 font-mono tnum"
        />
        {suffix && <span className="text-text-tertiary">{suffix}</span>}
      </div>
      {hint && <span className="block text-xs text-text-tertiary mt-1">{hint}</span>}
    </label>
  );
}

function Checkbox({
  label, checked, onChange, hint,
}: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }): JSX.Element {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5"
      />
      <span>
        <span className="text-text-primary">{label}</span>
        {hint && <span className="block text-xs text-text-tertiary">{hint}</span>}
      </span>
    </label>
  );
}

function RadioRow<T extends string | number | boolean>({
  label, value, onChange, options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string; hint?: string }>;
}): JSX.Element {
  return (
    <fieldset className="text-sm">
      <legend className="text-text-secondary">{label}</legend>
      <div className="flex flex-wrap gap-2 mt-1">
        {options.map((opt) => (
          <label
            key={String(opt.value)}
            className={[
              'flex-1 min-w-[110px] border px-3 py-2 cursor-pointer transition-colors',
              value === opt.value
                ? 'border-accent bg-bg-elevated'
                : 'border-border bg-bg-surface hover:bg-bg-elevated',
            ].join(' ')}
          >
            <input
              type="radio"
              name={label}
              checked={value === opt.value}
              onChange={() => onChange(opt.value)}
              className="sr-only"
            />
            <div className="font-medium text-text-primary">{opt.label}</div>
            {opt.hint && <div className="text-xs text-text-tertiary">{opt.hint}</div>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// --- theme swatches (unchanged) -----------------------------------------

function ThemeCard({
  label, description, active, onClick, swatch,
}: {
  label: string;
  description: string;
  active: boolean;
  onClick: () => void;
  swatch: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        'flex flex-col text-left border p-4 transition-colors',
        active
          ? 'border-accent bg-bg-elevated'
          : 'border-border bg-bg-surface hover:bg-bg-elevated',
      ].join(' ')}
    >
      <div className="mb-3">{swatch}</div>
      <div className="flex items-center gap-2">
        <span className="text-sm font-semibold text-text-primary">{label}</span>
        {active && <span className="text-[10px] uppercase tracking-wider text-accent">Active</span>}
      </div>
      <span className="text-xs text-text-tertiary mt-1">{description}</span>
    </button>
  );
}

function Swatch({ bg, fg, accent, border }: { bg: string; fg: string; accent: string; border: string }) {
  return (
    <div
      className="w-full h-16 border flex items-end gap-1 p-2"
      style={{ background: bg, borderColor: border }}>
      <span className="block w-6 h-3" style={{ background: accent }} />
      <span className="block w-10 h-2" style={{ background: fg, opacity: 0.7 }} />
      <span className="block w-4 h-2" style={{ background: fg, opacity: 0.4 }} />
    </div>
  );
}

function DiagonalSwatch() {
  return (
    <div className="w-full h-16 border border-border-strong relative overflow-hidden">
      <div className="absolute inset-0" style={{ background: '#0A1316' }} />
      <div
        className="absolute inset-0"
        style={{
          background: '#F3F6F7',
          clipPath: 'polygon(100% 0, 100% 100%, 0 100%)',
        }} />
      <span
        className="absolute left-2 top-2 block w-6 h-3"
        style={{ background: '#3CB3C8' }} />
      <span
        className="absolute right-2 bottom-2 block w-6 h-3"
        style={{ background: '#0B6E83' }} />
    </div>
  );
}

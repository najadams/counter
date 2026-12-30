// SettingsScreen: six tabs, each with a small switch for its pages.
//
//   Shop           Shop type · Payments · Shifts · Look & printers
//   Workers
//   Products       Products · Bulk prices (pricing tiers)
//   Suppliers      Suppliers · Supplier payments · Reorder
//   To review      Breakage · Reprints · Exceptions · Audit log
//   This computer  Backups · Import / Export · Sync · Phone access · About

import { useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader';
import { WorkersTab } from './settings/WorkersTab';
import { ProductsTab } from './settings/ProductsTab';
import { ShopTab } from './settings/ShopTab';
import { PricingTiersTab } from './settings/PricingTiersTab';
import { SuppliersTab } from './settings/SuppliersTab';
import { SupplierPaymentsTab } from './settings/SupplierPaymentsTab';
import { PaymentsTab } from './settings/PaymentsTab';
import { ShiftsTab } from './settings/ShiftsTab';
import { AuditLogTab } from './settings/AuditLogTab';
import { BreakageReviewTab } from './settings/BreakageReviewTab';
import { ReprintQueueTab } from './settings/ReprintQueueTab';
import { ExceptionsTab } from './settings/ExceptionsTab';
import { ReorderTab } from './settings/ReorderTab';
import { AppearanceTab } from './settings/AppearanceTab';
import { BackupsTab } from './settings/BackupsTab';
import { DataTransferTab } from './settings/DataTransferTab';
import { SyncTab } from './settings/SyncTab';
import { PhoneAccessTab } from './settings/PhoneAccessTab';
import { AboutTab } from './settings/AboutTab';
import { RunbookPrintScreen } from './RunbookPrintScreen';
import { Button } from '../components/ui/button';
import { NavTab } from '../components/ui/nav-tab';
import { Segmented } from '../components/ui/segmented';

export type SettingsPage = 'workers' | 'shop' | 'products' | 'tiers' | 'suppliers' | 'supplier-pay' | 'payments' | 'shifts' | 'audit' | 'breakage' | 'reprints' | 'exceptions' | 'reorder' | 'appearance' | 'backups' | 'transfer' | 'sync' | 'phone' | 'about';

const GROUPS: Array<{ label: string; pages: Array<{ value: SettingsPage; label: string }> }> = [
  { label: 'Shop', pages: [
    { value: 'shop', label: 'Shop type' }, { value: 'payments', label: 'Payments' }, { value: 'shifts', label: 'Shifts' }, { value: 'appearance', label: 'Look & printers' },
  ] },
  { label: 'Workers', pages: [{ value: 'workers', label: 'Workers' }] },
  { label: 'Products', pages: [{ value: 'products', label: 'Products' }, { value: 'tiers', label: 'Bulk prices' }] },
  { label: 'Suppliers', pages: [
    { value: 'suppliers', label: 'Suppliers' }, { value: 'supplier-pay', label: 'Supplier payments' }, { value: 'reorder', label: 'Reorder' },
  ] },
  { label: 'To review', pages: [
    { value: 'breakage', label: 'Breakage' }, { value: 'reprints', label: 'Reprints' },
    { value: 'exceptions', label: 'Exceptions' }, { value: 'audit', label: 'Audit log' },
  ] },
  { label: 'This computer', pages: [
    { value: 'backups', label: 'Backups' }, { value: 'transfer', label: 'Import / Export' }, { value: 'sync', label: 'Sync' },
    { value: 'phone', label: 'Phone access' }, { value: 'about', label: 'About' },
  ] },
];

export default function SettingsScreen({ onExit, initialPage = 'workers' }: { onExit: () => void; initialPage?: SettingsPage }) {
  const [tab, setTab] = useState<SettingsPage>(initialPage);
  const group = GROUPS.find((g) => g.pages.some((p) => p.value === tab))!;
  const [showRunbook, setShowRunbook] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'F9' || e.key === 'Escape') {
        e.preventDefault();
        onExit();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onExit]);

  if (showRunbook) {
    return <RunbookPrintScreen onExit={() => setShowRunbook(false)} />;
  }

  return (
    <div className="min-h-screen bg-bg-deep text-text-primary flex flex-col">
      <AppHeader subtitle="settings" onBack={onExit} />
      {/* Responsive shell: no hard max-width — Counter ships with 10 settings
       *  tabs that need horizontal room; capping the container at max-w-6xl
       *  forced the tab row to overflow into a hidden zone where the "Done"
       *  button vanished off the right edge. Use full width with sensible
       *  padding that scales to the viewport. */}
      <main className="@container flex-1 w-full mx-auto px-4 sm:px-6 lg:px-10 py-6 flex flex-col gap-5">
        {/* Header row: tabs and action buttons share one wrap-aware flex
         *  container. On narrow widths the tabs wrap to a second line and
         *  the action buttons slide below them automatically. */}
        <div className="flex flex-wrap items-center justify-between gap-y-2 gap-x-4">
          <nav aria-label="Settings" className="flex flex-wrap min-w-0">
            {GROUPS.map((g) => (
              <TabBtn key={g.label} active={g === group} onClick={() => setTab(g.pages[0]!.value)}>{g.label}</TabBtn>
            ))}
          </nav>
          <div className="flex gap-3 shrink-0">
            <Button className="whitespace-nowrap" onClick={() => setShowRunbook(true)}>
              Print worker handbook
            </Button>
            <Button className="whitespace-nowrap" onClick={onExit}>
              Done <span className="kbd">F9</span>
            </Button>
          </div>
        </div>

        {group.pages.length > 1 && (
          <div className="overflow-x-auto">
            <Segmented label={`${group.label} pages`} value={tab} onChange={setTab} options={group.pages} />
          </div>
        )}

        {/* min-w-0 here lets wide tables (Products, Audit log) inside the
         *  tab use overflow-x scrolling instead of forcing the flex parent
         *  to grow past the viewport. */}
        <div className="min-w-0">
          {tab === 'workers' && <WorkersTab />}
          {tab === 'shop' && <ShopTab />}
          {tab === 'products' && <ProductsTab />}
          {tab === 'tiers' && <PricingTiersTab />}
          {tab === 'suppliers' && <SuppliersTab />}
          {tab === 'supplier-pay' && <SupplierPaymentsTab />}
          {tab === 'payments' && <PaymentsTab />}
          {tab === 'shifts' && <ShiftsTab />}
          {tab === 'audit' && <AuditLogTab />}
          {tab === 'breakage' && <BreakageReviewTab />}
          {tab === 'reprints' && <ReprintQueueTab />}
          {tab === 'exceptions' && <ExceptionsTab />}
          {tab === 'reorder' && <ReorderTab />}
          {tab === 'appearance' && <AppearanceTab />}
          {tab === 'backups' && <BackupsTab />}
          {tab === 'transfer' && <DataTransferTab />}
          {tab === 'sync' && <SyncTab />}
          {tab === 'phone' && <PhoneAccessTab />}
          {tab === 'about' && <AboutTab />}
        </div>
      </main>
    </div>
  );
}

function TabBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return <NavTab active={active} onClick={onClick} className="min-h-12">{children}</NavTab>;
}

// Suppliers admin tab — list, add, edit, deactivate. OWNER/FOUNDER only.

import { useEffect, useState } from 'react';
import { counter } from '../../lib/ipc';
import { useSession } from '../../store/session';
import { formatMoneyWithCurrency, parseCedisToPesewas, formatMoney } from '../../../shared/lib/money';
import { FeedbackBanner } from '../../components/FeedbackBanner';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '../../components/ui/dialog';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { Textarea } from '../../components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { Badge } from '../../components/ui/badge';

interface AdminSupplier {
  id: string;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  paymentTermsDays: number;
  creditLimitPesewas: number;
  paymentSchedule: 'ON_RECEIPT' | 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY' | 'CUSTOM';
  currentBalancePesewas: number;
  notes: string | null;
  active: boolean;
}

export function SuppliersTab() {
  const myRole = useSession((s) => s.workerRole);
  const isAdmin = myRole === 'OWNER' || myRole === 'FOUNDER';

  const [suppliers, setSuppliers] = useState<AdminSupplier[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<AdminSupplier | null>(null);

  async function refresh() {
    const r = await counter.listSuppliersForAdmin();
    if (r.success) setSuppliers(r.data.suppliers);
    else setError(r.error);
  }
  useEffect(() => { void refresh(); }, []);

  function flash(message: string, kind: 'info' | 'error') {
    if (kind === 'info') { setInfo(message); setError(null); setTimeout(() => setInfo(null), 4000); }
    else { setError(message); setInfo(null); }
  }

  async function deactivate(id: string) {
    const r = await counter.deactivateSupplier(id);
    if (!r.success) flash(r.error, 'error');
    else { flash('Supplier deactivated.', 'info'); await refresh(); }
  }
  async function reactivate(id: string) {
    const r = await counter.reactivateSupplier(id);
    if (!r.success) flash(r.error, 'error');
    else { flash('Supplier reactivated.', 'info'); await refresh(); }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-end gap-3">
        <Button variant="primary"
          onClick={() => isAdmin && setShowAdd(true)}
          disabled={!isAdmin}
          title={isAdmin ? '' : 'Only an owner or founder can add suppliers'}>
          + Add supplier
        </Button>
      </div>

      {error && <FeedbackBanner>{error}</FeedbackBanner>}
      {info && <div className="bg-success/10 border border-success/40 text-success text-sm px-3 py-2 rounded">{info}</div>}

      <div className="bg-bg-elevated rounded border border-border-subtle overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Contact</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead className="text-right">Terms</TableHead>
              <TableHead className="text-right">Limit</TableHead>
              <TableHead className="text-right">Balance</TableHead>
              <TableHead>Status</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {suppliers.length === 0 && (
              <TableRow><TableCell colSpan={8} className="px-4 py-8 text-center text-text-tertiary">
                No suppliers yet. {isAdmin ? 'Add the first one above.' : ''}
              </TableCell></TableRow>
            )}
            {suppliers.map((s) => (
              <TableRow key={s.id}>
                <TableCell className="px-4 py-3 font-medium">{s.name}</TableCell>
                <TableCell className="px-4 py-3 text-text-secondary">{s.contactPerson ?? '—'}</TableCell>
                <TableCell className="px-4 py-3 text-text-secondary">{s.phone ?? '—'}</TableCell>
                <TableCell className="px-4 py-3 text-right">{s.paymentTermsDays} days · {s.paymentSchedule.replace('_', ' ').toLowerCase()}</TableCell>
                <TableCell className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                  {s.creditLimitPesewas > 0 ? formatMoneyWithCurrency(s.creditLimitPesewas) : '—'}
                </TableCell>
                <TableCell className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                  {formatMoneyWithCurrency(s.currentBalancePesewas)}
                </TableCell>
                <TableCell className="px-4 py-3">
                  {s.active
                    ? <Badge tone="success">Active</Badge>
                    : <Badge>Inactive</Badge>}
                </TableCell>
                <TableCell className="px-4 py-3 text-right">
                  {isAdmin ? (
                    <div className="flex gap-2 justify-end">
                      <Button size="sm" onClick={() => setEditing(s)}>
                        Edit
                      </Button>
                      {s.active
                        ? <Button variant="ghost" size="sm" onClick={() => deactivate(s.id)}>
                            Deactivate
                          </Button>
                        : <Button variant="success" size="sm" onClick={() => reactivate(s.id)}>
                            Reactivate
                          </Button>}
                    </div>
                  ) : (
                    <span className="text-text-tertiary text-xs" title="Only an owner or founder can do this">Owner only</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {showAdd && (
        <SupplierFormModal
          mode="add"
          onClose={() => setShowAdd(false)}
          onSaved={async () => { setShowAdd(false); flash('Supplier added.', 'info'); await refresh(); }}
        />
      )}
      {editing && (
        <SupplierFormModal
          mode="edit"
          supplier={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => { setEditing(null); flash('Supplier updated.', 'info'); await refresh(); }}
        />
      )}
    </div>
  );
}

function SupplierFormModal({
  mode, supplier, onClose, onSaved,
}: {
  mode: 'add' | 'edit';
  supplier?: AdminSupplier;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(supplier?.name ?? '');
  const [contactPerson, setContactPerson] = useState(supplier?.contactPerson ?? '');
  const [phone, setPhone] = useState(supplier?.phone ?? '');
  const [email, setEmail] = useState(supplier?.email ?? '');
  const [paymentTermsDays, setPaymentTermsDays] = useState(supplier?.paymentTermsDays ?? 0);
  const [creditLimit, setCreditLimit] = useState(formatMoney(supplier?.creditLimitPesewas ?? 0));
  const [paymentSchedule, setPaymentSchedule] = useState<AdminSupplier['paymentSchedule']>(supplier?.paymentSchedule ?? 'ON_RECEIPT');
  const [notes, setNotes] = useState(supplier?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!name.trim()) return setErr('Name is required.');
    const creditLimitPesewas = parseCedisToPesewas(creditLimit);
    if (creditLimitPesewas == null || creditLimitPesewas < 0) return setErr('Credit limit must be a valid amount.');
    setBusy(true);
    if (mode === 'add') {
      const r = await counter.addSupplier({
        name: name.trim(),
        contactPerson: contactPerson.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        paymentTermsDays,
        creditLimitPesewas,
        paymentSchedule,
        notes: notes.trim() || null,
      });
      setBusy(false);
      if (!r.success) return setErr(r.error);
      onSaved();
    } else if (supplier) {
      const r = await counter.updateSupplier({
        supplierId: supplier.id,
        fields: {
          name: name.trim(),
          contactPerson: contactPerson.trim() || null,
          phone: phone.trim() || null,
          email: email.trim() || null,
          paymentTermsDays,
          creditLimitPesewas,
          paymentSchedule,
          notes: notes.trim() || null,
        },
      });
      setBusy(false);
      if (!r.success) return setErr(r.error);
      onSaved();
    }
  }

  return (
    <Dialog onClose={onClose} busy={busy}>
      <DialogContent showCloseButton={false} render={<form onSubmit={submit} />} className="w-[min(32rem,calc(100%-2rem))] gap-4">
        <DialogTitle className="text-xl">{mode === 'add' ? 'Add supplier' : 'Edit supplier'}</DialogTitle>

        <Field label="Business name">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Contact person">
            <Input value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} />
          </Field>
          <Field label="Phone">
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0244 123 456" />
          </Field>
        </div>

        <Field label="Email (optional)">
          <Input value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>

        <div className="grid grid-cols-3 gap-3">
          <Field label="Terms (days)">
            <Input type="number" min={0} value={paymentTermsDays}
              onChange={(e) => setPaymentTermsDays(parseInt(e.target.value || '0', 10))} />
          </Field>
          <Field label="Credit limit (₵)">
            <Input value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} className="font-mono tnum" />
          </Field>
          <Field label="Schedule">
            <NativeSelect value={paymentSchedule} onChange={(e) => setPaymentSchedule(e.target.value as AdminSupplier['paymentSchedule'])}>
              <option value="ON_RECEIPT">On receipt</option>
              <option value="WEEKLY">Weekly</option>
              <option value="BIWEEKLY">Biweekly</option>
              <option value="MONTHLY">Monthly</option>
              <option value="CUSTOM">Custom</option>
            </NativeSelect>
          </Field>
        </div>

        <Field label="Notes">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
        </Field>

        {err && <FeedbackBanner>{err}</FeedbackBanner>}

        <DialogFooter>
          <Button type="button" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? 'Saving…' : (mode === 'add' ? 'Add supplier' : 'Save changes')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ShiftsTab — closing forgotten shifts by themselves.
//
// Off by default. On, a shift still open at the shop's closing time closes
// once nobody has used it for 30 minutes (src/main/services/autoCloseShifts.ts).
// Nobody counted the drawer, so it is recorded as not counted, never as
// correct. OWNER or FOUNDER only; everyone else sees it read-only.

import { useEffect, useState } from 'react';
import { useSession } from '../../store/session';
import { counter } from '../../lib/ipc';
import type { ShiftSettingsResponse } from '../../../shared/types/ipc';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import { Input } from '../../components/ui/input';
import { FeedbackBanner } from '../../components/FeedbackBanner';

export function ShiftsTab() {
  const role = useSession((s) => s.workerRole);
  const isOwner = role === 'OWNER' || role === 'FOUNDER';
  const [saved, setSaved] = useState<ShiftSettingsResponse | null>(null);
  const [time, setTime] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    void counter.shiftSettingsGet().then((r) => {
      if (!r.success) { setMessage({ tone: 'error', text: r.error }); return; }
      setSaved(r.data); setTime(r.data.autoCloseTime);
    });
  }, []);

  async function save(next: ShiftSettingsResponse) {
    setSaving(true); setMessage(null);
    const r = await counter.shiftSettingsSet(next);
    setSaving(false);
    if (!r.success) { setMessage({ tone: 'error', text: r.error }); return; }
    setSaved(r.data); setTime(r.data.autoCloseTime);
    setMessage({
      tone: 'success',
      text: r.data.autoCloseEnabled ? `Shifts left open will close after ${r.data.autoCloseTime}.` : 'Shifts stay open until someone closes them.',
    });
  }

  const locked = !isOwner || saving || !saved;
  return (
    <div className="max-w-3xl flex flex-col gap-4">
      <div>
        <h2 className="text-text-secondary uppercase tracking-wider text-xs">Closing shifts</h2>
        <p className="text-xs text-text-tertiary mt-1">What happens when someone goes home without closing their shift.</p>
      </div>
      <section className="panel p-4 flex flex-col gap-4">
        <label className="flex items-start gap-3 text-sm">
          <Checkbox className="mt-0.5" checked={saved?.autoCloseEnabled ?? false} disabled={locked}
            onCheckedChange={(checked) => void save({ autoCloseEnabled: checked === true, autoCloseTime: time || saved!.autoCloseTime })} />
          <span>Close shifts that are left open
            <small className="block text-xs text-text-secondary mt-1">
              After closing time, a shift closes by itself once its worker has done nothing for 30 minutes.
              The cash is recorded as <strong>not counted</strong>, and you see it under Staff actions with the
              amount the drawer should hold.
            </small>
          </span>
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">Closing time
            <Input type="time" className="w-36 font-mono" value={time} disabled={locked}
              onChange={(e) => { setTime(e.target.value); setMessage(null); }} />
          </label>
          <Button disabled={locked || !time || time === saved?.autoCloseTime}
            onClick={() => void save({ autoCloseEnabled: saved!.autoCloseEnabled, autoCloseTime: time })}>
            Save time
          </Button>
        </div>
      </section>
      {!isOwner && <p className="text-xs text-text-tertiary">Only OWNER or FOUNDER can change this.</p>}
      {message && <FeedbackBanner tone={message.tone}>{message.text}</FeedbackBanner>}
    </div>
  );
}

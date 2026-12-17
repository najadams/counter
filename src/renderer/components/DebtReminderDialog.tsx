// Remind a customer what they owe, by WhatsApp or SMS. Counter sends nothing
// itself: it fills in the message and opens WhatsApp or the SMS app for the
// worker to press send. On the shop PC main opens the link; on a phone the
// phone's own browser follows it. Either way a follow-up is recorded.

import { MessageCircleIcon, MessageSquareIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { counter } from '../lib/ipc';
import type { DebtReminderChannel, DebtReminderPreview } from '../../shared/types/ipc';
import { formatPhoneForDisplay } from '../../shared/lib/phone';
import { Button, buttonVariants } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { cn } from '../lib/cn';

export function DebtReminderDialog({
  customerId, onClose, onSent,
}: {
  customerId: string;
  onClose: () => void;
  onSent: (message: string) => void;
}) {
  const [preview, setPreview] = useState<DebtReminderPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void counter.debtReminderPreview(customerId).then((r) => {
      if (cancelled) return;
      if (r.success) setPreview(r.data); else setError(r.error);
    });
    return () => { cancelled = true; };
  }, [customerId]);

  async function send(channel: DebtReminderChannel) {
    setBusy(true);
    setError(null);
    const r = await counter.debtReminderSend(customerId, channel);
    setBusy(false);
    if (!r.success) { setError(r.error); return; }
    const app = channel === 'WHATSAPP' ? 'WhatsApp' : 'SMS';
    const opened = r.data.opened ? ` ${app} is open with the message: press send there.` : '';
    onSent(`Reminder recorded.${opened} Next follow-up ${r.data.nextFollowUpAt}.`);
  }

  const channels: Array<{ channel: DebtReminderChannel; label: string; icon: typeof MessageCircleIcon; url: keyof Pick<DebtReminderPreview, 'whatsappUrl' | 'smsUrl'> }> = [
    { channel: 'WHATSAPP', label: 'Open WhatsApp', icon: MessageCircleIcon, url: 'whatsappUrl' },
    { channel: 'SMS', label: 'Send SMS', icon: MessageSquareIcon, url: 'smsUrl' },
  ];

  return (
    <Dialog onClose={onClose} busy={busy}>
      <DialogContent className="w-[min(36rem,calc(100%-2rem))] gap-4 p-6">
        <DialogHeader>
          <DialogTitle>Remind {preview?.customerName ?? 'customer'}</DialogTitle>
          <DialogDescription>
            {preview ? <>To {formatPhoneForDisplay(preview.phone)}. You press send in WhatsApp or your SMS app.</> : 'Preparing the message…'}
          </DialogDescription>
        </DialogHeader>

        {preview && (
          <div className="panel bg-bg-deep p-4 text-sm whitespace-pre-wrap" aria-label="Reminder message">
            {preview.message}
          </div>
        )}
        {error && <div role="alert" className="text-danger text-sm">{error}</div>}

        <DialogFooter className="flex flex-wrap gap-2 sm:justify-between">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          {preview && (
            <div className="flex flex-wrap gap-2">
              {channels.map(({ channel, label, icon: Icon, url }) => preview.canOpenOnHost ? (
                <Button key={channel} variant={channel === 'WHATSAPP' ? 'primary' : 'secondary'}
                  disabled={busy} onClick={() => void send(channel)}>
                  <Icon aria-hidden="true" /> {label}
                </Button>
              ) : (
                // On a phone the link must be followed by the tap itself, or the browser blocks it.
                <a key={channel} href={preview[url]} target="_blank" rel="noopener noreferrer"
                  className={cn(buttonVariants({ variant: channel === 'WHATSAPP' ? 'primary' : 'secondary' }))}
                  onClick={() => void send(channel)}>
                  <Icon aria-hidden="true" /> {label}
                </a>
              ))}
            </div>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

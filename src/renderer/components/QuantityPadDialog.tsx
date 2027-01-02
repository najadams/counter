// "How many?" — a cart line's quantity on a tablet. Tapping the number opens
// this pad instead of the tablet's own keyboard, which would cover the cart.
// A keyboard that is attached still works: type the number, press Enter.

import { useState } from 'react';
import { NumberPad } from './friendly/NumberPad';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';

export function QuantityPadDialog({ name, unitName, quantity, onCommit, onClose }: {
  name: string; unitName: string; quantity: number;
  onCommit: (quantity: number) => void;
  onClose: () => void;
}) {
  // Empty until the first key, so typing replaces the old number.
  const [raw, setRaw] = useState('');
  const next = raw === '' ? quantity : Number.parseInt(raw, 10);
  const valid = Number.isFinite(next) && next > 0;
  function done() {
    if (!valid) return;
    if (next !== quantity) onCommit(next);
    onClose();
  }
  return (
    <Dialog onClose={onClose}>
      <DialogContent showCloseButton={false} className="w-[min(24rem,calc(100%-2rem))] gap-3 p-5">
        <DialogTitle className="text-xl">How many {name}?</DialogTitle>
        <label className="flex items-center gap-3 text-lg text-text-secondary">
          <Input
            aria-label={`How many ${name}`}
            autoFocus
            inputMode="none"
            value={raw}
            placeholder={String(quantity)}
            onChange={(e) => setRaw(e.target.value.replace(/\D/g, '').slice(0, 5))}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } }}
            className="h-16 min-w-0 flex-1 rounded-xl border-2 text-center font-mono text-4xl tnum"
          />
          {unitName.toLowerCase()}
        </label>
        <NumberPad label="Quantity number pad" value={raw} onChange={setRaw} maxLength={5}
          onEnter={done} enterLabel="Done" enterDisabled={!valid} />
        <Button size="xl" className="min-h-14 rounded-xl" onClick={onClose}>Cancel</Button>
      </DialogContent>
    </Dialog>
  );
}

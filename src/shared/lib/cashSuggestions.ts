// Amounts a customer is likely to hand over: the total rounded up to what
// Ghana's notes can make (GHS 5, 10, 20, 50, 100, 200). Shown as one-tap
// buttons in the touch checkout beside "Exact amount".

const NOTES_PESEWAS = [500, 1000, 2000, 5000, 10000, 20000];

/** Up to `count` amounts above the total, smallest first. */
export function cashSuggestions(totalPesewas: number, count = 3): number[] {
  if (totalPesewas <= 0) return [];
  const amounts = NOTES_PESEWAS
    .map((note) => Math.ceil(totalPesewas / note) * note)
    .filter((amount) => amount > totalPesewas);
  return [...new Set(amounts)].sort((a, b) => a - b).slice(0, count);
}

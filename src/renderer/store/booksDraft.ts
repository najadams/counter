// What the owner has typed on "Start the books" so far. Reports lock after
// five idle minutes, and counting a safe takes longer than that, so the
// figures outlive the lock. In memory only, never the PIN, and only for the
// worker who typed them.

import { create } from 'zustand';

export type BooksStep = 1 | 2 | 3;

interface BooksDraft {
  workerId: string | null;
  step: BooksStep;
  money: Record<string, string>;
  records: Record<string, string>;
  other: Record<string, string>;
}

const EMPTY: BooksDraft = { workerId: null, step: 1, money: {}, records: {}, other: {} };

interface BooksDraftState extends BooksDraft {
  /** Starts afresh unless the draft is already this worker's. */
  openFor: (workerId: string | null) => void;
  setStep: (step: BooksStep) => void;
  setAmount: (group: 'money' | 'records' | 'other', id: string, value: string) => void;
  clear: () => void;
}

export const useBooksDraft = create<BooksDraftState>((set, get) => ({
  ...EMPTY,
  openFor: (workerId) => { if (get().workerId !== workerId) set({ ...EMPTY, workerId }); },
  setStep: (step) => set({ step }),
  setAmount: (group, id, value) => set((state) => ({ [group]: { ...state[group], [id]: value } })),
  clear: () => set(EMPTY),
}));

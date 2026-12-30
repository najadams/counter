// useShell: what the app frame (AppShell) needs to know about the screen
// inside it. The sidebar can leave a screen from anywhere, so a screen that is
// mid-save, or holds typed work that leaving would drop, says so here.

import { useEffect } from 'react';
import { create } from 'zustand';

export type NavGuard =
  /** Something is being saved: the sidebar is disabled until it finishes. */
  | { kind: 'locked' }
  /** Leaving would lose typed work: ask first. */
  | { kind: 'confirm'; message: string };

interface ShellState {
  guard: NavGuard | null;
  setGuard: (guard: NavGuard | null) => void;
}

export const useShell = create<ShellState>((set) => ({
  guard: null,
  setGuard: (guard) => set({ guard }),
}));

/** Lock the sidebar while `locked`; otherwise ask `message` (if any) before leaving. */
export function useNavGuard(locked: boolean, message: string | null = null): void {
  const setGuard = useShell((s) => s.setGuard);
  useEffect(() => {
    setGuard(locked ? { kind: 'locked' } : message ? { kind: 'confirm', message } : null);
    return () => setGuard(null);
  }, [locked, message, setGuard]);
}

/** May the sidebar leave this screen now? Asks the worker when it has to. */
export function mayLeaveScreen(): boolean {
  const { guard } = useShell.getState();
  if (!guard) return true;
  return guard.kind === 'confirm' && window.confirm(guard.message);
}

// Capability-based touch detection for the phone till.
//
// We key the touch checkout off `pointer: coarse` (a finger), NOT screen width.
// The desktop counter PC reports `fine` even in a narrow window, so it keeps the
// keyboard-first flow; a phone/tablet reports `coarse` and gets the touch sheet.
//
// Dev/override: `?touch=1` forces touch on, `?touch=0` forces desktop off; the
// choice persists in localStorage so you can exercise the sheet on a desktop
// without a phone. Absent override = live capability detection.

import { useEffect, useState } from 'react';

const OVERRIDE_KEY = 'counter.touchOverride';

/** Returns true (force touch), false (force desktop), or null (no override). */
function readOverride(): boolean | null {
  try {
    const q = new URL(window.location.href).searchParams.get('touch');
    if (q === '1') { localStorage.setItem(OVERRIDE_KEY, '1'); return true; }
    if (q === '0') { localStorage.setItem(OVERRIDE_KEY, '0'); return false; }
    const stored = localStorage.getItem(OVERRIDE_KEY);
    if (stored === '1') return true;
    if (stored === '0') return false;
  } catch {
    // URL/localStorage unavailable — fall through to capability detection.
  }
  return null;
}

function detect(): boolean {
  const o = readOverride();
  if (o !== null) return o;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches || isMobileSystem();
}

/** A phone or tablet whose main pointer reads as a mouse: one with a pen, or a
 *  mouse or trackpad attached. A touch-screen PC is not one. iPads say they are
 *  Macs, and Android's "desktop site" says Linux; neither PC has five touch
 *  points in a browser, and the Counter app itself (Electron) is never mobile. */
function isMobileSystem(): boolean {
  const { userAgent = '', maxTouchPoints = 0 } = window.navigator;
  if (maxTouchPoints < 1 || /Electron/.test(userAgent)) return false;
  return /Android|iPad|iPhone/.test(userAgent)
    || (maxTouchPoints >= 5 && /Macintosh|X11; Linux/.test(userAgent));
}

export function useIsTouch(): boolean {
  const [isTouch, setIsTouch] = useState<boolean>(detect);

  useEffect(() => {
    if (readOverride() !== null) { setIsTouch(detect()); return; }
    const mq = window.matchMedia('(pointer: coarse)');
    const onChange = (): void => setIsTouch(detect());
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isTouch;
}

/** Marks <html data-touch> so the stylesheet can hide F-key chips from fingers. */
export function markTouchDevice(): void {
  const mark = () => { document.documentElement.toggleAttribute('data-touch', detect()); };
  mark();
  window.matchMedia?.('(pointer: coarse)').addEventListener('change', mark);
}

// The narrowest tablet we lay out for. Many 8 to 10 inch Android tablets are
// only 530 to 600px wide held upright. Phones are under 500px on their short
// side, so one held sideways keeps the phone layout. The screen's own size is
// used for that rather than the window's height, which shrinks while the
// on-screen keyboard is up.
const TABLET_WIDTH = '(min-width: 520px)';
const TABLET_SHORT_SIDE = 500;
function tabletSized(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  const shortSide = Math.min(window.screen?.width ?? 0, window.screen?.height ?? 0);
  return window.matchMedia(TABLET_WIDTH).matches && (shortSide === 0 || shortSide >= TABLET_SHORT_SIDE);
}

/** A touch device big enough for two panes: a tablet, or a touch-only till. */
export function useIsTablet(): boolean {
  const isTouch = useIsTouch();
  const [sized, setSized] = useState<boolean>(tabletSized);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(TABLET_WIDTH);
    const onChange = (): void => setSized(tabletSized());
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isTouch && sized;
}

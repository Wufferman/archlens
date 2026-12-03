/** Identifies this browser tab for live collaboration (never stored: a duplicated tab is new). */
export const CLIENT_ID =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `tab-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

/** Where a guest's chosen display name is kept (shown to others, and as the author of changes). */
export const DISPLAY_NAME_KEY = 'archlens-display-name';

/** The guest name, if this browser has one (only sent while sign-in is off). */
export function savedDisplayName(): string {
  try {
    return localStorage.getItem(DISPLAY_NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

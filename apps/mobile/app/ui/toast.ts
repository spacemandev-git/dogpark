/** Short confirmations and errors shown at the bottom of the current screen. */

import { writable } from 'svelte/store';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
  action?: { label: string; ontap: () => void };
}

export const toasts = writable<Toast[]>([]);
let next = 1;

export function toast(text: string, kind: Toast['kind'] = 'info', action?: Toast['action']): void {
  const id = next++;
  toasts.update((list) => [...list.slice(-1), { id, text, kind, action }]);
  setTimeout(() => toasts.update((list) => list.filter((t) => t.id !== id)), kind === 'error' ? 5000 : 3000);
}

/** Shows an error's message (written for people by the API and the actions) as a toast. */
export function toastError(error: unknown): void {
  toast(error instanceof Error ? error.message : 'Something went wrong. Try again.', 'error');
}

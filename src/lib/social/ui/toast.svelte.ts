/** A tiny toast queue. Messages are announced politely by `Toaster` and disappear after a few seconds. */
import type { Tone } from './types.ts';

export interface ToastItem {
  id: number;
  message: string;
  tone: Tone;
}

class Toasts {
  items = $state<ToastItem[]>([]);
  private next = 1;

  show(message: string, tone: Tone = 'info', ms = 4500): void {
    const id = this.next++;
    this.items = [...this.items, { id, message, tone }];
    setTimeout(() => this.dismiss(id), ms);
  }

  dismiss(id: number): void {
    this.items = this.items.filter((t) => t.id !== id);
  }
}

export const toasts = new Toasts();

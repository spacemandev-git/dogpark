/** Types shared by the UI components. */
import type { IconName } from '../icons/paths.ts';

export interface MenuItem {
  label: string;
  icon?: IconName;
  danger?: boolean;
  onselect: () => void;
}

export type Tone = 'info' | 'success' | 'warning' | 'danger';

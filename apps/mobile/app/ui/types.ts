/** Shared prop types for UI components. */
import type { IconName } from './icons.ts';

export interface HeaderAction {
  icon: IconName;
  label: string;
  badge?: number;
  ontap: () => void;
}

export interface MenuItem {
  icon: IconName;
  label: string;
  danger?: boolean;
  ontap: () => void;
}

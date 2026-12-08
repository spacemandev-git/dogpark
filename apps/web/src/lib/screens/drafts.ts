/** What form screens hand back on submit. The data seam turns these into API requests. */
import type { EventLocation, FlairColor, JoinPolicy, Power, Visibility, GroupArea } from '@dogpark/shared';

export interface CreateGroupDraft {
  name: string;
  address: string;
  description: string;
  visibility: Visibility;
  joinPolicy: JoinPolicy;
  listed: boolean;
  avatar: File | null;
  banner: File | null;
}

export interface GroupSettingsDraft {
  name: string;
  description: string;
  visibility: Visibility;
  joinPolicy: JoinPolicy;
  listed: boolean;
  avatar: File | null;
  banner: File | null;
  /** Who may write, by last location; null lets every member. Already checked with `normalizeArea`. */
  area: GroupArea | null;
}

export interface RoleDraft {
  roleId?: string;
  name: string;
  description: string;
  color: FlairColor;
  emoji: string;
  powers: Power[];
  canAssign: string[];
}

export interface ChannelDraft {
  name: string;
  description: string;
  readRoles: string[];
}

export interface EventDraft {
  groupDid: string;
  name: string;
  description: string;
  /** `datetime-local` values, read in `timezone`. */
  startsLocal: string;
  endsLocal: string;
  timezone: string;
  location: EventLocation | null;
  showAttendees: boolean;
  shareable: boolean;
  requiresApproval: boolean;
  capacity: number | null;
  banner: File | null;
}

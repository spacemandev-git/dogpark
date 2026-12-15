/**
 * The gallery's table of contents: every screen and component sheet, and the states each can show.
 * The specimen components render an entry by its id and state; this list drives the index and the
 * state switcher, so a state missing here is a state reviewers never see.
 */

export type GalleryArea = 'foundations' | 'app' | 'groups' | 'admin' | 'events' | 'chats';

export interface GalleryEntry {
  id: string;
  title: string;
  area: GalleryArea;
  states: readonly string[];
  /** Render inside the app shell, with this as the current path. Absent for full-page screens. */
  shell?: string;
  hideSidebar?: boolean;
}

export const AREAS: { id: GalleryArea; title: string }[] = [
  { id: 'foundations', title: 'Foundations' },
  { id: 'app', title: 'App' },
  { id: 'groups', title: 'Groups and channels' },
  { id: 'admin', title: 'Group admin' },
  { id: 'events', title: 'Events' },
  { id: 'chats', title: 'Encrypted chats' },
];

const LOADING_EMPTY_ERROR = ['loading', 'empty', 'error'] as const;

export const ENTRIES: GalleryEntry[] = [
  { id: 'kit', title: 'Components', area: 'foundations', states: ['controls', 'display', 'feedback', 'content'] },
  { id: 'shell', title: 'App shell', area: 'foundations', states: ['populated', 'sidebar-loading', 'sidebar-empty', 'sidebar-error'], shell: '/' },

  { id: 'landing', title: 'Landing', area: 'app', states: ['default', 'signing-in', 'sign-in-error'] },
  { id: 'onboarding', title: 'Onboarding', area: 'app', states: ['profile', 'profile-location-denied', 'profile-saving', 'profile-error', 'chat', 'chat-saving', 'chat-error'] },
  { id: 'home', title: 'Home', area: 'app', states: ['populated', 'composer-uploads', 'composer-error', 'loading-more', ...LOADING_EMPTY_ERROR, 'events-loading'], shell: '/' },
  { id: 'groups', title: 'Find groups', area: 'app', states: ['discover', 'results', 'no-results', 'searching', 'search-error', 'suggestions-loading'], shell: '/groups' },
  { id: 'create-group', title: 'Create group', area: 'app', states: ['empty', 'checking', 'available', 'taken', 'saving', 'error'], shell: '/groups/new' },
  { id: 'post', title: 'Post and comments', area: 'app', states: ['as-admin', 'as-author', 'as-member', 'as-visitor', 'area-outside', 'area-no-location', 'area-denied', 'hidden-as-moderator', 'comments-loading', 'comments-error', 'loading', 'not-found'], shell: '/g/post' },
  { id: 'profile', title: 'Profile', area: 'app', states: ['someone', 'shares-no-group', 'with-key', 'own', 'own-empty', 'loading', 'not-found', 'error'], shell: '/u/priya' },
  { id: 'notifications', title: 'Notifications', area: 'app', states: ['populated', 'loading-more', ...LOADING_EMPTY_ERROR], shell: '/notifications' },
  { id: 'settings', title: 'Settings', area: 'app', states: ['default', 'site-admin', 'push-on', 'push-denied', 'push-unsupported', 'install-available', 'install-ios', 'chat-locked', 'chat-not-set-up', 'saving', 'location-off', 'location-error', 'passphrase-error', 'sign-out-everywhere', 'sign-out-everywhere-error'], shell: '/settings' },
  { id: 'site-invites', title: 'Invite codes (site admin)', area: 'app', states: ['populated', 'just-made', 'creating', 'create-error', 'loading-more', ...LOADING_EMPTY_ERROR, 'unavailable', 'not-site-admin'], shell: '/settings' },
  { id: 'inbox', title: 'Chats and channels (narrow tab)', area: 'app', states: ['populated', ...LOADING_EMPTY_ERROR], shell: '/inbox', hideSidebar: true },

  { id: 'group-posts', title: 'Group: posts', area: 'groups', states: ['admin', 'member', 'notifications-admin', 'notifications-member', 'area-outside', 'area-no-location', 'public-visitor', 'private-visitor', 'requested', 'invited', 'loading', 'empty', 'error'], shell: '/g' },
  { id: 'group-events', title: 'Group: events', area: 'groups', states: ['populated', 'as-member', ...LOADING_EMPTY_ERROR], shell: '/g' },
  { id: 'group-channels', title: 'Group: channels', area: 'groups', states: ['populated', 'as-member', 'loading', 'empty'], shell: '/g' },
  { id: 'group-members', title: 'Group: members', area: 'groups', states: ['populated', 'loading'], shell: '/g' },
  { id: 'group-about', title: 'Group: about', area: 'groups', states: ['public', 'private-area', 'invite-only-area'], shell: '/g' },
  { id: 'channel', title: 'Channel', area: 'groups', states: ['populated', 'as-member', 'area-outside', 'reply-and-uploads', 'restricted', 'loading-older', 'loading', 'empty', 'error'], shell: '/g/channel', hideSidebar: true },
  { id: 'channel-editor', title: 'Create or edit channel', area: 'groups', states: ['new', 'edit', 'saving', 'error'], shell: '/g' },

  { id: 'admin-settings', title: 'Settings and posting area', area: 'admin', states: ['area-off', 'area-on', 'area-km', 'saving', 'error', 'no-permission'], shell: '/g' },
  { id: 'admin-roles', title: 'Roles', area: 'admin', states: ['populated', 'no-permission'], shell: '/g' },
  { id: 'role-editor', title: 'Role editor', area: 'admin', states: ['new', 'edit', 'built-in-admin', 'saving', 'error', 'no-permission'], shell: '/g' },
  { id: 'admin-members', title: 'Members and roles', area: 'admin', states: ['as-admin', 'as-moderator', 'no-permission'], shell: '/g' },
  { id: 'join-requests', title: 'Join requests', area: 'admin', states: ['populated', 'deciding', ...LOADING_EMPTY_ERROR, 'no-permission'], shell: '/g' },
  { id: 'invites', title: 'Invites', area: 'admin', states: ['populated', 'empty', 'no-permission'], shell: '/g' },
  { id: 'moderation', title: 'Moderation queue', area: 'admin', states: ['populated', ...LOADING_EMPTY_ERROR, 'no-permission'], shell: '/g' },

  { id: 'events', title: 'Events', area: 'events', states: ['populated', 'cannot-create', ...LOADING_EMPTY_ERROR], shell: '/events' },
  { id: 'event', title: 'Event', area: 'events', states: ['going-with-ticket', 'interested', 'not-responded', 'needs-approval', 'requested', 'attendees-hidden', 'online-other-timezone', 'past', 'cancelled', 'as-event-admin', 'rsvp-busy', 'loading', 'error', 'not-found'], shell: '/events' },
  { id: 'event-editor', title: 'Create or edit event', area: 'events', states: ['new', 'new-in-group', 'edit', 'saving', 'error', 'no-groups'], shell: '/events/new' },
  { id: 'event-admin', title: 'Event admin', area: 'events', states: ['approvals', 'check-ins', 'not-admin'], shell: '/events' },
  { id: 'check-in', title: 'Check-in scanner', area: 'events', states: ['ready', 'checking', 'checked-in', 'already-checked-in', 'not-valid', 'camera-denied', 'no-camera', 'not-admin'], shell: '/events' },
  { id: 'shared-event', title: 'Shared event (non-members)', area: 'events', states: ['signed-out', 'signed-in', 'going', 'requested', 'group-member', 'cancelled', 'past', 'loading', 'invalid-link', 'error'] },

  { id: 'chats', title: 'Chats', area: 'chats', states: ['populated', 'key-changed', 'locked', 'not-set-up', ...LOADING_EMPTY_ERROR], shell: '/chats', hideSidebar: true },
  { id: 'chat', title: 'Chat', area: 'chats', states: ['group', 'direct', 'new-direct', 'uploads', 'key-changed', 'key-changed-group', 'accepting-key', 'accept-key-error', 'send-refused', 'unreadable', 'loading-older', 'loading', 'error'], shell: '/chats/x', hideSidebar: true },
  { id: 'new-chat', title: 'New chat', area: 'chats', states: ['default', 'creating', 'error', 'key-changed'], shell: '/chats/new', hideSidebar: true },
  { id: 'chat-members', title: 'Chat members', area: 'chats', states: ['as-admin', 'key-changed', 'direct', 'badge-only', 'muted-for-a-while', 'muted-for-good', 'busy', 'error', 'add-key-changed', 'rename-refused'], shell: '/chats/x', hideSidebar: true },
  { id: 'safety', title: 'Safety numbers', area: 'chats', states: ['group', 'direct', 'member', 'changed', 'accepting', 'accept-error', 'locked'], shell: '/chats/x', hideSidebar: true },
  { id: 'chat-locked', title: 'Unlock chats', area: 'chats', states: ['default', 'unlocking', 'wrong-passphrase'], shell: '/chats', hideSidebar: true },
];

export const entryById = (id: string) => ENTRIES.find((e) => e.id === id);

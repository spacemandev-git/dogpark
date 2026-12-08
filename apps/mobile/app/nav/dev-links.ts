/**
 * Debug builds only: `dogpark://dev/...` links that open any screen by ID and switch the theme, so
 * screens with live data can be reached from adb for testing and screenshots. Release builds never
 * parse these (`parseAppUrl` is called with `allowDev = __DEV__`).
 *
 *   dogpark://dev/theme?theme=dark
 *   dogpark://dev/open/<screen>[/<page>]?id=<did|uri|id>   e.g. open/group?id=did:plc:…&tab=4
 *   dogpark://dev/dump   (logs the view tree)
 */

import { Application, type View } from '@nativescript/core';
import { setThemePreference } from '../theme/mode.ts';
import type { ThemePreference } from '../data/types.ts';
import { go } from './routes.ts';
import { dismiss, popToRoot, selectTab, TABS, type TabName } from './nav.ts';
import type { AdminPage } from '../data/types.ts';

export function handleDevLink(path: string[], query: Record<string, string>): void {
  if (query.theme && ['system', 'light', 'dark'].includes(query.theme)) setThemePreference(query.theme as ThemePreference);
  if (path[0] === 'dump') return dumpViews();
  if (path[0] === 'relayout') {
    const all: View[] = [];
    const collect = (v: View) => { all.push(v); v.eachChildView((c) => (collect(c), true)); };
    const root = Application.getRootView();
    if (root) collect(root);
    for (const v of all) v.requestLayout();
    return;
  }
  if (path[0] !== 'open') return;

  dismiss();
  const [, screen = '', page = ''] = path;
  const id = query.id ?? '';
  // Waits a moment so a dismissed modal is gone before navigating.
  setTimeout(() => open(screen, page, id, query), 300);
}

function open(screen: string, page: string, id: string, query: Record<string, string>): void {
  if ((TABS as readonly string[]).includes(screen)) {
    selectTab(screen as TabName);
    popToRoot(screen as TabName);
    return;
  }
  switch (screen) {
    case 'settings': return go.settings();
    case 'createGroup': return go.createGroup();
    case 'compose': return go.compose(query.group ?? '');
    case 'newChat': return go.newChat();
    case 'checkIn': selectTab('events'); return go.checkIn();
    case 'passphrase': return go.passphrase(page === 'unlock' ? 'unlock' : page === 'reset' ? 'reset' : 'setup');
  }
  if (!id) return;
  switch (screen) {
    case 'group': selectTab('groups'); return go.group(id, Number(query.tab ?? 0));
    case 'admin':
      selectTab('groups');
      return page ? go.adminPage(id, page as AdminPage) : go.admin(id);
    case 'post': return go.post(id);
    case 'channel': return go.channel(id);
    case 'event': selectTab('events'); return go.event(id);
    case 'eventEdit': return go.editEvent(id, null);
    case 'eventAdmin': selectTab('events'); return go.eventAdmin(id);
    case 'sharedEvent': return go.sharedEvent(id);
    case 'chat': selectTab('chats'); return go.chat(id);
    case 'chatMembers': selectTab('chats'); return go.chatMembers(id);
    case 'groupNotifications': selectTab('groups'); return go.groupNotifications(id, query.name ?? '', query.manage === '1');
    case 'safety': selectTab('chats'); return go.safetyNumber(id);
    case 'person': return go.person(id);
  }
}

/** Logs the view tree under the root, for debugging layout from adb (`dogpark://dev/dump`). */
function dumpViews(): void {
  const lines: string[] = [];
  const walk = (v: View, depth: number) => {
    if (depth > 40 || (v as View & { visibility?: string }).visibility === 'collapse') return;
    const size = v.getActualSize?.();
    const extra = v.typeName === 'StackLayout' ? ` o=${(v as View & { orientation?: string }).orientation}` : '';
    lines.push(`${'  '.repeat(depth)}${v.typeName}${extra} h=${String(v.height)} va=${v.verticalAlignment}${v.id ? `#${v.id}` : ''} ${size ? `${Math.round(size.width)}x${Math.round(size.height)}` : ''} ${(v as View & { text?: string }).text !== undefined ? JSON.stringify((v as View & { text?: string }).text).slice(0, 30) : ''}`);
    v.eachChildView((c) => {
      walk(c, depth + 1);
      return true;
    });
  };
  const root = Application.getRootView();
  if (root) walk(root, 0);
  for (let i = 0; i < lines.length; i += 40) console.log('DUMP\n' + lines.slice(i, i + 40).join('\n'));
}

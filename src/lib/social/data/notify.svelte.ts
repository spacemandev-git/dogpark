// The signed-in person's notification settings for a group, chat or event, read from one live
// store so a page whose target changes needs no new subscription, and written with the app's usual
// error toast.
import { readNotifySettings, type NotifyScope, type NotifySettingsByScope } from '@dogpark/shared';
import { act } from './act.ts';
import type { SocialClient } from '@dogpark/client';
import { social, live } from './client.ts';
import { perClient } from './remote.svelte.ts';

// A group elsewhere keeps its settings at its home: `client` is that home's (`clientFor`).
const rowsOf = (client: SocialClient) => perClient(client, 'notifyRows', () => live(client.notifySettings.rows));

/** One group's, chat's or event's settings, with the defaults filled in. */
export function notifySettingsOf<S extends NotifyScope>(scope: S, target: string, client: SocialClient = social): NotifySettingsByScope[S] {
  return readNotifySettings(scope, rowsOf(client).current.data.get(`${scope}#${target}`)?.settings);
}

/** Saves a change; answers false, after a toast saying why, when it failed. */
export async function saveNotifySettings<S extends NotifyScope>(scope: S, target: string, change: Partial<NotifySettingsByScope[S]>, client: SocialClient = social): Promise<boolean> {
  return (await act(() => client.notifySettings.set(scope, target, change).then(() => true))) ?? false;
}

// The signed-in person's notification settings for a group, chat or event, read from one live
// store so a page whose target changes needs no new subscription, and written with the app's usual
// error toast.
import { readNotifySettings, type NotifyScope, type NotifySettingsByScope } from '@dogpark/shared';
import { act } from './act.ts';
import { social, live } from './client.ts';

const rows = live(social.notifySettings.rows);

/** One group's, chat's or event's settings, with the defaults filled in. */
export function notifySettingsOf<S extends NotifyScope>(scope: S, target: string): NotifySettingsByScope[S] {
  return readNotifySettings(scope, rows.current.data.get(`${scope}#${target}`)?.settings);
}

/** Saves a change; answers false, after a toast saying why, when it failed. */
export async function saveNotifySettings<S extends NotifyScope>(scope: S, target: string, change: Partial<NotifySettingsByScope[S]>): Promise<boolean> {
  return (await act(() => social.notifySettings.set(scope, target, change).then(() => true))) ?? false;
}

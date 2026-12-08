/** Opens links outside the app: the system browser for web links (including playable embeds), maps, mail. */

import { Utils } from '@nativescript/core';
import { isHttpUrl } from '@dogpark/shared';

/** Only web links are opened, so a crafted facet cannot launch an arbitrary scheme. */
export function openExternal(url: string): boolean {
  if (!isHttpUrl(url)) return false;
  return Utils.openUrl(url);
}

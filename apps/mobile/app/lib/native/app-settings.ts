/** Opens Dog Park's page in the system settings, where a refused permission (camera, location) is turned back on. */

import { Utils } from '@nativescript/core';

export function openAppSettings(): void {
  if (__ANDROID__) {
    const intent = new android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
    intent.setData(android.net.Uri.fromParts('package', Utils.android.getApplicationContext().getPackageName(), null!));
    intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
    Utils.android.getApplicationContext().startActivity(intent);
  } else {
    UIApplication.sharedApplication.openURLOptionsCompletionHandler(NSURL.URLWithString(UIApplicationOpenSettingsURLString), NSDictionary.new(), () => {});
  }
}

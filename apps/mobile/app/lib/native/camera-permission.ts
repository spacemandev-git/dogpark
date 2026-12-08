/** Camera permission for the check-in scanner, checked before the camera view starts. */

import { Application, Utils } from '@nativescript/core';

export type CameraPermission = 'granted' | 'denied' | 'undetermined';

/** False on a device with no camera at all, such as the iOS simulator or some tablets. */
export function hasCamera(): boolean {
  if (__ANDROID__) return Utils.android.getApplicationContext().getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_CAMERA_ANY);
  return AVCaptureDevice.defaultDeviceWithMediaType(AVMediaTypeVideo) != null;
}

export function cameraPermission(): CameraPermission {
  if (__ANDROID__) {
    const granted = androidx.core.content.ContextCompat.checkSelfPermission(Utils.android.getApplicationContext(), android.Manifest.permission.CAMERA) === android.content.pm.PackageManager.PERMISSION_GRANTED;
    return granted ? 'granted' : 'undetermined';
  }
  // AVAuthorizationStatus is an ambient const enum, which isolated transpilation cannot inline:
  // 0 NotDetermined, 3 Authorized.
  const status = AVCaptureDevice.authorizationStatusForMediaType(AVMediaTypeVideo) as number;
  if (status === 3) return 'granted';
  if (status === 0) return 'undetermined';
  return 'denied';
}

export function requestCameraPermission(): Promise<CameraPermission> {
  return new Promise((resolve) => {
    if (__ANDROID__) {
      const activity = Application.android.foregroundActivity ?? Application.android.startActivity;
      const REQUEST = 7311;
      const handler = (args: { requestCode: number; grantResults: androidNative.Array<number> }) => {
        if (args.requestCode !== REQUEST) return;
        Application.android.off(Application.android.activityRequestPermissionsEvent, handler);
        const ok = args.grantResults.length > 0 && args.grantResults[0] === android.content.pm.PackageManager.PERMISSION_GRANTED;
        resolve(ok ? 'granted' : 'denied');
      };
      Application.android.on(Application.android.activityRequestPermissionsEvent, handler);
      const perms = Array.create(java.lang.String, 1);
      perms[0] = android.Manifest.permission.CAMERA;
      androidx.core.app.ActivityCompat.requestPermissions(activity, perms, REQUEST);
      return;
    }
    AVCaptureDevice.requestAccessForMediaTypeCompletionHandler(AVMediaTypeVideo, (ok: boolean) => resolve(ok ? 'granted' : 'denied'));
  });
}

export { openAppSettings } from './app-settings.ts';

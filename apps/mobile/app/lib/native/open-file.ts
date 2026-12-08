/**
 * Writes bytes the app holds (a decrypted chat attachment, a downloaded document) to the app's
 * cache and hands the file to whichever app opens that type. On Android the file is shared through
 * the app's FileProvider (`<package>.provider`), because other apps may not read our private files
 * by path. That provider is declared by @nativescript/camera, which the app already uses for photos;
 * declaring a second one on the same authority fails the manifest merge.
 */

import { Application, File, knownFolders, path as fsPath, Utils } from '@nativescript/core';
import { extensionForMime, toJavaBytes, toNSData } from './bytes.ts';

/** Writes `bytes` to a new file in the cache folder and returns its path. */
export function writeCacheFile(bytes: Uint8Array, name: string, mime: string): string {
  const safe = name.replace(/[^\w.-]+/g, '_').slice(-80) || 'file';
  const withExt = /\.[a-z0-9]{1,5}$/i.test(safe) ? safe : `${safe}.${extensionForMime(mime)}`;
  const folder = knownFolders.temp().getFolder('open');
  const out = fsPath.join(folder.path, `${Date.now()}-${withExt}`);
  File.fromPath(out).writeSync(__ANDROID__ ? toJavaBytes(bytes) : toNSData(bytes));
  return out;
}

let docController: UIDocumentInteractionController | null = null;

/** Opens a local file in another app. Resolves false when no app on the phone can open it. */
export function openLocalFile(path: string, mime: string): boolean {
  if (__ANDROID__) {
    const context = Utils.android.getApplicationContext();
    const uri = androidx.core.content.FileProvider.getUriForFile(context, `${context.getPackageName()}.provider`, new java.io.File(path));
    const intent = new android.content.Intent(android.content.Intent.ACTION_VIEW);
    intent.setDataAndType(uri, mime || 'application/octet-stream');
    intent.addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
    const activity = Application.android.foregroundActivity ?? Application.android.startActivity;
    if (!activity) return false;
    try {
      activity.startActivity(android.content.Intent.createChooser(intent, 'Open with'));
      return true;
    } catch {
      return false;
    }
  }
  if (__IOS__) {
    docController = UIDocumentInteractionController.interactionControllerWithURL(NSURL.fileURLWithPath(path));
    const root = Utils.ios.getVisibleViewController(Utils.ios.getRootViewController());
    if (!root) return false;
    return docController.presentOpenInMenuFromRectInViewAnimated(root.view.bounds, root.view, true);
  }
  return false;
}

/**
 * The AndroidX FileProvider `open-file.ts` uses to hand a cached file to another app. It ships with
 * androidx.core, which NativeScript's Android runtime already includes; @nativescript/types-android
 * does not describe it.
 */

declare namespace androidx.core.content {
  class FileProvider extends java.lang.Object {
    static getUriForFile(context: android.content.Context, authority: string, file: java.io.File): android.net.Uri;
  }
}

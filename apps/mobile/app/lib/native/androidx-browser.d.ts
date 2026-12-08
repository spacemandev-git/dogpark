/**
 * The one AndroidX Custom Tabs class the sign-in browser uses. App_Resources/Android/app.gradle adds
 * androidx.browser; @nativescript/types-android does not describe it.
 */

declare namespace androidx.browser.customtabs {
  class CustomTabsIntent extends java.lang.Object {
    // Any Activity; the Android typings disagree with themselves on Context subclasses.
    launchUrl(context: java.lang.Object, url: android.net.Uri): void;
  }
  namespace CustomTabsIntent {
    class Builder extends java.lang.Object {
      constructor();
      setShowTitle(showTitle: boolean): Builder;
      build(): CustomTabsIntent;
    }
  }
}

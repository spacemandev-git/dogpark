# Dog Park for iOS and Android

NativeScript 9 with a native UI written in Svelte 5 (`@nativescript-community/svelte-native` 5,
webpack). Every screen is a real native view; there is no WebView.

This app is **not** part of the root Bun workspace. It has its own `package.json`, lockfile and
`node_modules`. Install and run everything from this directory, never from the repo root.

Every screen reads live data from SpacetimeDB and writes through the API, using
`@dogpark/client-core` (see "The seam for live data" below).

## Requirements

| For | You need |
| --- | --- |
| Everything | Node 20+ and npm. Bun only for `npm test`. |
| Android | JDK 17 or 21, Android SDK with platform 36 and build-tools 36, `ANDROID_HOME` set (usually `~/Library/Android/sdk`), an emulator or a device with USB debugging. |
| iOS | macOS with Xcode (checked with Xcode 27.2 and the iOS 27.2 simulator) and its command-line tools, CocoaPods (`brew install cocoapods`; 1.17 was used), an Apple developer team for devices. See "Building for iOS" for the three things a fresh Mac trips on. |

`npx ns doctor android` (or `ios`) checks the setup. The NativeScript CLI is a devDependency;
run it with `npx ns`. No global install is needed.

## Install, run and build

```sh
cd apps/mobile
npm install

npm run android               # build, install and run on a connected device or emulator
npm run ios                   # same for iOS (needs Xcode)

npm run build:android         # debug APK: platforms/android/app/build/outputs/apk/debug/
npm run build:ios             # iOS build (needs Xcode)

npm run typecheck             # svelte-check, two passes (see scripts/typecheck.mjs)
npm test                      # unit tests for app/lib (bun test)
npm run clean                 # remove platforms/ and caches if a build gets confused
```

Release builds need signing material, which never goes in the repo:

```sh
# Android App Bundle for Google Play
npx ns build android --release --aab \
  --key-store-path /path/to/dogpark.jks --key-store-password … \
  --key-store-alias dogpark --key-store-alias-password …

# iOS archive for App Store Connect (signing comes from the team in build.xcconfig)
npx ns build ios --release --for-device
```

### Building for iOS

What it took on a fresh Mac with Homebrew (Xcode 27.2, CocoaPods 1.17 from Homebrew, the
`@nativescript/ios` 9.1.1 runtime this project pins):

- **`xcodeproj` for the CLI.** `ns` runs `ruby -e "require 'xcodeproj'"` with whatever `ruby` is
  first on the `PATH`. Homebrew's CocoaPods keeps that gem in its own directory, so point Ruby at
  it, and keep a UTF-8 locale for CocoaPods:

  ```sh
  export LANG=en_US.UTF-8
  export GEM_PATH="$(brew --prefix cocoapods)/libexec:$(ruby -e 'puts Gem.default_path.join(":")')"
  ```

- **The first Swift package resolve waits on a Keychain dialog** (github.com credentials) and
  looks like a hang when nobody answers it. Answer it, or put a directory first on the `PATH`
  with an `xcodebuild` that adds the netrc provider, which needs no dialog:

  ```sh
  #!/bin/sh
  exec /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild -packageAuthorizationProvider netrc "$@"
  ```

- **Simulator builds need `NSSkipMLKitFromIOSSimulator=1`.** Google ML Kit (the check-in
  scanner) ships no arm64 simulator slice, so with it the simulator build is x86_64 only, and the
  iOS 26+ simulator does not run x86_64 apps ("needs to be updated"). With the variable set,
  `@nativescript/mlkit-core` leaves ML Kit out of the simulator build. The scanner then has no
  camera anyway, and check-in takes typed codes. Never set it for a device build. Pods are
  installed per build type, so run `npm run clean` when switching between simulator and device.

  ```sh
  NSSkipMLKitFromIOSSimulator=1 npx ns run ios          # or: npx ns build ios
  NSSkipMLKitFromIOSSimulator=1 npx ns build ios --release   # release build for the simulator, unsigned
  ```

A link reaches the simulator with `xcrun simctl openurl booted "dogpark://e/<token>"`.

The iOS keyboard has no `adjustResize`. `lib/native/keyboard.ts` tells each `Screen` how much of
it the keyboard covers; the screen takes that off its bottom, so docked composers ride above the
keyboard, and the focused field is scrolled into view. (IQKeyboardManager was tried and removed:
it slides the whole window, which pushes headers off screen and leaves docked composers covered.)

## Pointing the app at the API

The API origin is fixed at build time (`webpack.config.js`):

| Build | API | SpacetimeDB |
| --- | --- | --- |
| Debug (`npm run android`, `npm run build:android`) | `http://localhost:8787` | whatever the API's `/api/me` names (`ws://localhost:3000` for `bun run dev`) |
| Release (`--release`) | `https://dogpark.space` | as above (the production API names `wss://db.dogpark.space`) |
| Either, overridden | `--env.apiUrl=<origin>`, e.g. `npx ns run android --env.apiUrl=http://192.168.1.20:8787` | as above |

A release build refuses an API that is not `https://`.

Debug builds allow cleartext HTTP to `localhost`, `127.0.0.1` and `10.0.2.2` only
(`App_Resources/Android/src/debug/res/xml/network_security.xml`). Release builds use
`src/main/res/xml/network_security.xml`, which allows no cleartext at all.

On iOS nothing is needed either way: App Transport Security exempts unqualified host names, so a
debug build reaches `http://localhost:8787` and `ws://localhost:3000` on the simulator, and
`Info.plist` has no `NSAppTransportSecurity` keys, so no build allows cleartext to any real host.
A debug build pointed at a LAN address with `--env.apiUrl` would need an exception; none is set.

### Running against a local stack

Start the stack from the repo root (`bun run dev`, which runs the API with `DEV_AUTH=1` on 8787 and
SpacetimeDB on 3000). On an Android emulator or a USB device, forward both ports so the phone's
`localhost` reaches your computer:

```sh
adb reverse tcp:8787 tcp:8787
adb reverse tcp:3000 tcp:3000
npm run android
```

`adb reverse` lasts until the device or emulator restarts; run it again after that. Debug builds
show a "Development sign-in" card on the welcome screen: type any handle (`alice` becomes
`alice.test`) to sign in as a made-up account. It works only against an API started with
`DEV_AUTH=1` and is never shown in release builds.

The iOS simulator shares the Mac's network, so `localhost` reaches the stack with no forwarding:

```sh
NSSkipMLKitFromIOSSimulator=1 npx ns run ios
```

## What the owner must supply

Nothing here is committed. `.gitignore` already lists each file.

1. **Firebase, for push notifications.** Create one Firebase project with an Android app
   (`space.dogpark.app`) and an iOS app (same bundle ID). Put the files at:
   - `App_Resources/Android/src/google-services.json`
   - `App_Resources/iOS/GoogleService-Info.plist`

   Upload an APNs authentication key to the Firebase iOS app. Builds without these files still
   work: push is reported as unavailable in Settings, and nothing else changes.
2. **Android signing.** An upload keystore (`.jks`), passed on the command line as above. Its
   SHA-256 fingerprint is also needed for app links (item 5).
3. **iOS signing.** Uncomment `DEVELOPMENT_TEAM` in `App_Resources/iOS/build.xcconfig` and set
   your team ID. For App Store builds, change `aps-environment` in
   `App_Resources/iOS/app.entitlements` from `development` to `production`.
4. **Store listings.** The app ID is `space.dogpark.app` (`nativescript.config.ts`). Version
   numbers are in `App_Resources/Android/app.gradle` (versionCode, versionName) and
   `App_Resources/iOS/Info.plist` (CFBundleShortVersionString, CFBundleVersion).
5. **App links for event share links.** `https://dogpark.space/e/<token>` opens the app only if
   dogpark.space serves the two verification files. The API serves them
   (`apps/api/src/app-links.ts`) once these are set on the `dogpark-app` Fly app:
   - `ANDROID_CERT_FINGERPRINTS`: the SHA-256 fingerprint of the key that signs the release
     (Play Console shows it under App signing, if Google signs the release).
   - `APPLE_APP_IDS`: `<TEAMID>.space.dogpark.app`.

   Until then, share links open in the browser (the web app handles `/e/<token>`), and
   `dogpark://e/<token>` still opens the app.
6. **Export compliance (iOS).** `Info.plist` has `ITSAppUsesNonExemptEncryption = false`. The
   app encrypts chats end to end, so confirm with Apple's export rules whether that answer holds
   before submitting.
7. **App icons and launch artwork, if you want different ones.** The icons are Dog Park's dog,
   made from `apps/web/scripts/dog.png` by `bun scripts/icons.ts` (run in `apps/web`), which
   writes `App_Resources/Android/src/main/res/mipmap-*` and `drawable-*/ic_launcher_foreground.png`
   (the adaptive icon, on `ic_launcher_background`), `App_Resources/iOS/Assets.xcassets/AppIcon.appiconset`,
   and the website's icons. The launch screen is a flat brand
   colour. The stores also want a 512 px (Play) and a 1024 px (App Store) icon with the listing;
   `icon-1024.png` serves for both.

## How it is put together

```
app/app.ts             starts the app: date formatter, theme, WebSocket polyfill, then Root
app/Root.svelte        signed out (Welcome, Onboarding) or signed in (MainTabs); deep links; push
app/MainTabs.svelte    five tabs, each its own frame: Home, Groups, Chats, Events, Alerts
app/nav/               routes.ts (the only file that joins screens to data), links, dev links
app/screens/           every screen, presentational: props in, callbacks out
app/components/        pieces shared by screens (PostCard, EventCard, MessageComposer, …)
app/ui/                the design system as native components (Button, Field, Chip, Sheet, …)
app/theme/             light and dark tokens from packages/shared/src/theme.ts, and the CSS
app/data/              the seam: types, and live/ (client-core adapter: source, actions, convert, client)
app/lib/               pure logic (format, rows, links) and lib/native (typed native modules)
App_Resources/         Android and iOS native config: manifest, Info.plist, icons, colours
```

### The seam for live data

`app/data/index.ts` exports `data: DataSource` and `actions: Actions` (types in
`app/data/types.ts`). Screens never import data directly: `app/nav/routes.ts` reads `data` and
calls `actions`, and passes the results to screens as props. Each `DataSource` method returns a
Svelte store of `Loadable<T>` (`loading`, `error` or `ready`).

Both are implemented in `app/data/live/` on `@dogpark/client-core`:

- `client.ts` creates the one `DogPark` client with the NativeScript `Platform`
  (`app/lib/native/platform.ts`), installs the native random source and NFKC normalizer, and
  resolves media URLs (which carry the session token, because `<image>` cannot send headers).
- `source.ts` maps client-core's realtime stores onto each screen's data. "Try again" on an error
  screen re-creates the store, which subscribes again.
- `actions.ts` maps each button to a client-core call; errors carry the API's message, which
  screens show as is.
- `convert.ts` turns client-core's views into the row shapes the screens draw.

The WebSocket is `@valor/nativescript-websockets` with two fixes for its Android bridge
(`app/lib/native/websocket.ts`): it reported `http/1.1` as the subprotocol, which made the
SpacetimeDB SDK drop all but the first message of each frame, and it corrupted binary frames sent
from a view into a larger buffer.

### Deep links

| Link | Opens |
| --- | --- |
| `dogpark://auth?code=…` (or `?error=…`) | Finishes sign-in (the API's mobile OAuth redirect) |
| `https://dogpark.space/e/<token>`, `dogpark://e/<token>` | The shared event |
| A notification tap | The post, comment, event, chat or group it is about |

A link that arrives while signed out waits until sign-in finishes.

### Dev links (debug builds only)

Debug builds also accept `dogpark://dev/…` links, so a screen with live data can be opened from
adb for testing and screenshots. Release builds ignore them: `parseAppUrl` only accepts them when
`__DEV__` is true.

```sh
adb shell am start -a android.intent.action.VIEW -d 'dogpark://dev/theme?theme=dark'      # system | light | dark
adb shell am start -a android.intent.action.VIEW -d 'dogpark://dev/open/group?id=did:plc:…&tab=3'
adb shell am start -a android.intent.action.VIEW -d 'dogpark://dev/open/admin/roles?id=did:plc:…'
adb shell am start -a android.intent.action.VIEW -d 'dogpark://dev/open/passphrase/unlock'
```

`open` takes: home, groups, chats, events, notifications, settings, group, admin[/page],
createGroup, post, compose, channel, event, eventEdit, eventAdmin, checkIn, sharedEvent, chat,
chatMembers, groupNotifications (`&manage=1` shows join requests), safety, newChat, passphrase/setup|unlock|reset, person, with `?id=` where the screen
needs one.

## Things that differ from the web

The NativeScript JavaScript engine is V8 built without ICU, so code shared with mobile must not
rely on:

- `Intl` (dates go through `lib/native/dates.ts`: SimpleDateFormat or NSDateFormatter),
- Unicode property escapes in regular expressions (`\p{L}`),
- `String.prototype.normalize` (it returns its input unchanged),
- `toLocaleString` separators, `CompressionStream`, `ReadableStream`.

`crypto.getRandomValues` (backed by SecureRandom or SecRandomCopyBytes), `TextEncoder`,
`fetch` and BigInt work. WebSocket comes from `@valor/nativescript-websockets`; use
`binaryType = 'arraybuffer'`. The chat crypto uses `@noble/*` in pure JavaScript, because WebCrypto has
no AES-GCM or ECDH here.

Pictures: a photo in an encrypted chat shows as its thumbnail in a box at most 240 by 280 points,
and the full photo opens in the app's own viewer. That viewer zooms about the middle of the
screen, not about the fingers, up to four times, and a double tap toggles 2.5 times. Photos are
re-encoded natively on the phone (see "Photos in encrypted chats" under Verified), where the
website draws them on a canvas.

## Layout gotcha

A NativeScript `gridLayout` with `columns` and no `rows` has one implicit `*` row. Inside a
vertical `stackLayout` outside a `scrollView`, that row takes all the remaining height and
everything after it gets none. Give columns-only grids `rows="auto"` unless they set a height.

## Verified

On an Android 16 emulator (API 36), debug build, against `bun run dev` with `DEV_AUTH=1`. The other
people were scripted `@dogpark/client-core` clients running under Bun, so every change also had to
reach someone else live:

- Development sign-in, onboarding with a display name (then with a home ZIP code, since replaced
  by the optional location step; see "Not verified").
- Home feed; group search; joining a public group (the member count changes live).
- A post with a photo and a mention; the mention notification reaching the other person; threaded
  comments arriving live with the Alerts badge.
- A role with a flair colour and a power, created and assigned in the app ("Manage group" turns
  "Approve and manage members" on and locks it); hiding someone's post as a moderator.
- A channel: messages live both ways, and its unread count clearing once read.
- An event: RSVP, the ticket's QR code (decoded to the full ticket code), check-in by typed code,
  undo, the share sheet, and the shared link opened as `dogpark://e/<token>` and
  `https://dogpark.space/e/<token>`.
- A posting rule set in the app blocking a post with its reason (the ZIP code rule, since replaced
  by group areas; see "Not verified").
- A private group: ask to join with a message, withdraw, ask again, approval arriving live.
- Encrypted chat: setup with a passphrase (about 390 ms for the key derivation on the emulator); a
  direct message both ways; a group chat with a photo sent and opened by another member; removing
  a member and someone leaving; per-member safety numbers matching on both sides; the "key
  changed" notice after the other person reset their key, then Compare and Accept.
- Sign out with "remove key", sign in again, unlock with the passphrase (about 390 ms). "Sign out of
  all devices" from the app signs out another session in about two seconds, and the other way
  round the app lands on the welcome screen by itself.
- A release APK: API `https://dogpark.space`, cleartext refused, no development sign-in card. That
  dev links are refused outside debug builds is a unit test (`parseAppUrl`).
- Light and dark themes on the main screens.

On the iPhone 17 simulator (iOS 27.2), debug build, against `bun run dev` with `DEV_AUTH=1`, with
the same kind of scripted clients. Everything in the Android list above was done again, with these
differences and additions:

- Encrypted chat key derivation takes about 4.5 s on the simulator (setup and unlock both), against
  about 0.1 s under Bun.
- The shared event link was opened as `dogpark://e/<token>` only (`simctl openurl`), from a cold
  start and from another tab.
- The ticket's QR code, decoded from a screenshot, checked Alice in at the host's end.
- Photos picked from the library: a 3000 px JPEG and a 24 MB grid HEIC (6×6 tiles). Posted to a
  group, the HEIC came back as the whole 4096 px picture, not one tile. (What an encrypted chat
  does with a photo has changed since; see "Photos in encrypted chats" below.)
- A key backup made under Bun with an accented passphrase written in NFC unlocked on the phone from
  the same passphrase pasted in NFD, so the NFKC normalizer is installed.
- Keychain: the session and the chat key survive closing and reopening the app and an update
  install; "remove key" leaves no Keychain item; signing out from elsewhere removes the session and
  keeps the chat key. Keychain items outlive an uninstall, so the app clears its own on the first
  run after an install (`lib/native/secure-storage.ios.ts`): a reinstall starts signed out, as on
  Android.
- No `GoogleService-Info.plist`: the app builds, launches and runs, and Settings says
  notifications are "not available in this build".
- Realtime over the WebSocket polyfill: rows, channel messages and encrypted chat frames arrive live.
- Layout: nothing under the Dynamic Island or the home indicator; composers and dialogs above the
  keyboard. Briefly on the iPhone 17e (a notch, no island): the home feed and the post composer
  with the keyboard up.
- With no camera, check-in opens on the typed code. "Take a photo" opens the simulator's stand-in
  camera, which takes nothing, and cancelling returns to the chat.
- The app icon on the home screen. The launch screen is the app background colour, as on Android,
  and dark in dark mode (seen after deleting the app and restarting the simulator; iOS caches
  launch screens, which is why an earlier run saw the light one).
- A release build for the simulator: API `https://dogpark.space`, no development sign-in card, no
  App Transport Security exceptions in the built `Info.plist`.

### Photos in encrypted chats (both platforms)

Every JPEG and HEIC photo sent in an encrypted chat is re-encoded on the phone before it is
encrypted (`lib/native/image-resize.ts`, natively in `image-scale.ios.ts` with ImageIO and
`image-scale.android.ts` with BitmapFactory): longest side at most 4096, never enlarged, turned
upright by its orientation, written as a JPEG with no camera metadata. A thumbnail of at most 320
goes with it. Checked on the iPhone 17 simulator (iOS 27.2) and the Android 16 emulator (API 36),
with the photos picked in the system picker and a scripted client under Bun as the other person,
which decrypted each file and measured it with sharp:

| Sent | iOS arrives as | Android arrives as |
| --- | --- | --- |
| 4032×3024 JPEG stored on its side (EXIF orientation 6), GPS, maker "TestCam" | JPEG 3024×4032, upright, no GPS pointer, no "TestCam" | the same |
| The same as HEIC (orientation 6 and `irot`) | JPEG 3024×4032, upright, no GPS, no "TestCam" | the same (the emulator's picker hands HEIC over) |
| 1200×800 JPEG | 1200×800 (not enlarged) | 1200×800 |
| 6000×4000 JPEG | 4096×2731 | 4096×2731 |
| Thumbnails of the above | 240×320, 240×320, 320×213, 320×213 | the same |
| 1206×2622 PNG screenshot (5.6 MB) | byte for byte (same SHA-256), thumbnail 147×320 | the same |

What iOS writes carries only ImageIO's own technical EXIF tags (pixel size, colour space, EXIF
version); Android writes no EXIF at all. Re-encoding a 12-megapixel photo took about 80 ms on the
simulator and 130 to 230 ms on the emulator; a thumbnail 2 to 20 ms. A device will be slower, and
the work runs on the UI thread. On Android the picker names a file after its media ID (`22.heic`
arrives as `22.jpg`); iOS keeps `IMG_0014`. An avatar picked from a 1200×800 picture was stored at
1200×800: profile and group pictures are not resized on the phone; the server does that.

The chat bubble shows a photo as its decrypted thumbnail, in a box sized from the thumbnail's
width and height before it loads (`components/ChatAttachment.svelte`), with the name-and-size tile
while it loads and for anything without one. Tapping opens the full photo. Screen readers hear
"Your photo, IMG_0015.jpg" or "Maya’s photo, many-02.jpg". Seen in light and dark on both, with
portrait and landscape photos. A chat of 30 photos scrolled top to bottom by flings on both; on
Android `gfxinfo` counted 2 janky frames of 212 and no slow UI-thread frames.

### Keyboard, dialogs and the photo viewer (iOS)

- The keyboard goes away when a list is dragged (`keyboardDismissMode`) or when the page is tapped
  anywhere that is not itself a control (`lib/native/keyboard.ts`). Seen in an encrypted chat, a
  channel, the post composer and a comment thread. Send, a photo, a comment's Reply and a channel
  message's double tap (reply) still work with the keyboard up, and the double tap keeps it.
- Dialogs and sheets (`ui/Dialog.svelte`, `ui/Sheet.svelte`, with `ui/overlay.ts`): while one is
  open, the page behind and the tab bar are hidden from VoiceOver, so the accessibility tree holds
  only the dialog and its Close scrim, and the status-bar strip is dimmed with the page. Seen with
  "New channel" and the post menu, in light and dark, and everything comes back when they close.
- The photo viewer zooms: pinch (up to four times), drag to move, double tap to zoom in or back.
  Pinch was seen on iOS (`axe gesture pinch`); on Android the double tap and the drag were seen.

## Not verified

- **Location and group areas** (`lib/native/location.*.ts`, `components/AreaMap.svelte`). They
  replaced the home ZIP code and have been type-checked and built for Android, but not yet run on
  an emulator, simulator or phone: the permission dialogs, a fix arriving, the map tiles through
  the API's proxy, panning and pinching the picker inside the settings scroll view, and the
  read-only notices in posts, comments and channels all still need a run. Android reads location
  with the platform's `LocationManager` (no Google Play services); approximate is enough. Neither
  platform ever asks for background location.

- **iOS on a device**: only the simulator. A device build (`--for-device`), signing, an archive
  and TestFlight were not tried.
- **Universal links** (`https://dogpark.space/e/<token>` opening the iOS app): needs the
  associated domain, a signed build and `APPLE_APP_IDS` on the API.
- **Scanning a QR code with the camera**: neither the emulator nor the simulator can show the
  camera one. The scanner screen opens and asks for the camera permission on Android; the iOS
  simulator has no camera at all, so check-in opens on the typed code there. Check-in by typed
  code was used instead on both.
- **Push notifications**: no Firebase files, so push is "not available in this build". The code that
  turns a notification tap into a screen is the same one notification rows use, which was checked.
- **A real device, and sign-in with a real atproto account** (OAuth through the browser and the
  `dogpark://auth` redirect): only development sign-in was used.
- **The app icons on an Android launcher.** They were added after the emulator runs above. The
  debug build compiles with them and carries them. On iOS the icon was seen on the home screen.

- **Pinch to zoom on Android.** The emulator takes no multi-touch from adb without root, so only
  the double tap and drag were seen there. The pinch handler is the same code that works on iOS.
- **Keyboard dismissal on Android** was not changed: Back puts the keyboard away, as Android apps
  expect, and nothing else does.
- **TalkBack with an open dialog.** Android has no equivalent of the iOS modal flag here, so a
  TalkBack user can still reach the page behind a dialog. The tab bar under a dialog is not dimmed
  on either platform.
- **Photo re-encoding on a real phone**: the timings above are from a simulator and an emulator.

## Licences

The icons are Google's Material Icons (Round), `app/fonts/MaterialIconsRound-Regular.otf`,
Apache License 2.0.

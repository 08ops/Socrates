# Socrates on a phone

The phone apps show Socrates from your computer over Wi-Fi: your library, the reader, notes, study, the plan
and Socrates himself. Books, notes and AI keys stay on the computer. The phone only displays them, so Socrates
has to be open on the computer while you use the phone.

- `mobile/android`: the Android app (Android 8 or newer).
- `mobile/ios`: the iPhone and iPad app (iOS 15 or newer).

The phone apps have releases of their own, tagged like `mobile-1.14.0`, apart from the desktop releases
(`v1.14.0`). The desktop app's updater only looks at the desktop releases.

## Using it

1. On the computer, open **Settings > Phone** and turn on **Phone access**. The first time, Windows asks whether
   Socrates may use the network: allow it on **private networks**.
2. Install the app on the phone (see below), with the phone on the same Wi-Fi as the computer.
3. Open it and tap **Find my computer**. If it finds nothing (some networks block this), type the address
   shown in Settings > Phone, for example `192.168.1.20:48766`. On an iPhone, allow Socrates on the local
   network when iOS asks.
4. Enter the six-digit **pairing code** from Settings > Phone. You only pair once.

Without an app, click **Connect a phone** at the top of the library (it turns phone access on) and scan the QR
code with the phone's camera. Socrates opens in the phone's browser and pairs straight away. The same window
shows the address and pairing code for the apps.

Settings > Phone lists the paired phones; the × unpairs one. A code works once, and after five wrong tries it
changes. A phone can't turn phone access on or off, open folders on the computer or install updates.

Exported notes (PDF, Word, Markdown) are saved in the phone's **Downloads** on Android. On an iPhone they're
saved in Files under **On My iPhone > Socrates**, and the share sheet opens so you can send them on.

### Books on the phone

A book's **⋯** menu on the phone has two more choices:

- **Save to phone** puts the book's PDF in Downloads (Android) or Files (iPhone), to read in any PDF app. In a
  phone's browser it's an ordinary download.
- **Keep on phone** (the Android app, or an iPhone's home screen app on the secure link, below) keeps the book,
  its notes and its highlights on the phone, so it still opens with the computer off or away from home. The
  book's line of details says **on phone**; choose it again to let it go.

When the phone can't reach the computer it opens the phone's copy, with **Offline** across the top. The kept books
open in the reader and their notes in Notes. Highlights, note changes, new notes, the page you're on and
reading time wait on the phone, counted in the Offline bar, and go to the computer the next time the phone
reaches it (opening the app, or **Reconnect**). What needs the computer (Socrates's answers, summaries, study,
the plan, adding books) says **Needs the computer**. A note changed on both the phone and the computer keeps
the phone's version.

### Keeping books on an iPhone, without the app

Safari only lets a home screen app work offline on a secure (https) address, so Socrates has one as well, with
its own certificate the iPhone trusts once:

1. On the computer: **Connect a phone** (top of the library) > **Secure link**.
2. Scan **Certificate** with the iPhone's camera and allow the download. Then **Settings > Profile Downloaded >
   Install**.
3. **Settings > General > About > Certificate Trust Settings**: turn on **Socrates on** *your computer*.
4. Scan **Secure link**: it pairs. Then Share > **Add to Home Screen**, and open Socrates from there (pair once
   more if it asks: the home screen app keeps its own storage, apart from Safari).
5. In the home screen app, a book's **⋯** > **Keep on phone**.

The certificate can only vouch for addresses on home networks (and names ending `.local`), so it's no use for
any real website, even if someone got the computer's copy of its key. The home screen app belongs to the address
it was added from: give the computer a fixed address in the router, or use its Tailscale address (`100.x.x.x`,
with Tailscale on both), which also works away from home while the computer is on.

## Installing on Android

Download `Socrates-Android-<version>.apk` from the phone apps' release, copy it to the phone and open it. Android
asks once to allow installing apps from that source.

## Installing on an iPhone

An iPhone only installs apps that Apple's signing allows, and there's no App Store listing yet. There are three
ways to get Socrates onto an iPhone:

- **Sign the app with your Apple ID.** Download `Socrates-iPhone-<version>.ipa`: it's on the phone apps' release,
  or in the **iPhone app** workflow's run on GitHub (Actions > iPhone app > the latest run > Artifacts). Install
  it with [Sideloadly](https://sideloadly.io) or [AltStore](https://altstore.io) on the computer, with the
  iPhone plugged in. On the iPhone, turn on **Settings > Privacy & Security > Developer Mode**, and trust your
  Apple ID under **Settings > General > VPN & Device Management**. With a free Apple ID the app stops opening
  after 7 days until you install it again (AltStore can refresh it by itself). A paid Apple Developer account
  lasts a year, and can hand the app out through TestFlight.
- **On a Mac with Xcode:** `brew install xcodegen`, then in `mobile/ios` run `xcodegen` and open
  `Socrates.xcodeproj`. Choose your team under Signing & Capabilities, plug in the iPhone and press Run.
- **No app at all:** scan the QR in **Connect a phone** (top of the library) with the iPhone's camera, or open
  the address in Safari (for example `http://192.168.1.20:48766`) and pair, then Share > **Add to Home Screen**. Safari keeps the home-screen copy apart from its own tabs, so pair
  once more the first time you open it from there. It can't find the computer by itself: if the computer's
  address changes, add it again.

## How it works

- With phone access on, the computer runs a second copy of the Socrates server on port **48766**, listening on
  its network addresses (the desktop window still uses `127.0.0.1:48765`). See `backend/app/services/phone.py`.
  A third, on **48768**, is the same over https (the secure link), with a certificate from the computer's own
  authority (`backend/app/services/phone_cert.py`, made again when the computer's addresses change). The
  authority's name constraints allow only home network addresses and `.local` names. An iPhone gets it as a
  profile from `/phone/certificate`.
- Every request on 48766 and 48768 needs the cookie the phone gets when it pairs. Without it, pages redirect to `/pair`
  and API calls get 401. The tokens are kept hashed in `phone.json` in the library folder.
- Socrates answers `SOCRATES <port> <computer name>` to `SOCRATES?` on UDP port **48767**. The Android app
  broadcasts the question. iOS only lets an app broadcast with a permission Apple grants on request, so the
  iPhone app asks each address on its Wi-Fi network in turn (the 254 around it).
- The page is the same interface as on the computer. On narrow screens it rearranges: tabs along the bottom,
  the reader's panels open over the page, and a "more" menu holds the reader's other buttons.
- Kept books: while the Android app reaches the computer, the page fetches what the reader needs for each kept
  book and remembers the answers (`frontend/src/lib/offline.ts`, in the web view's IndexedDB), and the app
  downloads the book's PDF, its cover, its notes' pages and the interface itself
  (`GET /api/offline/ui` lists its files) into its own storage (`OfflineStore.java`). When the computer doesn't
  answer, the app loads the computer's address as before but serves those files itself, so the page keeps its
  storage, and answers anything else with 503 "Needs the computer". Changes made offline queue in the page and
  are sent in order when it's back (`frontend/src/lib/offlineSync.ts`); a note made offline gets the computer's
  id then. iOS doesn't let an app answer for an `http` address, so the iPhone app has Save to phone but not Keep
  on phone. A home screen app on the secure address keeps books instead: the page downloads the same files into
  the browser's cache, and a service worker (`frontend/public/sw.js`) serves them, and the page itself when the
  computer doesn't answer within 4 seconds.
- Each app is a web view with a small bridge (`window.SocratesApp`) for finding computers and saving files, and
  the same connect page (`mobile/android/app/src/main/assets/connect.html`). The Android app asks for only the
  Internet and Wi-Fi state permissions. The iPhone app asks for the local network, and for the camera only if
  you take a picture to add.

## Building the Android app

Needs the Android SDK (Android Studio installs it) and JDK 17 or newer (Android Studio's own works):

```
cd mobile/android
set JAVA_HOME=C:\Program Files\Android\Android Studio\jbr
gradlew assembleRelease
```

The APK is `mobile/android/app/build/outputs/apk/release/app-release.apk`. Or open `mobile/android` in Android
Studio and press Run.

The release build is signed with the debug key for now. To publish on Google Play, make an upload key and
point `signingConfigs` in `app/build.gradle` at it. Raise `versionCode` and `versionName` there for each release.

## Building the iPhone app

The project is described in `mobile/ios/project.yml` for [XcodeGen](https://github.com/yonaskolb/XcodeGen), which
makes `Socrates.xcodeproj` from it (on a Mac: `brew install xcodegen`, then `xcodegen` in `mobile/ios`).

Without a Mac, GitHub builds it: the **iPhone app** workflow (`.github/workflows/ios.yml`) runs on each push that
changes `mobile/ios` or the connect page, and from Actions > iPhone app > Run workflow. It makes the unsigned
`Socrates-iPhone-<version>.ipa`, then runs the app in the iPhone simulator against Socrates on the same Mac:
the app has to find the computer, pair with the code and open the library. Its pictures and logs are in the
run's **simulator-run** artifact.

Raise `MARKETING_VERSION` (and `CURRENT_PROJECT_VERSION`) in `project.yml` for each release. For the App Store,
the project needs your team and a distribution certificate, and Apple reviews the app.

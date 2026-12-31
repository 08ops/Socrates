# Socrates on Android

The Android app shows Socrates from your computer over Wi-Fi: your library, the reader, notes, study, the plan
and Socrates himself. Books, notes and AI keys stay on the computer. The phone only displays them, so Socrates
has to be open on the computer while you use the phone.

## Using it

1. On the computer, open **Settings > Phone** and turn on **Phone access**. The first time, Windows asks whether
   Socrates may use the network: allow it on **private networks**.
2. Install the app on the phone (see below), with the phone on the same Wi-Fi as the computer.
3. Open it and tap **Find my computer**. If it finds nothing (some networks block this), type the address
   shown in Settings > Phone, for example `192.168.1.20:48766`.
4. Enter the six-digit **pairing code** from Settings > Phone. You only pair once.

Settings > Phone lists the paired phones; the × unpairs one. A code works once, and after five wrong tries it
changes. A phone can't turn phone access on or off, open folders on the computer or install updates.

Exported notes (PDF, Word, Markdown) are saved in the phone's **Downloads**.

## How it works

- With phone access on, the computer runs a second copy of the Socrates server on port **48766**, listening on
  its network addresses (the desktop window still uses `127.0.0.1:48765`). See `backend/app/services/phone.py`.
- Every request on 48766 needs the cookie the phone gets when it pairs. Without it, pages redirect to `/pair`
  and API calls get 401. The tokens are kept hashed in `phone.json` in the library folder.
- The app finds computers by broadcasting `SOCRATES?` on UDP port **48767**; Socrates replies
  `SOCRATES <port> <computer name>`.
- The page is the same interface as on the computer. On narrow screens it rearranges: tabs along the bottom,
  the reader's panels open over the page, and a "more" menu holds the reader's other buttons.
- The app (`mobile/android`) is a WebView with a small bridge (`window.SocratesApp`) for finding computers and
  saving files. It has no other code of its own and asks for only the Internet and Wi-Fi state permissions.

## Building the app

Needs the Android SDK (Android Studio installs it) and JDK 17 or newer (Android Studio's own works):

```
cd mobile/android
set JAVA_HOME=C:\Program Files\Android\Android Studio\jbr
gradlew assembleRelease
```

The APK is `mobile/android/app/build/outputs/apk/release/app-release.apk`. Copy it to the phone and open it
(Android asks once to allow installing apps from that source). Or open `mobile/android` in Android Studio and
press Run.

The release build is signed with the debug key for now. To publish on Google Play, make an upload key and
point `signingConfigs` in `app/build.gradle` at it. Raise `versionCode` and `versionName` there for each release.

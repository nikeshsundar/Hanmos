<div align="center">

<img src="docs/banner.png" width="100%" alt="Hanmos. Grab a file with your hand. Drop it on your phone.">

<br><br>

**Close your fist at the webcam and the file is in your hand. Touch your phone and it is there.**<br>
No cable, no cloud, no account, nothing to install on the phone.

**[watch](#watch-the-pc-version)** &nbsp;·&nbsp; **[get it](#get-it)** &nbsp;·&nbsp; **[PC to phone](#pc-to-phone)** &nbsp;·&nbsp; **[phone to PC](#phone-to-pc)** &nbsp;·&nbsp; **[Android app](#the-android-app)** &nbsp;·&nbsp; **[how it works](#how-it-works)** &nbsp;·&nbsp; **[privacy](#what-it-sees-and-what-it-sends)** &nbsp;·&nbsp; **[help](#if-something-is-wrong)**

![Free](https://img.shields.io/badge/price-%240-2443d6?style=flat-square&labelColor=14182b)
![Windows 10 and 11](https://img.shields.io/badge/windows-10%20%2F%2011-2443d6?style=flat-square&labelColor=14182b)
![Works with iPhone and Android](https://img.shields.io/badge/phone-any%20browser-2443d6?style=flat-square&labelColor=14182b)
![No telemetry](https://img.shields.io/badge/telemetry-zero-2443d6?style=flat-square&labelColor=14182b)
[![MIT license](https://img.shields.io/badge/license-MIT-2443d6?style=flat-square&labelColor=14182b)](LICENSE)

</div>

<img src="docs/pc-to-phone.webp" width="100%" alt="On the PC a hand closes on a photo of the Earth, lifts it out of the folder and carries it off. On the phone the same hand reaches in holding the photo. A touch, the hand lets go, and the photo lands.">

<div align="center"><sub>This is the app itself: its own overlay and its own phone page, recorded frame by frame. A scripted hand stands in for the webcam. Photos: NASA.</sub></div>

<br>

## Watch the PC version

<div align="center">

<a href="docs/launch-pc.mp4?raw=true"><img src="docs/launch-pc.webp" width="300" alt="The launch video of Hanmos for Windows. A photo is too big to mail. A hand grabs it off the PC's screen, a touch on the phone puts it down there, and it goes back the same way."></a>

**[Get it with sound](docs/launch-pc.mp4?raw=true)** &nbsp;·&nbsp; 30 seconds, 9 MB

</div>

## It is your hand

<img src="docs/hands.png" width="100%" alt="Five hands in yellow sleeves, from dark to light skin: open, a peace sign, a fist, pointing, and a palm.">

The hand on the screen does what yours does, finger by finger. It knows left from right, and it takes its skin colour from your camera. Your phone shows the same one.

## Get it

You need Windows 10 or 11, a webcam and [Node.js](https://nodejs.org) 20.19 or newer.

```powershell
git clone https://github.com/nikeshsundar/hanmos.git
cd hanmos
npm install
npm run dev
```

The hand comes up holding a code. Scan it with your phone's camera, keep that page open, and you are connected. If Windows asks whether Hanmos may use the network, choose **Allow**.

## PC to phone

1. **Click a file** in a folder or on the desktop. Several work too. With nothing selected, Hanmos takes the whole screen, which peels off like a sheet of paper.
2. **Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd>.** The camera comes on.
3. **Show it an open hand, then close it.** You are holding the file.
4. **Touch your phone.** The hand lets go, and the file is yours to keep.

## Phone to PC

<img src="docs/phone-to-pc.webp" width="100%" alt="On the phone a hand picks up a photo of an astronaut and takes it away. On the PC a fist appears holding it, opens, and the photo drops into place.">

1. **Press "Send a photo or file"** on the phone and choose one.
2. **Touch it.** The hand takes it away.
3. **Close your hand at the PC's camera, then open it.** The file is in Downloads.

<kbd>Esc</kbd> puts everything back and turns the camera off. So does opening your hand again over the PC.

Right-click the icon by the clock to connect another phone, forget all phones, or keep the camera on so you never need the hotkey.

## The Android app

Nobody needs it, but from an Android phone it is the quickest way: **swipe a photo up, and it is in Downloads on the PC.** No hand and no camera.

<div align="center">

<a href="docs/launch-android.mp4?raw=true"><img src="docs/launch-android.webp" width="300" alt="The launch video of Hanmos for Android. A finger swipes a photo up and off the phone, and it lands on the PC."></a>

**[Get it with sound](docs/launch-android.mp4?raw=true)** &nbsp;·&nbsp; 28 seconds, 9 MB

</div>

**[Get the APK](android/Hanmos-0.1.1.apk)** and open it on your phone. Android asks first, because it does not come from the Play Store.

1. **Scan the code once,** from inside the app. It is the same code: right-click the icon by the clock, *Connect a phone…*
2. **Choose photos or files,** or press *Share* in any other app and pick Hanmos.
3. **Swipe up.**

It needs Android 9 or newer and a Hanmos on the PC that is as new as the app, and it only sends. To catch what your hand holds on the PC, use the page. Keep the app open until it says the file is there: Android cuts the line of an app you have left.

To build it yourself you need JDK 17 or newer and the Android SDK, which [Android Studio](https://developer.android.com/studio) brings along. Turn on USB debugging on the phone, plug it in, and:

```powershell
cd android
.\gradlew installDebug
```

## How it works

```mermaid
flowchart LR
  camera["Webcam"] --> tracker["Hand tracker<br/>21 points, on your PC"]
  tracker --> grip{"Open or<br/>closed?"}
  tracker --> hand["3D hand<br/>on your screen"]
  grip -- closed --> file["The file selected<br/>in File Explorer"]
  file -- "your own Wi-Fi" --> phone["A page in your<br/>phone's browser"]
  phone -- "your own Wi-Fi" --> downloads["Downloads"]
  grip -- opened --> downloads
```

- **The phone needs no app.** Hanmos is a small web server on your PC, and the QR code holds the way there and a secret key.
- **The hand cannot bend wrong.** The tracker's points jitter, so only the angles are used, and each joint is held to what a real one can do.
- **It stays smooth.** The tracker has a thread of its own, so the hand is drawn at 60 frames a second even on a laptop with built-in graphics.

## What it sees and what it sends

- **The camera is off** until you press the hotkey or pick something up on the phone. It goes off again when your hand leaves, or after 25 seconds. The one exception is *Keep the camera on while a phone is connected*, which you have to switch on yourself.
- **Camera pictures never leave the window that looks at them.** They are not saved. Only your skin colour, and whether it is your left or right hand, goes to your phone so it can show the same hand. Both are forgotten when Hanmos closes.
- **The hand tracker cannot phone home.** It is Google's MediaPipe, running on your PC. It tries to send usage reports to Google, and Hanmos blocks that.
- **A phone needs the key in the QR code.** Even then it can only fetch what a hand has dropped on it. It cannot look through your files.
- **A phone with the key can put files in Downloads** without a hand at the PC, because that is what a swipe does. Nothing is opened or replaced, and Windows shows a note each time. *Forget all phones* takes the key away.
- **The Wi-Fi link is not encrypted.** Browsers only allow that with a certificate, which a home PC does not have. On a network you share with strangers, someone with the right tools could read a file on its way. Use your phone's hotspot there.

## If something is wrong

| What you see | What to do |
| --- | --- |
| The page does not open on the phone | Both need the same Wi-Fi, and the phone must not be on mobile data. Allow Hanmos in the Windows firewall, and in your antivirus if it has its own |
| It works at home but not at college | That Wi-Fi keeps devices apart. Turn on the phone's hotspot and connect the PC to it |
| The hand is not seen | Come closer, turn on a light, show the whole hand |
| The Android app says "That did not get through" | The PC may have got a new address from the Wi-Fi. Press *Scan again* |
| "Your PC went quiet" | The phone's screen went dark. Wake it, and the page connects again |

This is version 0.1. If your hand, your webcam or your phone does something odd, [open an issue](https://github.com/nikeshsundar/hanmos/issues).

## For developers

```powershell
npm test            # hand shapes, names, what a phone may and may not do
npm run typecheck
npm run package     # release/Hanmos-<version>-Setup.exe

cd android
.\gradlew testDebugUnitTest lintDebug
.\gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
```

| Where | What |
| --- | --- |
| `src/shared/grip.ts` | Turns hand shapes into "closed" and "opened" |
| `src/main/index.ts` | Tray, hotkey, camera on and off, picking up and putting down |
| `src/main/link.ts` | The web server the phone talks to, and its lock |
| `src/renderer/src/tracker.ts` | Finds your hand in the camera picture, on its own thread |
| `src/renderer/src/pose.ts` | From 21 points to fingers that bend the way fingers do |
| `src/renderer/src/human.ts` | The hand itself: skin, bones and sleeve |
| `src/renderer/src/layer.ts` | The hand on the PC's screen and what it holds |
| `src/renderer/src/phone.ts`, `table.ts` | The page on the phone, and the hand that reaches into it |
| `resources/picked.ps1` | Asks File Explorer what is selected |
| `android/…/TableView.kt`, `Swipe.kt` | The Android app: everything that moves on its table, and what counts as a swipe |
| `android/…/Motion.kt` | The springs it all hangs on, and the scraps of paper |
| `android/…/Pc.kt` | How the Android app talks to `link.ts` |

Built with Electron, TypeScript and [three.js](https://threejs.org).

## Thanks to

- [MediaPipe](https://github.com/google-ai-edge/mediapipe) for finding the hand (Apache 2.0)
- [MakeHuman](http://www.makehumancommunity.org) for the body it was cut from, by `scripts/hand-model.py` (CC0)
- [Familjen Grotesk](https://github.com/Familjen/Familjen-Grotesk) for the letters (OFL 1.1)
- [ZXing](https://github.com/zxing/zxing) and [ZXing Android Embedded](https://github.com/journeyapps/zxing-android-embedded) for reading the code in the Android app (Apache 2.0)
- NASA for the photos in the films
- Frank Wen's FluidR3 for the instruments in the launch videos (MIT)

[MIT](LICENSE) © nikeshsundar

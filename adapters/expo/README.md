# Expo and React Native adapter

Shoots a run's shot list with an Expo app on iOS simulators and an Android emulator. The contract it meets is
at the top of `lib/adapter.mjs`. Everything runs on this machine.

| Part | What it is |
|---|---|
| `kit/` | the package the app adds: scenes, a fixed clock, the link that opens a scene |
| `detect.mjs` | reads what an app's settings allow |
| `shoot.mjs` | builds the app, opens it on each screen, takes the pictures |
| `plan.mjs`, `picture.mjs`, `control.mjs`, `ios.mjs`, `android.mjs`, `run.mjs` | which picture on which screen; reading and cutting pictures; the line to the app; the two platforms' tools |
| `sample/` | a small Expo app that uses the kit |

## How an app adopts the kit

1. Add the package as a copy: `npm install --install-links <toolkit>/adapters/expo/kit`. npm keeps an old copy
   while the kit's version is the same; to refresh it, delete `node_modules/storeshoot-kit` and the lock file's entry.
2. Put it around the app, with the scenes it can show. Write the flag out as it is here: Expo fills it in when
   it bundles the app's own code, and only in this spelling.

   ```tsx
   <StoreShoot enabled={process.env.EXPO_PUBLIC_STORESHOOT === '1'} scenes={{ 'first-level': FirstLevel, map: MapScreen }}>
     <App />
   </StoreShoot>
   ```

3. A scene is a component. It asks the kit, not the phone, for three things:
   - `useShootClock()`: seconds since the scene began. While shooting this is the fixed time of the frame.
   - `useShoot()`: `interface` (`on` or `off`), `settings` from the shot list, `width` and `height` to lay out
     for, `boxed` (treat safe-area insets as 0), `active`.
   - `useShootHold(busy)`: keeps the picture waiting while something is still loading.
4. Give the app a link scheme (`scheme` in `app.json`), and add `"storeshoot-kit"` to `plugins`. The plugin
   changes only an Android build made with the flag: it lets the app talk to this machine over plain http. An
   iOS app needs `NSAllowsLocalNetworking`, which Expo sets by default.
5. Write `store/scenes.json` with the same scene names, and the profile's `adapter` block (below).

What a scene must not do: move by the real clock. `Animated`, Reanimated, video, `setTimeout`, `Date.now()` and
`Math.random()` give a different picture each time; work out positions from `useShootClock()` instead. In a video the
clock goes up 1/30 second a step from the start, so a game that adds up time can use the difference. A still goes straight to its
time, `settings.t` in the shot list (0 when it is not given), which is also where a video begins.

To look at a scene by hand, open `<scheme>://storeshoot?scene=map&t=1.5&interface=off` in a build with the flag.

**The flag belongs on a shoot build only.** With it, any link can open any scene. Never put it in an `.env` file
or in `eas.json` (`detect` looks for that), and make the store's build from a clean `prebuild`.

## The profile's `adapter` block

```json
"adapter": {
  "name": "expo",
  "detect": "node '<toolkit>/adapters/expo/detect.mjs'",
  "shoot": "node '<toolkit>/adapters/expo/shoot.mjs'",
  "expo": {
    "scheme": "myapp",
    "ios": { "app": "ios/build/Build/Products/Release-iphonesimulator/MyApp.app", "build": "npm run shoot-build:ios" },
    "android": { "apk": "android/app/build/outputs/apk/release/app-release.apk", "build": "npm run shoot-build:android", "avd": "Pixel_9" }
  }
}
```

- `build` runs in the app folder before the shoot, with `EXPO_PUBLIC_STORESHOOT=1`. Leave it out to use a build that
  is already there. Its output goes to `logs/` in the run's shoot folder. `sample/package.json` has a whole iOS command.
- Use a release build: a debug build needs a server running and shows its own warnings.
- Paths count from the app folder. `bundleId` and `packageName` may be given when the shoot build's differ from the profile's.
- Leave out `ios` or `android` when it is not set up. What only that platform can give is then listed as failed.
- `android.serial` names an emulator that is already running, instead of `avd`.
- `STORESHOOT_XCRUN`, `STORESHOOT_ADB` and `STORESHOOT_EMULATOR` in the environment name other commands to use.

## Which picture comes from where

| Pictures | Where |
|---|---|
| Apple screenshots | the whole screen of the simulator whose screen is exactly that size, in the newest iOS installed, with a tidy status bar (9:41, full battery) and no window handle in an iPad's corner |
| Play screenshots | the whole screen of the emulator, set to exactly that size for the shoot |
| Videos, clean footage (interface off), icons | a box of exactly that size, drawn by the kit in the middle of a larger screen and cut out. Apple's previews always come from a simulator; the rest from a simulator if there is one, else the emulator |

Nothing is ever scaled. A box is a real layout at that size, so an app that lays out for `useShoot().width` and
`height` fills it properly: 886x1920 is 443x960 points on an iPad screen (2 pixels to a point), about a large
iPhone. On an iPad, `Platform.isPad` is still true, so a layout must go by the size and not by that.

All shapes of clean footage are possible: 1080x1920, 1080x1080, 1920x1080, 1080x1350. The one exception is 1920x1080
(and the wide promo video) for a portrait app that does not support iPad: no iPhone screen is that wide upright. It is listed
as failed. For a landscape phone-only app the same goes for 1080x1920 and 1080x1350.

## How a frame is taken

The kit opens one connection to `shoot.mjs` on this machine and is told one step at a time: scene, time, size. It
draws it, waits until nothing holds and the screen has refreshed, and answers. A simulator records in real time and
drops frames, so no recording is used: each frame is a screenshot of a scene that stands still.

The app's word is not enough, because the screen can be a moment behind. So each step also draws its number as a
row of black and white squares outside the box, and a picture counts only when it shows the right number. A
whole-screen still has no room for that: it is seen with the number first and then again without it. Around a
box the kit paints magenta, and the cut is checked against it on all four sides.

Each step of a video takes about 0.24 to 0.27 seconds (the sample, on an M-series Mac; a busy machine or a heavy scene
takes longer), so 30 seconds of video, 900 frames, takes about 4 minutes for each size. Starting a simulator adds about
1 to 2 minutes for each screen, and the build comes on top. The same step gives the same picture: two shoots of the sample gave
identical files. On a very busy machine a simulator took over 10 minutes to start; it is given 25.

## Cleaning up

- Simulators are made for the shoot, named `storeshoot <number> <device>`, and deleted after it, also when it fails or is
  stopped. The machine's own simulators are not touched. After a crash or `kill -9` one can stay behind:
  `xcrun simctl delete <id>`.
- The emulator's screen size, density and the two settings changed are put back as they were. It is stopped only if it was
  started here. The shoot build stays installed on it. A real phone is refused.

## Limits

- Needs Node 22, and Xcode with an iOS simulator runtime. `DEVELOPER_DIR` is set to Xcode when it is not set.
- The Android part has been run only against stand-ins for `adb` and `emulator`, never on a real emulator.
- Keep several GB of disk free: a simulator takes up to a few hundred MB here while it runs, and 15 seconds of the plain sample is 24 to
  33 MB of frames; a detailed app makes far more.
- The progress lines are only seen when `shoot.mjs` is run by itself: `sl-shoot` shows the adapter's words only when it fails.
- Hiding the iPad's window handle uses a setting Apple does not document (checked on iOS 26.5). A later iOS may show it again: look at
  the iPad pictures' bottom right corner.
- An iPad's status bar shows the day of the shoot. `simctl` accepts a date, but iOS 26.5 does not show it.
- Expo's settings cannot say which Android devices an app is for, so `detect` reports phones and tablets.

## The sample

```sh
cd adapters/expo/sample
npm install
sl-run new --app "Sample Expo App" --stores apple --dir .
sl-shotlist expand --draft store/draft.json --dir .
sl-shoot --dir .
```

(`sl-run` is `node <toolkit>/bin/sl-run.mjs`, and so on.) The packages, the build and the pods take about 3 GB.

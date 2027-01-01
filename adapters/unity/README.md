# Unity adapter

Renders a run's shot list with a Unity game. The contract it meets is at the top of `lib/adapter.mjs`.

| Part | Runs on | What it is |
|---|---|---|
| `kit/` | the game's player | a Unity package: the `-storeshoot` launch mode |
| `detect.mjs` | this machine | reads what a project's settings allow; needs no Unity |
| `shoot.mjs` | this machine | has the PC sync, build and shoot, and copies the pictures back |
| `pc-build.sh` | the PC | starts Unity without its window for one editor method |
| `sample/` | the PC | a small Unity project that uses the kit |
| `sample-app.mjs` | this machine | makes an app folder and a full shot list for the sample |

## How a game adopts the kit

1. Add the package to the game's `Packages/manifest.json`: `"com.storeshoot.kit": "file:<path to kit>"`. The
   path counts from the `Packages` folder. Or copy `kit/` into the game's `Packages/` folder.
2. Name the mobile quality level and register the scenes, before the first scene loads
   (`sample/Assets/Game/SampleScenes.cs` is a whole example):

   ```csharp
   [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
   static void Register()
   {
       StoreShoot.MobileQuality = "Mobile";
       StoreShoot.Register("first-level", r => Game.ShowLevel((int)r.Number("level", 1)));
       StoreShoot.Register("boss-fight", LoadBossFight);   // an IEnumerator, when staging takes several frames
   }
   ```

3. Where `StoreShoot.Active` is true, show the touch interface and skip title screens, saves and network calls.
4. Add an editor method that builds a Windows player (`sample/Assets/Editor/Build.cs`).
5. Write `store/scenes.json` with the same scene names, and the profile's `adapter` block (below).

What staging code is told: the entry's settings (`Number`, `Text`, `Flag`), `InterfaceOn`, `Width`, `Height`,
`Use`, `Seconds`. It may set `SettleSeconds` (game time before the first picture) and `Done`. Staging is run
again for every size, from the same random seed, so it must be able to start the scene over. Move things by
`Time.deltaTime`; anything driven by the real clock will jump.

Exit codes: 0 when the list was worked through, even if items failed (they are in `shoot.json`); 2 when it
could not run; any other number when it crashed or was stuck for five minutes and ended itself.

## How the picture is taken

The size asked for is often larger than the screen, so the window is not used. Each frame the kit points three
things at textures of the exact size and lays them over each other: the game's cameras; the uGUI canvases
(screen space canvases are moved to a camera of the kit's own); the UI Toolkit panels (`targetTexture`). Canvas
scalers and panel settings then lay the interface out for the picture's size. The result is read back without
alpha. `Time.captureFramerate` is 30, so each frame is exactly 1/30 second of game time.

The mobile quality level is used for every scene, interface on or off: masters follow the same limits.

What the trial found (Unity 6000.7.1f1, URP, Direct3D 12):

- 2752x2064 and 2868x1320, each larger than the 2560x1440 screen in one direction, both come out with the
  interface laid out for that size, in uGUI and in UI Toolkit.
- **The player needs a window.** With `-batchmode` Unity does not draw the cameras, and every picture is black
  although size and format are right. The kit refuses batch mode, and fails an item that is one flat colour. A
  320x180 window is enough; it shows on the PC's desktop for the length of the shoot.

Limits:

- `OnGUI` interfaces are not captured.
- `Screen.width`, `Screen.height` and `Screen.safeArea` are the window's. Layout code that reads them must use
  the request's `Width` and `Height` while `StoreShoot.Active`.
- UI Toolkit is laid over uGUI, whatever their sort orders. Canvases of the kit's camera use layer 31.
- Interface off hides screen space canvases and panels; canvases in the world stay.
- Not tried yet: the built-in render pipeline, HDRP, URP camera stacks.

## The profile's `adapter` block

```json
"adapter": {
  "name": "unity",
  "detect": "node '<toolkit>/adapters/unity/detect.mjs'",
  "shoot": "node '<toolkit>/adapters/unity/shoot.mjs'",
  "pc": {
    "host": "{host}",
    "lock": "/tmp/my-game.lock",
    "sync": "./tools/sync.sh",
    "build": "bash '{folder}/unity/pc-build.sh' '{unity}' '{folder}/my-game' Build.Windows",
    "player": "{folder}/my-game/Builds/Windows/MyGame.exe",
    "outDir": "{folder}/shoots"
  }
}
```

- `sync` runs on this machine, in the app folder. It should take the lock on the PC itself
  (`rsync --rsync-path='flock <lock> rsync'`).
- `build` runs on the PC, in bash. Build and shoot are one job under `flock <lock>`.
- `player` and `outDir` are paths on the PC as its shell sees them (`/mnt/c/...` under WSL).
- `host` and `player` are needed besides the four keys the profile schema asks for.
- `{host}`, `{unity}` and `{folder}` come from `local.json` next to this file. Copy `local.example.json` and
  fill it in; it is not in git. `host` is a name `ssh` can reach without a password.

The PC needs `bash`, `flock`, `tar`, and Unity with Windows build support. WSL gives the first three.

`detect.mjs` reads the project in the current folder, or the one given with `--project`. Its `notes` say how
sure it is: Unity does not keep the Android app bundle checkbox in the project, and nothing in a project proves
which Android devices a store will offer it to.

## How the frames travel

As PNG files in one tar stream over ssh. That needs nothing installed on the PC and loses nothing. For scale,
120 frames of the sample are 13 MB; a detailed game makes larger files, so check the free space before
a long shoot. Each shoot has its own folder under `outDir`. Its pictures are deleted there once they are
copied; its logs stay, and are also copied to `logs/` in the run's shoot folder.

The kit keeps the screen and the system awake from the player's start to its end. Nothing keeps the PC awake
during the build.

## The sample

```sh
adapters/unity/sample-app.mjs new /tmp/unity-app
bin/sl-run.mjs new --pc-ok --dir /tmp/unity-app          # only after the owner's yes for the PC
adapters/unity/sample-app.mjs shotlist /tmp/unity-app <run id>
bin/sl-shoot.mjs --dir /tmp/unity-app
```

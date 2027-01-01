using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using UnityEngine;
using Debug = UnityEngine.Debug;

namespace StoreShootKit
{
    /// <summary>
    /// The launch mode: -storeshoot &lt;outFolder&gt; &lt;shotlist.json&gt;. Works through the shot list, writes
    /// stills/, frames/ and shoot.json, and quits: 0 when it finished (items may have failed), 2 when it could not run.
    /// </summary>
    sealed class Runner : MonoBehaviour
    {
        const int Fps = 30;
        // Frames for the interface to lay itself out at the new size before anything is kept.
        const int LayoutFrames = 5;
        const int StagingMinutes = 3;

        readonly PictureWriter writer = new();
        readonly List<string> made = new(), failed = new();
        Offscreen offscreen;
        bool isStaging;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void Launch()
        {
            if (!StoreShoot.Active) return;
            Machine.Start();
            var holder = new GameObject("StoreShoot");
            DontDestroyOnLoad(holder);
            holder.AddComponent<Runner>();
        }

        void Start()
        {
            AudioListener.volume = 0f;
            Application.runInBackground = true;
            try
            {
                // without a window Unity leaves out the drawing of cameras, and every picture comes out black
                if (Application.isBatchMode) throw new InvalidOperationException("start the game without -batchmode: it needs a window, however small");
                var args = Environment.GetCommandLineArgs();
                var at = Array.IndexOf(args, StoreShoot.Option);
                if (at + 2 >= args.Length) throw new ArgumentException($"usage: {StoreShoot.Option} <outFolder> <shotlist.json>");
                var output = Path.GetFullPath(args[at + 1]);
                var entries = ReadList(File.ReadAllText(args[at + 2]));
                if (string.IsNullOrEmpty(StoreShoot.MobileQuality)) throw new InvalidOperationException("the game does not name its mobile quality level (StoreShoot.MobileQuality)");
                var level = Array.IndexOf(QualitySettings.names, StoreShoot.MobileQuality);
                if (level < 0) throw new InvalidOperationException($"the game has no quality level \"{StoreShoot.MobileQuality}\" (it has {string.Join(", ", QualitySettings.names)})");
                Directory.CreateDirectory(output);
                offscreen = gameObject.AddComponent<Offscreen>();
                StartCoroutine(Shoot(entries, output, level));
            }
            catch (Exception err) { CannotRun(err); }
        }

        void Update() => Machine.Beat();

        static void CannotRun(Exception err)
        {
            Debug.LogError($"STORESHOOT cannot run: {err.Message}");
            Debug.LogException(err);
            Application.Quit(2);
        }

        sealed class Entry
        {
            public string Id, Scene, Use;
            public bool InterfaceOn, Still;
            public float Seconds;
            public Dictionary<string, object> Settings;
            public List<string> Sizes;
        }

        static List<Entry> ReadList(string text)
        {
            var root = (Dictionary<string, object>)Json.Parse(text);
            return ((List<object>)root["scenes"]).Cast<Dictionary<string, object>>().Select(e =>
            {
                var use = (string)e["use"];
                return new Entry
                {
                    Id = (string)e["id"],
                    Scene = (string)e["scene"],
                    Use = use,
                    Still = use == "screenshot" || use == "icon",
                    InterfaceOn = (string)e["interface"] == "on",
                    Seconds = e.TryGetValue("seconds", out var s) ? (float)(double)s : 0f,
                    Settings = e.TryGetValue("settings", out var set) ? (Dictionary<string, object>)set : new(),
                    // two slots of one size are one file
                    Sizes = ((List<object>)e["sizes"]).Select(z => (string)((Dictionary<string, object>)z)["size"]).Distinct().ToList(),
                };
            }).ToList();
        }

        IEnumerator Shoot(List<Entry> entries, string output, int level)
        {
            var clock = Stopwatch.StartNew();
            Debug.Log($"STORESHOOT start: {entries.Count} entries, window {Screen.width}x{Screen.height}, display "
                + $"{Display.main.systemWidth}x{Display.main.systemHeight}, {SystemInfo.graphicsDeviceType}, batch {Application.isBatchMode}");
            foreach (var entry in entries)
            {
                foreach (var size in entry.Sizes)
                {
                    var from = clock.Elapsed.TotalSeconds;
                    string problem = null;
                    yield return Guard(One(entry, size, output, level), err => problem = err);
                    // also after a failure: nothing half written may be left when the next item starts
                    try { writer.Finish(); }
                    catch (Exception err) { problem ??= err.Message; }
                    var about = $"\"id\": {Json.Quote(entry.Id)}, \"scene\": {Json.Quote(entry.Scene)}, \"size\": {Json.Quote(size)}";
                    if (problem != null) failed.Add($"{{{about}, \"reason\": {Json.Quote(problem)}}}");
                    else if (entry.Still) made.Add($"{{{about}, \"kind\": \"still\", \"path\": {Json.Quote(StillPath(entry, size))}}}");
                    else made.Add($"{{{about}, \"kind\": \"frames\", \"path\": {Json.Quote(FramesPath(entry, size))}, \"frames\": {FrameCount(entry)}}}");
                    Debug.Log($"STORESHOOT {(problem == null ? "made" : "failed")} {entry.Id}@{size} at quality {QualitySettings.names[QualitySettings.GetQualityLevel()]} in "
                        + $"{clock.Elapsed.TotalSeconds - from:0.0} s{(problem == null ? "" : ": " + problem)}");
                }
            }
            try
            {
                File.WriteAllText(Path.Combine(output, "shoot.json"),
                    $"{{\n  \"adapter\": \"unity\",\n  \"fps\": {Fps},\n  \"made\": [{Lines(made)}],\n  \"failed\": [{Lines(failed)}]\n}}\n");
                Debug.Log($"STORESHOOT finished: {made.Count} made, {failed.Count} failed, {clock.Elapsed.TotalSeconds:0.0} s");
                Application.Quit(0);
            }
            catch (Exception err) { CannotRun(err); }
        }

        static string Lines(List<string> items) => items.Count == 0 ? "" : $"\n    {string.Join(",\n    ", items)}\n  ";
        static string StillPath(Entry e, string size) => $"stills/{e.Id}@{size}.png";
        static string FramesPath(Entry e, string size) => $"frames/{e.Id}@{size}";
        static int FrameCount(Entry e) => (int)Math.Round(e.Seconds * Fps, MidpointRounding.AwayFromZero);

        IEnumerator One(Entry entry, string size, string output, int level)
        {
            if (!StoreShoot.Scenes.TryGetValue(entry.Scene, out var stage))
                throw new InvalidOperationException($"the game has no scene \"{entry.Scene}\"");
            var parts = size.Split('x');
            int width = int.Parse(parts[0]), height = int.Parse(parts[1]);
            if (Mathf.Max(width, height) > SystemInfo.maxTextureSize)
                throw new InvalidOperationException($"{size} is larger than this graphics card can draw");

            // what a buyer's device shows is the limit, with the interface on or off
            QualitySettings.SetQualityLevel(level, true);
            QualitySettings.vSyncCount = 0;
            Application.targetFrameRate = -1;
            // each frame is exactly one thirtieth of a second of game time, however long it takes to draw
            Time.captureFramerate = Fps;
            Time.timeScale = 1f;
            // the fixed step counts from the next frame on
            yield return null;
            // the same scene gives the same picture at every size
            UnityEngine.Random.InitState(1);

            offscreen.Begin(width, height, entry.InterfaceOn);
            var request = new StageRequest
            {
                Id = entry.Id, Scene = entry.Scene, Use = entry.Use, InterfaceOn = entry.InterfaceOn,
                Width = width, Height = height, Seconds = entry.Seconds, Settings = entry.Settings,
            };
            var staging = stage(request);
            isStaging = true;
            if (staging != null) yield return staging;
            isStaging = false;

            var settle = LayoutFrames + Mathf.RoundToInt(request.SettleSeconds * Fps);
            for (var i = 0; i < settle; i++) yield return null;
            if (entry.InterfaceOn && offscreen.InterfaceParts == 0)
                throw new InvalidOperationException("the interface is on but the scene shows no canvas and no UI Toolkit document");

            if (entry.Still)
            {
                var file = Path.Combine(output, StillPath(entry, size));
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                yield return null;
                var picture = offscreen.Grab();
                if (Offscreen.IsFlat(picture)) throw new InvalidOperationException("the picture is one flat colour: nothing was drawn");
                writer.Write(file, picture, width, height);
            }
            else
            {
                var folder = Path.Combine(output, FramesPath(entry, size));
                Directory.CreateDirectory(folder);
                var flat = true;
                for (var i = 1; i <= FrameCount(entry); i++)
                {
                    // back here the frame before has been drawn in full
                    yield return null;
                    var picture = offscreen.Grab();
                    // one flat frame may be a fade; a whole run of them is not
                    flat = flat && Offscreen.IsFlat(picture);
                    writer.Write(Path.Combine(folder, $"{i:00000}.png"), picture, width, height);
                }
                if (flat) throw new InvalidOperationException("every frame is one flat colour: nothing was drawn");
            }
            request.Done?.Invoke();
        }

        static IEnumerator Loaded(AsyncOperation loading) { while (!loading.isDone) yield return null; }

        // Runs steps to the end or to their first error. Steps inside steps are run here too: an error inside
        // a coroutine of its own would end it silently and leave the shoot waiting for ever.
        IEnumerator Guard(IEnumerator steps, Action<string> onError)
        {
            var stack = new Stack<IEnumerator>();
            stack.Push(steps);
            isStaging = false;
            var clock = Stopwatch.StartNew();
            while (stack.Count > 0)
            {
                object next = null;
                try
                {
                    if (isStaging && clock.Elapsed.TotalMinutes > StagingMinutes) throw new TimeoutException($"staging took more than {StagingMinutes} minutes");
                    if (!stack.Peek().MoveNext()) { stack.Pop(); continue; }
                    next = stack.Peek().Current;
                }
                catch (Exception err)
                {
                    Debug.LogException(err);
                    onError(string.IsNullOrEmpty(err.Message) ? err.GetType().Name : err.Message);
                    yield break;
                }
                if (next is AsyncOperation loading) stack.Push(Loaded(loading));
                else if (next is IEnumerator inner) stack.Push(inner);
                else yield return next;
            }
        }
    }
}

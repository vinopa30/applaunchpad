using System;
using System.Collections;
using System.Collections.Generic;
using UnityEngine;

namespace StoreShootKit
{
    /// <summary>What a game's staging code is told about the picture that is about to be taken.</summary>
    public sealed class StageRequest
    {
        public string Id { get; internal set; }
        public string Scene { get; internal set; }
        /// <summary>screenshot, video, master or icon.</summary>
        public string Use { get; internal set; }
        /// <summary>The kit hides the interface itself when this is false; a game only needs it to pose differently.</summary>
        public bool InterfaceOn { get; internal set; }
        /// <summary>The picture's size. Use these, not Screen.width and Screen.height, which are the window's.</summary>
        public int Width { get; internal set; }
        public int Height { get; internal set; }
        /// <summary>Length of a frame run in seconds; 0 for a still.</summary>
        public float Seconds { get; internal set; }
        /// <summary>The shot-list entry's own settings. Numbers are double, and lists are List&lt;object&gt;.</summary>
        public IReadOnlyDictionary<string, object> Settings { get; internal set; }

        /// <summary>Game time to let pass between staging and the first picture.</summary>
        public float SettleSeconds { get; set; }
        /// <summary>Called when the last picture of this request has been taken.</summary>
        public Action Done { get; set; }

        public float Number(string name, float fallback) =>
            Settings.TryGetValue(name, out var v) && v is double d ? (float)d : fallback;
        public string Text(string name, string fallback) =>
            Settings.TryGetValue(name, out var v) && v is string s ? s : fallback;
        public bool Flag(string name, bool fallback) =>
            Settings.TryGetValue(name, out var v) && v is bool b ? b : fallback;
    }

    /// <summary>Where a game says which scenes it can stage. Register before the first scene has loaded.</summary>
    public static class StoreShoot
    {
        internal const string Option = "-storeshoot";
        internal static readonly Dictionary<string, Func<StageRequest, IEnumerator>> Scenes = new();
        static bool? active;

        /// <summary>True when the game was started to take store pictures. Skip title screens, saves and network then.</summary>
        public static bool Active => active ??= Array.IndexOf(Environment.GetCommandLineArgs(), Option) >= 0;

        /// <summary>The name of the quality level the mobile build runs at. Nothing is shot without it.</summary>
        public static string MobileQuality { get; set; }

        /// <summary>A scene that is ready as soon as its staging code returns.</summary>
        public static void Register(string name, Action<StageRequest> stage) =>
            Scenes[name] = request => { stage(request); return null; };

        /// <summary>A scene whose staging takes several frames, such as one that loads something.</summary>
        public static void Register(string name, Func<StageRequest, IEnumerator> stage) => Scenes[name] = stage;
    }
}

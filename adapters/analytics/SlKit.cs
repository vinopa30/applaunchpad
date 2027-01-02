// The app-side kit for play analytics and remote settings, for Unity. One file, no packages. The same rules
// as kit.js, where each of them is explained; README.md says how to put it in.
//
//   SlKit.Begin(configText, new Dictionary<string, object> { { "pack.coins", 1000.0 }, { "hard", false } },
//       existingPlayer: SaveGame.Exists, ready: () => Game.Begin(SlKit.Number("pack.coins")));
//   SlKit.Track("tutorial", new Dictionary<string, object> { { "step", "welcome" } });
//
// Off unless the config says "enabled": true. No ad id, no device id, no device model, no typed text.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using UnityEngine;
using UnityEngine.Networking;

public sealed class SlKit : MonoBehaviour
{
    [Serializable] class Pair { public string key; public string value; }
    [Serializable] class Group { public string name; public double share; public Pair[] set; }
    [Serializable] class Test { public string id; public string goal; public string from; public int windowDays; public Group[] groups; }
    [Serializable] class SettingsFile { public int schema; public int version; public bool off; public Pair[] values; public Test[] tests; }
    [Serializable] class Prop { public string name; public string type; public string[] values; }
    [Serializable] class Planned { public string name; public Prop[] props; }
    [Serializable] class Config { public bool enabled; public string idKind; public string endpoint; public string settingsUrl; public Planned[] plan; }
    [Serializable] class Member { public string test; public string group; public string joined; public bool told; public bool done; }
    [Serializable] class Members { public List<Member> list = new List<Member>(); }
    // events are kept as the text that will be sent
    [Serializable] class Waiting { public List<string> events = new List<string>(); public string batch = ""; public List<string> sent = new List<string>(); }

    const int MaxQueue = 500, BatchSize = 50, TimeoutSeconds = 3;
    const double SavedForDays = 3;

    static SlKit one;
    Config config;
    Dictionary<string, object> defaults, values;
    readonly List<KeyValuePair<Test, Member>> tests = new List<KeyValuePair<Test, Member>>();
    Members members;
    Waiting waiting;
    string session, install;
    bool on, sending;

    public static bool Enabled { get { return one != null && one.on; } }
    public static double Number(string key) { return Convert.ToDouble(one.values[key], CultureInfo.InvariantCulture); }
    public static bool Flag(string key) { return (bool)one.values[key]; }
    public static string Text(string key) { return (string)one.values[key]; }

    // defaults: the values built into the game: numbers, true/false or text. A key that is not in here can
    // never be set from outside. `ready` is called once the values can be used, offline too.
    public static void Begin(string configText, Dictionary<string, object> defaults, bool existingPlayer, Action ready)
    {
        if (one == null)
        {
            var holder = new GameObject("SlKit") { hideFlags = HideFlags.HideAndDontSave };
            DontDestroyOnLoad(holder);
            one = holder.AddComponent<SlKit>();
        }
        one.config = JsonUtility.FromJson<Config>(configText);
        one.defaults = defaults;
        one.StartCoroutine(one.Run(existingPlayer, ready));
    }

    public static bool Track(string name, Dictionary<string, object> props = null)
    {
        return one != null && one.Count(name, props ?? new Dictionary<string, object>());
    }

    public static void Flush()
    {
        if (one != null && one.on && !one.sending && !string.IsNullOrEmpty(one.config.endpoint)) one.StartCoroutine(one.Send());
    }

    // The player's own switch. Off throws away what was waiting, and the install id.
    public static void SetEnabled(bool value)
    {
        if (one == null) return;
        if (value)
        {
            PlayerPrefs.DeleteKey("sl.off");
            one.on = one.config.enabled;
        }
        else
        {
            one.on = false;
            one.waiting = new Waiting();
            one.install = Guid.NewGuid().ToString("N");
            PlayerPrefs.SetInt("sl.off", 1);
            PlayerPrefs.DeleteKey("sl.queue");
            PlayerPrefs.SetString("sl.id", one.install);
        }
        PlayerPrefs.Save();
    }

    static string Today() { return DateTime.UtcNow.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture); }

    static DateTime Day(string text) { return DateTime.ParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture); }

    static uint Hash(string text)
    {
        unchecked
        {
            uint h = 0x811c9dc5;
            foreach (char c in text) h = (h ^ c) * 0x01000193;
            h = (h ^ (h >> 16)) * 0x85ebca6b;
            h = (h ^ (h >> 13)) * 0xc2b2ae35;
            return h ^ (h >> 16);
        }
    }

    static string GroupFor(Test test, string id)
    {
        double at = Hash(test.id + ":" + id) / 4294967296.0, sum = 0;
        foreach (var group in test.groups)
        {
            sum += group.share;
            if (at < sum) return group.name;
        }
        return test.groups[test.groups.Length - 1].name;
    }

    static T Read<T>(string key) where T : class
    {
        try
        {
            string text = PlayerPrefs.GetString(key, "");
            return text == "" ? null : JsonUtility.FromJson<T>(text);
        }
        catch (ArgumentException) { return null; }
    }

    void Apply(Pair[] list)
    {
        if (list == null) return;
        foreach (var pair in list)
        {
            object like;
            if (!defaults.TryGetValue(pair.key, out like)) continue;
            double number;
            if (like is string) values[pair.key] = pair.value;
            else if (like is bool) { if (pair.value == "true" || pair.value == "false") values[pair.key] = pair.value == "true"; }
            else if (double.TryParse(pair.value, NumberStyles.Float, CultureInfo.InvariantCulture, out number) && !double.IsNaN(number) && !double.IsInfinity(number)) values[pair.key] = number;
        }
    }

    static SettingsFile Parse(string text)
    {
        try
        {
            var file = JsonUtility.FromJson<SettingsFile>(text);
            return file != null && file.schema == 1 && file.values != null && file.tests != null ? file : null;
        }
        catch (ArgumentException) { return null; }
    }

    IEnumerator Run(bool existingPlayer, Action ready)
    {
        values = new Dictionary<string, object>(defaults);
        tests.Clear();
        session = Guid.NewGuid().ToString("N");
        on = config.enabled && PlayerPrefs.GetInt("sl.off", 0) == 0;
        install = PlayerPrefs.GetString("sl.id", "");
        bool isNew = install == "";
        if (isNew)
        {
            install = Guid.NewGuid().ToString("N");
            PlayerPrefs.SetString("sl.id", install);
            PlayerPrefs.SetString("sl.since", Today());
            PlayerPrefs.SetInt("sl.existing", existingPlayer ? 1 : 0);
        }
        waiting = (on ? Read<Waiting>("sl.queue") : null) ?? new Waiting();
        members = Read<Members>("sl.tests") ?? new Members();

        SettingsFile file = null;
        if (!string.IsNullOrEmpty(config.settingsUrl))
        {
            using (var get = UnityWebRequest.Get(config.settingsUrl))
            {
                get.timeout = TimeoutSeconds;
                yield return get.SendWebRequest();
                if (get.result == UnityWebRequest.Result.Success) file = Parse(get.downloadHandler.text);
                if (file != null)
                {
                    PlayerPrefs.SetString("sl.settings", get.downloadHandler.text);
                    PlayerPrefs.SetString("sl.settings.at", DateTime.UtcNow.Ticks.ToString(CultureInfo.InvariantCulture));
                }
            }
            if (file == null)
            {
                // offline: the saved file, for a while
                long at;
                long.TryParse(PlayerPrefs.GetString("sl.settings.at", "0"), NumberStyles.Integer, CultureInfo.InvariantCulture, out at);
                double age = TimeSpan.FromTicks(DateTime.UtcNow.Ticks - at).TotalDays;
                if (age >= 0 && age <= SavedForDays) file = Parse(PlayerPrefs.GetString("sl.settings", ""));
            }
        }

        bool known = PlayerPrefs.GetInt("sl.existing", 1) == 1;
        string since = PlayerPrefs.GetString("sl.since", Today());
        if (file != null && !file.off)
        {
            Apply(file.values);
            foreach (var test in file.tests)
            {
                var mine = members.list.Find(m => m.test == test.id);
                if (mine == null && !known && string.CompareOrdinal(since, test.from) >= 0)
                {
                    mine = new Member { test = test.id, group = GroupFor(test, install), joined = Today() };
                    members.list.Add(mine);
                }
                var group = mine == null ? null : Array.Find(test.groups, g => g.name == mine.group);
                if (group == null) continue;
                Apply(group.set);
                tests.Add(new KeyValuePair<Test, Member>(test, mine));
            }
        }
        if (file != null) members.list.RemoveAll(m => !file.tests.Any(t => t.id == m.test));
        if (isNew && !existingPlayer) Count("first_run", new Dictionary<string, object>());
        Count("session", new Dictionary<string, object>());
        foreach (var pair in tests)
        {
            if (pair.Value.told || !on) continue;
            Push("test_join", TestProps(pair.Value));
            pair.Value.told = true;
        }
        Keep();
        if (ready != null) ready();
        Flush();
    }

    static Dictionary<string, object> TestProps(Member m)
    {
        return new Dictionary<string, object> { { "test", m.test }, { "group", m.group }, { "joined", m.joined } };
    }

    bool Fits(string name, Dictionary<string, object> props)
    {
        var planned = Array.Find(config.plan, e => e.name == name);
        if (planned == null) return false;
        var allowed = planned.props ?? new Prop[0];
        if (props.Keys.Any(k => !allowed.Any(p => p.name == k))) return false;
        foreach (var p in allowed)
        {
            object v;
            if (!props.TryGetValue(p.name, out v)) return false;
            if (p.type == "whole" ? !(v is int) || Math.Abs((long)(int)v) > 1000000000L : !(v is string) || !(p.values ?? new string[0]).Contains((string)v)) return false;
        }
        return true;
    }

    // True when it was counted. A purchase gives "cents" as an int.
    bool Count(string name, Dictionary<string, object> props)
    {
        if (!on || session == null || !Fits(name, props)) return false;
        Push(name, props);
        foreach (var pair in tests)
        {
            var mine = pair.Value;
            if (pair.Key.goal != name || !mine.told) continue;
            double day = (Day(Today()) - Day(mine.joined)).TotalDays;
            if (day < 0 || day > pair.Key.windowDays) continue;
            object v;
            int cents = props.TryGetValue("cents", out v) && v is int ? (int)v : 0;
            if (mine.done && cents == 0) continue;
            var goal = TestProps(mine);
            goal["first"] = !mine.done;
            goal["cents"] = cents;
            Push("test_goal", goal);
            mine.done = true;
        }
        Keep();
        return true;
    }

    static string Quoted(string text) { return "\"" + text.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\""; }

    void Push(string name, Dictionary<string, object> props)
    {
        var text = new StringBuilder("{\"name\":" + Quoted(name) + ",\"day\":" + Quoted(Today()) + ",\"session\":" + Quoted(session));
        if (config.idKind == "install") text.Append(",\"install\":" + Quoted(install));
        text.Append(",\"props\":{");
        text.Append(string.Join(",", props.Select(p => Quoted(p.Key) + ":" + (p.Value is bool ? ((bool)p.Value ? "true" : "false")
            : p.Value is int ? ((int)p.Value).ToString(CultureInfo.InvariantCulture) : Quoted((string)p.Value))).ToArray()));
        waiting.events.Add(text.Append("}}").ToString());
        while (waiting.events.Count > MaxQueue)
        {
            // a lost test event would bend a result, so the others go first
            int at = waiting.events.FindIndex(e => !e.StartsWith("{\"name\":\"test_", StringComparison.Ordinal));
            waiting.events.RemoveAt(Math.Max(0, at));
        }
    }

    void Keep()
    {
        PlayerPrefs.SetString("sl.tests", JsonUtility.ToJson(members));
        if (on) PlayerPrefs.SetString("sl.queue", JsonUtility.ToJson(waiting));
        PlayerPrefs.Save();
    }

    IEnumerator Send()
    {
        sending = true;
        while (on && (waiting.batch != "" || waiting.events.Count > 0))
        {
            if (waiting.batch == "")
            {
                // kept with its number before it goes out, so a second try is recognised
                waiting.batch = Guid.NewGuid().ToString("N");
                waiting.sent = waiting.events.Take(BatchSize).ToList();
                waiting.events.RemoveRange(0, waiting.sent.Count);
                Keep();
            }
            string batch = waiting.batch;
            string body = "{\"batch\":" + Quoted(batch) + ",\"events\":[" + string.Join(",", waiting.sent.ToArray()) + "]}";
            using (var post = new UnityWebRequest(config.endpoint, UnityWebRequest.kHttpVerbPOST))
            {
                post.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(body));
                post.downloadHandler = new DownloadHandlerBuffer();
                post.SetRequestHeader("Content-Type", "application/json");
                post.timeout = TimeoutSeconds;
                yield return post.SendWebRequest();
                // 400: it will never be taken, so it must not block the rest
                if (post.result != UnityWebRequest.Result.Success && post.responseCode != 400) break;
            }
            if (waiting.batch != batch) break; // switched off meanwhile
            waiting.batch = "";
            waiting.sent = new List<string>();
            Keep();
        }
        sending = false;
    }

    void OnApplicationPause(bool paused) { if (paused && config != null) Flush(); }
}

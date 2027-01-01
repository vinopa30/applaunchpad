using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace StoreShootKit
{
    /// <summary>A small JSON reader: a shot list's settings have no fixed shape, which JsonUtility cannot read.</summary>
    static class Json
    {
        public static object Parse(string text)
        {
            var at = 0;
            var value = Value(text, ref at);
            Skip(text, ref at);
            if (at != text.Length) throw Bad(at);
            return value;
        }

        public static string Quote(string text)
        {
            var b = new StringBuilder("\"");
            foreach (var c in text)
            {
                if (c == '"' || c == '\\') b.Append('\\').Append(c);
                else if (c < ' ') b.Append("\\u").Append(((int)c).ToString("x4"));
                else b.Append(c);
            }
            return b.Append('"').ToString();
        }

        static FormatException Bad(int at) => new($"not valid JSON at character {at}");

        static void Skip(string s, ref int i)
        {
            while (i < s.Length && (char.IsWhiteSpace(s[i]) || s[i] == '\uFEFF')) i++;
        }

        // True, and past it, when the next thing is c.
        static bool Next(string s, ref int i, char c)
        {
            Skip(s, ref i);
            if (i >= s.Length || s[i] != c) return false;
            i++;
            return true;
        }

        static void Need(string s, ref int i, char c) { if (!Next(s, ref i, c)) throw Bad(i); }

        static object Value(string s, ref int i)
        {
            Skip(s, ref i);
            if (i >= s.Length) throw Bad(i);
            switch (s[i])
            {
                case '{':
                    i++;
                    var map = new Dictionary<string, object>();
                    if (Next(s, ref i, '}')) return map;
                    do
                    {
                        Skip(s, ref i);
                        var key = Text(s, ref i);
                        Need(s, ref i, ':');
                        map[key] = Value(s, ref i);
                    } while (Next(s, ref i, ','));
                    Need(s, ref i, '}');
                    return map;
                case '[':
                    i++;
                    var list = new List<object>();
                    if (Next(s, ref i, ']')) return list;
                    do list.Add(Value(s, ref i)); while (Next(s, ref i, ','));
                    Need(s, ref i, ']');
                    return list;
                case '"': return Text(s, ref i);
            }
            var from = i;
            while (i < s.Length && ",]} \t\r\n".IndexOf(s[i]) < 0) i++;
            var word = s.Substring(from, i - from);
            if (word == "true") return true;
            if (word == "false") return false;
            if (word == "null") return null;
            if (double.TryParse(word, NumberStyles.Float, CultureInfo.InvariantCulture, out var number)) return number;
            throw Bad(from);
        }

        static string Text(string s, ref int i)
        {
            if (i >= s.Length || s[i] != '"') throw Bad(i);
            var b = new StringBuilder();
            for (i++; i < s.Length; i++)
            {
                if (s[i] == '"') { i++; return b.ToString(); }
                if (s[i] != '\\') { b.Append(s[i]); continue; }
                if (++i >= s.Length) break;
                switch (s[i])
                {
                    case 'n': b.Append('\n'); break;
                    case 't': b.Append('\t'); break;
                    case 'r': b.Append('\r'); break;
                    case 'b': b.Append('\b'); break;
                    case 'f': b.Append('\f'); break;
                    case 'u':
                        if (i + 4 >= s.Length || !int.TryParse(s.Substring(i + 1, 4), NumberStyles.HexNumber,
                            CultureInfo.InvariantCulture, out var code)) throw Bad(i);
                        b.Append((char)code);
                        i += 4;
                        break;
                    default: b.Append(s[i]); break;
                }
            }
            throw Bad(i);
        }
    }
}

using System;
using System.Diagnostics;
using System.Threading;

namespace StoreShootKit
{
    /// <summary>Keeps the machine and its screen awake while shooting, and ends a shoot that is stuck.</summary>
    static class Machine
    {
        const int StuckMinutes = 5;
        static long lastBeat;

        public static void Beat() => Interlocked.Exchange(ref lastBeat, Stopwatch.GetTimestamp());

        public static void Start()
        {
#if UNITY_STANDALONE_WIN && !UNITY_EDITOR
            // stay on, system and display; Windows forgets this by itself when the process ends
            SetThreadExecutionState(0x80000000 | 0x1 | 0x2);
#endif
            Beat();
            // a shoot nobody watches must not hold the machine's lock for ever
            new Thread(() =>
            {
                while (true)
                {
                    Thread.Sleep(5000);
                    if (Stopwatch.GetTimestamp() - Interlocked.Read(ref lastBeat) < Stopwatch.Frequency * 60L * StuckMinutes) continue;
                    UnityEngine.Debug.LogError($"STORESHOOT stuck: no frame for {StuckMinutes} minutes, ending");
                    Process.GetCurrentProcess().Kill();
                }
            }) { IsBackground = true }.Start();
        }

#if UNITY_STANDALONE_WIN && !UNITY_EDITOR
        [System.Runtime.InteropServices.DllImport("kernel32.dll")]
        static extern uint SetThreadExecutionState(uint flags);
#endif
    }
}

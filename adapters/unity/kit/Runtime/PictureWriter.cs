using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.Experimental.Rendering;

namespace StoreShootKit
{
    /// <summary>Packs and writes pictures on other threads: packing a large PNG takes longer than drawing it.</summary>
    sealed class PictureWriter
    {
        readonly SemaphoreSlim room = new(Mathf.Clamp(SystemInfo.processorCount / 2, 1, 8));
        readonly List<Task> tasks = new();

        // Waits when too many pictures are still in memory.
        public void Write(string file, byte[] rgb, int width, int height)
        {
            room.Wait();
            tasks.Add(Task.Run(() =>
            {
                try
                {
                    File.WriteAllBytes(file, ImageConversion.EncodeArrayToPNG(rgb, GraphicsFormat.R8G8B8_SRGB, (uint)width, (uint)height));
                }
                finally { room.Release(); }
            }));
        }

        /// <summary>Waits for every picture; throws the first error.</summary>
        public void Finish()
        {
            try { Task.WaitAll(tasks.ToArray()); }
            catch (AggregateException err) { throw err.Flatten().InnerExceptions[0]; }
            finally { tasks.Clear(); }
        }
    }
}

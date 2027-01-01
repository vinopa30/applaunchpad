using System.IO;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEngine;

/// <summary>Unity -batchmode -quit -projectPath &lt;this project&gt; -executeMethod Build.Windows</summary>
public static class Build
{
    public static void Windows()
    {
        var report = BuildPipeline.BuildPlayer(new BuildPlayerOptions
        {
            scenes = new[] { "Assets/Sample.unity" },
            locationPathName = Path.Combine("Builds", "Windows", "Sample.exe"),
            target = BuildTarget.StandaloneWindows64,
        });
        Debug.Log($"BUILD {report.summary.result}: {report.summary.totalErrors} errors, {report.summary.totalTime.TotalSeconds:0} s");
        if (report.summary.result != BuildResult.Succeeded) EditorApplication.Exit(1);
    }
}

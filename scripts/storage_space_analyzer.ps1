param(
    [string]$RootPath = 'C:\',
    [int]$TopFolders = 25,
    [int]$TopFiles = 50,
    [int]$MaxSeconds = 25
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

if (-not ('ITToolkitSpaceAnalyzer' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;

public sealed class ITToolkitSpaceFolder
{
    public string Name;
    public string FullPath;
    public long Bytes;
    public int FileCount;
}

public sealed class ITToolkitSpaceFile
{
    public string Name;
    public string FullPath;
    public string Directory;
    public long Bytes;
    public string Extension;
}

public sealed class ITToolkitSpaceCategory
{
    public string Name;
    public long Bytes;
}

public sealed class ITToolkitSpaceReport
{
    public long TotalBytes;
    public int TotalFiles;
    public int TotalDirs;
    public int SkippedDirs;
    public long ElapsedMs;
    public bool TimedOut;
    public List<ITToolkitSpaceFolder> Folders = new List<ITToolkitSpaceFolder>();
    public List<ITToolkitSpaceFile> TopFiles = new List<ITToolkitSpaceFile>();
    public List<ITToolkitSpaceCategory> Categories = new List<ITToolkitSpaceCategory>();
}

public static class ITToolkitSpaceAnalyzer
{
    private static readonly Dictionary<string, string> ExtMap = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        { ".mp4", "Video" }, { ".mkv", "Video" }, { ".avi", "Video" }, { ".mov", "Video" }, { ".wmv", "Video" }, { ".webm", "Video" }, { ".flv", "Video" },
        { ".gguf", "AI Models" }, { ".safetensors", "AI Models" }, { ".pt", "AI Models" }, { ".pth", "AI Models" }, { ".ckpt", "AI Models" }, { ".onnx", "AI Models" }, { ".bin", "AI Models" }, { ".h5", "AI Models" }, { ".pb", "AI Models" },
        { ".iso", "Disk Images" }, { ".wim", "Disk Images" }, { ".esd", "Disk Images" }, { ".vhd", "Disk Images" }, { ".vhdx", "Disk Images" }, { ".vmdk", "Disk Images" }, { ".img", "Disk Images" },
        { ".zip", "Archives" }, { ".7z", "Archives" }, { ".rar", "Archives" }, { ".tar", "Archives" }, { ".gz", "Archives" }, { ".xz", "Archives" }, { ".bz2", "Archives" }, { ".cab", "Archives" },
        { ".exe", "Installers" }, { ".msi", "Installers" }, { ".msix", "Installers" }, { ".appx", "Installers" }, { ".msp", "Installers" },
        { ".log", "Logs & Dumps" }, { ".dmp", "Logs & Dumps" }, { ".etl", "Logs & Dumps" }, { ".tmp", "Logs & Dumps" }, { ".bak", "Logs & Dumps" }, { ".old", "Logs & Dumps" }
    };

    private static string Classify(string ext)
    {
        if (string.IsNullOrEmpty(ext)) return "Other";
        string cat;
        return ExtMap.TryGetValue(ext, out cat) ? cat : "Other";
    }

    private static void AddTopFile(List<ITToolkitSpaceFile> top, int maxCount, FileInfo fi)
    {
        if (maxCount <= 0) return;
        long len = fi.Length;
        if (top.Count == maxCount && len <= top[top.Count - 1].Bytes) return;

        var entry = new ITToolkitSpaceFile
        {
            Name = fi.Name,
            FullPath = fi.FullName,
            Directory = fi.DirectoryName ?? "",
            Bytes = len,
            Extension = fi.Extension ?? ""
        };

        int idx = top.Count;
        for (int i = 0; i < top.Count; i++)
        {
            if (len > top[i].Bytes)
            {
                idx = i;
                break;
            }
        }
        top.Insert(idx, entry);
        if (top.Count > maxCount)
        {
            top.RemoveAt(top.Count - 1);
        }
    }

    public static ITToolkitSpaceReport Scan(string rootPath, int topFolders, int topFiles, int maxSeconds)
    {
        var report = new ITToolkitSpaceReport();
        var sw = Stopwatch.StartNew();
        long budgetMs = Math.Max(1, maxSeconds) * 1000L;

        var catBytes = new Dictionary<string, long>(StringComparer.Ordinal);
        string[] allCats = { "Video", "AI Models", "Disk Images", "Archives", "Installers", "Logs & Dumps", "Other" };
        foreach (string c in allCats) catBytes[c] = 0;

        var rootDir = new DirectoryInfo(rootPath);
        report.TotalDirs++;

        var rootFilesBucket = new ITToolkitSpaceFolder
        {
            Name = "<Root Files>",
            FullPath = rootDir.FullName,
            Bytes = 0,
            FileCount = 0
        };

        try
        {
            foreach (var fi in rootDir.EnumerateFiles())
            {
                if (sw.ElapsedMilliseconds >= budgetMs) { report.TimedOut = true; break; }
                try
                {
                    if ((fi.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                    long len = fi.Length;
                    report.TotalBytes += len;
                    report.TotalFiles++;
                    rootFilesBucket.Bytes += len;
                    rootFilesBucket.FileCount++;
                    catBytes[Classify(fi.Extension)] += len;
                    AddTopFile(report.TopFiles, topFiles, fi);
                }
                catch { }
            }
        }
        catch
        {
            report.SkippedDirs++;
        }

        if (rootFilesBucket.FileCount > 0)
        {
            report.Folders.Add(rootFilesBucket);
        }

        DirectoryInfo[] topDirs = null;
        if (!report.TimedOut)
        {
            try
            {
                topDirs = rootDir.GetDirectories();
            }
            catch
            {
                report.SkippedDirs++;
                topDirs = new DirectoryInfo[0];
            }
        }
        else
        {
            topDirs = new DirectoryInfo[0];
        }

        var stack = new Stack<string>();
        foreach (var child in topDirs)
        {
            if (sw.ElapsedMilliseconds >= budgetMs) { report.TimedOut = true; break; }
            try
            {
                if ((child.Attributes & FileAttributes.ReparsePoint) != 0)
                {
                    report.SkippedDirs++;
                    continue;
                }
            }
            catch
            {
                report.SkippedDirs++;
                continue;
            }

            var bucket = new ITToolkitSpaceFolder
            {
                Name = child.Name,
                FullPath = child.FullName,
                Bytes = 0,
                FileCount = 0
            };

            stack.Clear();
            stack.Push(child.FullName);

            while (stack.Count > 0)
            {
                if (sw.ElapsedMilliseconds >= budgetMs)
                {
                    report.TimedOut = true;
                    break;
                }
                string current = stack.Pop();
                report.TotalDirs++;

                DirectoryInfo di;
                try { di = new DirectoryInfo(current); }
                catch { report.SkippedDirs++; continue; }

                try
                {
                    foreach (var fi in di.EnumerateFiles())
                    {
                        if ((report.TotalFiles & 255) == 0 && sw.ElapsedMilliseconds >= budgetMs)
                        {
                            report.TimedOut = true;
                            break;
                        }
                        try
                        {
                            if ((fi.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                            long len = fi.Length;
                            report.TotalBytes += len;
                            report.TotalFiles++;
                            bucket.Bytes += len;
                            bucket.FileCount++;
                            catBytes[Classify(fi.Extension)] += len;
                            AddTopFile(report.TopFiles, topFiles, fi);
                        }
                        catch { }
                    }
                }
                catch
                {
                    report.SkippedDirs++;
                }

                if (report.TimedOut) break;

                try
                {
                    foreach (var sub in di.EnumerateDirectories())
                    {
                        try
                        {
                            if ((sub.Attributes & FileAttributes.ReparsePoint) != 0)
                            {
                                report.SkippedDirs++;
                                continue;
                            }
                            stack.Push(sub.FullName);
                        }
                        catch
                        {
                            report.SkippedDirs++;
                        }
                    }
                }
                catch
                {
                    report.SkippedDirs++;
                }
            }

            report.Folders.Add(bucket);
            if (report.TimedOut) break;
        }

        sw.Stop();
        report.ElapsedMs = sw.ElapsedMilliseconds;
        report.Folders.Sort((a, b) => b.Bytes.CompareTo(a.Bytes));
        if (topFolders > 0 && report.Folders.Count > topFolders)
        {
            report.Folders = report.Folders.GetRange(0, topFolders);
        }

        foreach (string c in allCats)
        {
            report.Categories.Add(new ITToolkitSpaceCategory { Name = c, Bytes = catBytes[c] });
        }
        report.Categories.Sort((a, b) => b.Bytes.CompareTo(a.Bytes));
        return report;
    }
}
'@
}

try {
    if ([string]::IsNullOrWhiteSpace($RootPath)) {
        Write-Result -Id 'storage_space_analyzer' -Status 'fail' -Summary 'RootPath is required' -Data @{} -Messages @()
        exit 0
    }
    $expanded = [Environment]::ExpandEnvironmentVariables($RootPath.Trim().Trim('"'))
    $fullRoot = [System.IO.Path]::GetFullPath($expanded)
    if ($fullRoot -match '^[A-Za-z]:$') { $fullRoot = "$fullRoot\" }

    if (-not (Test-Path -LiteralPath $fullRoot -PathType Container)) {
        Write-Result -Id 'storage_space_analyzer' -Status 'fail' -Summary "Directory not found: $fullRoot" -Data @{ rootPath = $fullRoot } -Messages @()
        exit 0
    }

    $clampedFolders = [Math]::Max(1, [Math]::Min(200, $TopFolders))
    $clampedFiles = [Math]::Max(1, [Math]::Min(200, $TopFiles))
    $clampedSec = [Math]::Max(1, [Math]::Min(120, $MaxSeconds))

    $report = [ITToolkitSpaceAnalyzer]::Scan($fullRoot, $clampedFolders, $clampedFiles, $clampedSec)
    $parentObj = [System.IO.Directory]::GetParent($fullRoot.TrimEnd('\'))
    $parentPath = if ($null -ne $parentObj) { $parentObj.FullName } else { '' }
    $totalBytes = [int64]$report.TotalBytes

    $foldersOut = @()
    foreach ($f in $report.Folders) {
        $pct = if ($totalBytes -gt 0) { [Math]::Round(($f.Bytes / [double]$totalBytes) * 100, 1) } else { 0 }
        $foldersOut += [ordered]@{
            name      = [string]$f.Name
            fullPath  = [string]$f.FullPath
            bytes     = [int64]$f.Bytes
            fileCount = [int]$f.FileCount
            pct       = $pct
        }
    }

    $filesOut = @()
    foreach ($fi in $report.TopFiles) {
        $filesOut += [ordered]@{
            name      = [string]$fi.Name
            fullPath  = [string]$fi.FullPath
            directory = [string]$fi.Directory
            bytes     = [int64]$fi.Bytes
            extension = [string]$fi.Extension
        }
    }

    $catsOut = @()
    foreach ($cat in $report.Categories) {
        $pct = if ($totalBytes -gt 0) { [Math]::Round(($cat.Bytes / [double]$totalBytes) * 100, 1) } else { 0 }
        $catsOut += [ordered]@{
            name  = [string]$cat.Name
            bytes = [int64]$cat.Bytes
            pct   = $pct
        }
    }

    $msgs = @()
    if ($report.TimedOut) {
        $msgs += "Scan reached ${clampedSec}s limit — partial results shown. Drill into a subfolder for complete details."
    }
    $sum = "Scanned $fullRoot ($($report.TotalFiles) files, $($report.TotalDirs) folders in $($report.ElapsedMs)ms)" + $(if ($report.TimedOut) { ' [PARTIAL]' } else { '' })
    Write-Result -Id 'storage_space_analyzer' -Status 'ok' -Summary $sum -Data @{
        rootPath    = $fullRoot
        parentPath  = $parentPath
        totalBytes  = $totalBytes
        totalFiles  = [int]$report.TotalFiles
        totalDirs   = [int]$report.TotalDirs
        skippedDirs = [int]$report.SkippedDirs
        elapsedMs   = [int64]$report.ElapsedMs
        timedOut    = [bool]$report.TimedOut
        folders     = @($foldersOut)
        topFiles    = @($filesOut)
        categories  = @($catsOut)
    } -Messages @($msgs)
} catch {
    Write-Result -Id 'storage_space_analyzer' -Status 'fail' -Summary "Space analyzer failed for $RootPath" -Data @{} -Messages @($_.Exception.Message)
}
exit 0

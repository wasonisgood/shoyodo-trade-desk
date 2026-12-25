# Apply .build-cache\delta.json (written by scripts\build-incremental.mjs) to app-payload.zip.
# Unchanged entries keep their compressed bytes. ASCII only: PowerShell 5.1 reads BOM-less files as ANSI.
$ErrorActionPreference = 'Stop'
$rootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$delta = Get-Content "$rootDir\.build-cache\delta.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$zipPath = "$rootDir\installer\app-payload.zip"
$mode = if (Test-Path $zipPath) { [IO.Compression.ZipArchiveMode]::Update } else { [IO.Compression.ZipArchiveMode]::Create }
$zip = [IO.Compression.ZipFile]::Open($zipPath, $mode)
try {
    if ($mode -eq [IO.Compression.ZipArchiveMode]::Update) {
        foreach ($name in @($delta.del) + @($delta.put)) {
            if ($name) { $e = $zip.GetEntry($name); if ($e) { $e.Delete() } }
        }
    }
    foreach ($name in $delta.put) {
        $src = Join-Path "$rootDir\release\win-unpacked" $name
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $src, $name, [IO.Compression.CompressionLevel]::Optimal)
    }
} finally { $zip.Dispose() }

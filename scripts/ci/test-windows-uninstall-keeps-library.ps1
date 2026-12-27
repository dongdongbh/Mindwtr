param(
    [string]$Version = '1.4.1',
    [string]$Sha256Sums = "https://github.com/dongdongbh/Mindwtr/releases/download/v$Version/SHA256SUMS",
    [string]$Installer = "https://github.com/dongdongbh/Mindwtr/releases/download/v$Version/mindwtr_${Version}_x64-setup.exe"
)

$ErrorActionPreference = 'Stop'

if (-not $env:CI) {
    throw 'This script installs and removes Mindwtr. Run it only on a CI machine.'
}

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class InstallerWindow {
    delegate bool Visit(IntPtr window, IntPtr state);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr state);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr state);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll", EntryPoint = "SendMessageW")] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr first, IntPtr second);
    [DllImport("user32.dll", EntryPoint = "PostMessageW")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);

    static string ClassName(IntPtr window) {
        var name = new StringBuilder(64);
        GetClassNameW(window, name, name.Capacity);
        return name.ToString();
    }

    public static IntPtr Dialog(uint wanted) {
        var found = IntPtr.Zero;
        EnumWindows((window, state) => {
            uint process;
            GetWindowThreadProcessId(window, out process);
            if (process != wanted || !IsWindowVisible(window) || ClassName(window) != "#32770") return true;
            found = window;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    public static IntPtr CheckBox(IntPtr dialog) {
        var found = IntPtr.Zero;
        EnumChildWindows(dialog, (window, state) => {
            var kind = GetWindowLong(window, -16) & 0xF;
            if (ClassName(window) != "Button" || (kind != 2 && kind != 3)) return true;
            found = window;
            return false;
        }, IntPtr.Zero);
        return found;
    }
}
'@

function Wait-Until([scriptblock]$Condition, [string]$What) {
    $deadline = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $deadline) {
        $value = & $Condition
        if ($value) { return $value }
        Start-Sleep -Milliseconds 250
    }
    throw "Timed out: $What"
}

function Install-Mindwtr {
    Start-Process -FilePath $setup -ArgumentList '/S' -Wait
    if (-not (Test-Path $uninstaller)) { throw 'Mindwtr was not installed' }
}

function New-LinkedLibrary {
    New-Item -ItemType Directory -Force -Path $library, (Split-Path $link) | Out-Null
    foreach ($name in 'mindwtr.db', 'photo.jpg') {
        Set-Content -Path (Join-Path $library $name) -Value 'mine'
    }
    New-Item -ItemType Junction -Path $link -Target $library | Out-Null
    foreach ($folder in $webViewFolders) {
        New-Item -ItemType Directory -Force -Path $folder | Out-Null
        Set-Content -Path (Join-Path $folder 'probe.txt') -Value 'cache'
    }
}

function Assert-LibraryIsThere([string]$When) {
    foreach ($folder in $library, $link) {
        foreach ($name in 'mindwtr.db', 'photo.jpg') {
            if ((Get-Content (Join-Path $folder $name)) -ne 'mine') {
                throw "The library is damaged after: $When"
            }
        }
    }
    Write-Host "The library is complete after: $When"
}

$work = Join-Path $env:RUNNER_TEMP 'uninstall-keeps-library'
New-Item -ItemType Directory -Force -Path $work | Out-Null
$setup = Join-Path $work 'setup.exe'
$installFolder = Join-Path $env:LOCALAPPDATA 'Mindwtr'
$uninstaller = Join-Path $installFolder 'uninstall.exe'
$library = Join-Path $work 'drive\Mindwtr'
$link = Join-Path $env:APPDATA 'mindwtr\data'
$webViewFolders = $env:APPDATA, $env:LOCALAPPDATA | ForEach-Object { Join-Path $_ 'tech.dongdongbh.mindwtr' }

if (Test-Path $link) { throw 'This machine already has a Mindwtr library' }
Invoke-WebRequest -Uri $Installer -OutFile $setup
$sums = (Invoke-WebRequest -Uri $Sha256Sums).Content
if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
$hash = (Get-FileHash -Algorithm SHA256 $setup).Hash.ToLowerInvariant()
if (-not $sums.Contains($hash)) { throw 'The installer does not match SHA256SUMS' }

Install-Mindwtr
New-LinkedLibrary

Install-Mindwtr
Assert-LibraryIsThere 'an update with the installer'

Start-Process -FilePath $uninstaller -ArgumentList '/S', "_?=$installFolder" -Wait
Assert-LibraryIsThere 'a silent uninstall'

Install-Mindwtr
$process = Start-Process -FilePath $uninstaller -ArgumentList "_?=$installFolder" -PassThru
$dialog = Wait-Until {
    $window = [InstallerWindow]::Dialog($process.Id)
    if ($window -ne [IntPtr]::Zero -and [InstallerWindow]::CheckBox($window) -ne [IntPtr]::Zero) { $window }
} 'the uninstall window with the checkbox'
$checkBox = [InstallerWindow]::CheckBox($dialog)
[InstallerWindow]::SendMessage($checkBox, 0xF1, [IntPtr]1, [IntPtr]::Zero) | Out-Null
if ([InstallerWindow]::SendMessage($checkBox, 0xF0, [IntPtr]::Zero, [IntPtr]::Zero) -ne [IntPtr]1) {
    throw 'The checkbox for the app data could not be ticked'
}
[InstallerWindow]::PostMessage([InstallerWindow]::GetDlgItem($dialog, 1), 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
Wait-Until { -not ($webViewFolders | Where-Object { Test-Path $_ }) } 'the uninstaller deletes its app data folders' | Out-Null
Assert-LibraryIsThere 'an uninstall that also deletes the app data'
if (-not $process.HasExited) { $process.CloseMainWindow() | Out-Null }

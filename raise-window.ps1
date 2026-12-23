# raise-window.ps1 - bring the DSH Desktop (Electron) window to the foreground on Windows.
#
# Usage:
#   powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File raise-window.ps1 -ProcessId <pid>
#   * -ProcessId is the Electron main process (the Host's parent). Windows owned by
#     another process are ignored; when the pid has no matching window the script
#     falls back to a process-name match (DeepSeek / Harness / dsh).
#   * stdout ends with exactly one line: FOCUSED=1 or FOCUSED=0. Always exits 0.
#
# The window may be minimized, covered, or hidden in the tray (Desktop hides the
# main window on close). A hidden window is shown first; an iconic one is
# restored. Activation then tries SetForegroundWindow, an Alt tap to lift the
# foreground lock, and finally a topmost pulse so the window is at least raised.
# ASCII only: Windows PowerShell 5.1 reads it in any code page.

param(
    [int]$ProcessId = 0
)

$ErrorActionPreference = 'Continue'
$focused = $false

try {
    if (-not ('DshRaiseNative' -as [type])) {
        $cs = @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public class DshRaiseNative
{
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int n);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int index);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

    public class Win
    {
        public IntPtr Hwnd;
        public int Pid;
        public bool Visible;
        public bool Iconic;
        public bool Owned;
        public bool Tool;
        public string Cls;
        public long Area;
    }

    public static List<Win> List()
    {
        var list = new List<Win>();
        EnumWindows((h, l) => {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            var r = new RECT();
            GetWindowRect(h, out r);
            var sb = new StringBuilder(256);
            GetClassName(h, sb, sb.Capacity);
            long w = (long)r.Right - (long)r.Left;
            long hh = (long)r.Bottom - (long)r.Top;
            if (w < 0) w = -w;
            if (hh < 0) hh = -hh;
            list.Add(new Win {
                Hwnd = h,
                Pid = (int)pid,
                Visible = IsWindowVisible(h),
                Iconic = IsIconic(h),
                Owned = GetWindow(h, 4) != IntPtr.Zero,
                Tool = (GetWindowLong(h, -20) & 0x80) != 0,
                Cls = sb.ToString(),
                Area = w * hh
            });
            return true;
        }, IntPtr.Zero);
        return list;
    }
}
'@
        Add-Type -TypeDefinition $cs -Language CSharp -ErrorAction Stop
    }

    $all = [DshRaiseNative]::List()

    function Select-Candidates([int[]]$pids) {
        $out = @()
        foreach ($w in $all) {
            if ($w.Owned -or $w.Tool) { continue }
            if ($w.Cls -ne 'Chrome_WidgetWin_1') { continue }
            if ($w.Area -le 0) { continue }
            if ($pids -notcontains [int]$w.Pid) { continue }
            $out += $w
        }
        return $out
    }

    $candidates = @()
    if ($ProcessId -gt 0) { $candidates = @(Select-Candidates @($ProcessId)) }
    if ($candidates.Count -eq 0) {
        # The Host's parent is the Electron main process. If a launcher sits in
        # between, fall back to the installed application's own process name.
        $auto = @(Get-Process -ErrorAction SilentlyContinue |
            Where-Object { $_.ProcessName -match 'DeepSeek|Harness|dsh' } |
            ForEach-Object { [int]$_.Id })
        if ($auto.Count -gt 0) { $candidates = @(Select-Candidates $auto) }
    }

    if ($candidates.Count -gt 0) {
        $chosen = @($candidates |
            Sort-Object @{ Expression = { [int]$_.Visible }; Descending = $true },
                        @{ Expression = { [long]$_.Area }; Descending = $true }) | Select-Object -First 1
        $h = [IntPtr]$chosen.Hwnd

        # Tray-hidden -> show; minimized -> restore. Never minimize: a
        # minimize/restore pair drops a buried window to the bottom.
        if (-not $chosen.Visible) {
            [void][DshRaiseNative]::ShowWindow($h, 5)   # SW_SHOW
            Start-Sleep -Milliseconds 60
        }
        if ([DshRaiseNative]::IsIconic($h)) {
            [void][DshRaiseNative]::ShowWindow($h, 9)   # SW_RESTORE
            Start-Sleep -Milliseconds 60
        }

        if ([DshRaiseNative]::GetForegroundWindow() -ne $h) {
            [void][DshRaiseNative]::SetForegroundWindow($h)
            Start-Sleep -Milliseconds 120
        }
        if ([DshRaiseNative]::GetForegroundWindow() -ne $h) {
            # An Alt tap gives the calling thread foreground permission.
            [DshRaiseNative]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
            [DshRaiseNative]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
            [void][DshRaiseNative]::SetForegroundWindow($h)
            Start-Sleep -Milliseconds 120
        }
        if ([DshRaiseNative]::GetForegroundWindow() -ne $h) {
            # The foreground lock still refuses activation: pulse topmost so
            # the window is at least raised above the others, without stealing
            # keyboard focus, then drop back into the normal band.
            $flags = 0x0001 -bor 0x0002 -bor 0x0010 -bor 0x0040   # NOSIZE|NOMOVE|NOACTIVATE|SHOWWINDOW
            [void][DshRaiseNative]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, [uint32]$flags)  # HWND_TOPMOST
            Start-Sleep -Milliseconds 120
            [void][DshRaiseNative]::SetWindowPos($h, [IntPtr](-2), 0, 0, 0, 0, [uint32]$flags)  # HWND_NOTOPMOST
            Start-Sleep -Milliseconds 60
            [DshRaiseNative]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
            [DshRaiseNative]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
            [void][DshRaiseNative]::SetForegroundWindow($h)
            Start-Sleep -Milliseconds 120
        }
        $focused = ([DshRaiseNative]::GetForegroundWindow() -eq $h)
    }
} catch {
    $focused = $false
}

if ($focused) { [Console]::Out.WriteLine('FOCUSED=1') } else { [Console]::Out.WriteLine('FOCUSED=0') }
exit 0

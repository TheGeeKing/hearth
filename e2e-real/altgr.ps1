# Types real keys, with scan codes, into ONE window of a test instance of Hearth, on a French
# (AZERTY) layout, and puts the layout back after. It is for item [5] only and runs only when the
# test asks (HEARTH_E2E_OS_INPUT=1).
#
#   altgr.ps1 -ProcessId <pid> -Window <hwnd> -Keys "altgr+0,altgr+3,altgr+2,space"
#
# A key is `[mods+]key`. mods: `altgr` (the right Alt key, which the layout turns into Ctrl+Alt
# and the character of the key), `lalt` (the left Alt key). keys: 0-9, space, up, down.
# Before EVERY key the window in front must belong to the process: if not, every key is released
# and the script stops with exit code 2 and types nothing more.
param(
  [Parameter(Mandatory)][int]$ProcessId,
  [Parameter(Mandatory)][long]$Window,
  [Parameter(Mandatory)][string]$Keys,
  [string]$Layout = "0000040C"
)
$ErrorActionPreference = "Stop"

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class Native {
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion u; }
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr LoadKeyboardLayoutW(string id, uint flags);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
}
"@

$KEYEVENTF_EXTENDEDKEY = 0x1
$KEYEVENTF_KEYUP = 0x2
$KEYEVENTF_SCANCODE = 0x8
$WM_INPUTLANGCHANGEREQUEST = 0x50
$hwnd = [IntPtr]$Window

# (scan code, extended) of each key of the layout's number row and the few others.
$scan = @{
  "1" = @(0x02, $false); "2" = @(0x03, $false); "3" = @(0x04, $false); "4" = @(0x05, $false); "5" = @(0x06, $false)
  "6" = @(0x07, $false); "7" = @(0x08, $false); "8" = @(0x09, $false); "9" = @(0x0A, $false); "0" = @(0x0B, $false)
  "space" = @(0x39, $false); "up" = @(0x48, $true); "down" = @(0x50, $true)
}
$mods = @{ "altgr" = @(0x38, $true); "lalt" = @(0x38, $false) }

$held = New-Object System.Collections.ArrayList

function Send-Scan([int]$code, [bool]$extended, [bool]$up) {
  $flags = $KEYEVENTF_SCANCODE
  if ($extended) { $flags = $flags -bor $KEYEVENTF_EXTENDEDKEY }
  if ($up) { $flags = $flags -bor $KEYEVENTF_KEYUP }
  $input = New-Object Native+INPUT
  $input.type = 1
  $input.u.ki.wScan = [uint16]$code
  $input.u.ki.dwFlags = [uint32]$flags
  $sent = [Native]::SendInput(1, @($input), [Runtime.InteropServices.Marshal]::SizeOf($input))
  if ($sent -ne 1) { throw "SendInput sent nothing" }
}

function Release-All {
  foreach ($k in @($held)) { Send-Scan $k[0] $k[1] $true }
  $held.Clear()
}

# Our window is in front, or nothing is typed.
function Assert-Front {
  $front = [Native]::GetForegroundWindow()
  $pidOfFront = [uint32]0
  [void][Native]::GetWindowThreadProcessId($front, [ref]$pidOfFront)
  if ($pidOfFront -ne $ProcessId) {
    Release-All
    [Console]::Error.WriteLine("the window in front is not the test's (process $pidOfFront): nothing more is typed")
    exit 2
  }
}

function Bring-Front {
  $front = [Native]::GetForegroundWindow()
  $pidOfFront = [uint32]0
  $frontThread = [Native]::GetWindowThreadProcessId($front, [ref]$pidOfFront)
  $me = [Native]::GetCurrentThreadId()
  # Joining the input of the window in front is what lets this process hand the front to another.
  # No key is sent for it.
  [void][Native]::AttachThreadInput($me, $frontThread, $true)
  [void][Native]::SetForegroundWindow($hwnd)
  [void][Native]::AttachThreadInput($me, $frontThread, $false)
}

$thread = [Native]::GetWindowThreadProcessId($hwnd, [ref]([uint32]0))
$before = [Native]::GetKeyboardLayout($thread)
try {
  Bring-Front
  Start-Sleep -Milliseconds 300
  Assert-Front
  # The layout of the test window only (the input language is kept by window, not by the machine).
  $wanted = [Native]::LoadKeyboardLayoutW($Layout, 0)
  [void][Native]::PostMessageW($hwnd, $WM_INPUTLANGCHANGEREQUEST, [IntPtr]::Zero, $wanted)
  for ($i = 0; $i -lt 20 -and [Native]::GetKeyboardLayout($thread) -ne $wanted; $i++) { Start-Sleep -Milliseconds 100 }
  if ([Native]::GetKeyboardLayout($thread) -ne $wanted) { [Console]::Error.WriteLine("the window did not take layout $Layout"); exit 3 }

  Start-Sleep -Milliseconds 300
  foreach ($token in $Keys.Split(",")) {
    $parts = $token.Trim().ToLower().Split("+")
    $key = $scan[$parts[-1]]
    if (-not $key) { [Console]::Error.WriteLine("unknown key in '$token'"); exit 4 }
    $modKeys = @()
    # A loop, not a pipeline: a pipeline would spread each (code, extended) pair into two values.
    for ($i = 0; $i -lt $parts.Length - 1; $i++) {
      if (-not $mods.ContainsKey($parts[$i])) { [Console]::Error.WriteLine("unknown modifier in '$token'"); exit 4 }
      $modKeys += ,$mods[$parts[$i]]
    }
    Assert-Front
    foreach ($m in $modKeys) { Send-Scan $m[0] $m[1] $false; [void]$held.Add($m) }
    Assert-Front
    Send-Scan $key[0] $key[1] $false
    Send-Scan $key[0] $key[1] $true
    Release-All
    Start-Sleep -Milliseconds 80
  }
} finally {
  Release-All
  # The layout the window had.
  [void][Native]::PostMessageW($hwnd, $WM_INPUTLANGCHANGEREQUEST, [IntPtr]::Zero, $before)
}
Write-Output "ok"

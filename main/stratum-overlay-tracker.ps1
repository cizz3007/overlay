param(
  [Parameter(Mandatory = $true)]
  [string]$TargetsBase64,
  [Int64]$OverlayHwnd = 0
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$ActiveSleepMs = 16
$IdleSleepMs = 100
$ExtendedFrameBoundsAttribute = 9
$OverlayPid = 0L
[void][Int64]::TryParse([string]$env:STRATUM_OVERLAY_PID, [ref]$OverlayPid)

function Get-NormalizedTargets {
  param([string]$Base64Payload)

  $json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Base64Payload))
  if ([string]::IsNullOrWhiteSpace($json)) {
    return @()
  }

  $parsedTargets = $json | ConvertFrom-Json
  if ($parsedTargets -is [System.Array]) {
    return $parsedTargets
  }

  if ($parsedTargets) {
    return @($parsedTargets)
  }

  return @()
}

$Targets = Get-NormalizedTargets -Base64Payload $TargetsBase64

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class NativeOverlayTracker
{
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT
  {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT
  {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowTextLengthW(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int maxCount);

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool GetCursorPos(out POINT point);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("dwmapi.dll")]
  public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);
}
"@

$RectSize = [System.Runtime.InteropServices.Marshal]::SizeOf([type][NativeOverlayTracker+RECT])
$script:active = $null

function Get-WindowTitle {
  param([IntPtr]$Hwnd)

  $length = [NativeOverlayTracker]::GetWindowTextLengthW($Hwnd)
  if ($length -le 0) {
    return ''
  }

  $builder = [System.Text.StringBuilder]::new($length + 1)
  [void][NativeOverlayTracker]::GetWindowTextW($Hwnd, $builder, $builder.Capacity)
  return $builder.ToString()
}

function Get-WindowProcessId {
  param([IntPtr]$Hwnd)

  [UInt32]$processId = 0
  [void][NativeOverlayTracker]::GetWindowThreadProcessId($Hwnd, [ref]$processId)
  return [Int64]$processId
}

function Get-WindowBounds {
  param([IntPtr]$Hwnd)

  $rect = [NativeOverlayTracker+RECT]::new()
  $hr = [NativeOverlayTracker]::DwmGetWindowAttribute($Hwnd, $ExtendedFrameBoundsAttribute, [ref]$rect, $RectSize)
  if ($hr -ne 0) {
    if (-not [NativeOverlayTracker]::GetWindowRect($Hwnd, [ref]$rect)) {
      return $null
    }
  }

  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top

  return @{
    x = [int]$rect.Left
    y = [int]$rect.Top
    width = [int]$width
    height = [int]$height
  }
}

function Find-TargetMatch {
  param([string]$Title)

  if ([string]::IsNullOrEmpty($Title)) {
    return $null
  }

  foreach ($target in $Targets) {
    $name = [string]$target.name
    $mode = [string]$target.mode
    if ([string]::IsNullOrEmpty($name)) {
      continue
    }

    if ($mode -eq 'exact') {
      if ([string]::Equals($Title, $name, [System.StringComparison]::Ordinal)) {
        return $target
      }
      continue
    }

    if ($Title.IndexOf($name, [System.StringComparison]::Ordinal) -ge 0) {
      return $target
    }
  }

  return $null
}

function Emit-OverlayEvent {
  param(
    [string]$EventType,
    [string]$TargetName,
    [int]$X = 0,
    [int]$Y = 0,
    [int]$Width = 0,
    [int]$Height = 0,
    [Int64]$Hwnd = 0
  )

  $payload = [ordered]@{
    eventType = $EventType
    targetName = $TargetName
    x = $X
    y = $Y
    width = $Width
    height = $Height
    hwnd = $Hwnd
  }

  Write-Output ($payload | ConvertTo-Json -Compress)
}

function New-ActiveState {
  param(
    [Int64]$Hwnd,
    [string]$TargetName,
    [hashtable]$Bounds
  )

  return [pscustomobject]@{
    Hwnd = $Hwnd
    TargetName = $TargetName
    X = $Bounds.x
    Y = $Bounds.y
    Width = $Bounds.width
    Height = $Bounds.height
    CursorInside = $false
    LastCursorX = 0
    LastCursorY = 0
  }
}

function Clear-ActiveTarget {
  param([switch]$EmitBlur)

  if (-not $script:active) {
    return
  }

  if ($EmitBlur) {
    Emit-OverlayEvent -EventType 'blur' -TargetName '' -Hwnd 0
  }

  $script:active = $null
}

function Enter-ActiveTarget {
  param(
    [Int64]$Hwnd,
    [string]$TargetName,
    [hashtable]$Bounds
  )

  $script:active = New-ActiveState -Hwnd $Hwnd -TargetName $TargetName -Bounds $Bounds
  Emit-OverlayEvent -EventType 'focus' -TargetName $TargetName -X $Bounds.x -Y $Bounds.y -Width $Bounds.width -Height $Bounds.height -Hwnd $Hwnd
}

function Update-ActiveTarget {
  param(
    [Int64]$Hwnd,
    [string]$TargetName,
    [hashtable]$Bounds
  )

  if (-not $script:active) {
    Enter-ActiveTarget -Hwnd $Hwnd -TargetName $TargetName -Bounds $Bounds
    return
  }

  if ($script:active.Hwnd -ne $Hwnd) {
    Clear-ActiveTarget -EmitBlur
    Enter-ActiveTarget -Hwnd $Hwnd -TargetName $TargetName -Bounds $Bounds
    return
  }

  $emitFocus = $script:active.TargetName -ne $TargetName
  $emitMove =
    -not $emitFocus -and (
      $script:active.X -ne $Bounds.x -or
      $script:active.Y -ne $Bounds.y -or
      $script:active.Width -ne $Bounds.width -or
      $script:active.Height -ne $Bounds.height
    )

  $script:active.TargetName = $TargetName
  $script:active.X = $Bounds.x
  $script:active.Y = $Bounds.y
  $script:active.Width = $Bounds.width
  $script:active.Height = $Bounds.height

  if ($emitFocus) {
    Emit-OverlayEvent -EventType 'focus' -TargetName $TargetName -X $Bounds.x -Y $Bounds.y -Width $Bounds.width -Height $Bounds.height -Hwnd $Hwnd
    return
  }

  if ($emitMove) {
    Emit-OverlayEvent -EventType 'move' -TargetName $TargetName -X $Bounds.x -Y $Bounds.y -Width $Bounds.width -Height $Bounds.height -Hwnd $Hwnd
  }
}

function Update-CursorState {
  if (-not $script:active) {
    return
  }

  $cursorPoint = [NativeOverlayTracker+POINT]::new()
  if (-not [NativeOverlayTracker]::GetCursorPos([ref]$cursorPoint)) {
    if ($script:active.CursorInside) {
      Emit-OverlayEvent -EventType 'cursor-leave' -TargetName $script:active.TargetName -X 0 -Y 0 -Width 0 -Height 0 -Hwnd $script:active.Hwnd
      $script:active.CursorInside = $false
    }
    return
  }

  $inside =
    $cursorPoint.X -ge $script:active.X -and
    $cursorPoint.X -le ($script:active.X + $script:active.Width) -and
    $cursorPoint.Y -ge $script:active.Y -and
    $cursorPoint.Y -le ($script:active.Y + $script:active.Height)

  if (-not $inside) {
    if ($script:active.CursorInside) {
      Emit-OverlayEvent -EventType 'cursor-leave' -TargetName $script:active.TargetName -X 0 -Y 0 -Width 0 -Height 0 -Hwnd $script:active.Hwnd
    }

    $script:active.CursorInside = $false
    return
  }

  # Cursor payloads use coordinates relative to the tracked target bounds.
  $relativeX = [int]($cursorPoint.X - $script:active.X)
  $relativeY = [int]($cursorPoint.Y - $script:active.Y)

  if (-not $script:active.CursorInside -or $script:active.LastCursorX -ne $relativeX -or $script:active.LastCursorY -ne $relativeY) {
    Emit-OverlayEvent -EventType 'cursor' -TargetName $script:active.TargetName -X $relativeX -Y $relativeY -Width 0 -Height 0 -Hwnd $script:active.Hwnd
  }

  $script:active.CursorInside = $true
  $script:active.LastCursorX = $relativeX
  $script:active.LastCursorY = $relativeY
}

function Should-IgnoreWindow {
  param([IntPtr]$Hwnd)

  if ($Hwnd -eq [IntPtr]::Zero) {
    return $true
  }

  $hwndValue = [Int64]$Hwnd.ToInt64()
  if ($OverlayHwnd -gt 0 -and $hwndValue -eq $OverlayHwnd) {
    return $true
  }

  if ([NativeOverlayTracker]::IsIconic($Hwnd)) {
    return $true
  }

  if ($OverlayPid -gt 0) {
    $windowPid = Get-WindowProcessId -Hwnd $Hwnd
    if ($windowPid -eq $OverlayPid) {
      return $true
    }
  }

  return $false
}

function Resolve-TrackedForegroundWindow {
  $foreground = [NativeOverlayTracker]::GetForegroundWindow()
  if (Should-IgnoreWindow -Hwnd $foreground) {
    return $null
  }

  $title = Get-WindowTitle -Hwnd $foreground
  $matchedTarget = Find-TargetMatch -Title $title
  if (-not $matchedTarget) {
    return $null
  }

  $bounds = Get-WindowBounds -Hwnd $foreground
  if (-not $bounds -or $bounds.width -le 0 -or $bounds.height -le 0) {
    return $null
  }

  return [pscustomobject]@{
    Hwnd = [Int64]$foreground.ToInt64()
    TargetName = [string]$matchedTarget.name
    Bounds = $bounds
  }
}

while ($true) {
  try {
    $resolvedTarget = Resolve-TrackedForegroundWindow
    if (-not $resolvedTarget) {
      Clear-ActiveTarget -EmitBlur
      Start-Sleep -Milliseconds $IdleSleepMs
      continue
    }

    # Keep the state transition logic in one place so focus/move/cursor behavior stays consistent.
    Update-ActiveTarget -Hwnd $resolvedTarget.Hwnd -TargetName $resolvedTarget.TargetName -Bounds $resolvedTarget.Bounds
    Update-CursorState
    Start-Sleep -Milliseconds $ActiveSleepMs
  } catch {
    if ($env:STRATUM_COMPAT_DEBUG -eq '1') {
      [Console]::Error.WriteLine(($_ | Out-String).Trim())
    }
    Start-Sleep -Milliseconds $IdleSleepMs
  }
}

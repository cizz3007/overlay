$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class VerifyNativeWindow
{
  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool SetForegroundWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool SetCursorPos(int X, int Y);
}
"@

$logPath = Join-Path $env:TEMP 'stratum-drive-notepad.log'
Set-Content -Path $logPath -Value '' -Encoding UTF8

function Write-DriverLog {
  param([string]$Message)

  $line = '{0:O} {1}' -f (Get-Date), $Message
  Add-Content -Path $logPath -Value $line -Encoding UTF8
}

function Move-CursorRelativeToForm {
  param(
    [Parameter(Mandatory = $true)]
    [System.Windows.Forms.Form]$Form,
    [Parameter(Mandatory = $true)]
    [int]$RelativeX,
    [Parameter(Mandatory = $true)]
    [int]$RelativeY
  )

  [void][VerifyNativeWindow]::SetCursorPos($Form.Left + $RelativeX, $Form.Top + $RelativeY)
}

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Notepad Overlay Verify'
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$form.Location = [System.Drawing.Point]::new(80, 80)
$form.Size = [System.Drawing.Size]::new(800, 600)
$form.TopMost = $true

$script:step = 0
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$timer.Add_Tick({
  switch ($script:step) {
    0 {
      Write-DriverLog 'STEP 0 minimize'
      $form.WindowState = [System.Windows.Forms.FormWindowState]::Minimized
    }
    1 {
      Write-DriverLog 'STEP 1 restore'
      $form.WindowState = [System.Windows.Forms.FormWindowState]::Normal
      $form.Activate()
      [void][VerifyNativeWindow]::SetForegroundWindow($form.Handle)
    }
    2 {
      Write-DriverLog "STEP 2 move-before bounds=$($form.Left),$($form.Top),$($form.Width),$($form.Height)"
      $form.Activate()
      [void][VerifyNativeWindow]::SetForegroundWindow($form.Handle)
      [void][VerifyNativeWindow]::MoveWindow($form.Handle, 220, 180, 900, 700, $true)
      Write-DriverLog "STEP 2 move-after bounds=$($form.Left),$($form.Top),$($form.Width),$($form.Height)"
    }
    3 {
      Write-DriverLog "STEP 3 move-before bounds=$($form.Left),$($form.Top),$($form.Width),$($form.Height)"
      $form.Activate()
      [void][VerifyNativeWindow]::SetForegroundWindow($form.Handle)
      [void][VerifyNativeWindow]::MoveWindow($form.Handle, 420, 260, 760, 520, $true)
      Write-DriverLog "STEP 3 move-after bounds=$($form.Left),$($form.Top),$($form.Width),$($form.Height)"
    }
    4 {
      Write-DriverLog "STEP 4 cursor-in bounds=$($form.Left),$($form.Top),$($form.Width),$($form.Height)"
      Move-CursorRelativeToForm -Form $form -RelativeX 120 -RelativeY 120
    }
    5 {
      Write-DriverLog "STEP 5 cursor-move bounds=$($form.Left),$($form.Top),$($form.Width),$($form.Height)"
      Move-CursorRelativeToForm -Form $form -RelativeX 240 -RelativeY 180
    }
    6 {
      Write-DriverLog 'STEP 6 cursor-out'
      [void][VerifyNativeWindow]::SetCursorPos(20, 20)
    }
    7 {
      Write-DriverLog 'STEP 7 minimize'
      $form.WindowState = [System.Windows.Forms.FormWindowState]::Minimized
    }
    8 {
      Write-DriverLog 'STEP 8 restore'
      $form.WindowState = [System.Windows.Forms.FormWindowState]::Normal
      $form.Activate()
      [void][VerifyNativeWindow]::SetForegroundWindow($form.Handle)
    }
    9 {
      Write-DriverLog "STEP 9 cursor-in bounds=$($form.Left),$($form.Top),$($form.Width),$($form.Height)"
      Move-CursorRelativeToForm -Form $form -RelativeX 160 -RelativeY 140
    }
    default {
      Write-DriverLog 'STEP 10 close'
      $timer.Stop()
      $form.Close()
    }
  }

  $script:step++
})

$form.Add_Shown({
  Write-DriverLog "FORM shown handle=$($form.Handle) bounds=$($form.Left),$($form.Top),$($form.Width),$($form.Height)"
  $timer.Start()
})

[System.Windows.Forms.Application]::Run($form)

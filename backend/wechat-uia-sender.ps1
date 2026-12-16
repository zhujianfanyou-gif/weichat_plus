param(
  [Parameter(Mandatory = $true)][string]$TargetBase64,
  [Parameter(Mandatory = $true)][string]$TextBase64
)

$ErrorActionPreference = "Stop"

$targetName = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($TargetBase64)).Trim()
$messageText = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($TextBase64))

$proc = Get-Process -Name "Weixin", "WeChat" -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1

if (-not $proc) {
  Write-Output '{"ok":false,"error":"未检测到正在运行的电脑端微信窗口，请先打开并登录微信"}'
  exit 1
}

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class Win32WeChatUia {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  public static void ClickAt(int x, int y) {
    SetCursorPos(x, y);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
}
"@

function Find-ByAutoId($root, [string]$autoId) {
  $cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::AutomationIdProperty, $autoId
  )
  return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

function Find-ByTypeAndName($root, $ctrlType, [string]$name) {
  $c1 = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty, $ctrlType
  )
  $c2 = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::NameProperty, $name
  )
  $andCond = New-Object System.Windows.Automation.AndCondition($c1, $c2)
  return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $andCond)
}

function Get-ActiveChatTitle($root) {
  $inputEl = Find-ByAutoId $root "chat_input_field"
  if ($inputEl -and $inputEl.Current.Name) {
    return $inputEl.Current.Name.Trim()
  }
  $titleEl = Find-ByAutoId $root "content_view.top_content_view.title_h_view.left_v_view.left_content_v_view.left_ui_.big_title_line_h_view.current_chat_name_label"
  if ($titleEl -and $titleEl.Current.Name) {
    return $titleEl.Current.Name.Trim()
  }
  return ""
}

$hWnd = $proc.MainWindowHandle
if ([Win32WeChatUia]::IsIconic($hWnd)) {
  [Win32WeChatUia]::ShowWindow($hWnd, 9) | Out-Null
} else {
  [Win32WeChatUia]::ShowWindow($hWnd, 5) | Out-Null
}
[Win32WeChatUia]::SetForegroundWindow($hWnd) | Out-Null
Start-Sleep -Milliseconds 250

$root = [System.Windows.Automation.AutomationElement]::FromHandle($hWnd)
$prevClip = $null
try { $prevClip = Get-Clipboard -Raw -ErrorAction SilentlyContinue } catch {}

try {
  $activeTitle = Get-ActiveChatTitle $root

  # Step 1: If not already in the exact target chat, select it directly from session_list by AutomationId
  if ($activeTitle -ne $targetName) {
    $sessionItem = Find-ByAutoId $root ("session_item_" + $targetName)
    if ($sessionItem) {
      $rect = $sessionItem.Current.BoundingRectangle
      if (-not $rect.IsEmpty -and $rect.Width -gt 0 -and $rect.Height -gt 0) {
        [Win32WeChatUia]::ClickAt([int]($rect.X + $rect.Width / 2), [int]($rect.Y + $rect.Height / 2))
        Start-Sleep -Milliseconds 300
      }
      $activeTitle = Get-ActiveChatTitle $root
    }
  }

  # Step 2: If still not in target chat, focus the exact UIA Search Edit box
  if ($activeTitle -ne $targetName) {
    $searchBox = Find-ByTypeAndName $root ([System.Windows.Automation.ControlType]::Edit) "搜索"
    if ($searchBox) {
      $sRect = $searchBox.Current.BoundingRectangle
      if (-not $sRect.IsEmpty -and $sRect.Width -gt 0) {
        [Win32WeChatUia]::ClickAt([int]($sRect.X + $sRect.Width / 2), [int]($sRect.Y + $sRect.Height / 2))
      } else {
        $searchBox.SetFocus()
      }
      Start-Sleep -Milliseconds 200
      [System.Windows.Forms.SendKeys]::SendWait("^a")
      Start-Sleep -Milliseconds 60
      Set-Clipboard -Value $targetName
      Start-Sleep -Milliseconds 80
      [System.Windows.Forms.SendKeys]::SendWait("^v")
      Start-Sleep -Milliseconds 550
      [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
      Start-Sleep -Milliseconds 400
      $activeTitle = Get-ActiveChatTitle $root
    }
  }

  # Step 3: STRICT VERIFICATION — NEVER send unless active chat title matches targetName!
  if ($activeTitle -ne $targetName) {
    $errObj = @{
      ok = $false
      error = "目标会话校验失败：当前微信窗口打开的是 '$activeTitle'，与目标 '$targetName' 不一致，已中止发送以防发错。"
    } | ConvertTo-Json -Compress
    Write-Output $errObj
    exit 1
  }

  # Step 4: Focus verified chat_input_field, paste text, and click 发送
  $chatInput = Find-ByAutoId $root "chat_input_field"
  if (-not $chatInput) {
    Write-Output '{"ok":false,"error":"未找到微信聊天输入框 (chat_input_field)，已中止发送"}'
    exit 1
  }
  $iRect = $chatInput.Current.BoundingRectangle
  if (-not $iRect.IsEmpty -and $iRect.Width -gt 0) {
    [Win32WeChatUia]::ClickAt([int]($iRect.X + 40), [int]($iRect.Y + 20))
  } else {
    $chatInput.SetFocus()
  }
  Start-Sleep -Milliseconds 150
  Set-Clipboard -Value $messageText
  Start-Sleep -Milliseconds 80
  [System.Windows.Forms.SendKeys]::SendWait("^v")
  Start-Sleep -Milliseconds 180

  $sendBtn = Find-ByTypeAndName $root ([System.Windows.Automation.ControlType]::Button) "发送"
  if ($sendBtn) {
    try {
      $invokePattern = $sendBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
      $invokePattern.Invoke()
    } catch {
      [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
    }
  } else {
    [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
  }
  Start-Sleep -Milliseconds 150
} finally {
  if ($null -ne $prevClip) {
    try { Set-Clipboard -Value $prevClip } catch {}
  }
}

$result = @{
  ok = $true
  pid = $proc.Id
  processName = $proc.Name
  targetName = $targetName
  verifiedChatTitle = $activeTitle
} | ConvertTo-Json -Compress

Write-Output $result

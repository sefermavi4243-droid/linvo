# Renders the README images (order matters: _frame.png first, banner after player-menu) from docs/src/*.html with headless Chrome (2x pixel density).
$ErrorActionPreference = "Continue"  # Chrome logs to stderr; Windows PowerShell 5 would treat that as fatal
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
            "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$src = $PSScriptRoot
$out = Join-Path (Split-Path $src) "assets"
$profileDir = Join-Path $env:TEMP "voxlate-render-profile"
$shots = @(
  @{ page = "frame.html";        file = "_frame.png";       w = 1456; h = 818 },
  @{ page = "menu.html";         file = "player-menu.png";  w = 1456; h = 818 },
  @{ page = "banner.html";       file = "banner.png";       w = 1280; h = 640 },
  @{ page = "popup.html";        file = "popup.png";        w = 360;  h = 900 },
  @{ page = "architecture.html"; file = "architecture.png"; w = 1280; h = 600 },
  @{ page = "review.html";       file = "review.png";       w = 900;  h = 700 },
  @{ page = "live.html";         file = "live.png";         w = 1280; h = 720 }
)
foreach ($s in $shots) {
  $url = "file:///" + ((Join-Path $src $s.page) -replace "\\", "/")
  & $chrome --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --allow-file-access-from-files `
    --user-data-dir="$profileDir" --virtual-time-budget=4000 --window-size="$($s.w),$($s.h)" `
    --screenshot="$(Join-Path $out $s.file)" $url 2>$null | Out-Null
  Write-Output "rendered $($s.file)"
}

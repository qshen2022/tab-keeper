# Installs the tab-keeper helper for this user only: https://github.com/qshen2022/tab-keeper
# It downloads Node.js from nodejs.org and the helper from GitHub, checks both, and puts them in
# %LOCALAPPDATA%\tab-keeper. Nothing else on this computer changes, except one registry entry that tells Chrome where the helper is.
# To sign out and remove everything: & ([scriptblock]::Create((irm <this address>))) -Remove
param([switch]$Remove)

function Install-TabKeeper([bool]$Remove) {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'   # the progress bar makes Windows PowerShell download many times slower
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  function Get-Checked($address, $file, $sum) {
    Invoke-WebRequest -UseBasicParsing -Uri $address -OutFile $file
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -ne $sum) { throw "tab-keeper: $address is not the file we expected. Nothing was installed." }
  }

  $dir = if ($env:TAB_KEEPER_DIR) { $env:TAB_KEEPER_DIR } else { Join-Path $env:LOCALAPPDATA 'tab-keeper' }
  if ($Remove -and -not (Test-Path -LiteralPath $dir)) { Write-Host 'tab-keeper: the helper is not installed.'; return }
  # A 32-bit PowerShell reports x86 and keeps the real processor in the second variable.
  $cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  switch ($cpu) {
    'AMD64' { $node = 'node-v@NODE@-win-x64'; $sum = '@WIN_X64@' }
    'ARM64' { $node = 'node-v@NODE@-win-arm64'; $sum = '@WIN_ARM64@' }
    default { throw 'tab-keeper: this needs 64-bit Windows.' }
  }

  $temp = Join-Path ([IO.Path]::GetTempPath()) ('tab-keeper-' + [Guid]::NewGuid())
  New-Item -ItemType Directory -Path $temp | Out-Null
  try {
    Get-Checked '@BASE@/setup.mjs' "$temp\setup.mjs" '@SETUP@'
    Get-Checked '@BASE@/helper.mjs' "$temp\helper.mjs" '@HELPER@'
    if ($Remove -and (Test-Path -LiteralPath "$dir\node.exe")) {
      Copy-Item -LiteralPath "$dir\node.exe" -Destination "$temp\node.exe"
    } else {
      Write-Host 'Downloading Node.js (40 MB)...'
      Get-Checked "https://nodejs.org/dist/v@NODE@/$node.zip" "$temp\node.zip" $sum
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $zip = [IO.Compression.ZipFile]::OpenRead("$temp\node.zip")
      try { [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry("$node/node.exe"), "$temp\node.exe") } finally { $zip.Dispose() }
    }

    if ($Remove) {
      & "$temp\node.exe" "$temp\setup.mjs" --remove "--app-dir=$dir"
    } else {
      New-Item -ItemType Directory -Force -Path $dir | Out-Null
      try { Copy-Item -LiteralPath "$temp\node.exe" -Destination "$dir\node.exe" -Force } catch { throw 'tab-keeper: the old helper is still running. Wait a minute and run the command again.' }
      & "$dir\node.exe" "$temp\setup.mjs" "--app-dir=$dir"
    }
    if ($LASTEXITCODE) { throw 'tab-keeper: the last step failed.' }
  } finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Install-TabKeeper $Remove.IsPresent

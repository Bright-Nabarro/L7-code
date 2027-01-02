#!/usr/bin/env pwsh
param(
  [string]$Version = "",
  [string]$UpdateRepo = "Bright-Nabarro/L7-code",
  [string]$OutDir = "release/desktop",
  [string]$WslRuntime = "",
  [switch]$SkipBuild,
  [switch]$SkipResourceMonitorBuild,
  [switch]$VerboseBuild
)

$ErrorActionPreference = "Stop"
$resolvedWslRuntime = ""
if ($WslRuntime) {
  if (-not (Test-Path -LiteralPath $WslRuntime -PathType Leaf)) {
    throw "Missing WSL runtime archive file at $WslRuntime"
  }
  $resolvedWslRuntime = (Resolve-Path -LiteralPath $WslRuntime).Path
}
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $RepoRoot

try {
  # Ensure local workspace binaries (vp, electron-builder, etc.) are on PATH
  $localBin = Join-Path $RepoRoot "node_modules\.bin"
  if (Test-Path $localBin) {
    $env:Path = "$localBin;$env:Path"
  }

  # Ensure MSYS2 UCRT64 toolchain is discoverable if cargo is not already on PATH
  if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    $ucrtCandidates = @(
      "E:\workspace\msys2\ucrt64\bin",
      "C:\msys64\ucrt64\bin"
    )
    foreach ($dir in $ucrtCandidates) {
      if (Test-Path (Join-Path $dir "cargo.exe")) {
        $env:Path = "$dir;$env:Path"
        break
      }
    }
  }

  # Ensure Python 3 is visible for node-gyp / prerequisite checks
  if (-not $env:PYTHON) {
    $pythonCandidates = @(
      (Get-Command python -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
      (Get-Command python3 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
      "C:\python311\python.exe",
      "C:\Python312\python.exe",
      "C:\Python311\python.exe"
    ) | Where-Object { $_ -and (Test-Path $_) }
    if ($pythonCandidates.Count -gt 0) {
      $env:PYTHON = $pythonCandidates[0]
      $env:npm_config_python = $pythonCandidates[0]
    }
  }

  $msvcTargetExe = Join-Path $RepoRoot "native\resource-monitor\target\x86_64-pc-windows-msvc\release\t3-resource-monitor.exe"
  if (-not $SkipResourceMonitorBuild) {
    Write-Host "[l7-win] Building native resource monitor..."
    cargo build --locked --release --manifest-path (Join-Path $RepoRoot "native\resource-monitor\Cargo.toml")
    $defaultReleaseExe = Join-Path $RepoRoot "native\resource-monitor\target\release\t3-resource-monitor.exe"
    if (-not (Test-Path $defaultReleaseExe)) {
      throw "Expected compiled resource monitor at $defaultReleaseExe"
    }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $msvcTargetExe) | Out-Null
    Copy-Item -LiteralPath $defaultReleaseExe -Destination $msvcTargetExe -Force
  } elseif (-not (Test-Path $msvcTargetExe)) {
    throw "Missing cached resource monitor at $msvcTargetExe. Re-run without -SkipResourceMonitorBuild."
  }

  $env:T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR = "1"
  if ($UpdateRepo) {
    $env:T3CODE_DESKTOP_UPDATE_REPOSITORY = $UpdateRepo
  }

  $argsList = @(
    "scripts/build-desktop-artifact.ts",
    "--platform", "win",
    "--target", "nsis",
    "--arch", "x64",
    "--output-dir", $OutDir
  )
  if ($Version) {
    $argsList += @("--build-version", $Version)
  }
  if ($resolvedWslRuntime) {
    Write-Host "[l7-win] Bundling WSL Linux runtime: $resolvedWslRuntime"
    $argsList += @("--wsl-runtime", $resolvedWslRuntime)
  }
  if ($SkipBuild) {
    $argsList += "--skip-build"
  }
  if ($VerboseBuild) {
    $argsList += "--verbose"
  }

  Write-Host "[l7-win] Packaging Windows NSIS installer (update repo: $UpdateRepo, out: $OutDir)..."
  $maxAttempts = 3
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    & node @argsList
    if ($LASTEXITCODE -eq 0) {
      break
    }
    if ($attempt -lt $maxAttempts) {
      Write-Warning "[l7-win] Build attempt $attempt failed (often transient Windows Defender lock during resEdit); retrying with --skip-build..."
      if ($argsList -notcontains "--skip-build") {
        $argsList += "--skip-build"
      }
      Start-Sleep -Seconds 2
    } else {
      throw "Desktop artifact build failed after $maxAttempts attempts (exit code $LASTEXITCODE)"
    }
  }

  $resolvedOut = Join-Path $RepoRoot $OutDir
  Write-Host ""
  Write-Host "[l7-win] Build artifacts in ${resolvedOut}:"
  Get-ChildItem -LiteralPath $resolvedOut -File | Where-Object {
    $_.Name -like "L7-Code-*.exe" -or $_.Name -like "L7-Code-*.blockmap" -or $_.Name -eq "latest.yml"
  } | ForEach-Object {
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()
    Write-Host ("  - {0} ({1:N2} MiB)  sha256={2}" -f $_.Name, ($_.Length / 1MB), $hash)
  }
} finally {
  Pop-Location
}

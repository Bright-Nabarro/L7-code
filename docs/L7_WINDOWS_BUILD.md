# L7 Code Windows Installer & Auto-Update Guide

This guide builds a standalone **L7 Code Windows NSIS installer** (`L7-Code-<version>-x64.exe`) with built-in differential auto-update metadata (`latest.yml` + `.blockmap`).

## Side-by-Side Isolation

The packaged Windows app is completely isolated from vanilla T3 Code:

- **App ID / AUMI**: `com.l7.code`
- **Product Name**: `L7 Code`
- **Install Directory**: `%LOCALAPPDATA%\Programs\L7 Code` (selectable during setup)
- **Data Directory**: `~/.l7` (server state, unified `l7-connect.json`, default port `3777`)
- **Desktop Profile**: `%APPDATA%\l7code-v2`

## Prerequisites

1. **Node.js 24+** and **pnpm 10+** (`pnpm install` at repo root).
2. **Python 3** (for native addon checks).
3. **Rust (`cargo`)** — either native MSVC Rust or MSYS2 UCRT64 `cargo` (the build script auto-detects MSYS2 UCRT64 `cargo` and compiles `native/resource-monitor` automatically).

## One-Command Local Build

```powershell
pnpm run dist:l7:win:x64
```

Or with explicit version / update feed / embedded WSL Linux runtime options:

```powershell
pwsh -NoProfile -File scripts/build-l7-windows.ps1 `
  -Version 0.1.18 `
  -UpdateRepo Bright-Nabarro/L7-code `
  -WslRuntime C:\Users\<user>\.l7\linux-out\t3-0.1.18-linux-x64.tar.gz `
  -OutDir release/desktop
```

Passing `-WslRuntime` (or setting `T3CODE_DESKTOP_WSL_RUNTIME`) embeds `resources/wsl-runtime.tar.gz` + `.sha256` with Linux x64 native bindings (`node-pty`, `@yuuang/ffi-rs-linux-x64-gnu`, etc.) so WSL backends unpack a self-contained Linux runtime on every upgrade instead of falling back to Windows `server.asar`.

## Output Artifacts

Artifacts are written to `release/desktop/`:

- `L7-Code-<version>-x64.exe` — NSIS installer & interactive/silent upgrader
- `L7-Code-<version>-x64.exe.blockmap` — differential update map for `electron-updater`
- `latest.yml` — update manifest read by installed L7 Code clients

## Publishing Updates (Auto-Upgrade)

The installer embeds `resources/app-update.yml` pointing to GitHub Releases of `-UpdateRepo` (default `Bright-Nabarro/L7-code`).

To ship an update to existing Windows installs:

1. Bump the version (`-Version 0.1.19` or update package versions) and run `pnpm run dist:l7:win:x64`.
2. Upload all three files (`L7-Code-<version>-x64.exe`, `L7-Code-<version>-x64.exe.blockmap`, and `latest.yml`) to the latest GitHub Release.
3. Running L7 Code desktop apps automatically detect the new version from `latest.yml`, download only changed blocks via `.blockmap`, and silently upgrade & relaunch when confirmed.

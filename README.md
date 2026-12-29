# L7 Code

Self-hosted coding-agent control plane (Desktop, Web, CLI, and Android) built as an independent, unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), designed to pair natively with **[L7 Connect](https://github.com/Bright-Nabarro/L7-connect)**.

> **Unofficial Fork Notice:** L7 Code is an independent project and is not affiliated with or endorsed by T3 Tools, Inc. Source code remains MIT licensed; see [LICENSE](./LICENSE) and [TRADEMARK.md](./TRADEMARK.md).

## Key Differences from Upstream T3 Code

- **Self-Hosted Multi-Device Control (`L7 Connect`)**: Sign in once with your own `https://connect.example.com` server URL, username, and password — no Clerk, Cloudflare Tunnel, or third-party cloud SaaS required.
- **Single-Domain Routing (`/env/<id>`)**: All machines route through a single HTTPS domain with path prefixes (`X-Forwarded-Prefix`), eliminating wildcard DNS and wildcard TLS certificates.
- **Zero External Host Agent**: The L7 Code host server includes a built-in `l7mux/v1` WebSocket reverse tunnel. Sign in once on a computer and it stays reachable automatically.
- **Unified Local Configuration**: Local Web and Desktop clients share one host configuration (`~/.l7/userdata/l7-connect.json`) and two-switch host permissions:
  - **Allow this machine to be controlled** (inbound tunnel gate)
  - **Allow controlling other machines** (remote device discovery)
- **Side-by-Side Isolation**: Uses its own data directory (`~/.l7`), default port (`3777`), desktop profile (`l7code-v2`), web IndexedDB (`l7code:connection-runtime`), and Android package (`com.l7.code`, scheme `l7code://`), so it never conflicts with an existing vanilla T3 Code installation.

## Quick Start

### 1. Deploy L7 Connect (once, on your server)

Follow the Docker setup in **[L7 Connect](https://github.com/Bright-Nabarro/L7-connect)** to deploy the single-domain control plane and create your account.

### 2. Run L7 Code on Your Computer (Host + Local Web)

- **Windows Installer (recommended)**: Download `L7-Code-<version>-x64.exe` from [**Releases**](https://github.com/Bright-Nabarro/L7-code/releases) to install L7 Code side-by-side with automatic GitHub Release updates (`latest.yml` + `.blockmap`), or build it locally with `pnpm run dist:l7:win:x64` (see [docs/L7_WINDOWS_BUILD.md](./docs/L7_WINDOWS_BUILD.md)).
- **From Source (CLI / Local Web)**:

```bash
pnpm install
pnpm exec vp run --filter @t3tools/web --filter t3 build
node apps/server/dist/bin.mjs
```

Open `http://127.0.0.1:3777`, go to **Settings → Connections → L7 Connect**, and sign in with your L7 Connect server URL and account. Your computer automatically links and opens its built-in reverse tunnel.

### 3. Access from Browser or Android

- **Browser (Hosted Web SPA)**: Open your L7 Connect URL (`https://connect.example.com`) directly in any desktop or mobile browser and sign in.
- **Android App (`com.l7.code`)**:
  - Download the latest signed APK from [**Releases**](https://github.com/Bright-Nabarro/L7-code/releases).
  - Or build locally on your own machine following [docs/L7_ANDROID_BUILD.md](./docs/L7_ANDROID_BUILD.md).
  - After installing, open **Settings → L7 Connect → Sign in** to connect to all online computers under your account.

## Repository Structure & Fork Maintenance

- `main`: Pure upstream mirror of `pingdotgg/t3code` (never modified directly).
- `l7`: Active L7 Code development branch, synced periodically on major upstream releases. See [docs/L7_FORK_SYNC.md](./docs/L7_FORK_SYNC.md).

## Documentation

- [Windows Installer & Auto-Update Guide](./docs/L7_WINDOWS_BUILD.md)
- [Android Local APK Build Guide](./docs/L7_ANDROID_BUILD.md)
- [Upstream Fork Sync Strategy](./docs/L7_FORK_SYNC.md)
- [Upstream User Docs](./docs/README.md)

## License

Source code is licensed under the [MIT License](./LICENSE).

# L7 Code Fork Maintenance & Upstream Sync Guide

## Branch Strategy

- `main`: Pure mirror of `upstream/main` (`pingdotgg/t3code`). Never commit L7 changes directly to `main`.
- `l7`: Active L7 Code branch with minimal-surface self-hosted L7 Connect integration and L7 branding/isolation.

## Intentional Modification Boundaries

1. **Branding & Storage Isolation** (zero conflict with vanilla T3 Code):
   - Default home dir `~/.l7` (overridden by `L7CODE_HOME`, ignoring upstream `T3CODE_HOME`), default port `3777`, Electron userData `l7code-v2` (no `%APPDATA%\t3code` fallback), Web IndexedDB `l7code:connection-runtime`, Mobile package `com.l7.code` / scheme `l7code`.
2. **Single-Domain Path-Prefix Routing**:
   - `packages/shared/src/advertisedEndpoint.ts`
   - `packages/client-runtime/src/environment/endpoint.ts`
   - `packages/client-runtime/src/state/assetUrlMinter.ts`
   - `packages/client-runtime/src/state/assets.ts`
   - `packages/client-runtime/src/webhookAddress.ts`
   - `packages/client-runtime/src/rpc/http.ts`
   - `packages/client-runtime/src/authorization/remote.ts`
   - `apps/server/src/requestUrl.ts` (`X-Forwarded-Prefix`)
   - `apps/server/src/auth/dpop.ts` (`externalRequestUrl`)
3. **Built-in `l7mux/v1` Reverse Tunnel & Unified Host Config**:
   - `apps/server/src/cloud/SelfHostedTunnel.ts`
   - `apps/server/src/cloud/L7ConnectStore.ts`
   - Hooked into `ManagedEndpointRuntime.ts` (`providerKind === "t3_relay"`) and `http.ts` (`/api/l7-connect/*`).
4. **Unified Self-Hosted Auth (Web / Desktop / Mobile)**:
   - `packages/client-runtime/src/relay/selfHostedConnect.ts`
   - `packages/client-runtime/src/relay/managedRelay.ts` (dynamic `relayUrl` resolver)
   - `apps/web/src/cloud/L7ConnectAuthProvider.tsx` & `apps/web/src/components/cloud/L7ConnectDialog.tsx`
   - `apps/mobile/src/features/cloud/L7MobileConnect.tsx`

## Major-Version Upstream Sync Steps

```bash
git fetch upstream
git checkout main && git merge --ff-only upstream/main && git push origin main
git checkout l7 && git merge main
# Resolve any conflicts strictly within the 4 boundary lists above, then run checks & rebuild.
```

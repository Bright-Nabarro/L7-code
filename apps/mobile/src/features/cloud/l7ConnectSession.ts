import {
  l7Login,
  l7Logout,
  l7Refresh,
  ManagedRelay,
  normalizeL7ServerUrl,
  setManagedRelaySession,
  type L7ConnectAuthTokens,
  type L7ConnectUser,
} from "@t3tools/client-runtime/relay";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as Device from "expo-device";
import * as SecureStore from "expo-secure-store";
import { msg } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";

import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { removeCloudEnvironments } from "./cloud-drafts";
import { setL7ConnectRelayUrl } from "./l7ConnectRelayUrl";

const SECURE_STORE_KEY = "l7code.connect.session.v1";
const CLIENT_ID_STORE_KEY = "l7code.connect.clientId.v1";

async function readOrCreateMobileClientId(): Promise<string> {
  try {
    const existing = await SecureStore.getItemAsync(CLIENT_ID_STORE_KEY);
    if (existing && existing.trim().length > 0) return existing.trim();
  } catch {
    // ignore keystore errors on unsupported test runtimes
  }
  const randomPart =
    typeof globalThis.crypto?.randomUUID === "function"
      ? // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- plain async helper outside Effect fibers
        globalThis.crypto.randomUUID()
      : `${nowMillis().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  const generated = `mobile-${randomPart}`;
  try {
    await SecureStore.setItemAsync(CLIENT_ID_STORE_KEY, generated);
  } catch {
    // ignore keystore errors on unsupported test runtimes
  }
  return generated;
}

export interface MobileL7ConnectState {
  readonly hydrated: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly configured: boolean;
  readonly serverUrl: string;
  readonly user: L7ConnectUser | null;
}

function nowMillis(): number {
  return Date.now();
}

let state: MobileL7ConnectState = {
  hydrated: false,
  busy: false,
  error: null,
  configured: false,
  serverUrl: "",
  user: null,
};

let activeAccessToken: string | null = null;
let activeRefreshToken: string | null = null;
let activeExpiresAt = 0;
let refreshInFlight: Promise<string | null> | null = null;

const listeners = new Set<() => void>();

function setState(patch: Partial<MobileL7ConnectState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) {
    listener();
  }
}

async function readStoredSession(): Promise<L7ConnectAuthTokens | null> {
  try {
    const raw = await SecureStore.getItemAsync(SECURE_STORE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const rec = parsed as Record<string, unknown>;
    const user = rec.user as Record<string, unknown> | undefined;
    if (
      typeof rec.serverUrl !== "string" ||
      typeof rec.accessToken !== "string" ||
      typeof rec.refreshToken !== "string" ||
      typeof rec.expiresAt !== "number" ||
      !user ||
      typeof user.id !== "string" ||
      typeof user.username !== "string"
    ) {
      return null;
    }
    return {
      serverUrl: rec.serverUrl,
      accessToken: rec.accessToken,
      refreshToken: rec.refreshToken,
      expiresAt: rec.expiresAt,
      user: {
        id: user.id,
        username: user.username,
        role: typeof user.role === "string" ? user.role : "user",
      },
    };
  } catch {
    return null;
  }
}

async function writeStoredSession(session: L7ConnectAuthTokens | null): Promise<void> {
  try {
    if (session === null) {
      await SecureStore.deleteItemAsync(SECURE_STORE_KEY);
    } else {
      await SecureStore.setItemAsync(SECURE_STORE_KEY, JSON.stringify(session));
    }
  } catch {
    // ignore keystore errors on unsupported test runtimes
  }
}

async function readFreshAccessToken(): Promise<string | null> {
  if (!state.configured || !state.serverUrl) return null;
  if (activeAccessToken && activeExpiresAt > nowMillis() + 45_000) {
    return activeAccessToken;
  }
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      if (!activeRefreshToken) return null;
      const refreshed = await l7Refresh({
        serverUrl: state.serverUrl,
        refreshToken: activeRefreshToken,
      });
      activeAccessToken = refreshed.accessToken;
      activeRefreshToken = refreshed.refreshToken;
      activeExpiresAt = refreshed.expiresAt;
      await writeStoredSession(refreshed);
      setState({ user: refreshed.user, serverUrl: refreshed.serverUrl });
      return activeAccessToken;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

function bindManagedRelay(previousAccountId: string | null = null): void {
  if (state.configured && state.user && state.serverUrl) {
    setL7ConnectRelayUrl(state.serverUrl);
    setManagedRelaySession(appAtomRegistry, {
      accountId: state.user.id,
      readClerkToken: readFreshAccessToken,
    });
    void runAtomCommand(
      appAtomRegistry,
      relayEnvironmentDiscovery.refreshAfterMutation,
      undefined,
      {
        reportFailure: false,
        reportDefect: false,
      },
    );
  } else {
    setManagedRelaySession(appAtomRegistry, null);
    setL7ConnectRelayUrl(null);
    void runAtomCommand(appAtomRegistry, removeCloudEnvironments, previousAccountId, {
      reportFailure: false,
      reportDefect: false,
    });
    void runtime
      .runPromiseExit(
        ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
      )
      .catch(() => undefined);
  }
}

export async function hydrateMobileL7ConnectSession(): Promise<void> {
  const stored = await readStoredSession();
  if (stored) {
    activeAccessToken = stored.accessToken;
    activeRefreshToken = stored.refreshToken;
    activeExpiresAt = stored.expiresAt;
    setState({
      hydrated: true,
      configured: true,
      serverUrl: stored.serverUrl,
      user: stored.user,
      error: null,
    });
    bindManagedRelay();
  } else {
    setState({ hydrated: true, configured: false, user: null });
  }
}

export async function signInMobileL7Connect(input: {
  readonly serverUrl: string;
  readonly username: string;
  readonly password: string;
}): Promise<boolean> {
  const normalized = normalizeL7ServerUrl(input.serverUrl);
  if (!normalized) {
    setState({
      error: msg("Server URL must be a valid https:// URL."),
    });
    return false;
  }
  setState({ busy: true, error: null });
  try {
    const platformOS =
      Platform.OS === "ios" ? "iOS" : Platform.OS === "android" ? "Android" : undefined;
    const model = Device.modelName?.trim() || Device.deviceName?.trim() || "";
    const deviceLabel = [platformOS ?? "Mobile", model].filter(Boolean).join(" · ");
    const clientId = await readOrCreateMobileClientId();
    const session = await l7Login({
      serverUrl: normalized,
      username: input.username,
      password: input.password,
      deviceLabel,
      clientId,
      clientType: "mobile",
      ...(platformOS ? { platformOS } : {}),
    });
    activeAccessToken = session.accessToken;
    activeRefreshToken = session.refreshToken;
    activeExpiresAt = session.expiresAt;
    await writeStoredSession(session);
    setState({
      busy: false,
      error: null,
      configured: true,
      serverUrl: session.serverUrl,
      user: session.user,
    });
    bindManagedRelay();
    return true;
  } catch (error) {
    setState({
      busy: false,
      error: error instanceof Error ? error.message : msg("Could not sign in to L7 Connect."),
    });
    return false;
  }
}

export async function signOutMobileL7Connect(): Promise<void> {
  const previousAccountId = state.user?.id ?? null;
  setState({ busy: true, error: null });
  try {
    if (state.serverUrl && activeRefreshToken) {
      await l7Logout({ serverUrl: state.serverUrl, refreshToken: activeRefreshToken });
    }
    await writeStoredSession(null);
  } finally {
    activeAccessToken = null;
    activeRefreshToken = null;
    activeExpiresAt = 0;
    setState({
      busy: false,
      error: null,
      configured: false,
      user: null,
    });
    bindManagedRelay(previousAccountId);
  }
}

export function clearMobileL7ConnectError(): void {
  if (state.error !== null) {
    setState({ error: null });
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): MobileL7ConnectState {
  return state;
}

export function useMobileL7ConnectState(): MobileL7ConnectState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

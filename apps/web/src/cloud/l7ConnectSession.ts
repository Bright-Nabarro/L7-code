import {
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  l7Login,
  l7Logout,
  l7Refresh,
  ManagedRelay,
  normalizeL7ServerUrl,
  setManagedRelaySession,
  type L7ConnectUser,
} from "@t3tools/client-runtime/relay";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { environmentCatalog } from "../connection/catalog";
import { isElectron } from "../env";
import {
  PrimaryEnvironmentDisabledError,
  resolvePrimaryEnvironmentHttpUrl,
} from "../environments/primary/target";
import { isHostedStaticApp } from "../hostedPairing";
import { isPageInView } from "../lib/documentActivity";
import { runtime } from "../lib/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "../state/presentation";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { relayEnvironmentDiscovery } from "../state/relay";
import { setL7ConnectRelayUrl } from "./l7ConnectRelayUrl";

const HOSTED_STORAGE_KEY = "l7code:connect-session:v1";
const AUTO_CONNECTED_STORAGE_KEY = "l7code:connect-auto-added:v1";
const CLIENT_ID_STORAGE_KEY = "l7code:connect-client-id:v1";
const DISCOVERY_POLL_INTERVAL_MS = 30_000;
const HOST_HYDRATE_INITIAL_RETRY_MS = 1_000;
const HOST_HYDRATE_MAX_RETRY_MS = 15_000;
const HOST_HYDRATE_MAX_ATTEMPTS = 10;
const isPrimaryEnvironmentDisabledError = Schema.is(PrimaryEnvironmentDisabledError);

export type HostHydrateAttemptResult = "hydrated" | "retry" | "stop";

export function resolveHostRefreshFallbackToken(input: {
  readonly status: number;
  readonly activeAccessToken: string | null;
  readonly activeExpiresAt: number;
  readonly nowMs: number;
}): string | null {
  if (input.status === 401) return null;
  return input.activeAccessToken && input.activeExpiresAt > input.nowMs
    ? input.activeAccessToken
    : null;
}

export function createHostHydrateController(deps: {
  readonly attempt: (isCurrent: () => boolean) => Promise<HostHydrateAttemptResult>;
  readonly scheduleTimer: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
  readonly initialRetryMs?: number;
  readonly maxRetryMs?: number;
  readonly maxAttempts?: number;
}) {
  const initialRetryMs = deps.initialRetryMs ?? HOST_HYDRATE_INITIAL_RETRY_MS;
  const maxRetryMs = deps.maxRetryMs ?? HOST_HYDRATE_MAX_RETRY_MS;
  const maxAttempts = deps.maxAttempts ?? HOST_HYDRATE_MAX_ATTEMPTS;

  let generation = 0;
  let settledFromServer = false;
  let lastOutcome: HostHydrateAttemptResult | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryCount = 0;
  let currentRun: Promise<void> | null = null;
  let queuedRun: Promise<void> | null = null;
  let queuedMode: "none" | "if-unsettled" | "explicit" = "none";

  const clearRetry = (): void => {
    if (retryTimer !== null) {
      deps.clearTimer(retryTimer);
      retryTimer = null;
    }
    retryCount = 0;
  };

  const scheduleRetry = (): void => {
    if (settledFromServer || retryTimer !== null || retryCount >= maxAttempts) {
      return;
    }
    const delayMs = Math.min(initialRetryMs * 2 ** retryCount, maxRetryMs);
    retryCount += 1;
    retryTimer = deps.scheduleTimer(() => {
      retryTimer = null;
      if (!settledFromServer) {
        void enqueue("if-unsettled");
      }
    }, delayMs);
  };

  const run = async (): Promise<void> => {
    const capturedGeneration = generation;
    const isCurrent = () => capturedGeneration === generation;
    const outcome = await deps.attempt(isCurrent);
    if (!isCurrent()) return;
    lastOutcome = outcome;
    if (outcome === "hydrated") {
      settledFromServer = true;
      clearRetry();
      return;
    }
    if (outcome === "stop") {
      clearRetry();
      return;
    }
    if (outcome === "retry") {
      scheduleRetry();
    }
  };

  const startRun = (): Promise<void> => {
    const runPromise = run().finally(() => {
      if (currentRun === runPromise) {
        currentRun = null;
      }
    });
    currentRun = runPromise;
    return runPromise;
  };

  const enqueue = (mode: "explicit" | "if-unsettled"): Promise<void> => {
    if (currentRun === null) {
      if (mode === "if-unsettled" && settledFromServer) {
        return Promise.resolve();
      }
      return startRun();
    }
    if (mode === "explicit" || queuedMode === "none") {
      queuedMode = mode;
    }
    if (queuedRun === null) {
      queuedRun = currentRun.then(() => {
        const modeToRun = queuedMode;
        queuedMode = "none";
        queuedRun = null;
        if (modeToRun === "explicit") {
          return startRun();
        }
        if (modeToRun === "if-unsettled" && !settledFromServer && lastOutcome === "retry") {
          return startRun();
        }
        return undefined;
      });
    }
    return queuedRun;
  };

  return {
    hydrate(): Promise<void> {
      return enqueue("explicit");
    },
    onPrimaryEnvironmentReady(): Promise<void> {
      return enqueue("if-unsettled");
    },
    markSettled(): void {
      generation += 1;
      settledFromServer = true;
      lastOutcome = "hydrated";
      queuedMode = "none";
      clearRetry();
    },
    isSettled(): boolean {
      return settledFromServer;
    },
  };
}

function readOrCreateWebClientId(): string {
  try {
    const existing = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY)?.trim();
    if (existing) return existing;
  } catch {
    // ignore storage errors
  }
  const prefix = isElectron ? "desktop" : "web";
  const randomPart =
    typeof globalThis.crypto?.randomUUID === "function"
      ? // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- plain async helper outside Effect fibers
        globalThis.crypto.randomUUID()
      : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  const generated = `${prefix}-${randomPart}`;
  try {
    window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, generated);
  } catch {
    // ignore storage errors
  }
  return generated;
}

interface StoredHostedSession {
  readonly serverUrl: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly user: L7ConnectUser;
}

export interface L7ConnectState {
  readonly mode: "host" | "hosted";
  readonly hydrated: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly configured: boolean;
  readonly serverUrl: string;
  readonly user: L7ConnectUser | null;
  readonly allowControlled: boolean;
  readonly allowControlOthers: boolean;
  readonly linked: boolean;
  readonly tunnelConnected: boolean;
}

function detectMode(): "host" | "hosted" {
  if (isElectron) return "host";
  if (isHostedStaticApp()) return "hosted";
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]") {
      return "host";
    }
  }
  return "hosted";
}

function defaultServerUrl(mode: "host" | "hosted"): string {
  if (mode === "hosted" && typeof window !== "undefined") {
    const origin = normalizeL7ServerUrl(window.location.origin);
    if (origin) return origin;
  }
  return "";
}

function nowMillis(): number {
  return Date.now();
}

const initialMode = detectMode();
let state: L7ConnectState = {
  mode: initialMode,
  hydrated: false,
  busy: false,
  error: null,
  configured: false,
  serverUrl: defaultServerUrl(initialMode),
  user: null,
  allowControlled: true,
  allowControlOthers: true,
  linked: false,
  tunnelConnected: false,
};

let activeAccessToken: string | null = null;
let activeRefreshToken: string | null = null;
let activeExpiresAt = 0;
let refreshInFlight: Promise<string | null> | null = null;
let discoveryPollTimer: ReturnType<typeof setInterval> | null = null;
let discoverySubscriptionStarted = false;
const autoConnectingIds = new Set<EnvironmentId>();

const listeners = new Set<() => void>();

function readAutoConnectedIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(AUTO_CONNECTED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

function writeAutoConnectedIds(ids: ReadonlySet<string>): void {
  if (typeof window === "undefined") return;
  try {
    if (ids.size === 0) {
      window.localStorage.removeItem(AUTO_CONNECTED_STORAGE_KEY);
    } else {
      window.localStorage.setItem(AUTO_CONNECTED_STORAGE_KEY, JSON.stringify([...ids]));
    }
  } catch {
    // ignore storage quota errors
  }
}

function autoConnectDiscoveredEnvironments(): void {
  const allowDiscovery = state.mode === "hosted" || state.allowControlOthers;
  if (!state.configured || !state.user || !state.serverUrl || !allowDiscovery) {
    return;
  }
  const discovery = appAtomRegistry.get(relayEnvironmentDiscovery.stateValueAtom);
  if (discovery.environments.size === 0) {
    return;
  }
  const primaryEnvironmentId = appAtomRegistry.get(primaryEnvironmentIdAtom);
  const existing = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const remembered = readAutoConnectedIds();
  let rememberedChanged = false;

  for (const { environment } of discovery.environments.values()) {
    const envId = environment.environmentId;
    if (envId === primaryEnvironmentId) continue;
    if (existing.has(envId)) {
      if (!remembered.has(envId)) {
        remembered.add(envId);
        rememberedChanged = true;
      }
      continue;
    }
    if (remembered.has(envId) || autoConnectingIds.has(envId)) continue;

    autoConnectingIds.add(envId);
    remembered.add(envId);
    rememberedChanged = true;
    void runAtomCommand(
      appAtomRegistry,
      environmentCatalog.register,
      new RelayConnectionRegistration({
        target: new RelayConnectionTarget({
          environmentId: envId,
          label: environment.label,
        }),
      }),
      { reportFailure: false, reportDefect: false },
    ).finally(() => {
      autoConnectingIds.delete(envId);
    });
  }

  if (rememberedChanged) {
    writeAutoConnectedIds(remembered);
  }
}

function ensureDiscoverySubscription(): void {
  if (discoverySubscriptionStarted) return;
  discoverySubscriptionStarted = true;
  appAtomRegistry.subscribe(relayEnvironmentDiscovery.stateValueAtom, () => {
    autoConnectDiscoveredEnvironments();
  });
  appAtomRegistry.subscribe(primaryEnvironmentIdAtom, () => {
    if (state.mode === "host" && appAtomRegistry.get(primaryEnvironmentIdAtom) !== null) {
      hostHydrateController.onPrimaryEnvironmentReady();
    }
    autoConnectDiscoveredEnvironments();
  });
}

function setDiscoveryPollingEnabled(enabled: boolean): void {
  if (!enabled) {
    if (discoveryPollTimer !== null) {
      clearInterval(discoveryPollTimer);
      discoveryPollTimer = null;
    }
    return;
  }
  if (discoveryPollTimer !== null || typeof window === "undefined") return;
  discoveryPollTimer = setInterval(() => {
    if (!isPageInView(window)) return;
    void runAtomCommand(appAtomRegistry, relayEnvironmentDiscovery.refresh, undefined, {
      reportFailure: false,
      reportDefect: false,
    });
  }, DISCOVERY_POLL_INTERVAL_MS);
}

function setState(patch: Partial<L7ConnectState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) {
    listener();
  }
}

function readHostedStorage(): StoredHostedSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(HOSTED_STORAGE_KEY);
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

function writeHostedStorage(session: StoredHostedSession | null): void {
  if (typeof window === "undefined") return;
  try {
    if (session === null) {
      window.localStorage.removeItem(HOSTED_STORAGE_KEY);
    } else {
      window.localStorage.setItem(HOSTED_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // ignore storage quota errors
  }
}

function localApiUrl(pathname: string): string {
  return resolvePrimaryEnvironmentHttpUrl(pathname);
}

async function readFreshAccessToken(): Promise<string | null> {
  if (!state.configured || !state.serverUrl) return null;
  if (activeAccessToken && activeExpiresAt > nowMillis() + 45_000) {
    return activeAccessToken;
  }
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      if (state.mode === "host") {
        const res = await fetch(localApiUrl("/api/l7-connect/refresh"), { method: "POST" });
        if (!res.ok) {
          return resolveHostRefreshFallbackToken({
            status: res.status,
            activeAccessToken,
            activeExpiresAt,
            nowMs: nowMillis(),
          });
        }
        const data = (await res.json()) as {
          accessToken?: string;
          expiresAt?: number;
          user?: L7ConnectUser;
        };
        if (typeof data.accessToken === "string") {
          activeAccessToken = data.accessToken;
          activeExpiresAt =
            typeof data.expiresAt === "number" ? data.expiresAt : nowMillis() + 600_000;
          if (data.user) setState({ user: data.user });
          return activeAccessToken;
        }
        return null;
      }
      if (!activeRefreshToken) return null;
      const refreshed = await l7Refresh({
        serverUrl: state.serverUrl,
        refreshToken: activeRefreshToken,
      });
      activeAccessToken = refreshed.accessToken;
      activeRefreshToken = refreshed.refreshToken;
      activeExpiresAt = refreshed.expiresAt;
      writeHostedStorage(refreshed);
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

function syncManagedRelayBinding(): void {
  ensureDiscoverySubscription();
  const allowDiscovery = state.mode === "hosted" || state.allowControlOthers;
  if (state.configured && state.user && state.serverUrl && allowDiscovery) {
    setL7ConnectRelayUrl(state.serverUrl);
    setManagedRelaySession(appAtomRegistry, {
      accountId: state.user.id,
      readClerkToken: readFreshAccessToken,
    });
    setDiscoveryPollingEnabled(true);
    void runAtomCommand(
      appAtomRegistry,
      relayEnvironmentDiscovery.refreshAfterMutation,
      undefined,
      {
        reportFailure: false,
        reportDefect: false,
      },
    );
    autoConnectDiscoveredEnvironments();
  } else {
    setDiscoveryPollingEnabled(false);
    writeAutoConnectedIds(new Set());
    setManagedRelaySession(appAtomRegistry, null);
    if (!state.configured) {
      setL7ConnectRelayUrl(null);
    }
    void runAtomCommand(appAtomRegistry, environmentCatalog.removeRelayEnvironments, undefined, {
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

const hostHydrateController = createHostHydrateController({
  attempt: async (isCurrent): Promise<HostHydrateAttemptResult> => {
    ensureDiscoverySubscription();
    try {
      const res = await fetch(localApiUrl("/api/l7-connect/config"), { cache: "no-store" });
      if (!isCurrent()) return "stop";
      if (res.ok) {
        const data = (await res.json()) as {
          configured?: boolean;
          serverUrl?: string | null;
          accessToken?: string | null;
          expiresAt?: number | null;
          user?: L7ConnectUser | null;
          allowControlled?: boolean;
          allowControlOthers?: boolean;
          linked?: boolean;
          tunnelConnected?: boolean;
        };
        if (!isCurrent()) return "stop";
        activeAccessToken = data.accessToken ?? null;
        activeExpiresAt = data.expiresAt ?? 0;
        setState({
          hydrated: true,
          configured: Boolean(data.configured),
          serverUrl: data.serverUrl ?? state.serverUrl,
          user: data.user ?? null,
          allowControlled: data.allowControlled !== false,
          allowControlOthers: data.allowControlOthers !== false,
          linked: Boolean(data.linked),
          tunnelConnected: Boolean(data.tunnelConnected),
          error: null,
        });
        syncManagedRelayBinding();
        return "hydrated";
      }
      setState({ hydrated: true });
      if (res.status >= 500) {
        return "retry";
      }
      return "stop";
    } catch (error) {
      if (!isCurrent()) return "stop";
      // Local host API may still be booting when desktop opens the window; retry until ready.
      setState({ hydrated: true });
      return isPrimaryEnvironmentDisabledError(error) ? "stop" : "retry";
    }
  },
  scheduleTimer: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimer: (timer) => clearTimeout(timer),
});

export async function hydrateL7ConnectSession(): Promise<void> {
  const mode = detectMode();
  setState({ mode });
  if (mode === "host") {
    await hostHydrateController.hydrate();
    return;
  }

  const stored = readHostedStorage();
  if (stored) {
    activeAccessToken = stored.accessToken;
    activeRefreshToken = stored.refreshToken;
    activeExpiresAt = stored.expiresAt;
    setState({
      hydrated: true,
      configured: true,
      serverUrl: stored.serverUrl,
      user: stored.user,
      linked: true,
      tunnelConnected: false,
      error: null,
    });
    syncManagedRelayBinding();
  } else {
    setState({
      hydrated: true,
      configured: false,
      serverUrl: defaultServerUrl("hosted"),
      user: null,
    });
  }
}

export async function signInL7Connect(input: {
  readonly serverUrl: string;
  readonly username: string;
  readonly password: string;
  readonly allowControlled?: boolean;
  readonly allowControlOthers?: boolean;
}): Promise<boolean> {
  const normalized = normalizeL7ServerUrl(input.serverUrl);
  if (!normalized) {
    setState({
      error: msg("Server URL must be a valid https:// URL (or http://localhost for development)."),
    });
    return false;
  }
  setState({ busy: true, error: null });
  try {
    if (state.mode === "host") {
      const res = await fetch(localApiUrl("/api/l7-connect/login"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          serverUrl: normalized,
          username: input.username.trim(),
          password: input.password,
          allowControlled: input.allowControlled !== false,
          allowControlOthers: input.allowControlOthers !== false,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        serverUrl?: string;
        accessToken?: string;
        expiresAt?: number;
        user?: L7ConnectUser;
        allowControlled?: boolean;
        allowControlOthers?: boolean;
        linked?: boolean;
        tunnelConnected?: boolean;
      };
      if (!res.ok || !data.user || !data.accessToken) {
        setState({
          busy: false,
          error: data.error ?? `${msg("Sign in failed")} (${res.status})`,
        });
        return false;
      }
      activeAccessToken = data.accessToken;
      activeExpiresAt = data.expiresAt ?? nowMillis() + 900_000;
      hostHydrateController.markSettled();
      setState({
        busy: false,
        error: null,
        configured: true,
        serverUrl: data.serverUrl ?? normalized,
        user: data.user,
        allowControlled: data.allowControlled !== false,
        allowControlOthers: data.allowControlOthers !== false,
        linked: Boolean(data.linked),
        tunnelConnected: Boolean(data.tunnelConnected),
      });
      syncManagedRelayBinding();
      return true;
    }

    const session = await l7Login({
      serverUrl: normalized,
      username: input.username,
      password: input.password,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- product client label
      deviceLabel: isElectron ? "L7 Code Desktop" : "L7 Code Web",
      clientId: readOrCreateWebClientId(),
      clientType: isElectron ? "desktop" : "web",
    });
    activeAccessToken = session.accessToken;
    activeRefreshToken = session.refreshToken;
    activeExpiresAt = session.expiresAt;
    writeHostedStorage(session);
    setState({
      busy: false,
      error: null,
      configured: true,
      serverUrl: session.serverUrl,
      user: session.user,
      linked: true,
    });
    syncManagedRelayBinding();
    return true;
  } catch (error) {
    setState({
      busy: false,
      error: error instanceof Error ? error.message : msg("Could not sign in to L7 Connect."),
    });
    return false;
  }
}

export async function updateL7ConnectPolicy(patch: {
  readonly allowControlled?: boolean;
  readonly allowControlOthers?: boolean;
}): Promise<void> {
  if (state.mode !== "host" || !state.configured) return;
  setState({ busy: true, error: null });
  try {
    const res = await fetch(localApiUrl("/api/l7-connect/policy"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    const data = (await res.json().catch(() => ({}))) as {
      allowControlled?: boolean;
      allowControlOthers?: boolean;
      error?: string;
    };
    if (!res.ok) {
      setState({
        busy: false,
        error: data.error ?? `${msg("Failed to update policy")} (${res.status})`,
      });
      return;
    }
    setState({
      busy: false,
      allowControlled: data.allowControlled ?? state.allowControlled,
      allowControlOthers: data.allowControlOthers ?? state.allowControlOthers,
    });
    syncManagedRelayBinding();
  } catch (error) {
    setState({
      busy: false,
      error: error instanceof Error ? error.message : msg("Failed to update policy."),
    });
  }
}

export async function signOutL7Connect(): Promise<void> {
  setState({ busy: true, error: null });
  try {
    if (state.mode === "host") {
      hostHydrateController.markSettled();
      await fetch(localApiUrl("/api/l7-connect/logout"), { method: "POST" }).catch(() => undefined);
    } else if (state.serverUrl && activeRefreshToken) {
      await l7Logout({ serverUrl: state.serverUrl, refreshToken: activeRefreshToken });
      writeHostedStorage(null);
    }
  } finally {
    activeAccessToken = null;
    activeRefreshToken = null;
    activeExpiresAt = 0;
    setState({
      busy: false,
      error: null,
      configured: false,
      user: null,
      linked: false,
      tunnelConnected: false,
      serverUrl: state.mode === "hosted" ? defaultServerUrl("hosted") : state.serverUrl,
    });
    syncManagedRelayBinding();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): L7ConnectState {
  return state;
}

export function useL7ConnectState(): L7ConnectState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

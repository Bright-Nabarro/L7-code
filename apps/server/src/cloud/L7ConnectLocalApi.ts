import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { DESKTOP_RENDERER_ORIGINS } from "../httpCors.ts";
import * as CloudLink from "./CloudLink.ts";
import { getActiveSelfHostedTunnel } from "./SelfHostedTunnel.ts";

const L7ConnectUserSchema = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  role: Schema.String,
});

const L7ConnectStoredConfigSchema = Schema.Struct({
  serverUrl: Schema.String,
  accessToken: Schema.String,
  refreshToken: Schema.String,
  expiresAt: Schema.Number,
  user: L7ConnectUserSchema,
  allowControlled: Schema.Boolean,
  allowControlOthers: Schema.Boolean,
});
export type L7ConnectStoredConfig = typeof L7ConnectStoredConfigSchema.Type;

const decodeStoredConfig = Schema.decodeEffect(Schema.fromJsonString(L7ConnectStoredConfigSchema));
const encodeStoredConfig = Schema.encodeEffect(Schema.fromJsonString(L7ConnectStoredConfigSchema));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const LoginBodySchema = Schema.fromJsonString(
  Schema.Struct({
    serverUrl: Schema.optional(Schema.String),
    username: Schema.optional(Schema.String),
    password: Schema.optional(Schema.String),
    allowControlled: Schema.optional(Schema.Boolean),
    allowControlOthers: Schema.optional(Schema.Boolean),
  }),
);

const PolicyBodySchema = Schema.fromJsonString(
  Schema.Struct({
    allowControlled: Schema.optional(Schema.Boolean),
    allowControlOthers: Schema.optional(Schema.Boolean),
  }),
);

const AuthResponseSchema = Schema.fromJsonString(
  Schema.Struct({
    access_token: Schema.optional(Schema.String),
    refresh_token: Schema.optional(Schema.String),
    expires_in: Schema.optional(Schema.Number),
    user: Schema.optional(L7ConnectUserSchema),
    error: Schema.optional(Schema.String),
  }),
);

const ChallengeResponseSchema = Schema.fromJsonString(
  Schema.Struct({
    challenge: Schema.optional(Schema.String),
  }),
);

const LinkResponseSchema = Schema.fromJsonString(
  Schema.Struct({
    ok: Schema.optional(Schema.Boolean),
    cloudUserId: Schema.optional(Schema.String),
    relayIssuer: Schema.optional(Schema.String),
    environmentCredential: Schema.optional(Schema.String),
    cloudMintPublicKey: Schema.optional(Schema.String),
    endpointRuntime: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          providerKind: Schema.Literal("t3_relay"),
          connectorToken: Schema.String,
          tunnelId: Schema.optional(Schema.String),
          tunnelName: Schema.optional(Schema.String),
        }),
      ),
    ),
  }),
);

const decodeLoginBody = Schema.decodeEffect(LoginBodySchema);
const decodePolicyBody = Schema.decodeEffect(PolicyBodySchema);
const decodeAuthResponse = Schema.decodeEffect(AuthResponseSchema);
const decodeChallengeResponse = Schema.decodeEffect(ChallengeResponseSchema);
const decodeLinkResponse = Schema.decodeEffect(LinkResponseSchema);

const CONFIG_FILE_NAME = "l7-connect.json";
const REFRESH_SKEW_MS = 45_000;
const DEFAULT_TRUSTED_LOCAL_ORIGINS: ReadonlySet<string> = new Set(DESKTOP_RENDERER_ORIGINS);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

let writeTmpSequence = 0;
const refreshSemaphore = Semaphore.makeUnsafe(1);

const readStoredConfig = Effect.fn("L7ConnectLocalApi.readStoredConfig")(function* (
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const raw = yield* fs.readFileString(path.join(stateDir, CONFIG_FILE_NAME));
  return yield* decodeStoredConfig(raw);
}, Effect.option);

const writeStoredConfig = Effect.fn("L7ConnectLocalApi.writeStoredConfig")(
  function* (stateDir: string, config: L7ConnectStoredConfig | null) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const filePath = path.join(stateDir, CONFIG_FILE_NAME);
    if (config === null) {
      yield* fs.remove(filePath, { force: true });
      return;
    }
    yield* fs.makeDirectory(stateDir, { recursive: true });
    const nowMs = yield* Clock.currentTimeMillis;
    writeTmpSequence += 1;
    const tmpPath = `${filePath}.tmp-${process.pid}-${nowMs}-${writeTmpSequence}`;
    const encoded = yield* encodeStoredConfig(config);
    yield* fs.writeFileString(tmpPath, encoded);
    yield* fs.chmod(tmpPath, 0o600).pipe(Effect.ignore);
    yield* fs.rename(tmpPath, filePath);
  },
  (effect) => Effect.ignore(effect),
);

export function buildTrustedLocalOrigins(config?: {
  readonly devUrl?: URL | undefined;
  readonly devAllowedOrigins?: ReadonlyArray<string>;
}): ReadonlySet<string> {
  const trusted = new Set<string>(DESKTOP_RENDERER_ORIGINS);
  if (config?.devUrl) {
    trusted.add(config.devUrl.origin);
  }
  for (const origin of config?.devAllowedOrigins ?? []) {
    trusted.add(origin);
  }
  return trusted;
}

function isSameHostLoopbackOrigin(origin: string, hostHeader: string | undefined): boolean {
  const requestHost = hostHeader?.split(",")[0]?.trim().toLowerCase() ?? "";
  if (requestHost === "") return false;
  try {
    const parsed = new URL(origin);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== "http:" && protocol !== "https:") return false;
    if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return parsed.host.toLowerCase() === requestHost;
  } catch {
    return false;
  }
}

function isAllowedSecFetchSite(secFetchSite: string | undefined): boolean {
  return (
    secFetchSite === undefined ||
    secFetchSite === "" ||
    secFetchSite === "same-origin" ||
    secFetchSite === "none"
  );
}

export function isDirectLocalRequest(
  request: HttpServerRequest.HttpServerRequest,
  trustedOrigins: ReadonlySet<string> = DEFAULT_TRUSTED_LOCAL_ORIGINS,
): boolean {
  if (
    request.headers["x-forwarded-prefix"] !== undefined ||
    request.headers["x-forwarded-for"] !== undefined ||
    request.headers["forwarded"] !== undefined ||
    request.headers["cf-ray"] !== undefined
  ) {
    return false;
  }
  const src = request.source as
    | { readonly socket?: { readonly remoteAddress?: string }; readonly remoteAddress?: string }
    | undefined;
  const remote = src?.socket?.remoteAddress ?? src?.remoteAddress ?? "";
  if (remote !== "127.0.0.1" && remote !== "::1" && remote !== "::ffff:127.0.0.1") {
    return false;
  }
  const origin = request.headers["origin"];
  const secFetchSite =
    typeof request.headers["sec-fetch-site"] === "string"
      ? request.headers["sec-fetch-site"]
      : undefined;
  if (typeof origin === "string" && origin !== "") {
    if (trustedOrigins.has(origin)) {
      return true;
    }
    return (
      isAllowedSecFetchSite(secFetchSite) &&
      isSameHostLoopbackOrigin(
        origin,
        typeof request.headers["host"] === "string" ? request.headers["host"] : undefined,
      )
    );
  }
  return isAllowedSecFetchSite(secFetchSite);
}

function hasJsonContentType(request: HttpServerRequest.HttpServerRequest): boolean {
  const ct = request.headers["content-type"];
  return typeof ct === "string" && ct.toLowerCase().includes("application/json");
}

function jsonResponse(body: unknown, status = 200) {
  return HttpServerResponse.text(encodeUnknownJson(body), {
    status,
    contentType: "application/json; charset=utf-8",
    headers: {
      "cache-control": "no-store",
      pragma: "no-cache",
    },
  });
}

const postJson = Effect.fn("L7ConnectLocalApi.postJson")(
  function* (
    url: string,
    body: unknown,
    options?: { readonly method?: "POST" | "PATCH"; readonly bearer?: string },
  ) {
    const client = yield* HttpClient.HttpClient;
    const baseReq =
      options?.method === "PATCH" ? HttpClientRequest.patch(url) : HttpClientRequest.post(url);
    const withAuth = options?.bearer
      ? HttpClientRequest.bearerToken(baseReq, options.bearer)
      : baseReq;
    const req = HttpClientRequest.bodyText(withAuth, encodeUnknownJson(body), "application/json");
    const resp = yield* client.execute(req);
    const text = yield* resp.text;
    return { status: resp.status, ok: resp.status >= 200 && resp.status < 300, text };
  },
  Effect.scoped,
  Effect.option,
);

export type RefreshStoredSessionResult =
  | { readonly _tag: "ok"; readonly config: L7ConnectStoredConfig }
  | { readonly _tag: "not_signed_in" }
  | { readonly _tag: "expired" };

export function makeSingleFlightSessionRefresher<R1, R2, R3>(deps: {
  readonly semaphore: Semaphore.Semaphore;
  readonly readStored: () => Effect.Effect<Option.Option<L7ConnectStoredConfig>, never, R1>;
  readonly writeStored: (config: L7ConnectStoredConfig) => Effect.Effect<void, never, R2>;
  readonly refreshRemote: (stored: L7ConnectStoredConfig) => Effect.Effect<
    Option.Option<{
      readonly accessToken: string;
      readonly refreshToken: string;
      readonly expiresInSec: number;
      readonly user?: typeof L7ConnectUserSchema.Type;
    }>,
    never,
    R3
  >;
  readonly skewMs?: number;
}) {
  const skewMs = deps.skewMs ?? REFRESH_SKEW_MS;
  return (): Effect.Effect<RefreshStoredSessionResult, never, R1 | R2 | R3> =>
    deps.semaphore.withPermits(1)(
      Effect.gen(function* () {
        const storedOpt = yield* deps.readStored();
        if (Option.isNone(storedOpt)) {
          return { _tag: "not_signed_in" } as const;
        }
        const stored = storedOpt.value;
        const nowMs = yield* Clock.currentTimeMillis;
        if (stored.expiresAt > nowMs + skewMs) {
          return { _tag: "ok", config: stored } as const;
        }
        const refreshedOpt = yield* deps.refreshRemote(stored);
        if (Option.isNone(refreshedOpt)) {
          return { _tag: "expired" } as const;
        }
        const refreshedAtMs = yield* Clock.currentTimeMillis;
        const next: L7ConnectStoredConfig = {
          ...stored,
          accessToken: refreshedOpt.value.accessToken,
          refreshToken: refreshedOpt.value.refreshToken,
          expiresAt: refreshedAtMs + refreshedOpt.value.expiresInSec * 1000,
          user: refreshedOpt.value.user ?? stored.user,
        };
        yield* deps.writeStored(next);
        return { _tag: "ok", config: next } as const;
      }),
    );
}

const refreshRemoteSession = Effect.fn("L7ConnectLocalApi.refreshRemoteSession")(function* (
  stored: L7ConnectStoredConfig,
) {
  const refreshResOpt = yield* postJson(`${stored.serverUrl}/v1/auth/refresh`, {
    refresh_token: stored.refreshToken,
  });
  const refreshJson = Option.isSome(refreshResOpt)
    ? Option.getOrUndefined(yield* decodeAuthResponse(refreshResOpt.value.text).pipe(Effect.option))
    : undefined;
  if (
    Option.isNone(refreshResOpt) ||
    !refreshResOpt.value.ok ||
    !refreshJson?.access_token ||
    !refreshJson.refresh_token
  ) {
    return Option.none();
  }
  return Option.some({
    accessToken: refreshJson.access_token,
    refreshToken: refreshJson.refresh_token,
    expiresInSec: refreshJson.expires_in ?? 900,
    ...(refreshJson.user ? { user: refreshJson.user } : {}),
  });
});

const refreshStoredSession = Effect.fn("L7ConnectLocalApi.refreshStoredSession")(function* (
  stateDir: string,
) {
  const refresh = makeSingleFlightSessionRefresher({
    semaphore: refreshSemaphore,
    readStored: () => readStoredConfig(stateDir),
    writeStored: (next) => writeStoredConfig(stateDir, next),
    refreshRemote: refreshRemoteSession,
  });
  return yield* refresh();
});

const ensureFreshStoredSession = Effect.fn("L7ConnectLocalApi.ensureFreshStoredSession")(function* (
  stateDir: string,
  fallback: L7ConnectStoredConfig,
) {
  const refreshed = yield* refreshStoredSession(stateDir);
  return refreshed._tag === "ok" ? refreshed.config : fallback;
});

export const layer = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/api/l7-connect/config",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const config = yield* ServerConfig.ServerConfig;
      if (!isDirectLocalRequest(request, buildTrustedLocalOrigins(config))) {
        return jsonResponse({ error: "local loopback access required" }, 403);
      }
      const cloudLink = yield* CloudLink.CloudLink;
      const storedOpt = yield* readStoredConfig(config.stateDir);
      const stored = Option.getOrNull(storedOpt);
      const linkState = yield* cloudLink.linkState().pipe(Effect.option);
      const tunnel = getActiveSelfHostedTunnel();
      return jsonResponse({
        configured: stored !== null,
        serverUrl: stored?.serverUrl ?? null,
        accessToken: stored?.accessToken ?? null,
        expiresAt: stored?.expiresAt ?? null,
        user: stored?.user ?? null,
        allowControlled: stored?.allowControlled ?? true,
        allowControlOthers: stored?.allowControlOthers ?? true,
        linked: Option.isSome(linkState) && linkState.value.linked,
        tunnelConnected: tunnel?.isConnected() ?? false,
      });
    }),
  ),

  HttpRouter.add(
    "POST",
    "/api/l7-connect/login",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const config = yield* ServerConfig.ServerConfig;
      if (!isDirectLocalRequest(request, buildTrustedLocalOrigins(config))) {
        return jsonResponse({ error: "local loopback access required" }, 403);
      }
      if (!hasJsonContentType(request)) {
        return jsonResponse({ error: "application/json content-type required" }, 415);
      }
      const bodyText = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
      const payloadOpt = yield* decodeLoginBody(bodyText).pipe(Effect.option);
      if (Option.isNone(payloadOpt)) {
        return jsonResponse({ error: "invalid JSON body" }, 400);
      }
      const payload = payloadOpt.value;
      const normalizedUrl = normalizeSecureRelayUrl(payload.serverUrl ?? "");
      if (!normalizedUrl) {
        return jsonResponse(
          { error: "Server URL must be a valid https:// URL (or http://localhost for dev)." },
          400,
        );
      }
      const username = (payload.username ?? "").trim();
      const password = payload.password ?? "";
      if (!username || !password) {
        return jsonResponse({ error: "username and password are required" }, 400);
      }
      const allowControlled = payload.allowControlled !== false;
      const allowControlOthers = payload.allowControlOthers !== false;

      const hostName = (yield* HostProcess.Hostname).trim();
      const rawPlatform = yield* HostProcess.Platform;
      const serverEnv = yield* ServerEnvironment.ServerEnvironment;
      const envId = yield* serverEnv.getEnvironmentId;
      const platformOS =
        rawPlatform === "win32" ? "Windows" : rawPlatform === "darwin" ? "macOS" : "Linux";
      const loginResOpt = yield* postJson(`${normalizedUrl}/v1/auth/login`, {
        username,
        password,
        device_label: hostName ? `L7 Host · ${hostName}` : "L7 Code Host",
        client_id: `host:${envId}`,
        client_type: "host",
        platform_os: platformOS,
      });
      if (Option.isNone(loginResOpt)) {
        return jsonResponse({ error: `Could not reach ${normalizedUrl}` }, 502);
      }
      const loginRes = loginResOpt.value;
      const loginJsonOpt = yield* decodeAuthResponse(loginRes.text).pipe(Effect.option);
      const loginJson = Option.getOrUndefined(loginJsonOpt);
      if (!loginRes.ok || !loginJson?.access_token || !loginJson.refresh_token || !loginJson.user) {
        return jsonResponse(
          { error: loginJson?.error ?? `Sign in failed (${loginRes.status})` },
          loginRes.status === 401 ? 401 : 400,
        );
      }

      const nowMs = yield* Clock.currentTimeMillis;
      const stored: L7ConnectStoredConfig = {
        serverUrl: normalizedUrl,
        accessToken: loginJson.access_token,
        refreshToken: loginJson.refresh_token,
        expiresAt: nowMs + (loginJson.expires_in ?? 900) * 1000,
        user: loginJson.user,
        allowControlled,
        allowControlOthers,
      };
      yield* writeStoredConfig(config.stateDir, stored);

      const cloudLink = yield* CloudLink.CloudLink;
      const httpServer = yield* HttpServer.HttpServer;
      const addr = httpServer.address;
      const localPort = typeof addr === "object" && "port" in addr ? addr.port : config.port;
      const localHost = "127.0.0.1";

      const chResOpt = yield* postJson(
        `${normalizedUrl}/v1/client/environment-link-challenges`,
        {
          notificationsEnabled: false,
          liveActivitiesEnabled: false,
          managedTunnelsEnabled: true,
        },
        { bearer: stored.accessToken },
      );
      const chJson = Option.isSome(chResOpt)
        ? Option.getOrUndefined(
            yield* decodeChallengeResponse(chResOpt.value.text).pipe(Effect.option),
          )
        : undefined;
      if (Option.isNone(chResOpt) || !chResOpt.value.ok || !chJson?.challenge) {
        return jsonResponse(
          { error: "Failed to request host link challenge from L7 Connect." },
          502,
        );
      }

      const endpointHttp = `${normalizedUrl}/env/${encodeURIComponent(envId)}`;
      const endpointWs = endpointHttp.replace(/^http/u, "ws");
      const proofRes = yield* cloudLink
        .linkProof({
          challenge: chJson.challenge,
          relayIssuer: normalizedUrl,
          endpoint: {
            httpBaseUrl: endpointHttp,
            wsBaseUrl: endpointWs,
            providerKind: "t3_relay",
          },
          origin: {
            localHttpHost: localHost,
            localHttpPort: localPort,
          },
        })
        .pipe(Effect.result);
      if (Result.isFailure(proofRes)) {
        return jsonResponse(
          { error: `Failed to sign host link proof: ${proofRes.failure.message}` },
          500,
        );
      }

      const linkResOpt = yield* postJson(
        `${normalizedUrl}/v1/client/environment-links`,
        {
          proof: proofRes.success,
          notificationsEnabled: false,
          liveActivitiesEnabled: false,
          managedTunnelsEnabled: true,
          allowControlled,
          allowControlOthers,
        },
        { bearer: stored.accessToken },
      );
      const linkJson = Option.isSome(linkResOpt)
        ? Option.getOrUndefined(
            yield* decodeLinkResponse(linkResOpt.value.text).pipe(Effect.option),
          )
        : undefined;
      if (
        Option.isNone(linkResOpt) ||
        !linkResOpt.value.ok ||
        !linkJson?.cloudUserId ||
        !linkJson.environmentCredential ||
        !linkJson.cloudMintPublicKey
      ) {
        return jsonResponse(
          {
            error: `Failed to link host with L7 Connect (${Option.isSome(linkResOpt) ? linkResOpt.value.status : "network"}).`,
          },
          502,
        );
      }

      const applied = yield* cloudLink
        .applyRelayConfig({
          relayUrl: normalizedUrl,
          relayIssuer: linkJson.relayIssuer ?? normalizedUrl,
          cloudUserId: linkJson.cloudUserId,
          environmentCredential: linkJson.environmentCredential,
          cloudMintPublicKey: linkJson.cloudMintPublicKey,
          endpointRuntime: linkJson.endpointRuntime ?? null,
        })
        .pipe(Effect.result);

      if (Result.isFailure(applied)) {
        return jsonResponse(
          { error: `Failed to activate built-in L7 tunnel: ${applied.failure.message}` },
          500,
        );
      }

      getActiveSelfHostedTunnel()?.setPolicy({ allowControlled, allowControlOthers });
      return jsonResponse({
        ok: true,
        configured: true,
        serverUrl: stored.serverUrl,
        accessToken: stored.accessToken,
        expiresAt: stored.expiresAt,
        user: stored.user,
        allowControlled,
        allowControlOthers,
        linked: true,
        tunnelConnected: getActiveSelfHostedTunnel()?.isConnected() ?? true,
      });
    }),
  ),

  HttpRouter.add(
    "POST",
    "/api/l7-connect/refresh",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const config = yield* ServerConfig.ServerConfig;
      if (!isDirectLocalRequest(request, buildTrustedLocalOrigins(config))) {
        return jsonResponse({ error: "local loopback access required" }, 403);
      }
      const refreshed = yield* refreshStoredSession(config.stateDir);
      if (refreshed._tag === "not_signed_in") {
        return jsonResponse({ error: "not signed in" }, 401);
      }
      if (refreshed._tag === "expired") {
        return jsonResponse({ error: "session expired" }, 401);
      }
      const next = refreshed.config;
      return jsonResponse({
        accessToken: next.accessToken,
        expiresAt: next.expiresAt,
        user: next.user,
        serverUrl: next.serverUrl,
      });
    }),
  ),

  HttpRouter.add(
    "POST",
    "/api/l7-connect/policy",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const config = yield* ServerConfig.ServerConfig;
      if (!isDirectLocalRequest(request, buildTrustedLocalOrigins(config))) {
        return jsonResponse({ error: "local loopback access required" }, 403);
      }
      if (!hasJsonContentType(request)) {
        return jsonResponse({ error: "application/json content-type required" }, 415);
      }
      const bodyText = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
      const payloadOpt = yield* decodePolicyBody(bodyText).pipe(Effect.option);
      if (Option.isNone(payloadOpt)) {
        return jsonResponse({ error: "invalid json" }, 400);
      }
      const storedOpt = yield* readStoredConfig(config.stateDir);
      if (Option.isNone(storedOpt)) {
        return jsonResponse({ error: "not signed in" }, 401);
      }
      const stored = storedOpt.value;
      const next: L7ConnectStoredConfig = {
        ...stored,
        allowControlled:
          payloadOpt.value.allowControlled !== undefined
            ? payloadOpt.value.allowControlled
            : stored.allowControlled,
        allowControlOthers:
          payloadOpt.value.allowControlOthers !== undefined
            ? payloadOpt.value.allowControlOthers
            : stored.allowControlOthers,
      };
      yield* writeStoredConfig(config.stateDir, next);
      getActiveSelfHostedTunnel()?.setPolicy({
        allowControlled: next.allowControlled,
        allowControlOthers: next.allowControlOthers,
      });

      const serverEnv = yield* ServerEnvironment.ServerEnvironment;
      const envId = yield* serverEnv.getEnvironmentId;
      const activeSession = yield* ensureFreshStoredSession(config.stateDir, next);
      const patchResOpt = yield* postJson(
        `${activeSession.serverUrl}/v1/l7/environments/${encodeURIComponent(envId)}/policy`,
        {
          allow_controlled: activeSession.allowControlled,
          allow_control_others: activeSession.allowControlOthers,
        },
        { method: "PATCH", bearer: activeSession.accessToken },
      );
      if (Option.isNone(patchResOpt) || !patchResOpt.value.ok) {
        yield* writeStoredConfig(config.stateDir, stored);
        getActiveSelfHostedTunnel()?.setPolicy({
          allowControlled: stored.allowControlled,
          allowControlOthers: stored.allowControlOthers,
        });
        return jsonResponse(
          {
            error: `Failed to sync policy with L7 Connect (${Option.isSome(patchResOpt) ? patchResOpt.value.status : "network"})`,
          },
          502,
        );
      }
      return jsonResponse({
        ok: true,
        allowControlled: activeSession.allowControlled,
        allowControlOthers: activeSession.allowControlOthers,
      });
    }),
  ),

  HttpRouter.add(
    "POST",
    "/api/l7-connect/logout",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const config = yield* ServerConfig.ServerConfig;
      if (!isDirectLocalRequest(request, buildTrustedLocalOrigins(config))) {
        return jsonResponse({ error: "local loopback access required" }, 403);
      }
      const cloudLink = yield* CloudLink.CloudLink;
      const storedOpt = yield* readStoredConfig(config.stateDir);
      if (Option.isSome(storedOpt)) {
        yield* postJson(`${storedOpt.value.serverUrl}/v1/auth/logout`, {
          refresh_token: storedOpt.value.refreshToken,
        });
      }
      yield* cloudLink.unlink().pipe(Effect.ignore);
      yield* writeStoredConfig(config.stateDir, null);
      return jsonResponse({ ok: true });
    }),
  ),
);

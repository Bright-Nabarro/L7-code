import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Schema from "effect/Schema";

export interface L7ConnectUser {
  readonly id: string;
  readonly username: string;
  readonly role: string;
}

export interface L7ConnectAuthTokens {
  readonly serverUrl: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly user: L7ConnectUser;
}

export interface L7ConnectEnvironmentInfo {
  readonly environment_id: string;
  readonly label: string;
  readonly online: boolean;
  readonly allow_controlled_server: boolean;
  readonly allow_control_others_server: boolean;
  readonly allow_controlled_local: boolean;
  readonly allow_control_others_local: boolean;
  readonly effective_allow_controlled: boolean;
  readonly effective_allow_control_others: boolean;
  readonly last_seen_at: string;
}

export class L7ConnectRequestError extends Schema.TaggedError<L7ConnectRequestError>()(
  "L7ConnectRequestError",
  {
    message: Schema.String,
    status: Schema.Number,
    code: Schema.optional(Schema.String),
  },
) {}

function currentEpochMillis(): number {
  // oxlint-disable-next-line effecttsgo/global-date -- plain async helper shared with React and React Native callers outside Effect fibers
  return Date.now();
}

export function normalizeL7ServerUrl(raw: string): string | null {
  return normalizeSecureRelayUrl(raw.trim());
}

async function readJsonSafe(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await response.json();
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseUser(value: unknown): L7ConnectUser | null {
  if (typeof value !== "object" || value === null) return null;
  const rec = value as Record<string, unknown>;
  if (typeof rec.id !== "string" || typeof rec.username !== "string") return null;
  return {
    id: rec.id,
    username: rec.username,
    role: typeof rec.role === "string" ? rec.role : "user",
  };
}

export async function l7Login(input: {
  readonly serverUrl: string;
  readonly username: string;
  readonly password: string;
  readonly deviceLabel?: string;
  readonly clientId?: string;
  readonly clientType?: string;
  readonly platformOS?: string;
  readonly fetchImpl?: typeof globalThis.fetch;
}): Promise<L7ConnectAuthTokens> {
  const normalized = normalizeL7ServerUrl(input.serverUrl);
  if (!normalized) {
    throw new L7ConnectRequestError({
      message: "Server URL must be a valid https:// URL (or http://localhost for development).",
      status: 400,
      code: "invalid_server_url",
    });
  }
  const fetcher = input.fetchImpl ?? globalThis.fetch;
  const response = await fetcher(`${normalized}/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: input.username.trim(),
      password: input.password,
      device_label: input.deviceLabel ?? "L7 Client",
      ...(input.clientId ? { client_id: input.clientId } : {}),
      ...(input.clientType ? { client_type: input.clientType } : {}),
      ...(input.platformOS ? { platform_os: input.platformOS } : {}),
    }),
  });
  const data = await readJsonSafe(response);
  const user = parseUser(data.user);
  if (
    !response.ok ||
    typeof data.access_token !== "string" ||
    typeof data.refresh_token !== "string" ||
    !user
  ) {
    throw new L7ConnectRequestError({
      message: typeof data.error === "string" ? data.error : `Sign in failed (${response.status})`,
      status: response.status,
      ...(typeof data.code === "string" ? { code: data.code } : {}),
    });
  }
  const expiresIn = typeof data.expires_in === "number" ? data.expires_in : 900;
  return {
    serverUrl: normalized,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: currentEpochMillis() + expiresIn * 1000,
    user,
  };
}

export async function l7Refresh(input: {
  readonly serverUrl: string;
  readonly refreshToken: string;
  readonly fetchImpl?: typeof globalThis.fetch;
}): Promise<L7ConnectAuthTokens> {
  const normalized = normalizeL7ServerUrl(input.serverUrl);
  if (!normalized) {
    throw new L7ConnectRequestError({
      message: "Invalid server URL",
      status: 400,
      code: "invalid_server_url",
    });
  }
  const fetcher = input.fetchImpl ?? globalThis.fetch;
  const response = await fetcher(`${normalized}/v1/auth/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh_token: input.refreshToken }),
  });
  const data = await readJsonSafe(response);
  const user = parseUser(data.user);
  if (
    !response.ok ||
    typeof data.access_token !== "string" ||
    typeof data.refresh_token !== "string" ||
    !user
  ) {
    throw new L7ConnectRequestError({
      message: typeof data.error === "string" ? data.error : `Refresh failed (${response.status})`,
      status: response.status,
      ...(typeof data.code === "string" ? { code: data.code } : {}),
    });
  }
  const expiresIn = typeof data.expires_in === "number" ? data.expires_in : 900;
  return {
    serverUrl: normalized,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: currentEpochMillis() + expiresIn * 1000,
    user,
  };
}

export async function l7Logout(input: {
  readonly serverUrl: string;
  readonly refreshToken: string;
  readonly fetchImpl?: typeof globalThis.fetch;
}): Promise<void> {
  const normalized = normalizeL7ServerUrl(input.serverUrl);
  if (!normalized) return;
  const fetcher = input.fetchImpl ?? globalThis.fetch;
  try {
    await fetcher(`${normalized}/v1/auth/logout`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: input.refreshToken }),
    });
  } catch {
    // ignore network failures on sign-out
  }
}

export async function l7ListEnvironments(input: {
  readonly serverUrl: string;
  readonly accessToken: string;
  readonly fetchImpl?: typeof globalThis.fetch;
}): Promise<ReadonlyArray<L7ConnectEnvironmentInfo>> {
  const normalized = normalizeL7ServerUrl(input.serverUrl);
  if (!normalized) return [];
  const fetcher = input.fetchImpl ?? globalThis.fetch;
  const response = await fetcher(`${normalized}/v1/l7/environments`, {
    headers: { authorization: `Bearer ${input.accessToken}` },
  });
  if (!response.ok) {
    throw new L7ConnectRequestError({
      message: `Failed to load environments (${response.status})`,
      status: response.status,
    });
  }
  const data = await readJsonSafe(response);
  return Array.isArray(data.environments)
    ? (data.environments as ReadonlyArray<L7ConnectEnvironmentInfo>)
    : [];
}

export async function l7UpdateEnvironmentPolicy(input: {
  readonly serverUrl: string;
  readonly accessToken: string;
  readonly environmentId: string;
  readonly allowControlled?: boolean;
  readonly allowControlOthers?: boolean;
  readonly fetchImpl?: typeof globalThis.fetch;
}): Promise<void> {
  const normalized = normalizeL7ServerUrl(input.serverUrl);
  if (!normalized) return;
  const fetcher = input.fetchImpl ?? globalThis.fetch;
  const response = await fetcher(
    `${normalized}/v1/l7/environments/${encodeURIComponent(input.environmentId)}/policy`,
    {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${input.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        ...(input.allowControlled !== undefined ? { allow_controlled: input.allowControlled } : {}),
        ...(input.allowControlOthers !== undefined
          ? { allow_control_others: input.allowControlOthers }
          : {}),
      }),
    },
  );
  if (!response.ok) {
    const data = await readJsonSafe(response);
    throw new L7ConnectRequestError({
      message:
        typeof data.error === "string" ? data.error : `Policy update failed (${response.status})`,
      status: response.status,
    });
  }
}

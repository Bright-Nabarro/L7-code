/* oxlint-disable effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- plain callbacks both mobile clients run outside an Effect runtime */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

// When the mobile clients ask for a rating, and when they offer a newer store release.

export type StorePlatform = "ios" | "android";

export const L7_GITHUB_REPO = "Bright-Nabarro/L7-code";
export const L7_ANDROID_APK_ASSET_NAME = "L7-Code-android-arm64.apk";
export const L7_ANDROID_APK_SHA256_ASSET_NAME = `${L7_ANDROID_APK_ASSET_NAME}.sha256`;
export const L7_RELEASES_LATEST_PAGE = `https://github.com/${L7_GITHUB_REPO}/releases/latest`;
export const L7_RELEASES_LATEST_API = `https://api.github.com/repos/${L7_GITHUB_REPO}/releases/latest`;

export const storePageUrl = (_platform: StorePlatform): string => L7_RELEASES_LATEST_PAGE;

export const storeReviewUrl = (_platform: StorePlatform): string => L7_RELEASES_LATEST_PAGE;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Gives automatic updates and the store's own rollout a head start. */
const UPDATE_WAIT_MS = 12 * HOUR_MS;

const decodeLookup = Schema.decodeUnknownOption(
  Schema.Struct({
    results: Schema.Array(
      Schema.Struct({
        version: Schema.String,
        currentVersionReleaseDate: Schema.String,
        minimumOsVersion: Schema.String,
      }),
    ),
  }),
);

const decodeGitHubRelease = Schema.decodeUnknownOption(
  Schema.Struct({
    tag_name: Schema.String,
    html_url: Schema.optional(Schema.String),
    draft: Schema.optional(Schema.Boolean),
    prerelease: Schema.optional(Schema.Boolean),
    assets: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        browser_download_url: Schema.String,
        size: Schema.optional(Schema.Number),
      }),
    ),
  }),
);

const DOTTED_NUMERIC_VERSION = /^\d+(?:\.\d+)*$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;

function normalizeReleaseVersion(raw: string): string | null {
  const stripped = raw.trim().replace(/^v/i, "").split("-", 1)[0]?.split("+", 1)[0]?.trim() ?? "";
  if (!DOTTED_NUMERIC_VERSION.test(stripped)) return null;
  return stripped;
}

function isHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

/** Compares dotted versions by number; a missing part counts as zero. */
function isNewerVersion(version: string, than: string): boolean {
  const left = version.split(".").map(Number);
  const right = than.split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

export interface GitHubAndroidReleaseUpdate {
  readonly version: string;
  readonly tagName: string;
  readonly releaseUrl: string;
  readonly apkUrl: string;
  readonly apkSize: number | null;
  readonly sha256Url: string | null;
}

/** Computes a monotonic Android versionCode from a dotted version (e.g. 0.1.26 -> 1026). */
export function computeAndroidVersionCode(version: string): number {
  const normalized = normalizeReleaseVersion(version);
  if (normalized === null) return 100;
  const [major = 0, minor = 0, patch = 0] = normalized.split(".").map(Number);
  const computed = major * 1_000_000 + minor * 1_000 + patch;
  return Math.max(100, computed);
}

/** Parses a GitHub Releases latest payload and returns an update when newer than `currentVersion`. */
export function parseGitHubAndroidReleaseUpdate(
  payload: unknown,
  currentVersion: string,
): GitHubAndroidReleaseUpdate | null {
  const release = Option.getOrNull(decodeGitHubRelease(payload));
  if (release === null || release.draft === true || release.prerelease === true) {
    return null;
  }
  const version = normalizeReleaseVersion(release.tag_name);
  const current = normalizeReleaseVersion(currentVersion);
  if (version === null || current === null || !isNewerVersion(version, current)) {
    return null;
  }
  const apkAsset = release.assets.find(
    (asset) => asset.name === L7_ANDROID_APK_ASSET_NAME && isHttpsUrl(asset.browser_download_url),
  );
  if (apkAsset === undefined) {
    return null;
  }
  const sha256Asset = release.assets.find(
    (asset) =>
      asset.name === L7_ANDROID_APK_SHA256_ASSET_NAME && isHttpsUrl(asset.browser_download_url),
  );
  const releaseUrl =
    release.html_url && isHttpsUrl(release.html_url) ? release.html_url : L7_RELEASES_LATEST_PAGE;
  return {
    version,
    tagName: release.tag_name.trim(),
    releaseUrl,
    apkUrl: apkAsset.browser_download_url,
    apkSize: typeof apkAsset.size === "number" && apkAsset.size > 0 ? apkAsset.size : null,
    sha256Url: sha256Asset?.browser_download_url ?? null,
  };
}

/** Extracts a 64-character lowercase SHA-256 hex digest from a `.sha256` asset body. */
export function parseSha256AssetText(text: string, expectedFileName?: string): string | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const digest = parts[0];
    if (!digest || !SHA256_HEX_PATTERN.test(digest)) continue;
    const listedName = parts[1]?.replace(/^\*/, "");
    if (expectedFileName && listedName) {
      const baseName = listedName.split(/[\\/]/).at(-1);
      if (baseName !== expectedFileName) continue;
    }
    return digest.toLowerCase();
  }
  return null;
}

/** Checks GitHub Releases for a newer L7 Code Android APK. */
export async function fetchGitHubAndroidReleaseUpdate(input: {
  readonly currentVersion: string;
  readonly apiUrl?: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<GitHubAndroidReleaseUpdate | null> {
  const fetcher = input.fetchImpl ?? fetch;
  const response = await fetcher(input.apiUrl ?? L7_RELEASES_LATEST_API, {
    headers: {
      Accept: "application/vnd.github+json",
    },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`Release lookup failed with ${response.status}.`);
  }
  return parseGitHubAndroidReleaseUpdate(await response.json(), input.currentVersion);
}

export type AndroidReleaseUpdateState =
  | { readonly phase: "idle" }
  | { readonly phase: "checking" }
  | { readonly phase: "up-to-date"; readonly checkedAt: number }
  | { readonly phase: "available"; readonly release: GitHubAndroidReleaseUpdate }
  | {
      readonly phase: "downloading";
      readonly release: GitHubAndroidReleaseUpdate;
      readonly progress: number | null;
    }
  | {
      readonly phase: "permission-required";
      readonly release: GitHubAndroidReleaseUpdate;
      readonly filePath: string;
    }
  | {
      readonly phase: "ready";
      readonly release: GitHubAndroidReleaseUpdate;
      readonly filePath: string;
    }
  | {
      readonly phase: "error";
      readonly release: GitHubAndroidReleaseUpdate | null;
      readonly message: string;
    };

export interface AndroidNativeUpdater {
  readonly canRequestPackageInstalls?: () => boolean;
  readonly openInstallPermissionSettings?: () => Promise<void>;
  readonly downloadAndVerifyApk?: (
    apkUrl: string,
    expectedSha256: string | null,
  ) => Promise<string>;
  readonly installApk?: (filePath: string) => Promise<"launched" | "permission-required">;
  readonly clearDownloadedApk?: () => Promise<void>;
  readonly addListener?: (
    eventName: "onApkDownloadProgress",
    listener: (event: {
      readonly receivedBytes: number;
      readonly totalBytes: number;
      readonly progress: number;
    }) => void,
  ) => { readonly remove: () => void };
}

export interface AndroidUpdateCallbacks {
  readonly onPermissionRequired?: (openSettings: () => void) => void;
  readonly onError?: (message: string, releaseUrl: string) => void;
}

function releaseFromAndroidState(
  state: AndroidReleaseUpdateState,
): GitHubAndroidReleaseUpdate | null {
  return "release" in state ? state.release : null;
}

/** Pure controller for Android GitHub Releases check, download, SHA-256 verification, and install. */
export function createAndroidReleaseUpdater(deps: {
  readonly getState: () => AndroidReleaseUpdateState;
  readonly setState: (next: AndroidReleaseUpdateState) => void;
  readonly setAvailableVersion: (version: string | null) => void;
  readonly getCurrentVersion: () => string;
  readonly getNative: () => AndroidNativeUpdater | null;
  readonly openExternalUrl: (url: string) => void;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly fallbackCheckError?: string;
  readonly fallbackDownloadError?: string;
}) {
  const fetcher = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => Date.now());
  let checkInFlight: Promise<GitHubAndroidReleaseUpdate | null> | null = null;
  let checkIsManual = false;
  let checkPreviousState: AndroidReleaseUpdateState = { phase: "idle" };
  let downloadInFlight: Promise<void> | null = null;

  async function resolveExpectedSha256(
    release: GitHubAndroidReleaseUpdate,
  ): Promise<string | null> {
    if (!release.sha256Url) return null;
    const response = await fetcher(release.sha256Url, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(msg("Could not download release checksum."));
    }
    const parsed = parseSha256AssetText(await response.text(), L7_ANDROID_APK_ASSET_NAME);
    if (parsed === null) {
      throw new Error(msg("Could not verify release checksum."));
    }
    return parsed;
  }

  async function check(
    options: { readonly manual?: boolean } = {},
  ): Promise<GitHubAndroidReleaseUpdate | null> {
    const isManual = options.manual === true;
    if (checkInFlight) {
      if (isManual) {
        checkIsManual = true;
        const current = deps.getState();
        if (current.phase !== "downloading" && current.phase !== "checking") {
          deps.setState({ phase: "checking" });
        }
        return checkInFlight.catch(() => null);
      }
      return checkInFlight;
    }
    const previous = deps.getState();
    if (previous.phase === "downloading") {
      return releaseFromAndroidState(previous);
    }
    checkIsManual = isManual;
    checkPreviousState = previous;
    if (isManual) {
      deps.setState({ phase: "checking" });
    }
    let pending: Promise<GitHubAndroidReleaseUpdate | null> | null = null;
    pending = (async (): Promise<GitHubAndroidReleaseUpdate | null> => {
      try {
        const release = await fetchGitHubAndroidReleaseUpdate({
          currentVersion: deps.getCurrentVersion(),
          fetchImpl: fetcher,
        });
        const current = deps.getState();
        if (current.phase === "downloading") {
          return release;
        }
        if (release === null) {
          deps.setAvailableVersion(null);
          deps.setState(
            checkIsManual ? { phase: "up-to-date", checkedAt: now() } : { phase: "idle" },
          );
          void deps
            .getNative()
            ?.clearDownloadedApk?.()
            .catch(() => undefined);
          return null;
        }
        deps.setAvailableVersion(release.version);
        if (
          (current.phase === "ready" || current.phase === "permission-required") &&
          current.release.version === release.version
        ) {
          return release;
        }
        deps.setState({ phase: "available", release });
        return release;
      } catch (error) {
        if (checkIsManual) {
          deps.setState({
            phase: "error",
            release: releaseFromAndroidState(checkPreviousState),
            message:
              error instanceof Error
                ? error.message
                : (deps.fallbackCheckError ?? msg("Could not check for updates.")),
          });
        }
        throw error;
      } finally {
        if (checkInFlight === pending) {
          checkInFlight = null;
          checkIsManual = false;
        }
      }
    })();
    checkInFlight = pending;
    return isManual ? pending.catch(() => null) : pending;
  }

  function notifyPermissionRequired(
    native: AndroidNativeUpdater,
    releaseUrl: string,
    callbacks?: AndroidUpdateCallbacks,
  ): void {
    const openSettings = () => {
      void native.openInstallPermissionSettings?.().catch(() => deps.openExternalUrl(releaseUrl));
    };
    if (callbacks?.onPermissionRequired) {
      callbacks.onPermissionRequired(openSettings);
    } else {
      openSettings();
    }
  }

  async function startUpdate(callbacks?: AndroidUpdateCallbacks): Promise<void> {
    if (downloadInFlight) return downloadInFlight;
    let pending: Promise<void> | null = null;
    pending = (async () => {
      const native = deps.getNative();
      const current = deps.getState();
      const release = releaseFromAndroidState(current) ?? (await check({ manual: true }));
      if (release === null) return;

      if (!native?.downloadAndVerifyApk || !native.installApk) {
        deps.openExternalUrl(release.releaseUrl);
        return;
      }

      if (
        (current.phase === "ready" || current.phase === "permission-required") &&
        current.release.version === release.version
      ) {
        try {
          const outcome = await native.installApk(current.filePath);
          if (outcome === "permission-required") {
            deps.setState({ phase: "permission-required", release, filePath: current.filePath });
            notifyPermissionRequired(native, release.releaseUrl, callbacks);
            return;
          }
          deps.setState({ phase: "ready", release, filePath: current.filePath });
          return;
        } catch {
          // Cached APK may have been evicted; fall through to re-download.
        }
      }

      deps.setState({ phase: "downloading", release, progress: 0 });
      const progressSub = native.addListener?.("onApkDownloadProgress", (event) => {
        const latest = deps.getState();
        if (latest.phase !== "downloading" || latest.release.version !== release.version) return;
        deps.setState({
          phase: "downloading",
          release,
          progress: event.progress >= 0 ? event.progress : null,
        });
      });

      try {
        const expectedSha256 = await resolveExpectedSha256(release);
        const filePath = await native.downloadAndVerifyApk(release.apkUrl, expectedSha256);
        const outcome = await native.installApk(filePath);
        if (outcome === "permission-required") {
          deps.setState({ phase: "permission-required", release, filePath });
          notifyPermissionRequired(native, release.releaseUrl, callbacks);
        } else {
          deps.setState({ phase: "ready", release, filePath });
        }
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : (deps.fallbackDownloadError ?? msg("Could not download the update."));
        deps.setState({ phase: "error", release, message });
        callbacks?.onError?.(message, release.releaseUrl);
      } finally {
        progressSub?.remove();
      }
    })().finally(() => {
      if (downloadInFlight === pending) {
        downloadInFlight = null;
      }
    });
    downloadInFlight = pending;
    return pending;
  }

  async function resumePendingInstallIfPermitted(): Promise<void> {
    const current = deps.getState();
    if (current.phase !== "permission-required") return;
    const native = deps.getNative();
    if (!native?.canRequestPackageInstalls || !native.installApk) return;
    let permitted = false;
    try {
      permitted = native.canRequestPackageInstalls();
    } catch {
      return;
    }
    if (!permitted) return;
    try {
      const outcome = await native.installApk(current.filePath);
      if (outcome === "launched") {
        deps.setState({ phase: "ready", release: current.release, filePath: current.filePath });
      }
    } catch {
      deps.setState({ phase: "available", release: current.release });
    }
  }

  return {
    check,
    startUpdate,
    resumePendingInstallIfPermitted,
  };
}

/** The App Store version worth offering from an iTunes lookup response, or null. */
export function appStoreUpdate(
  lookup: unknown,
  device: { readonly appVersion: string; readonly osVersion: string; readonly now: number },
): string | null {
  const release = Option.getOrNull(decodeLookup(lookup))?.results[0];
  if (
    release === undefined ||
    !isNewerVersion(release.version, device.appVersion) ||
    isNewerVersion(release.minimumOsVersion, device.osVersion) ||
    !(device.now - Date.parse(release.currentVersionReleaseDate) >= UPDATE_WAIT_MS)
  ) {
    return null;
  }
  return release.version;
}

/**
 * Looks the running app up by its own bundle id, so development and preview builds, which have
 * no store listing, are never offered an update.
 */
export async function fetchAppStoreUpdate(device: {
  readonly bundleId: string;
  readonly appVersion: string;
  readonly osVersion: string;
}): Promise<string | null> {
  const now = Date.now();
  // Apple caches each lookup URL for a day, so the hour is part of it.
  const response = await fetch(
    `https://itunes.apple.com/lookup?bundleId=${encodeURIComponent(device.bundleId)}&hour=${Math.floor(now / HOUR_MS)}`,
  );
  if (!response.ok) throw new Error(`App Store lookup failed with ${response.status}.`);
  return appStoreUpdate(await response.json(), { ...device, now });
}

/** Wraps `check` so launches and foregrounds can all call it; it runs once an hour, or after a failure. */
export function createHourlyCheck(check: () => Promise<void>): () => void {
  let checkedAt = Number.NEGATIVE_INFINITY;
  return () => {
    const now = Date.now();
    if (now - checkedAt < HOUR_MS) return;
    checkedAt = now;
    check().catch(() => {
      checkedAt = Number.NEGATIVE_INFINITY;
    });
  };
}

export const ReviewPromptHistory = Schema.Struct({
  startedAt: Schema.Number,
  /** Ids of finished runs read on this device, kept only until there are enough to ask. */
  finishedRunIds: Schema.Array(Schema.String),
  askedAt: Schema.NullOr(Schema.Number),
});
export type ReviewPromptHistory = typeof ReviewPromptHistory.Type;

const REVIEW_AFTER_DAYS = 7;
const REVIEW_AFTER_FINISHED_RUNS = 10;
const REVIEW_AGAIN_AFTER_DAYS = 120;
/** Lets the list settle after the thread closes. */
const REVIEW_DELAY_MS = 1_000;

function isReviewDue(history: ReviewPromptHistory, now: number): boolean {
  return (
    history.finishedRunIds.length >= REVIEW_AFTER_FINISHED_RUNS &&
    now - history.startedAt >= REVIEW_AFTER_DAYS * DAY_MS &&
    (history.askedAt === null || now - history.askedAt >= REVIEW_AGAIN_AFTER_DAYS * DAY_MS)
  );
}

/**
 * Asks for a rating when the user returns to the thread list from a run that finished well. The
 * stores decide whether their sheet appears and do not say, so an ask counts either way.
 */
export function createReviewPrompt(options: {
  /** Undefined until the device's preferences load; null before the first counted run. */
  readonly load: () => ReviewPromptHistory | null | undefined;
  readonly save: (history: ReviewPromptHistory) => void;
  readonly requestReview: () => Promise<void>;
}) {
  let endedWell = false;
  return {
    /** The thread on screen; called again as its latest run changes. */
    threadShown: (latestRun: { readonly runId: string; readonly status: string } | null): void => {
      endedWell = latestRun?.status === "completed";
      const saved = options.load();
      if (latestRun?.status !== "completed" || saved === undefined) return;
      const history = saved ?? { startedAt: Date.now(), finishedRunIds: [], askedAt: null };
      const { finishedRunIds } = history;
      if (
        finishedRunIds.length >= REVIEW_AFTER_FINISHED_RUNS ||
        finishedRunIds.includes(latestRun.runId)
      ) {
        return;
      }
      options.save({ ...history, finishedRunIds: [...finishedRunIds, latestRun.runId] });
    },
    /** Returns a cancel for when the list is covered again before the ask. */
    threadListShown: (): (() => void) | undefined => {
      const history = options.load();
      if (!endedWell || !history) return;
      endedWell = false;
      if (!isReviewDue(history, Date.now())) return;
      const timer = setTimeout(() => {
        options.save({ ...history, askedAt: Date.now() });
        options.requestReview().catch(() => undefined);
      }, REVIEW_DELAY_MS);
      return () => clearTimeout(timer);
    },
  };
}

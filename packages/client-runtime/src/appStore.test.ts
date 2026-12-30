import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  appStoreUpdate,
  computeAndroidVersionCode,
  createAndroidReleaseUpdater,
  createReviewPrompt,
  L7_ANDROID_APK_ASSET_NAME,
  L7_ANDROID_APK_SHA256_ASSET_NAME,
  parseGitHubAndroidReleaseUpdate,
  parseSha256AssetText,
  type AndroidNativeUpdater,
  type AndroidReleaseUpdateState,
  type ReviewPromptHistory,
} from "./appStore.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-20T00:00:00Z");

describe("appStoreUpdate", () => {
  const lookup = {
    results: [
      {
        version: "2.10.0",
        currentVersionReleaseDate: "2026-12-15T19:52:53Z",
        minimumOsVersion: "18.0",
      },
    ],
  };
  const device = { appVersion: "2.9.1", osVersion: "18.0", now: NOW };

  it.each([
    ["an older version", lookup, device, "2.10.0"],
    ["the same version", lookup, { ...device, appVersion: "2.10" }, null],
    ["a TestFlight version ahead of the store", lookup, { ...device, appVersion: "3.0.0" }, null],
    ["a system too old for the release", lookup, { ...device, osVersion: "17.6.1" }, null],
    [
      "a release automatic updates may still deliver",
      lookup,
      { ...device, now: Date.parse("2026-12-16T07:00:00Z") },
      null,
    ],
    [
      "a release out for 12 hours",
      lookup,
      { ...device, now: Date.parse("2026-12-16T08:00:00Z") },
      "2.10.0",
    ],
    ["an app without a listing", { results: [] }, device, null],
  ])("on %s", (_case, response, on, expected) => {
    expect(appStoreUpdate(response, on)).toBe(expected);
  });
});

describe("parseGitHubAndroidReleaseUpdate", () => {
  const release = {
    tag_name: "v0.1.26",
    html_url: "https://github.com/Bright-Nabarro/L7-code/releases/tag/v0.1.26",
    draft: false,
    prerelease: false,
    assets: [
      {
        name: L7_ANDROID_APK_ASSET_NAME,
        browser_download_url:
          "https://github.com/Bright-Nabarro/L7-code/releases/download/v0.1.26/L7-Code-android-arm64.apk",
        size: 113_095_385,
      },
      {
        name: L7_ANDROID_APK_SHA256_ASSET_NAME,
        browser_download_url:
          "https://github.com/Bright-Nabarro/L7-code/releases/download/v0.1.26/L7-Code-android-arm64.apk.sha256",
        size: 92,
      },
    ],
  };

  it("returns the Android release when the tag is newer than currentVersion", () => {
    expect(parseGitHubAndroidReleaseUpdate(release, "0.1.25")).toEqual({
      version: "0.1.26",
      tagName: "v0.1.26",
      releaseUrl: "https://github.com/Bright-Nabarro/L7-code/releases/tag/v0.1.26",
      apkUrl:
        "https://github.com/Bright-Nabarro/L7-code/releases/download/v0.1.26/L7-Code-android-arm64.apk",
      apkSize: 113_095_385,
      sha256Url:
        "https://github.com/Bright-Nabarro/L7-code/releases/download/v0.1.26/L7-Code-android-arm64.apk.sha256",
    });
  });

  it("returns null for same, older, draft, prerelease, or non-https APK releases", () => {
    expect(parseGitHubAndroidReleaseUpdate(release, "0.1.26")).toBeNull();
    expect(parseGitHubAndroidReleaseUpdate(release, "0.2.0")).toBeNull();
    expect(parseGitHubAndroidReleaseUpdate({ ...release, draft: true }, "0.1.25")).toBeNull();
    expect(parseGitHubAndroidReleaseUpdate({ ...release, prerelease: true }, "0.1.25")).toBeNull();
    expect(
      parseGitHubAndroidReleaseUpdate(
        {
          ...release,
          assets: [
            {
              name: L7_ANDROID_APK_ASSET_NAME,
              browser_download_url: "http://example.com/L7-Code-android-arm64.apk",
            },
          ],
        },
        "0.1.25",
      ),
    ).toBeNull();
  });
});

describe("parseSha256AssetText and computeAndroidVersionCode", () => {
  const digest = "4d6ca86696f1d02a81dbd6991fc9600abcd951cea9a9576c8267a17eb8959f57";

  it("parses standard sha256sum lines and rejects mismatched filenames", () => {
    expect(
      parseSha256AssetText(`${digest}  ${L7_ANDROID_APK_ASSET_NAME}\n`, L7_ANDROID_APK_ASSET_NAME),
    ).toBe(digest);
    expect(
      parseSha256AssetText(
        `${digest.toUpperCase()}  *${L7_ANDROID_APK_ASSET_NAME}`,
        L7_ANDROID_APK_ASSET_NAME,
      ),
    ).toBe(digest);
    expect(parseSha256AssetText(digest, L7_ANDROID_APK_ASSET_NAME)).toBe(digest);
    expect(parseSha256AssetText(`${digest}  other.apk`, L7_ANDROID_APK_ASSET_NAME)).toBeNull();
    expect(parseSha256AssetText("not-a-hash")).toBeNull();
  });

  it("produces monotonic version codes above legacy 1", () => {
    expect(computeAndroidVersionCode("0.1.25")).toBe(1025);
    expect(computeAndroidVersionCode("0.1.26")).toBe(1026);
    expect(computeAndroidVersionCode("1.2.3")).toBe(1_002_003);
    expect(computeAndroidVersionCode("invalid")).toBe(100);
  });
});

describe("createAndroidReleaseUpdater", () => {
  const validDigest = "4d6ca86696f1d02a81dbd6991fc9600abcd951cea9a9576c8267a17eb8959f57";
  const releasePayload = {
    tag_name: "v0.1.26",
    html_url: "https://github.com/Bright-Nabarro/L7-code/releases/tag/v0.1.26",
    draft: false,
    prerelease: false,
    assets: [
      {
        name: L7_ANDROID_APK_ASSET_NAME,
        browser_download_url:
          "https://github.com/Bright-Nabarro/L7-code/releases/download/v0.1.26/L7-Code-android-arm64.apk",
        size: 110_000_000,
      },
      {
        name: L7_ANDROID_APK_SHA256_ASSET_NAME,
        browser_download_url:
          "https://github.com/Bright-Nabarro/L7-code/releases/download/v0.1.26/L7-Code-android-arm64.apk.sha256",
        size: 92,
      },
    ],
  };

  function makeHarness(
    options: {
      readonly currentVersion?: string;
      readonly native?: AndroidNativeUpdater | null;
      readonly sha256Body?: string;
    } = {},
  ) {
    let state: AndroidReleaseUpdateState = { phase: "idle" };
    let availableVersion: string | null = null;
    const openedUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/releases/latest")) {
        return new Response(JSON.stringify(releasePayload), { status: 200 });
      }
      if (url.endsWith(".sha256")) {
        return new Response(
          options.sha256Body ?? `${validDigest}  ${L7_ANDROID_APK_ASSET_NAME}\n`,
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    });
    const updater = createAndroidReleaseUpdater({
      getState: () => state,
      setState: (next) => {
        state = next;
      },
      setAvailableVersion: (version) => {
        availableVersion = version;
      },
      getCurrentVersion: () => options.currentVersion ?? "0.1.25",
      getNative: () => options.native ?? null,
      openExternalUrl: (url) => openedUrls.push(url),
      fetchImpl,
      now: () => NOW,
    });
    return {
      updater,
      getState: () => state,
      getAvailableVersion: () => availableVersion,
      openedUrls,
    };
  }

  it("downloads, verifies checksum, reports progress, and launches the installer", async () => {
    let listener:
      | ((event: { receivedBytes: number; totalBytes: number; progress: number }) => void)
      | undefined;
    const remove = vi.fn();
    const downloadAndVerifyApk = vi.fn(async () => {
      listener?.({ receivedBytes: 55_000_000, totalBytes: 110_000_000, progress: 0.5 });
      expect(harness.getState()).toMatchObject({ phase: "downloading", progress: 0.5 });
      return "/cache/updates/l7-update.apk";
    });
    const installApk = vi.fn(async () => "launched" as const);
    const harness = makeHarness({
      native: {
        downloadAndVerifyApk,
        installApk,
        addListener: (_name, cb) => {
          listener = cb;
          return { remove };
        },
      },
    });

    const release = await harness.updater.check({ manual: true });
    expect(release?.version).toBe("0.1.26");
    expect(harness.getAvailableVersion()).toBe("0.1.26");

    await harness.updater.startUpdate();
    expect(downloadAndVerifyApk).toHaveBeenCalledWith(
      releasePayload.assets[0]!.browser_download_url,
      validDigest,
    );
    expect(installApk).toHaveBeenCalledWith("/cache/updates/l7-update.apk");
    expect(remove).toHaveBeenCalledOnce();
    expect(harness.getState()).toMatchObject({
      phase: "ready",
      filePath: "/cache/updates/l7-update.apk",
    });
  });

  it("prompts for unknown-sources permission and auto-resumes when granted", async () => {
    let granted = false;
    const openSettings = vi.fn(async () => {});
    const installApk = vi.fn(async () =>
      granted ? ("launched" as const) : ("permission-required" as const),
    );
    const harness = makeHarness({
      native: {
        canRequestPackageInstalls: () => granted,
        openInstallPermissionSettings: openSettings,
        downloadAndVerifyApk: vi.fn(async () => "/cache/updates/l7-update.apk"),
        installApk,
      },
    });

    const onPermissionRequired = vi.fn((open: () => void) => open());
    await harness.updater.check({ manual: true });
    await harness.updater.startUpdate({ onPermissionRequired });

    expect(harness.getState()).toMatchObject({
      phase: "permission-required",
      filePath: "/cache/updates/l7-update.apk",
    });
    expect(onPermissionRequired).toHaveBeenCalledOnce();
    expect(openSettings).toHaveBeenCalledOnce();

    granted = true;
    await harness.updater.resumePendingInstallIfPermitted();
    expect(harness.getState()).toMatchObject({
      phase: "ready",
      filePath: "/cache/updates/l7-update.apk",
    });
    expect(installApk).toHaveBeenCalledTimes(2);
  });

  it("fails closed when the sha256 asset is invalid and clears stale cache when up to date", async () => {
    const clearDownloadedApk = vi.fn(async () => {});
    const onError = vi.fn();
    const badChecksumHarness = makeHarness({
      sha256Body: "corrupted",
      native: {
        downloadAndVerifyApk: vi.fn(async () => "/cache/updates/l7-update.apk"),
        installApk: vi.fn(async () => "launched" as const),
      },
    });
    await badChecksumHarness.updater.check({ manual: true });
    await badChecksumHarness.updater.startUpdate({ onError });
    expect(badChecksumHarness.getState()).toMatchObject({
      phase: "error",
      message: "Could not verify release checksum.",
    });
    expect(onError).toHaveBeenCalledWith(
      "Could not verify release checksum.",
      releasePayload.html_url,
    );

    const currentHarness = makeHarness({
      currentVersion: "0.1.26",
      native: { clearDownloadedApk },
    });
    expect(await currentHarness.updater.check({ manual: true })).toBeNull();
    expect(currentHarness.getState()).toEqual({ phase: "up-to-date", checkedAt: NOW });
    expect(clearDownloadedApk).toHaveBeenCalledOnce();
  });

  it("upgrades an in-flight silent check when manual check joins and handles errors cleanly", async () => {
    let resolveFetch: ((response: Response) => void) | undefined;
    let state: AndroidReleaseUpdateState = { phase: "idle" };
    let availableVersion: string | null = null;
    const updater = createAndroidReleaseUpdater({
      getState: () => state,
      setState: (next) => {
        state = next;
      },
      setAvailableVersion: (version) => {
        availableVersion = version;
      },
      getCurrentVersion: () => "0.1.26",
      getNative: () => null,
      openExternalUrl: () => {},
      fetchImpl: vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
      now: () => NOW,
    });

    const silentCheck = updater.check({ manual: false });
    expect(state).toEqual({ phase: "idle" });
    const manualCheck = updater.check({ manual: true });
    expect(state).toEqual({ phase: "checking" });

    resolveFetch?.(new Response(JSON.stringify(releasePayload), { status: 200 }));
    expect(await manualCheck).toBeNull();
    expect(await silentCheck).toBeNull();
    expect(availableVersion).toBeNull();
    expect(state).toEqual({ phase: "up-to-date", checkedAt: NOW });

    let rejectFetch: ((reason?: unknown) => void) | undefined;
    const failingUpdater = createAndroidReleaseUpdater({
      getState: () => state,
      setState: (next) => {
        state = next;
      },
      setAvailableVersion: () => {},
      getCurrentVersion: () => "0.1.25",
      getNative: () => null,
      openExternalUrl: () => {},
      fetchImpl: vi.fn(
        () =>
          new Promise<Response>((_resolve, reject) => {
            rejectFetch = reject;
          }),
      ),
      now: () => NOW,
    });
    state = { phase: "idle" };
    const silentFail = failingUpdater.check({ manual: false });
    const manualFail = failingUpdater.check({ manual: true });
    expect(state).toEqual({ phase: "checking" });
    rejectFetch?.(new Error("offline"));
    await expect(silentFail).rejects.toThrow("offline");
    expect(await manualFail).toBeNull();
    expect(state).toEqual({ phase: "error", release: null, message: "offline" });
  });

  it("handles transient permission check failure and resets to available when cached APK is evicted", async () => {
    let throwPermission = true;
    const installApk = vi.fn(async () => {
      throw new Error("missing cached apk");
    });
    const harness = makeHarness({
      native: {
        canRequestPackageInstalls: () => {
          if (throwPermission) throw new Error("context unavailable");
          return true;
        },
        downloadAndVerifyApk: vi.fn(async () => "/cache/updates/l7-update.apk"),
        installApk: vi
          .fn<NonNullable<AndroidNativeUpdater["installApk"]>>()
          .mockResolvedValueOnce("permission-required")
          .mockImplementationOnce(installApk),
      },
    });

    await harness.updater.check({ manual: true });
    await harness.updater.startUpdate({ onPermissionRequired: () => {} });
    expect(harness.getState()).toMatchObject({ phase: "permission-required" });

    await harness.updater.resumePendingInstallIfPermitted();
    expect(harness.getState()).toMatchObject({ phase: "permission-required" });

    throwPermission = false;
    await harness.updater.resumePendingInstallIfPermitted();
    expect(harness.getState()).toMatchObject({
      phase: "available",
      release: expect.objectContaining({ version: "0.1.26" }),
    });
  });
});

describe("createReviewPrompt", () => {
  const runIds = (count: number) => Array.from({ length: count }, (_, index) => `run-${index}`);
  beforeEach(() => void vi.useFakeTimers({ now: NOW }));
  afterEach(() => void vi.useRealTimers());

  function setup(saved: Partial<ReviewPromptHistory>) {
    let history: ReviewPromptHistory = {
      startedAt: NOW - 30 * DAY,
      finishedRunIds: runIds(9),
      askedAt: null,
      ...saved,
    };
    const requestReview = vi.fn(async () => {});
    const prompt = createReviewPrompt({
      load: () => history,
      save: (next) => {
        history = next;
      },
      requestReview,
    });
    const readRun = (runId: string, status = "completed") => {
      prompt.threadShown({ runId, status });
      return prompt.threadListShown();
    };
    return { prompt, readRun, requestReview, history: () => history };
  }

  it("asks once after enough finished runs, then waits months", () => {
    const { readRun, requestReview } = setup({ finishedRunIds: runIds(8) });
    readRun("a");
    vi.advanceTimersByTime(DAY);
    expect(requestReview).not.toHaveBeenCalled();
    readRun("b");
    vi.advanceTimersByTime(DAY);
    expect(requestReview).toHaveBeenCalledTimes(1);
    readRun("c");
    vi.advanceTimersByTime(DAY);
    expect(requestReview).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(120 * DAY);
    readRun("d");
    vi.advanceTimersByTime(DAY);
    expect(requestReview).toHaveBeenCalledTimes(2);
  });

  it("counts each finished run once, in any order", () => {
    const { prompt, history } = setup({ finishedRunIds: [] });
    prompt.threadShown({ runId: "newer", status: "completed" });
    prompt.threadShown({ runId: "older", status: "running" });
    prompt.threadShown({ runId: "older", status: "completed" });
    prompt.threadShown({ runId: "newer", status: "completed" });
    expect(history().finishedRunIds).toEqual(["newer", "older"]);
  });

  it("does not ask a new user, after a failed run, or once the list is covered", () => {
    const fresh = setup({ startedAt: NOW - DAY });
    fresh.readRun("a");
    const failed = setup({ finishedRunIds: runIds(10) });
    failed.readRun("a", "failed");
    const covered = setup({});
    covered.readRun("a")?.();
    vi.advanceTimersByTime(DAY);
    for (const { requestReview } of [fresh, failed, covered]) {
      expect(requestReview).not.toHaveBeenCalled();
    }
    expect(covered.history().askedAt).toBeNull();
  });
});

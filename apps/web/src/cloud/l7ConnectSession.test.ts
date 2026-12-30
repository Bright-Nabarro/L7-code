import { describe, expect, it } from "vite-plus/test";

import {
  createHostHydrateController,
  resolveHostRefreshFallbackToken,
  type HostHydrateAttemptResult,
} from "./l7ConnectSession.ts";

function createManualTimerHarness() {
  let nextId = 1;
  const scheduled = new Map<number, { readonly callback: () => void; readonly delayMs: number }>();
  return {
    scheduled,
    scheduleTimer(callback: () => void, delayMs: number): ReturnType<typeof setTimeout> {
      const id = nextId++;
      scheduled.set(id, { callback, delayMs });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer(timer: ReturnType<typeof setTimeout>): void {
      scheduled.delete(timer as unknown as number);
    },
    async fireNext(): Promise<number | null> {
      const entry = scheduled.entries().next();
      if (entry.done) return null;
      const [id, task] = entry.value;
      scheduled.delete(id);
      task.callback();
      await Promise.resolve();
      return task.delayMs;
    },
  };
}

describe("createHostHydrateController", () => {
  it("re-hydrates immediately when the primary environment becomes ready after an initial boot failure", async () => {
    const timers = createManualTimerHarness();
    const outcomes: Array<HostHydrateAttemptResult> = ["retry", "hydrated"];
    let attempts = 0;

    const controller = createHostHydrateController({
      attempt: async () => {
        attempts += 1;
        return outcomes.shift() ?? "stop";
      },
      scheduleTimer: timers.scheduleTimer,
      clearTimer: timers.clearTimer,
    });

    await controller.hydrate();
    expect(attempts).toBe(1);
    expect(controller.isSettled()).toBe(false);
    expect(timers.scheduled.size).toBe(1);

    controller.onPrimaryEnvironmentReady();
    await Promise.resolve();
    await Promise.resolve();

    expect(attempts).toBe(2);
    expect(controller.isSettled()).toBe(true);
    expect(timers.scheduled.size).toBe(0);
  });

  it("retries with exponential backoff until hydrated and stops once settled", async () => {
    const timers = createManualTimerHarness();
    const outcomes: Array<HostHydrateAttemptResult> = ["retry", "retry", "hydrated"];
    let attempts = 0;

    const controller = createHostHydrateController({
      attempt: async () => {
        attempts += 1;
        return outcomes.shift() ?? "stop";
      },
      scheduleTimer: timers.scheduleTimer,
      clearTimer: timers.clearTimer,
      initialRetryMs: 1_000,
      maxRetryMs: 15_000,
      maxAttempts: 5,
    });

    await controller.hydrate();
    expect(attempts).toBe(1);

    expect(await timers.fireNext()).toBe(1_000);
    expect(attempts).toBe(2);
    expect(controller.isSettled()).toBe(false);

    expect(await timers.fireNext()).toBe(2_000);
    expect(attempts).toBe(3);
    expect(controller.isSettled()).toBe(true);
    expect(timers.scheduled.size).toBe(0);
  });

  it("invalidates in-flight hydration when sign-in or sign-out marks the session settled", async () => {
    const timers = createManualTimerHarness();
    let resolveAttempt!: (value: HostHydrateAttemptResult) => void;
    let observedCurrentAfterSettle: boolean | null = null;

    const controller = createHostHydrateController({
      attempt: async (isCurrent) => {
        const outcome = await new Promise<HostHydrateAttemptResult>((resolve) => {
          resolveAttempt = resolve;
        });
        observedCurrentAfterSettle = isCurrent();
        return outcome;
      },
      scheduleTimer: timers.scheduleTimer,
      clearTimer: timers.clearTimer,
    });

    const pending = controller.hydrate();
    controller.markSettled();
    resolveAttempt("retry");
    await pending;

    expect(observedCurrentAfterSettle).toBe(false);
    expect(controller.isSettled()).toBe(true);
    expect(timers.scheduled.size).toBe(0);
  });

  it("does not schedule retries when attempt stops permanently", async () => {
    const timers = createManualTimerHarness();
    const controller = createHostHydrateController({
      attempt: async () => "stop",
      scheduleTimer: timers.scheduleTimer,
      clearTimer: timers.clearTimer,
    });

    await controller.hydrate();
    expect(controller.isSettled()).toBe(false);
    expect(timers.scheduled.size).toBe(0);
  });

  it("cancels an existing retry timer when a later attempt stops permanently", async () => {
    const timers = createManualTimerHarness();
    const outcomes: Array<HostHydrateAttemptResult> = ["retry", "stop"];
    const controller = createHostHydrateController({
      attempt: async () => outcomes.shift() ?? "stop",
      scheduleTimer: timers.scheduleTimer,
      clearTimer: timers.clearTimer,
    });

    await controller.hydrate();
    expect(timers.scheduled.size).toBe(1);

    await controller.onPrimaryEnvironmentReady();
    expect(timers.scheduled.size).toBe(0);
  });

  it("skips redundant rerun when primary ready fires during an in-flight successful hydration", async () => {
    const timers = createManualTimerHarness();
    let resolveFirst!: (value: HostHydrateAttemptResult) => void;
    let attempts = 0;

    const controller = createHostHydrateController({
      attempt: async () => {
        attempts += 1;
        return new Promise<HostHydrateAttemptResult>((resolve) => {
          resolveFirst = resolve;
        });
      },
      scheduleTimer: timers.scheduleTimer,
      clearTimer: timers.clearTimer,
    });

    const first = controller.hydrate();
    const readyWait = controller.onPrimaryEnvironmentReady();
    resolveFirst("hydrated");
    await Promise.all([first, readyWait]);

    expect(attempts).toBe(1);
    expect(controller.isSettled()).toBe(true);
  });

  it("awaits the queued rerun for an explicit refresh called while a prior attempt is in flight", async () => {
    const timers = createManualTimerHarness();
    const resolvers: Array<(value: HostHydrateAttemptResult) => void> = [];
    let attempts = 0;

    const controller = createHostHydrateController({
      attempt: async () => {
        attempts += 1;
        return new Promise<HostHydrateAttemptResult>((resolve) => {
          resolvers.push(resolve);
        });
      },
      scheduleTimer: timers.scheduleTimer,
      clearTimer: timers.clearTimer,
    });

    const first = controller.hydrate();
    const second = controller.hydrate();
    let secondResolved = false;
    void second.then(() => {
      secondResolved = true;
    });

    resolvers.shift()?.("hydrated");
    await first;
    await Promise.resolve();
    expect(secondResolved).toBe(false);
    expect(attempts).toBe(2);

    resolvers.shift()?.("hydrated");
    await second;
    expect(secondResolved).toBe(true);
  });
});

describe("resolveHostRefreshFallbackToken", () => {
  it("drops cached token on 401 or expiry, and keeps unexpired token only on transient failures", () => {
    expect(
      resolveHostRefreshFallbackToken({
        status: 502,
        activeAccessToken: "expired-jwt",
        activeExpiresAt: 1_000,
        nowMs: 1_000,
      }),
    ).toBeNull();
    expect(
      resolveHostRefreshFallbackToken({
        status: 401,
        activeAccessToken: "valid-jwt",
        activeExpiresAt: 5_000,
        nowMs: 1_000,
      }),
    ).toBeNull();
    expect(
      resolveHostRefreshFallbackToken({
        status: 502,
        activeAccessToken: "valid-jwt",
        activeExpiresAt: 5_000,
        nowMs: 1_000,
      }),
    ).toBe("valid-jwt");
    expect(
      resolveHostRefreshFallbackToken({
        status: 502,
        activeAccessToken: null,
        activeExpiresAt: 5_000,
        nowMs: 1_000,
      }),
    ).toBeNull();
  });
});

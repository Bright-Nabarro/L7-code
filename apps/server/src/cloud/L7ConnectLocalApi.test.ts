import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import { describe, expect, it } from "vite-plus/test";

import {
  buildTrustedLocalOrigins,
  isDirectLocalRequest,
  makeSingleFlightSessionRefresher,
  type L7ConnectStoredConfig,
} from "./L7ConnectLocalApi.ts";

function makeRequest(input: {
  readonly remoteAddress?: string;
  readonly headers?: Record<string, string>;
}): HttpServerRequest.HttpServerRequest {
  return {
    headers: input.headers ?? {},
    source: {
      socket: {
        remoteAddress: input.remoteAddress ?? "127.0.0.1",
      },
    },
  } as unknown as HttpServerRequest.HttpServerRequest;
}

describe("isDirectLocalRequest", () => {
  it("allows direct loopback requests without Origin or Sec-Fetch headers", () => {
    expect(isDirectLocalRequest(makeRequest({ remoteAddress: "127.0.0.1" }))).toBe(true);
    expect(isDirectLocalRequest(makeRequest({ remoteAddress: "::1" }))).toBe(true);
    expect(isDirectLocalRequest(makeRequest({ remoteAddress: "::ffff:127.0.0.1" }))).toBe(true);
  });

  it("allows Desktop t3code://app and loopback dev origins even with cross-site Sec-Fetch-Site", () => {
    const trustedWithDev = buildTrustedLocalOrigins({
      devUrl: new URL("http://localhost:5173"),
      devAllowedOrigins: ["http://127.0.0.1:4173"],
    });
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: {
            origin: "t3code://app",
            "sec-fetch-site": "cross-site",
          },
        }),
      ),
    ).toBe(true);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: {
            origin: "t3code-dev://app",
            "sec-fetch-site": "cross-site",
          },
        }),
      ),
    ).toBe(true);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: {
            origin: "http://localhost:5173",
            "sec-fetch-site": "cross-site",
          },
        }),
        trustedWithDev,
      ),
    ).toBe(true);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: {
            host: "127.0.0.1:3777",
            origin: "http://127.0.0.1:3777",
            "sec-fetch-site": "same-origin",
          },
        }),
      ),
    ).toBe(true);
  });

  it("rejects untrusted origins, cross-site originless requests, proxied requests, and non-loopback peers", () => {
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: {
            host: "127.0.0.1:3777",
            origin: "http://localhost:3000",
            "sec-fetch-site": "cross-site",
          },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: {
            host: "127.0.0.1:3777",
            origin: "http://127.0.0.1:8080",
            "sec-fetch-site": "same-site",
          },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: { origin: "t3code://app:8080", "sec-fetch-site": "cross-site" },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: { origin: "file:///tmp/evil.html", "sec-fetch-site": "cross-site" },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: { origin: "t3code://evil", "sec-fetch-site": "cross-site" },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: { origin: "null" },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: { "sec-fetch-site": "cross-site" },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: { "x-forwarded-for": "127.0.0.1" },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalRequest(
        makeRequest({
          headers: { "x-forwarded-prefix": "/env/abc" },
        }),
      ),
    ).toBe(false);
    expect(isDirectLocalRequest(makeRequest({ remoteAddress: "192.168.1.20" }))).toBe(false);
  });
});

describe("makeSingleFlightSessionRefresher", () => {
  effectIt.effect("coalesces concurrent refreshes so upstream token rotation runs only once", () =>
    Effect.gen(function* () {
      let stored: L7ConnectStoredConfig = {
        serverUrl: "https://l7.example.test",
        accessToken: "old-access",
        refreshToken: "old-refresh",
        expiresAt: 1000,
        user: { id: "u1", username: "lin17", role: "admin" },
        allowControlled: true,
        allowControlOthers: true,
      };
      let remoteCalls = 0;
      const semaphore = yield* Semaphore.make(1);

      const refresh = makeSingleFlightSessionRefresher({
        semaphore,
        readStored: () => Effect.sync(() => Option.some(stored)),
        writeStored: (next) =>
          Effect.sync(() => {
            stored = next;
          }),
        refreshRemote: (current) =>
          Effect.promise(async () => {
            remoteCalls += 1;
            await Promise.resolve();
            if (current.refreshToken !== "old-refresh") {
              return Option.none();
            }
            return Option.some({
              accessToken: "new-access",
              refreshToken: "new-refresh",
              expiresInSec: 900,
            });
          }),
      });

      const results = yield* Effect.all([refresh(), refresh(), refresh()], {
        concurrency: "unbounded",
      });

      expect(remoteCalls).toBe(1);
      for (const result of results) {
        expect(result._tag).toBe("ok");
        if (result._tag === "ok") {
          expect(result.config.accessToken).toBe("new-access");
          expect(result.config.refreshToken).toBe("new-refresh");
        }
      }
    }),
  );
});

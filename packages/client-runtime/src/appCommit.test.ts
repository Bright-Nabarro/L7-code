import { describe, expect, it } from "vite-plus/test";

import { appCommitUrl, COMMIT_TAP_COUNT } from "./appCommit.ts";

describe("appCommitUrl", () => {
  it("links commits to the L7 repository", () => {
    expect(appCommitUrl("abc1234")).toBe(
      "https://github.com/Bright-Nabarro/L7-code/commit/abc1234",
    );
    expect(COMMIT_TAP_COUNT).toBe(3);
  });
});

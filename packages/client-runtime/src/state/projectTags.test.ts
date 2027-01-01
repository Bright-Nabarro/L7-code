import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  collectAllProjectTags,
  normalizeProjectTag,
  normalizeProjectTags,
  partitionProjectsByTags,
  resolveProjectGroupTags,
  type ProjectTagsByProjectId,
} from "./projectTags.ts";

const envA = "env-a" as EnvironmentId;
const envB = "env-b" as EnvironmentId;
const proj1 = "proj-1" as ProjectId;
const proj2 = "proj-2" as ProjectId;

describe("projectTags", () => {
  it("normalizes, trims, rejects control chars, and deduplicates tags", () => {
    expect(normalizeProjectTag("  NARAKA  ")).toBe("NARAKA");
    expect(normalizeProjectTag("   ")).toBeNull();
    expect(normalizeProjectTag("bad\ntag")).toBeNull();
    expect(normalizeProjectTags([" L7 ", "NARAKA", "L7", "", "  ", "bad\tchar"])).toEqual([
      "L7",
      "NARAKA",
    ]);
  });

  it("resolves cross-environment group tags using latest updatedAt (LWW)", () => {
    const map = new Map<EnvironmentId, ProjectTagsByProjectId>([
      [
        envA,
        {
          [proj1]: {
            tags: ["OldTag"],
            updatedAt: "2027-01-01T10:00:00.000Z" as never,
          },
        },
      ],
      [
        envB,
        {
          [proj2]: {
            tags: ["NARAKA", "Work"],
            updatedAt: "2027-01-01T12:00:00.000Z" as never,
          },
        },
      ],
    ]);

    expect(
      resolveProjectGroupTags(
        [
          { environmentId: envA, projectId: proj1 },
          { environmentId: envB, projectId: proj2 },
        ],
        map,
      ),
    ).toEqual(["NARAKA", "Work"]);
  });

  it("allows an explicit newer empty tag list to clear stale offline tags", () => {
    const map = new Map<EnvironmentId, ProjectTagsByProjectId>([
      [
        envA,
        {
          [proj1]: {
            tags: ["Stale"],
            updatedAt: "2027-01-01T10:00:00.000Z" as never,
          },
        },
      ],
      [
        envB,
        {
          [proj2]: {
            tags: [],
            updatedAt: "2027-01-01T12:00:00.000Z" as never,
          },
        },
      ],
    ]);

    expect(
      resolveProjectGroupTags(
        [
          { environmentId: envA, projectId: proj1 },
          { environmentId: envB, projectId: proj2 },
        ],
        map,
      ),
    ).toEqual([]);
  });

  it("unions tags when entries carry no timestamps", () => {
    const map = new Map<EnvironmentId, ProjectTagsByProjectId>([
      [envA, { [proj1]: { tags: ["L7"] } }],
      [envB, { [proj2]: { tags: ["L7", "Core"] } }],
    ]);

    expect(
      resolveProjectGroupTags(
        [
          { environmentId: envA, projectId: proj1 },
          { environmentId: envB, projectId: proj2 },
        ],
        map,
      ),
    ).toEqual(["L7", "Core"]);
  });

  it("partitions pinned projects directly at top while still listing them inside tag sections", () => {
    const items = [
      { id: "a", pinned: true, tags: ["NARAKA"] },
      { id: "b", pinned: true, tags: [] },
      { id: "c", pinned: false, tags: ["NARAKA", "L7"] },
      { id: "d", pinned: false, tags: ["L7"] },
      { id: "e", pinned: false, tags: [] },
    ];

    const result = partitionProjectsByTags(items, {
      isPinned: (item) => item.pinned,
      getTags: (item) => item.tags,
    });

    expect(result.hasAnyTags).toBe(true);
    expect(result.pinned.map((item) => item.id)).toEqual(["a", "b"]);
    expect(result.tagSections).toEqual([
      { tag: "L7", projects: [items[2], items[3]] },
      { tag: "NARAKA", projects: [items[0], items[2]] },
    ]);
    expect(result.untagged.map((item) => item.id)).toEqual(["e"]);
    expect(collectAllProjectTags(items.map((item) => item.tags))).toEqual(["L7", "NARAKA"]);
  });
});

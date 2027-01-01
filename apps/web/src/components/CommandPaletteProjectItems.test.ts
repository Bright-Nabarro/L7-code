import { describe, expect, it } from "vite-plus/test";

import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import type { CommandPaletteActionItem } from "./CommandPalette.logic";
import {
  buildTaggedNewThreadInProjectGroups,
  NEW_THREAD_NO_PROJECT_VALUE,
  renumberNewThreadInProjectGroups,
} from "./CommandPaletteProjectItems";

function makeProjectItem(
  targetKey: string,
  title: string,
  shortcutCommand?: CommandPaletteActionItem["shortcutCommand"],
): CommandPaletteActionItem {
  return {
    kind: "action",
    value: `new-thread-in:${targetKey}`,
    title,
    searchTerms: [],
    icon: null,
    ...(shortcutCommand ? { shortcutCommand } : {}),
    run: async () => undefined,
  };
}

function makeSnapshot(projectKey: string, pinned = false): SidebarProjectSnapshot {
  return {
    projectKey,
    pinned,
  } as SidebarProjectSnapshot;
}

const FALLBACK_ITEM: CommandPaletteActionItem = {
  kind: "action",
  value: "action:add-project",
  title: "Add project",
  searchTerms: [],
  icon: null,
  run: async () => undefined,
};

const NO_PROJECT_ITEM: CommandPaletteActionItem = {
  kind: "action",
  value: NEW_THREAD_NO_PROJECT_VALUE,
  title: "No project",
  searchTerms: [],
  icon: null,
  shortcutCommand: "chat.newWithoutProject",
  run: async () => undefined,
};

const EXCLUDED = new Set([NEW_THREAD_NO_PROJECT_VALUE, FALLBACK_ITEM.value]);

describe("buildTaggedNewThreadInProjectGroups + renumberNewThreadInProjectGroups", () => {
  it("numbers unique projects sequentially without conflicts when topItems is empty", () => {
    const items = [
      makeProjectItem("env:p1", "Zebra", "thread.jump.1"),
      makeProjectItem("env:p2", "Alpha", "thread.jump.2"),
      makeProjectItem("env:p3", "Plain", "thread.jump.3"),
    ];
    const groups = buildTaggedNewThreadInProjectGroups({
      items,
      projectGroupByTargetKey: new Map([
        ["env:p1", makeSnapshot("p1")],
        ["env:p2", makeSnapshot("p2")],
        ["env:p3", makeSnapshot("p3")],
      ]),
      tagsByProjectKey: new Map([
        ["p1", ["Z-Tag"]],
        ["p2", ["A-Tag"]],
      ]),
      currentProjectKey: null,
      newThreadInGroupValue: "projects",
      emptyFallbackItem: FALLBACK_ITEM,
      labels: { projects: "Projects", untagged: "Untagged" },
    });

    const numbered = renumberNewThreadInProjectGroups(groups, "projects", EXCLUDED);
    const shortcuts = numbered.flatMap((group) =>
      group.items.map((item) => ({
        group: group.label,
        title: item.title,
        shortcut: item.kind === "action" ? item.shortcutCommand : undefined,
      })),
    );

    expect(shortcuts).toEqual([
      { group: "A-Tag", title: "Alpha", shortcut: "thread.jump.1" },
      { group: "Z-Tag", title: "Zebra", shortcut: "thread.jump.2" },
      { group: "Untagged", title: "Plain", shortcut: "thread.jump.3" },
    ]);
  });

  it("assigns shortcuts only to the first occurrence across pinned and multi-tag groups and preserves No project", () => {
    const items = [
      makeProjectItem("env:p1", "First", "thread.jump.1"),
      makeProjectItem("env:p2", "Second", "thread.jump.2"),
      makeProjectItem("env:p3", "PinnedLater", "thread.jump.3"),
      NO_PROJECT_ITEM,
    ];
    const groups = buildTaggedNewThreadInProjectGroups({
      items,
      projectGroupByTargetKey: new Map([
        ["env:p1", makeSnapshot("p1", false)],
        ["env:p2", makeSnapshot("p2", false)],
        ["env:p3", makeSnapshot("p3", true)],
      ]),
      tagsByProjectKey: new Map([
        ["p1", ["A-Tag", "B-Tag"]],
        ["p3", ["A-Tag"]],
      ]),
      currentProjectKey: null,
      newThreadInGroupValue: "projects",
      emptyFallbackItem: FALLBACK_ITEM,
      labels: { projects: "Projects", untagged: "Untagged" },
    });

    const numbered = renumberNewThreadInProjectGroups(groups, "projects", EXCLUDED);
    const shortcuts = numbered.flatMap((group) =>
      group.items.map((item) => ({
        group: group.label,
        title: item.title,
        shortcut: item.kind === "action" ? item.shortcutCommand : undefined,
      })),
    );

    expect(shortcuts).toEqual([
      { group: "Projects", title: "PinnedLater", shortcut: "thread.jump.1" },
      { group: "Projects", title: "No project", shortcut: "chat.newWithoutProject" },
      { group: "A-Tag", title: "First", shortcut: "thread.jump.2" },
      { group: "A-Tag", title: "PinnedLater", shortcut: undefined },
      { group: "B-Tag", title: "First", shortcut: undefined },
      { group: "Untagged", title: "Second", shortcut: "thread.jump.3" },
    ]);
  });

  it("caps jump shortcuts at thread.jump.9 across multiple tag groups", () => {
    const items = Array.from({ length: 11 }, (_, idx) =>
      makeProjectItem(`env:p${idx + 1}`, `Project ${idx + 1}`),
    );
    const projectGroupByTargetKey = new Map(
      items.map((_, idx) => [`env:p${idx + 1}`, makeSnapshot(`p${idx + 1}`)] as const),
    );
    const tagsByProjectKey = new Map<string, readonly string[]>([
      ["p1", ["A"]],
      ["p2", ["A"]],
      ["p3", ["B"]],
      ["p4", ["B"]],
      ["p5", ["B"]],
    ]);

    const groups = buildTaggedNewThreadInProjectGroups({
      items,
      projectGroupByTargetKey,
      tagsByProjectKey,
      currentProjectKey: null,
      newThreadInGroupValue: "projects",
      emptyFallbackItem: FALLBACK_ITEM,
      labels: { projects: "Projects", untagged: "Untagged" },
    });

    const numbered = renumberNewThreadInProjectGroups(groups, "projects", EXCLUDED);
    const assignedShortcuts = numbered
      .flatMap((group) => group.items)
      .map((item) => (item.kind === "action" ? item.shortcutCommand : undefined));

    expect(assignedShortcuts).toEqual([
      "thread.jump.1",
      "thread.jump.2",
      "thread.jump.3",
      "thread.jump.4",
      "thread.jump.5",
      "thread.jump.6",
      "thread.jump.7",
      "thread.jump.8",
      "thread.jump.9",
      undefined,
      undefined,
    ]);
  });
});

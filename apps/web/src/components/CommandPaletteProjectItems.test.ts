import { describe, expect, it } from "vite-plus/test";

import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import type { CommandPaletteActionItem } from "./CommandPalette.logic";
import {
  buildTaggedNewThreadInProjectGroups,
  isNewThreadTagToggleValue,
  NEW_THREAD_NO_PROJECT_VALUE,
  renumberNewThreadInProjectGroups,
  UNTAGGED_TAG_SECTION_KEY,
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
const LABELS = { projects: "Projects", tags: "Tags", untagged: "Untagged" };

describe("buildTaggedNewThreadInProjectGroups + renumberNewThreadInProjectGroups", () => {
  it("collapses all tag sections and untagged section by default and keeps toggles open", async () => {
    const toggled: Array<readonly [string, boolean]> = [];
    const items = [
      makeProjectItem("env:p1", "PinnedOne", "thread.jump.1"),
      makeProjectItem("env:p2", "TaggedOne", "thread.jump.2"),
      makeProjectItem("env:p3", "PlainOne", "thread.jump.3"),
      NO_PROJECT_ITEM,
    ];
    const groups = buildTaggedNewThreadInProjectGroups({
      items,
      projectGroupByTargetKey: new Map([
        ["env:p1", makeSnapshot("p1", true)],
        ["env:p2", makeSnapshot("p2", false)],
        ["env:p3", makeSnapshot("p3", false)],
      ]),
      tagsByProjectKey: new Map([["p2", ["Work"]]]),
      currentProjectKey: null,
      newThreadInGroupValue: "projects",
      emptyFallbackItem: FALLBACK_ITEM,
      expandedByTag: {},
      onToggleTag: (key, expanded) => toggled.push([key, expanded]),
      labels: LABELS,
    });

    const numbered = renumberNewThreadInProjectGroups(groups, "projects", EXCLUDED);
    const rows = numbered.flatMap((group) =>
      group.items.map((item) => ({
        group: group.label,
        title: item.title,
        isToggle: isNewThreadTagToggleValue(item.value),
        keepOpen: item.kind === "action" ? item.keepOpen : undefined,
        shortcut: item.kind === "action" ? item.shortcutCommand : undefined,
      })),
    );

    expect(rows).toEqual([
      {
        group: "Projects",
        title: "PinnedOne",
        isToggle: false,
        keepOpen: undefined,
        shortcut: "thread.jump.1",
      },
      {
        group: "Projects",
        title: "No project",
        isToggle: false,
        keepOpen: undefined,
        shortcut: "chat.newWithoutProject",
      },
      { group: "Tags", title: "Work", isToggle: true, keepOpen: true, shortcut: undefined },
      { group: "Tags", title: "Untagged", isToggle: true, keepOpen: true, shortcut: undefined },
    ]);

    const workToggle = numbered[1]?.items[0];
    if (workToggle?.kind === "action") await workToggle.run();
    const untaggedToggle = numbered[1]?.items[1];
    if (untaggedToggle?.kind === "action") await untaggedToggle.run();
    expect(toggled).toEqual([
      ["Work", true],
      [UNTAGGED_TAG_SECTION_KEY, true],
    ]);
  });

  it("numbers unique expanded projects sequentially without conflicts when topItems is empty", () => {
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
      expandedByTag: { "A-Tag": true, "Z-Tag": true, [UNTAGGED_TAG_SECTION_KEY]: true },
      onToggleTag: () => undefined,
      labels: LABELS,
    });

    const numbered = renumberNewThreadInProjectGroups(groups, "projects", EXCLUDED);
    const shortcuts = numbered.flatMap((group) =>
      group.items.map((item) => ({
        title: item.title,
        shortcut: item.kind === "action" ? item.shortcutCommand : undefined,
      })),
    );

    expect(shortcuts).toEqual([
      { title: "A-Tag", shortcut: undefined },
      { title: "Alpha", shortcut: "thread.jump.1" },
      { title: "Z-Tag", shortcut: undefined },
      { title: "Zebra", shortcut: "thread.jump.2" },
      { title: "Untagged", shortcut: undefined },
      { title: "Plain", shortcut: "thread.jump.3" },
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
      expandedByTag: { "A-Tag": true, "B-Tag": true, [UNTAGGED_TAG_SECTION_KEY]: true },
      onToggleTag: () => undefined,
      labels: LABELS,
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
      { group: "Tags", title: "A-Tag", shortcut: undefined },
      { group: "Tags", title: "First", shortcut: "thread.jump.2" },
      { group: "Tags", title: "PinnedLater", shortcut: undefined },
      { group: "Tags", title: "B-Tag", shortcut: undefined },
      { group: "Tags", title: "First", shortcut: undefined },
      { group: "Tags", title: "Untagged", shortcut: undefined },
      { group: "Tags", title: "Second", shortcut: "thread.jump.3" },
    ]);
  });

  it("caps jump shortcuts at thread.jump.9 across multiple expanded tag groups", () => {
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
      expandedByTag: { A: true, B: true, [UNTAGGED_TAG_SECTION_KEY]: true },
      onToggleTag: () => undefined,
      labels: LABELS,
    });

    const numbered = renumberNewThreadInProjectGroups(groups, "projects", EXCLUDED);
    const assignedShortcuts = numbered
      .flatMap((group) => group.items)
      .filter((item) => !isNewThreadTagToggleValue(item.value))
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

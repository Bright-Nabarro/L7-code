import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { partitionProjectsByTags } from "@t3tools/client-runtime/state/project-tags";
import { projectSearchPathTerm } from "@t3tools/shared/paletteSearch";
import { mSource, T, useGT } from "gt-react";
import { MessageSquareDashedIcon } from "lucide-react";
import { Fragment } from "react";

import type { MessageResolver } from "../i18n/messages";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import type { Project } from "../types";
import {
  buildCommandPaletteProjectMetadata,
  buildProjectActionItems,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteItemPin,
  type CommandPaletteProject,
  enumerateCommandPaletteItems,
  ITEM_ICON_CLASS,
  newThreadNoProjectIndex,
} from "./CommandPalette.logic";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { ProjectFavicon } from "./ProjectFavicon";
import { COMMAND_PALETTE_META_ICON_CLASS, CommandPaletteMetaDot } from "./ThreadCommandSubtitle";
import { textDirection } from "~/textDirection";

export interface CommandPaletteProjectLocation {
  readonly kind: "local" | "remote";
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
}

export const NEW_THREAD_NO_PROJECT_VALUE = "new-thread-in:no-project";

const TAG_ITEM_VALUE_MARKER = "::tag:";

function baseProjectItemValue(value: string): string {
  const markerIndex = value.indexOf(TAG_ITEM_VALUE_MARKER);
  return markerIndex >= 0 ? value.slice(0, markerIndex) : value;
}

export function isNewThreadInProjectGroup(
  groupValue: string,
  newThreadInGroupValue: string,
): boolean {
  return (
    groupValue === newThreadInGroupValue ||
    groupValue.startsWith(`${newThreadInGroupValue}:tag:`) ||
    groupValue === `${newThreadInGroupValue}:untagged`
  );
}

/** Assign `thread.jump.1..9` sequentially across displayed project picker groups, skipping duplicates. */
export function renumberNewThreadInProjectGroups(
  groups: ReadonlyArray<CommandPaletteGroup>,
  newThreadInGroupValue: string,
  excludedValues: ReadonlySet<string>,
): CommandPaletteGroup[] {
  const firstOccurrenceItems: CommandPaletteActionItem[] = [];
  const seenBaseValues = new Set<string>();

  for (const group of groups) {
    if (!isNewThreadInProjectGroup(group.value, newThreadInGroupValue)) continue;
    for (const item of group.items) {
      if (item.kind !== "action" || excludedValues.has(item.value)) continue;
      const baseValue = baseProjectItemValue(item.value);
      if (seenBaseValues.has(baseValue)) continue;
      seenBaseValues.add(baseValue);
      firstOccurrenceItems.push(item);
    }
  }

  if (firstOccurrenceItems.length === 0) return [...groups];

  const numberedByItemValue = new Map(
    enumerateCommandPaletteItems(firstOccurrenceItems).map((item) => [item.value, item] as const),
  );

  return groups.map((group) => {
    if (!isNewThreadInProjectGroup(group.value, newThreadInGroupValue)) return group;
    return {
      ...group,
      items: group.items.map((item) => {
        if (item.kind !== "action" || excludedValues.has(item.value)) return item;
        const numbered = numberedByItemValue.get(item.value);
        if (numbered) return numbered;
        const { shortcutCommand: _shortcutCommand, ...itemWithoutShortcut } = item;
        return itemWithoutShortcut;
      }),
    };
  });
}

interface ProjectItemsInput {
  readonly projectGroupByTargetKey: ReadonlyMap<string, SidebarProjectSnapshot>;
  readonly tagsByProjectKey?: ReadonlyMap<string, readonly string[]>;
  readonly locationByEnvironmentId: ReadonlyMap<EnvironmentId, CommandPaletteProjectLocation>;
  readonly runProject: (project: CommandPaletteProject) => Promise<void>;
  readonly pin?: (project: CommandPaletteProject) => CommandPaletteItemPin | null;
}

function projectTagsFor(
  input: Pick<ProjectItemsInput, "projectGroupByTargetKey" | "tagsByProjectKey">,
  project: Pick<Project, "environmentId" | "id">,
): readonly string[] {
  const group = input.projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`);
  return group ? (input.tagsByProjectKey?.get(group.projectKey) ?? []) : [];
}

/** A grouped project shows a nested checkout's icon when its own has none, as the sidebar does. */
function projectFaviconIcon(input: ProjectItemsInput) {
  return (project: CommandPaletteProject) => (
    <ProjectFavicon
      project={project}
      fallbackProjects={groupIconFallbacks(
        input.projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`)
          ?.memberProjects ?? [],
        project,
      )}
      className={ITEM_ICON_CLASS}
    />
  );
}

/** Projects as root search results; a grouped project matches on every member. */
export function buildProjectSearchItems(
  input: ProjectItemsInput & { readonly projects: ReadonlyArray<CommandPaletteProject> },
  resolve: MessageResolver = mSource,
) {
  const membersOf = (project: CommandPaletteProject) =>
    input.projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`)?.memberProjects ?? [
      project,
    ];
  return buildProjectActionItems({
    projects: input.projects,
    valuePrefix: "project",
    searchTerms: (project) => [
      ...buildCommandPaletteProjectMetadata(
        {
          projects: membersOf(project),
          locationByEnvironmentId: input.locationByEnvironmentId,
        },
        resolve,
      ).searchTerms,
      ...projectTagsFor(input, project),
    ],
    renderDescription: (project) => {
      const members = membersOf(project);
      const metadata = buildCommandPaletteProjectMetadata(
        {
          projects: members,
          locationByEnvironmentId: input.locationByEnvironmentId,
        },
        resolve,
      );
      return members.length > 1 ? (
        <span className="truncate">
          {metadata.environmentLabels.map((label, index) => (
            <Fragment key={label}>
              {index > 0 ? " · " : null}
              <bdi dir={textDirection(label)}>{label}</bdi>
            </Fragment>
          ))}
        </span>
      ) : (
        <ProjectLocationDescription
          location={input.locationByEnvironmentId.get(project.environmentId)}
          workspaceRoot={project.workspaceRoot}
        />
      );
    },
    icon: projectFaviconIcon(input),
    runProject: input.runProject,
    ...(input.pin ? { pin: input.pin } : {}),
  });
}

/** Projects to start a thread in or move one to, with the "No project" row in its place. */
export function buildNewThreadInProjectItems(
  input: ProjectItemsInput & {
    readonly searchScope: "group" | "project";
    readonly entries: ReadonlyArray<{
      readonly group: Pick<SidebarProjectSnapshot, "displayName" | "pinned">;
      readonly targetProject: Project;
      readonly isPreferred: boolean;
    }>;
    readonly isScratch: (project: Project) => boolean;
    readonly currentProjectKey: string | null;
    readonly noProject: Pick<CommandPaletteActionItem, "title" | "shortcutCommand" | "run"> | null;
  },
): CommandPaletteActionItem[] {
  const entries = input.entries.map((entry) => ({
    ...entry,
    isScratch: input.isScratch(entry.targetProject),
    pinned: entry.group.pinned,
  }));
  const items = buildProjectActionItems({
    projects: entries
      .filter((entry) => !entry.isScratch)
      .map(({ group, targetProject }) => ({ ...targetProject, displayName: group.displayName })),
    valuePrefix: "new-thread-in",
    searchTerms: (project) => {
      const group =
        input.searchScope === "group"
          ? input.projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`)
          : undefined;
      const location = input.locationByEnvironmentId.get(project.environmentId);
      return [
        ...(group?.memberProjects.flatMap((member) => {
          const pathTerm = projectSearchPathTerm(member.workspaceRoot);
          return pathTerm ? [member.title, pathTerm] : [member.title];
        }) ?? []),
        ...(location ? [location.label] : []),
        ...projectTagsFor(input, project),
      ];
    },
    renderDescription: (project) => (
      <ProjectLocationDescription
        location={input.locationByEnvironmentId.get(project.environmentId)}
        workspaceRoot={project.workspaceRoot}
        current={input.currentProjectKey === `${project.environmentId}:${project.id}`}
        tags={projectTagsFor(input, project)}
      />
    ),
    icon: projectFaviconIcon(input),
    runProject: input.runProject,
    ...(input.pin ? { pin: input.pin } : {}),
  });
  if (input.noProject === null) return items;
  return items.toSpliced(newThreadNoProjectIndex(entries), 0, {
    kind: "action",
    value: NEW_THREAD_NO_PROJECT_VALUE,
    searchTerms: ["no project", "without project", "none"],
    icon: <MessageSquareDashedIcon className={ITEM_ICON_CLASS} />,
    ...input.noProject,
  });
}

/** Group the project picker by workspace tags when any project has tags; keep Current/Pinned at top. */
export function buildTaggedNewThreadInProjectGroups(input: {
  readonly items: ReadonlyArray<CommandPaletteActionItem>;
  readonly projectGroupByTargetKey: ReadonlyMap<string, SidebarProjectSnapshot>;
  readonly tagsByProjectKey: ReadonlyMap<string, readonly string[]>;
  readonly currentProjectKey: string | null;
  readonly newThreadInGroupValue: string;
  readonly emptyFallbackItem: CommandPaletteActionItem;
  readonly labels: {
    readonly projects: string;
    readonly untagged: string;
  };
}): CommandPaletteGroup[] {
  if (input.items.length === 0) {
    return [
      {
        value: input.newThreadInGroupValue,
        label: input.labels.projects,
        items: [input.emptyFallbackItem],
      },
    ];
  }

  const targetKeyOf = (item: CommandPaletteActionItem) =>
    item.value.startsWith("new-thread-in:") ? item.value.slice("new-thread-in:".length) : null;

  const projectItems = input.items.filter((item) => item.value !== NEW_THREAD_NO_PROJECT_VALUE);
  const noProjectItem =
    input.items.find((item) => item.value === NEW_THREAD_NO_PROJECT_VALUE) ?? null;

  const partitioned = partitionProjectsByTags(projectItems, {
    isPinned: (item) => {
      const targetKey = targetKeyOf(item);
      if (targetKey === null) return false;
      if (targetKey === input.currentProjectKey) return true;
      return input.projectGroupByTargetKey.get(targetKey)?.pinned === true;
    },
    getTags: (item) => {
      const targetKey = targetKeyOf(item);
      if (targetKey === null) return [];
      const group = input.projectGroupByTargetKey.get(targetKey);
      return group ? (input.tagsByProjectKey.get(group.projectKey) ?? []) : [];
    },
  });

  if (!partitioned.hasAnyTags) {
    return [
      {
        value: input.newThreadInGroupValue,
        label: input.labels.projects,
        items: input.items,
      },
    ];
  }

  const topItems: CommandPaletteActionItem[] = [...partitioned.pinned];
  if (noProjectItem !== null) topItems.push(noProjectItem);
  const topValues = new Set(topItems.map((item) => item.value));
  const seenTagValues = new Set<string>(topValues);

  const groups: CommandPaletteGroup[] = [];
  if (topItems.length > 0) {
    groups.push({
      value: input.newThreadInGroupValue,
      label: input.labels.projects,
      items: topItems,
    });
  }

  for (const section of partitioned.tagSections) {
    const sectionItems = section.projects.map((item) => {
      const alreadyShown = seenTagValues.has(item.value);
      seenTagValues.add(item.value);
      const { shortcutCommand: _shortcutCommand, ...itemWithoutShortcut } = item;
      return {
        ...(alreadyShown ? itemWithoutShortcut : item),
        value: `${item.value}${TAG_ITEM_VALUE_MARKER}${section.tag}`,
      };
    });
    groups.push({
      value:
        groups.length === 0
          ? input.newThreadInGroupValue
          : `${input.newThreadInGroupValue}:tag:${section.tag}`,
      label: section.tag,
      items: sectionItems,
    });
  }

  if (partitioned.untagged.length > 0) {
    groups.push({
      value:
        groups.length === 0
          ? input.newThreadInGroupValue
          : `${input.newThreadInGroupValue}:untagged`,
      label: input.labels.untagged,
      items: partitioned.untagged,
    });
  }

  return groups;
}

function ProjectLocationDescription(props: {
  readonly location: CommandPaletteProjectLocation | undefined;
  readonly workspaceRoot: string;
  readonly current?: boolean;
  readonly tags?: readonly string[];
}) {
  const gt = useGT();
  const location: CommandPaletteProjectLocation = props.location ?? {
    kind: "remote",
    label: gt({ context: "machine location" })`Remote`,
    machine: "server",
  };
  return (
    <span className="flex min-w-0 items-center gap-1">
      {props.current ? (
        <>
          <span className="shrink-0">
            <T context="this project is the current one">Current</T>
          </span>
          <CommandPaletteMetaDot />
        </>
      ) : null}
      <span className="inline-flex min-w-0 items-center gap-1">
        {location.kind === "remote" ? (
          <EnvironmentMachineIcon
            aria-hidden
            kind={location.machine}
            className={COMMAND_PALETTE_META_ICON_CLASS}
          />
        ) : null}
        <span className="truncate" dir={textDirection(location.label)}>
          {location.label}
        </span>
      </span>
      <CommandPaletteMetaDot />
      <span dir="ltr" className="min-w-0 flex-1 truncate">
        {props.workspaceRoot}
      </span>
      {props.tags && props.tags.length > 0 ? (
        <span className="ml-1 hidden shrink-0 items-center gap-1 sm:inline-flex">
          {props.tags.slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="max-w-20 truncate rounded bg-secondary px-1.5 py-0.5 text-3xs font-medium text-muted-foreground"
              dir="auto"
            >
              {tag}
            </span>
          ))}
          {props.tags.length > 2 ? (
            <span className="text-3xs text-muted-foreground">+{props.tags.length - 2}</span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

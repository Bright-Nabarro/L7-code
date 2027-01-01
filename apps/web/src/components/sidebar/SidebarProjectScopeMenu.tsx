import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { partitionProjectsByTags } from "@t3tools/client-runtime/state/project-tags";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { part, plural, T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderPlusIcon,
  ListFilterIcon,
  SettingsIcon,
  TagIcon,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useReducer,
  useRef,
  useState,
} from "react";

import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { useProjectTags } from "~/hooks/useProjectTags";
import { shortcutLabelForCommand } from "~/keybindings";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { textDirection } from "~/textDirection";
import { useUiStateStore } from "~/uiStateStore";
import { SidebarEnvironmentFilter } from "./SidebarEnvironmentFilter";
import { ProjectRowActions } from "../ProjectComboboxRow";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { ProjectFavicon } from "../ProjectFavicon";
import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";
import { openProjectTagsDialog } from "../ProjectTagsDialog";
import { ADD_PROJECT_SCOPE_ITEM_VALUE, reduceSidebarProjectScopeMenuState } from "../Sidebar.logic";
import { useVirtualizedCombobox, VirtualizedComboboxList } from "../VirtualizedComboboxList";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { TooltipScrollDismissArea } from "../ui/tooltip";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

const ALL_PROJECTS_SCOPE_VALUE = "all";
const TAG_HEADER_PREFIX = "\0tag-header:";
const TAG_ITEM_PREFIX = "\0tag-item:";
const UNTAGGED_SECTION_KEY = "\u0001untagged";

const EMPTY_PROJECT_GROUP_MAP: ReadonlyMap<string, SidebarProjectSnapshot> = new Map();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function identityKey(value: string) {
  return value;
}

function makeTagHeaderKey(tag: string): string {
  return `${TAG_HEADER_PREFIX}${tag}`;
}

function parseTagHeaderKey(key: string): string | null {
  return key.startsWith(TAG_HEADER_PREFIX) ? key.slice(TAG_HEADER_PREFIX.length) : null;
}

function makeTagItemKey(tag: string, projectKey: string): string {
  return `${TAG_ITEM_PREFIX}${tag}\0${projectKey}`;
}

function resolveProjectKeyFromItemKey(key: string): string {
  if (!key.startsWith(TAG_ITEM_PREFIX)) return key;
  const separatorIndex = key.indexOf("\0", TAG_ITEM_PREFIX.length);
  return separatorIndex === -1 ? key : key.slice(separatorIndex + 1);
}

function isTagNestedItemKey(key: string): boolean {
  return key.startsWith(TAG_ITEM_PREFIX);
}

function ProjectScopeRowIcon(props: {
  readonly isSelected: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span className="relative flex shrink-0">
      {props.children}
      {props.isSelected ? (
        <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full bg-primary ring-2 ring-popover">
          <CheckIcon className="size-2 text-primary-foreground" strokeWidth={4} aria-hidden />
        </span>
      ) : null}
    </span>
  );
}

export interface SidebarProjectScopeMenuProps {
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly environments: readonly { environmentId: EnvironmentId; label: string }[];
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly onChangeEnvironmentFilter: (next: ReadonlySet<EnvironmentId>) => void;
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly scopedProjectGroups: readonly SidebarProjectSnapshot[];
  readonly projectScopeKeys: readonly string[];
  readonly showProjectEnvironments: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
  readonly onToggleProjectScopeKey: (key: string) => void;
  readonly onOpenProjectSettings: (projectGroup: SidebarProjectSnapshot) => void;
  readonly onOpenAddProject: () => void;
}

/**
 * Isolated sidebar project scope dropdown. Keeps transient open/search state and virtualized
 * list work out of `Sidebar` so opening or filtering never re-renders thread rows.
 */
export function SidebarProjectScopeMenu({
  triggerRef,
  environments,
  excludedEnvironmentIds,
  onChangeEnvironmentFilter,
  scopeGroups,
  scopedProjectGroups,
  projectScopeKeys,
  showProjectEnvironments,
  primaryEnvironmentId,
  environmentMachineById,
  keybindings,
  onSetProjectScopeKeys,
  onToggleProjectScopeKey,
  onOpenProjectSettings,
  onOpenAddProject,
}: SidebarProjectScopeMenuProps) {
  const gt = useGT();
  const selected = environments.filter(
    (environment) => !excludedEnvironmentIds.has(environment.environmentId),
  );
  const filtered = selected.length < environments.length;
  const showEnvironmentFilter = environments.length > 1 || filtered;
  const environmentLabel = !filtered
    ? gt`All environments`
    : selected.length === 0
      ? gt`No environments`
      : selected.length === 1
        ? selected[0]!.label
        : gt`${plural(
            { count: selected.length },
            {
              one: part`${{ count: selected.length }} environments`,
              other: part`${{ count: selected.length }} environments`,
            },
          )}`;

  const projectLabel =
    scopedProjectGroups.length > 0
      ? gt`Projects: ${{ projects: scopedProjectGroups.map((project) => project.displayName).join(", ") }}`
      : gt`Projects`;
  const [menuState, dispatchMenu] = useReducer(reduceSidebarProjectScopeMenuState, {
    open: false,
    query: "",
  });
  const [popupMounted, setPopupMounted] = useState(false);
  const hasPopupContent = menuState.open || popupMounted;
  const baseFilter = ComboboxPrimitive.useFilter();
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const { getGroupTags, canEditProjectTags } = useProjectTags(scopeGroups);
  const projectTagExpandedByName = useUiStateStore((store) => store.projectTagExpandedByName);
  const setProjectTagExpanded = useUiStateStore((store) => store.setProjectTagExpanded);
  const combobox = useVirtualizedCombobox();
  // Safari may click after Ctrl+click opens settings; suppress that selection until the picker reopens.
  const suppressNextScopeChangeRef = useRef(false);

  const projectGroupByScopeKey: ReadonlyMap<string, SidebarProjectSnapshot> = hasPopupContent
    ? new Map(scopeGroups.map((project) => [project.projectKey, project] as const))
    : EMPTY_PROJECT_GROUP_MAP;

  // Pinning from a row keeps base project order stable while the menu is open.
  const orderedProjectKeys = useOrderWhileOpen(
    scopeGroups.map((project) => project.projectKey),
    identityKey,
    hasPopupContent,
  );
  const orderedProjects = hasPopupContent
    ? orderedProjectKeys.flatMap((key) => {
        const project = projectGroupByScopeKey.get(key);
        return project ? [project] : [];
      })
    : scopeGroups;

  const tagsByProjectKey = new Map<string, readonly string[]>();
  for (const project of orderedProjects) {
    tagsByProjectKey.set(project.projectKey, getGroupTags(project));
  }
  const partitioned = partitionProjectsByTags(orderedProjects, {
    isPinned: (project) => Boolean(project.pinned || project.isScratch),
    getTags: (project) => tagsByProjectKey.get(project.projectKey) ?? [],
  });
  const untaggedLabel = gt`Untagged`;
  const collapsibleSections = [
    ...partitioned.tagSections.map((section) => ({
      key: section.tag,
      label: section.tag,
      projects: section.projects,
    })),
    ...(partitioned.untagged.length > 0
      ? [
          {
            key: UNTAGGED_SECTION_KEY,
            label: untaggedLabel,
            projects: partitioned.untagged,
          },
        ]
      : []),
  ];
  const tagSectionByKey = new Map(
    collapsibleSections.map((section) => [section.key, section] as const),
  );

  // Keeping string keys available while closed lets Base UI track selectedIndex before open
  // without allocating row maps or search sets.
  const visibleKeys: readonly string[] = !partitioned.hasAnyTags
    ? [ADD_PROJECT_SCOPE_ITEM_VALUE, ALL_PROJECTS_SCOPE_VALUE, ...orderedProjectKeys]
    : [
        ADD_PROJECT_SCOPE_ITEM_VALUE,
        ALL_PROJECTS_SCOPE_VALUE,
        ...partitioned.pinned.map((project) => project.projectKey),
        ...collapsibleSections.flatMap((section) => {
          const headerKey = makeTagHeaderKey(section.key);
          const expanded = projectTagExpandedByName[section.key] ?? false;
          if (!expanded) return [headerKey];
          return [
            headerKey,
            ...section.projects.map((project) => makeTagItemKey(section.key, project.projectKey)),
          ];
        }),
      ];

  const projectScopeKeySet: ReadonlySet<string> = hasPopupContent
    ? new Set(projectScopeKeys)
    : EMPTY_STRING_SET;

  const selectedKey =
    projectScopeKeys.length === 0
      ? ALL_PROJECTS_SCOPE_VALUE
      : projectScopeKeys.length > 1
        ? null
        : (visibleKeys.find((key) => resolveProjectKeyFromItemKey(key) === projectScopeKeys[0]) ??
          null);

  const initialSelectedIndex =
    hasPopupContent && projectScopeKeys.length > 0
      ? visibleKeys.findIndex((key) => resolveProjectKeyFromItemKey(key) === projectScopeKeys[0])
      : -1;

  const normalizedQuery = hasPopupContent ? menuState.query.trim().normalize("NFC") : "";
  const filteredKeys: readonly string[] =
    !hasPopupContent || normalizedQuery.length === 0
      ? visibleKeys
      : orderedProjects
          .filter((project) => {
            if (baseFilter.contains(project.displayName.normalize("NFC"), normalizedQuery)) {
              return true;
            }
            const tags = tagsByProjectKey.get(project.projectKey) ?? [];
            if (tags.some((tag) => baseFilter.contains(tag.normalize("NFC"), normalizedQuery))) {
              return true;
            }
            return (
              tags.length === 0 &&
              !project.isScratch &&
              !project.pinned &&
              baseFilter.contains(untaggedLabel.normalize("NFC"), normalizedQuery)
            );
          })
          .map((project) => project.projectKey);

  const comboboxItems = normalizedQuery.length > 0 ? filteredKeys : visibleKeys;

  const labelForKey = (key: string) => {
    if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) return gt`Add project`;
    if (key === ALL_PROJECTS_SCOPE_VALUE) return gt`All projects`;
    const tagHeader = parseTagHeaderKey(key);
    if (tagHeader !== null) return tagSectionByKey.get(tagHeader)?.label ?? tagHeader;
    const projectKey = resolveProjectKeyFromItemKey(key);
    return projectGroupByScopeKey.get(projectKey)?.displayName ?? key;
  };

  const pinShortcutLabel = hasPopupContent
    ? shortcutLabelForCommand(keybindings, "thread.pin")
    : null;

  const handleProjectSettings = (
    event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLInputElement>,
    projectGroup: SidebarProjectSnapshot,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    suppressNextScopeChangeRef.current = true;
    combobox.clearHighlight();
    dispatchMenu({ type: "project-settings-opened" });
    onOpenProjectSettings(projectGroup);
  };

  const handleEditProjectTags = (
    event: ReactMouseEvent<HTMLElement>,
    projectGroup: SidebarProjectSnapshot,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    suppressNextScopeChangeRef.current = true;
    combobox.clearHighlight();
    dispatchMenu({ type: "open-changed", open: false });
    openProjectTagsDialog(projectGroup);
  };

  const selectTagProjects = (tag: string, additive: boolean) => {
    const section = tagSectionByKey.get(tag);
    if (!section || section.projects.length === 0) return;
    const tagProjectKeys = section.projects.map((project) => project.projectKey);
    const allSelected = tagProjectKeys.every((key) => projectScopeKeySet.has(key));
    if (additive) {
      if (allSelected) {
        const tagSet = new Set(tagProjectKeys);
        onSetProjectScopeKeys(projectScopeKeys.filter((key) => !tagSet.has(key)));
      } else {
        onSetProjectScopeKeys([...new Set([...projectScopeKeys, ...tagProjectKeys])]);
      }
      return;
    }
    const exactMatch = allSelected && projectScopeKeys.length === tagProjectKeys.length;
    onSetProjectScopeKeys(exactMatch ? [] : tagProjectKeys);
  };

  const commitKeySelection = (key: string) => {
    if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) {
      dispatchMenu({ type: "open-changed", open: false });
      onOpenAddProject();
      return;
    }
    if (key === ALL_PROJECTS_SCOPE_VALUE) {
      onSetProjectScopeKeys([]);
      return;
    }
    const projectKey = resolveProjectKeyFromItemKey(key);
    onSetProjectScopeKeys([projectKey]);
  };

  const listExtraData = {
    projectScopeKeys,
    showProjectEnvironments,
    primaryEnvironmentId,
    environmentMachineById,
    pinShortcutLabel,
    scopeGroups,
    projectTagExpandedByName,
    tagsByProjectKey,
  };

  return (
    <Combobox
      items={comboboxItems}
      filteredItems={filteredKeys}
      autoHighlight
      virtualized
      itemToStringLabel={labelForKey}
      open={menuState.open}
      onOpenChange={(open, eventDetails) => {
        if (eventDetails.isCanceled) return;
        if (open) {
          suppressNextScopeChangeRef.current = false;
          setPopupMounted(true);
        }
        if (!open) combobox.clearHighlight();
        dispatchMenu({ type: "open-changed", open });
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setPopupMounted(false);
      }}
      onItemHighlighted={(key, eventDetails) => {
        combobox.onItemHighlighted(menuState.open, key, eventDetails);
      }}
      value={selectedKey}
      onValueChange={(key, eventDetails) => {
        if (suppressNextScopeChangeRef.current) {
          suppressNextScopeChangeRef.current = false;
          return;
        }
        if (!key) return;
        const tagHeader = parseTagHeaderKey(key);
        if (tagHeader !== null) {
          eventDetails.cancel();
          if (eventDetails.event instanceof MouseEvent && eventDetails.event.shiftKey) {
            selectTagProjects(tagHeader, true);
          } else {
            const expanded = projectTagExpandedByName[tagHeader] ?? false;
            setProjectTagExpanded(tagHeader, !expanded);
          }
          return;
        }
        if (
          key !== ADD_PROJECT_SCOPE_ITEM_VALUE &&
          key !== ALL_PROJECTS_SCOPE_VALUE &&
          eventDetails.event instanceof MouseEvent &&
          eventDetails.event.shiftKey
        ) {
          // Canceling skips Base UI's commit, which would freeze the search query, and its close.
          eventDetails.cancel();
          onToggleProjectScopeKey(resolveProjectKeyFromItemKey(key));
          return;
        }
        commitKeySelection(key);
      }}
    >
      <ComboboxTrigger
        ref={triggerRef}
        render={
          <SidebarHeaderIconButton
            label={
              filtered
                ? gt`${{ projects: projectLabel }} · ${{ environments: environmentLabel }}`
                : projectLabel
            }
          />
        }
      >
        {scopedProjectGroups.length > 1 ? (
          <span className="flex shrink-0">
            {scopedProjectGroups.slice(0, 2).map((project, index) => (
              <span
                key={project.projectKey}
                className={
                  index === 0 ? "flex" : "-ml-1 flex rounded-[25%] bg-sidebar ring-2 ring-sidebar"
                }
              >
                <ProjectFavicon
                  project={project}
                  fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                  className="size-3.5"
                />
              </span>
            ))}
          </span>
        ) : scopedProjectGroups[0] ? (
          <span className="flex shrink-0">
            <ProjectFavicon
              project={scopedProjectGroups[0]}
              fallbackProjects={groupIconFallbacks(
                scopedProjectGroups[0].memberProjects,
                scopedProjectGroups[0],
              )}
              className="size-4"
            />
          </span>
        ) : (
          <ListFilterIcon className="size-4" />
        )}
        {filtered ? (
          <span
            aria-hidden
            className="absolute top-1 right-1 size-1.5 rounded-full bg-warning ring-2 ring-sidebar"
          />
        ) : null}
      </ComboboxTrigger>
      {/* Refocusing the trigger after a pointer close shows its focus ring and opens its tooltip. */}
      <ComboboxPopup
        maxHeight={showEnvironmentFilter ? "available" : "default"}
        aria-label={gt`Projects`}
        align="start"
        collisionAvoidance={{ side: "flip", align: "shift" }}
        className="w-[min(18rem,var(--available-width))] overflow-hidden"
        finalFocus={(closeType) => closeType === "keyboard"}
        render={<TooltipScrollDismissArea holdPositionOnExit />}
      >
        <ComboboxSearchInput
          aria-label={gt`Search projects`}
          placeholder={gt`Search projects...`}
          value={menuState.query}
          onKeyDown={(event) => {
            if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) {
              return;
            }
            const scopeKey = combobox.getHighlightedKey();
            const highlightedTag = scopeKey ? parseTagHeaderKey(scopeKey) : null;
            const resolvedScopeKey = scopeKey ? resolveProjectKeyFromItemKey(scopeKey) : null;
            const project = resolvedScopeKey ? projectGroupByScopeKey.get(resolvedScopeKey) : null;
            // The thread pin shortcut pins the highlighted project here.
            if (
              project &&
              canPinProjectGroup(project) &&
              isProjectPinShortcut(event, keybindings)
            ) {
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) toggleProjectGroupPin(project);
              return;
            }
            if (event.ctrlKey || event.altKey || event.metaKey) return;
            if (event.shiftKey && event.key === "Enter") {
              if (highlightedTag !== null) {
                event.preventDefault();
                selectTagProjects(highlightedTag, true);
                return;
              }
              if (!project) return;
              event.preventDefault();
              onToggleProjectScopeKey(project.projectKey);
              return;
            }
            if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) {
              return;
            }
            if (project) handleProjectSettings(event, project);
          }}
          onChange={(event) => {
            dispatchMenu({
              type: "query-changed",
              query: event.target.value,
            });
          }}
        />
        <ComboboxEmpty>
          <T>No matching projects.</T>
        </ComboboxEmpty>
        <VirtualizedComboboxList
          items={filteredKeys}
          controller={combobox}
          extraData={listExtraData}
          initialSelectedIndex={initialSelectedIndex}
          searchQuery={menuState.query}
          aria-multiselectable
          aria-label={gt`Projects`}
          renderItem={(key, index) => {
            const label = labelForKey(key);
            if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) {
              return (
                <ComboboxItem
                  key={key}
                  index={index}
                  aria-posinset={index + 1}
                  aria-setsize={filteredKeys.length}
                  hideIndicator
                  value={key}
                >
                  <FolderPlusIcon className="size-4 shrink-0" />
                  <span dir="auto" className="min-w-0 truncate text-sm">
                    {label}
                  </span>
                  {/* Keeps "Add project" as tall as the project rows. */}
                  <span className="ml-auto size-7 shrink-0 sm:size-6" />
                </ComboboxItem>
              );
            }
            const tagHeader = parseTagHeaderKey(key);
            if (tagHeader !== null) {
              const section = tagSectionByKey.get(tagHeader);
              const sectionLabel = section?.label ?? tagHeader;
              const count = section?.projects.length ?? 0;
              const expanded = projectTagExpandedByName[tagHeader] ?? false;
              const allTagSelected =
                section !== undefined &&
                section.projects.length > 0 &&
                section.projects.every((item) => projectScopeKeySet.has(item.projectKey));
              const someTagSelected =
                section !== undefined &&
                section.projects.some((item) => projectScopeKeySet.has(item.projectKey));
              return (
                <ComboboxItem
                  key={key}
                  index={index}
                  aria-posinset={index + 1}
                  aria-setsize={filteredKeys.length}
                  aria-expanded={expanded}
                  hideIndicator
                  value={key}
                  data-selected={undefined}
                >
                  {expanded ? (
                    <ChevronDownIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  ) : (
                    <ChevronRightIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  )}
                  <ProjectScopeRowIcon isSelected={allTagSelected}>
                    <TagIcon
                      className={
                        someTagSelected
                          ? "size-3.5 shrink-0 text-primary"
                          : "size-3.5 shrink-0 text-muted-foreground"
                      }
                      aria-hidden
                    />
                  </ProjectScopeRowIcon>
                  <span
                    className="min-w-0 truncate text-xs font-medium text-muted-foreground"
                    dir={textDirection(sectionLabel)}
                  >
                    {sectionLabel}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground/70">
                    {count}
                  </span>
                  <span className="ml-auto flex shrink-0 items-center">
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      tabIndex={-1}
                      aria-hidden="true"
                      title={gt`Filter by tag ${{ tag: sectionLabel }}`}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        selectTagProjects(tagHeader, event.shiftKey);
                        if (!event.shiftKey) {
                          dispatchMenu({ type: "open-changed", open: false });
                        }
                      }}
                    >
                      <ListFilterIcon className="size-3.5" />
                    </Button>
                  </span>
                </ComboboxItem>
              );
            }
            const resolvedProjectKey = resolveProjectKeyFromItemKey(key);
            const project = projectGroupByScopeKey.get(resolvedProjectKey) ?? null;
            const isNestedInTag = isTagNestedItemKey(key);
            const isSelected = project
              ? projectScopeKeySet.has(project.projectKey)
              : projectScopeKeys.length === 0;
            return (
              <ComboboxItem
                key={key}
                index={index}
                aria-posinset={index + 1}
                aria-setsize={filteredKeys.length}
                hideIndicator
                value={key}
                aria-selected={isSelected}
                // The icon badge marks selection; Base UI's single value would shade one row.
                data-selected={undefined}
                onContextMenu={(event) => {
                  if (project) handleProjectSettings(event, project);
                }}
              >
                {isNestedInTag ? <span aria-hidden className="w-3 shrink-0" /> : null}
                <ProjectScopeRowIcon isSelected={isSelected}>
                  {project ? (
                    <ProjectFavicon
                      project={project}
                      fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                      className="size-4 shrink-0"
                      defer
                    />
                  ) : (
                    <FolderIcon className="size-4 shrink-0" />
                  )}
                </ProjectScopeRowIcon>
                <span
                  className="min-w-0 truncate text-sm"
                  dir={project ? textDirection(label) : undefined}
                >
                  {label}
                </span>
                {project && showProjectEnvironments ? (
                  <ProjectEnvironmentBadge
                    group={project}
                    primaryEnvironmentId={primaryEnvironmentId}
                    machineByEnvironmentId={environmentMachineById}
                  />
                ) : null}
                {project ? (
                  <ProjectRowActions
                    tags={
                      !project.isScratch && canEditProjectTags(project) ? (
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          tabIndex={-1}
                          aria-hidden="true"
                          title={gt`Edit tags for ${{ project: project.displayName }}`}
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            handleEditProjectTags(event, project);
                          }}
                        >
                          <TagIcon className="size-3.5" />
                        </Button>
                      ) : null
                    }
                    pin={
                      canPinProjectGroup(project) ? (
                        <ProjectPinButton
                          name={project.displayName}
                          pinned={project.pinned}
                          shortcutLabel={pinShortcutLabel}
                          onToggle={() => toggleProjectGroupPin(project)}
                        />
                      ) : null
                    }
                    settings={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        tabIndex={-1}
                        aria-hidden="true"
                        title={gt`Project settings for ${{ project: project.displayName }}`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          handleProjectSettings(event, project);
                        }}
                      >
                        <SettingsIcon className="size-3.5" />
                      </Button>
                    }
                  />
                ) : (
                  // Keeps "All projects" as tall as the project rows.
                  <span className="ml-auto size-7 shrink-0 sm:size-6" />
                )}
              </ComboboxItem>
            );
          }}
        />
        {showEnvironmentFilter ? (
          <SidebarEnvironmentFilter
            label={environmentLabel}
            selectedCount={selected.length}
            environments={environments}
            excludedEnvironmentIds={excludedEnvironmentIds}
            machineByEnvironmentId={environmentMachineById}
            primaryEnvironmentId={primaryEnvironmentId}
            onChange={onChangeEnvironmentFilter}
          />
        ) : null}
      </ComboboxPopup>
    </Combobox>
  );
}

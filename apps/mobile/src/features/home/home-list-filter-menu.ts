import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import { partitionProjectsByTags } from "@t3tools/client-runtime/state/project-tags";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import { mSource, msg } from "gt-react-native";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { MessageResolver } from "../../i18n/messages";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";

export interface HomeListFilterMenuEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly icon: (typeof ENVIRONMENT_MACHINE_SYMBOLS)[EnvironmentMachineKind];
}

export function homeListFilterEnvironments(
  environments: ReadonlyArray<WorkspaceEnvironment>,
  machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>,
) {
  return orderPinnedEnvironmentsFirst(
    Arr.sort(
      environments
        .filter((environment) => environment.isEnabled)
        .map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.environmentLabel,
          icon: ENVIRONMENT_MACHINE_SYMBOLS[
            machineByEnvironmentId.get(environment.environmentId) ?? "server"
          ],
          connectionState: environment.connectionState,
          isPinned: environment.isPinned,
        })),
      Order.mapInput(Order.String, (environment: { readonly label: string }) => environment.label),
    ),
    (environment) => environment.isPinned,
  );
}

export interface HomeListFilterMenuProject {
  readonly key: string;
  readonly label: string;
  readonly pinned?: boolean;
  readonly isScratch?: boolean;
  readonly tags?: readonly string[];
}

export function buildHomeListFilterMenuItems(
  props: {
    readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
    readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
    readonly selectedEnvironmentId: EnvironmentId | null;
    readonly selectedProjectKey: string | null;
    readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
    readonly onProjectChange: (projectKey: string | null) => void;
    readonly onSelectThreads?: () => void;
  },
  resolve: MessageResolver = mSource,
): AppBarMenuItem[] {
  const items: AppBarMenuItem[] = [
    ...(props.onSelectThreads
      ? [
          {
            id: "select-threads",
            title: resolve(msg("Select threads")),
            icon: "checkmark.circle",
            onPress: props.onSelectThreads,
          },
        ]
      : []),
    {
      id: "environment",
      title: resolve(msg({ context: "filter menu heading" })`Environment`),
      items: [
        {
          id: "all-environments",
          title: resolve(msg("All environments")),
          selected: props.selectedEnvironmentId === null,
          onPress: () => props.onEnvironmentChange(null),
        },
        ...props.environments.map((environment) => ({
          id: `environment:${environment.environmentId}`,
          title: environment.label,
          icon: environment.icon,
          selected: props.selectedEnvironmentId === environment.environmentId,
          onPress: () => props.onEnvironmentChange(environment.environmentId),
        })),
      ],
    },
  ];

  if (props.projects.length > 0) {
    const partitioned = partitionProjectsByTags(props.projects, {
      isPinned: (project) => project.pinned === true || project.isScratch === true,
      getTags: (project) => project.tags ?? [],
    });
    const toProjectItem = (project: HomeListFilterMenuProject, idPrefix = "project:") => ({
      id: `${idPrefix}${project.key}`,
      title: project.label,
      selected: props.selectedProjectKey === project.key,
      onPress: () => props.onProjectChange(project.key),
    });

    const untaggedLabel = resolve(msg("Untagged"));
    const projectMenuItems: AppBarMenuItem[] = !partitioned.hasAnyTags
      ? [
          {
            id: "project:all",
            title: resolve(msg("All projects")),
            selected: props.selectedProjectKey === null,
            onPress: () => props.onProjectChange(null),
          },
          ...props.projects.map((project) => toProjectItem(project)),
        ]
      : [
          {
            id: "project:all",
            title: resolve(msg("All projects")),
            selected: props.selectedProjectKey === null,
            onPress: () => props.onProjectChange(null),
          },
          ...partitioned.pinned.map((project) => toProjectItem(project)),
          ...partitioned.tagSections.map((section) => ({
            id: `project-tag:${section.tag}`,
            title: `${section.tag} (${section.projects.length})`,
            icon: "tag",
            items: section.projects.map((project) =>
              toProjectItem(project, `project-tag:${section.tag}:`),
            ),
          })),
          ...(partitioned.untagged.length > 0
            ? [
                {
                  id: "project-tag:\u0001untagged",
                  title: `${untaggedLabel} (${partitioned.untagged.length})`,
                  icon: "tag",
                  items: partitioned.untagged.map((project) =>
                    toProjectItem(project, "project-tag:\u0001untagged:"),
                  ),
                },
              ]
            : []),
        ];

    items.push({
      id: "project",
      title: resolve(msg({ context: "filter menu heading" })`Project`),
      items: projectMenuItems,
    });
  }

  return items;
}

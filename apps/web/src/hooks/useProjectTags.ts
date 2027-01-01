import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  collectAllProjectTags,
  normalizeProjectTags,
  resolveProjectGroupTags,
  type ProjectTagsByProjectId,
} from "@t3tools/client-runtime/state/project-tags";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { IsoDateTime, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { msg, useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { readEnvironment } from "../state/environments";
import { environmentServerConfigsAtom, serverEnvironment } from "../state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

type TaggedProjectGroup = {
  readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
};

export function useProjectTagsByEnvironment() {
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const map = new Map<EnvironmentId, ProjectTagsByProjectId | undefined>();
  for (const [environmentId, config] of serverConfigs) {
    map.set(environmentId, config.settings.l7ProjectTags);
  }
  return map;
}

export function useProjectTags(groups?: ReadonlyArray<TaggedProjectGroup>) {
  const m = useMessages();
  const tagsByEnvironmentId = useProjectTagsByEnvironment();
  const persistSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "project tags update",
    reportFailure: false,
  });

  const envRefs = [...tagsByEnvironmentId.keys()].map((environmentId) => ({
    environmentId,
  }));
  const writableEnvironmentIds = useEnvironmentsWithScope(envRefs, AuthSettingsWriteScope);

  const getGroupTags = (group: TaggedProjectGroup): string[] =>
    resolveProjectGroupTags(group.memberProjectRefs, tagsByEnvironmentId);

  const allTags = (() => {
    if (groups) {
      return collectAllProjectTags(
        groups.map((group) =>
          resolveProjectGroupTags(group.memberProjectRefs, tagsByEnvironmentId),
        ),
      );
    }
    const allLists: ReadonlyArray<string>[] = [];
    for (const byProject of tagsByEnvironmentId.values()) {
      if (!byProject) continue;
      for (const entry of Object.values(byProject)) {
        if (entry?.tags.length) allLists.push(entry.tags);
      }
    }
    return collectAllProjectTags(allLists);
  })();

  const canEditProjectTags = (group: TaggedProjectGroup): boolean =>
    group.memberProjectRefs.some((ref) => {
      const env = readEnvironment(ref.environmentId);
      return (
        env?.connection.phase === "connected" &&
        env.serverConfig !== null &&
        writableEnvironmentIds.has(ref.environmentId)
      );
    });

  const setProjectGroupTags = async (
    group: TaggedProjectGroup,
    rawTags: ReadonlyArray<string>,
  ): Promise<boolean> => {
    const normalized = normalizeProjectTags(rawTags);
    const updatedAt = IsoDateTime.make(new Date().toISOString());

    // Group writable & connected members by environment so each machine gets one atomic patch.
    // Offline machines are skipped cleanly; LWW (`updatedAt`) ensures online edits win immediately.
    const projectIdsByEnvironment = new Map<EnvironmentId, ProjectId[]>();
    for (const ref of group.memberProjectRefs) {
      const env = readEnvironment(ref.environmentId);
      if (env?.connection.phase !== "connected" || env.serverConfig === null) continue;
      if (!readEnvironmentScope(ref.environmentId, AuthSettingsWriteScope)) continue;
      const list = projectIdsByEnvironment.get(ref.environmentId);
      if (list) list.push(ref.projectId);
      else projectIdsByEnvironment.set(ref.environmentId, [ref.projectId]);
    }

    if (projectIdsByEnvironment.size === 0) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Failed to update project tags")),
          description: m(
            msg("Connect an environment with settings write permission and try again."),
          ),
        }),
      );
      return false;
    }

    let anySuccess = false;
    let firstFailure: { readonly label: string; readonly description: string } | null = null;
    for (const [environmentId, projectIds] of projectIdsByEnvironment) {
      const l7ProjectTags: Record<ProjectId, { tags: string[]; updatedAt: IsoDateTime }> = {};
      for (const projectId of projectIds) {
        l7ProjectTags[projectId] = { tags: normalized, updatedAt };
      }
      const result = await persistSettings({
        environmentId,
        input: { patch: { l7ProjectTags } },
      });
      if (result._tag === "Success") {
        anySuccess = true;
      } else if (!isAtomCommandInterrupted(result) && firstFailure === null) {
        const error = squashAtomCommandFailure(result);
        const label = readEnvironment(environmentId)?.label ?? environmentId;
        firstFailure = {
          label,
          description:
            (error instanceof Error ? thrownErrorMessage(error, m) : null) ??
            m(msg("An error occurred.")),
        };
      }
    }

    if (firstFailure !== null) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg`Failed to save tags on ${{ label: firstFailure.label }}`),
          description: firstFailure.description,
        }),
      );
    }

    return anySuccess && firstFailure === null;
  };

  return {
    tagsByEnvironmentId,
    allTags,
    getGroupTags,
    canEditProjectTags,
    setProjectGroupTags,
  };
}

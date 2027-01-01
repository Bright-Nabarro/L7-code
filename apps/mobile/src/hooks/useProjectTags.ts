import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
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
import { msg, useMessages } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { useServerConfigs } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

export function useMobileProjectTags(
  memberRefLists?: ReadonlyArray<ReadonlyArray<ScopedProjectRef>>,
) {
  const m = useMessages();
  const serverConfigs = useServerConfigs();
  const persistSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "project tags update",
    reportFailure: false,
  });

  const tagsByEnvironmentId = new Map<EnvironmentId, ProjectTagsByProjectId | undefined>();
  for (const [environmentId, config] of serverConfigs) {
    tagsByEnvironmentId.set(environmentId, config.settings.l7ProjectTags);
  }

  const envRefs = [...tagsByEnvironmentId.keys()].map((environmentId) => ({ environmentId }));
  const writableEnvironmentIds = useEnvironmentsWithScope(envRefs, AuthSettingsWriteScope);

  const getGroupTags = (memberRefs: ReadonlyArray<ScopedProjectRef>): string[] =>
    resolveProjectGroupTags(memberRefs, tagsByEnvironmentId);

  const allTags = (() => {
    if (memberRefLists) {
      return collectAllProjectTags(
        memberRefLists.map((refs) => resolveProjectGroupTags(refs, tagsByEnvironmentId)),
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

  const canEditProjectTags = (memberRefs: ReadonlyArray<ScopedProjectRef>): boolean =>
    memberRefs.some(
      (ref) =>
        serverConfigs.has(ref.environmentId) && writableEnvironmentIds.has(ref.environmentId),
    );

  const setProjectGroupTags = async (
    memberRefs: ReadonlyArray<ScopedProjectRef>,
    rawTags: ReadonlyArray<string>,
  ): Promise<boolean> => {
    const normalized = normalizeProjectTags(rawTags);
    const updatedAt = IsoDateTime.make(new Date().toISOString());

    const projectIdsByEnvironment = new Map<EnvironmentId, ProjectId[]>();
    for (const ref of memberRefs) {
      if (!serverConfigs.has(ref.environmentId)) continue;
      if (!readEnvironmentScope(ref.environmentId, AuthSettingsWriteScope)) continue;
      const list = projectIdsByEnvironment.get(ref.environmentId);
      if (list) list.push(ref.projectId);
      else projectIdsByEnvironment.set(ref.environmentId, [ref.projectId]);
    }

    if (projectIdsByEnvironment.size === 0) {
      Dialog.alert(
        m(msg("Failed to update project tags")),
        m(msg("Connect an environment with settings write permission and try again.")),
      );
      return false;
    }

    let anySuccess = false;
    let firstError: string | null = null;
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
      } else if (!isAtomCommandInterrupted(result) && firstError === null) {
        const error = squashAtomCommandFailure(result);
        firstError =
          (error instanceof Error ? errorDisplayMessage(error, m) : null) ??
          m(msg("An error occurred."));
      }
    }

    if (firstError !== null) {
      Dialog.alert(m(msg("Failed to update project tags")), firstError);
    }

    return anySuccess && firstError === null;
  };

  return {
    allTags,
    getGroupTags,
    canEditProjectTags,
    setProjectGroupTags,
  };
}

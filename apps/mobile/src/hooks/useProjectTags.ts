import { useAtomValue } from "@effect/atom-react";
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
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { appAtomRegistry } from "../state/atom-registry";
import { connectedEnvironmentIdsAtom, environmentPresentations } from "../state/presentation";
import { environmentServerConfigsAtom, serverEnvironment } from "../state/server";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

const projectTagsByEnvironmentAtom = Atom.make((get) => {
  const serverConfigs = get(environmentServerConfigsAtom);
  const map = new Map<EnvironmentId, ProjectTagsByProjectId | undefined>();
  for (const [environmentId, config] of serverConfigs) {
    map.set(environmentId, config.settings.l7ProjectTags);
  }
  return map;
}).pipe(
  Atom.withEquality(
    (
      left: ReadonlyMap<EnvironmentId, ProjectTagsByProjectId | undefined>,
      right: ReadonlyMap<EnvironmentId, ProjectTagsByProjectId | undefined>,
    ) => {
      if (left.size !== right.size) return false;
      for (const [id, value] of left) {
        if (!right.has(id) || right.get(id) !== value) return false;
      }
      return true;
    },
  ),
  Atom.withLabel("mobile-project-tags-by-environment"),
);

const writableConnectedEnvironmentIdsAtom = Atom.make((get) => {
  const connectedIds = get(connectedEnvironmentIdsAtom);
  const writable = new Set<EnvironmentId>();
  for (const environmentId of connectedIds) {
    const presentation = get(environmentPresentations.presentationAtom(environmentId));
    if (presentation?.connection.phase !== "connected" || presentation.serverConfig === null) {
      continue;
    }
    if (
      sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthSettingsWriteScope,
      )
    ) {
      writable.add(environmentId);
    }
  }
  return writable;
}).pipe(
  Atom.withEquality((left: ReadonlySet<EnvironmentId>, right: ReadonlySet<EnvironmentId>) => {
    if (left.size !== right.size) return false;
    for (const id of left) {
      if (!right.has(id)) return false;
    }
    return true;
  }),
  Atom.withLabel("mobile-project-tags-writable-environments"),
);

/** Read-only lookup for list and picker screens; avoids permission/command subscriptions on hot paths. */
export function useMobileProjectTagLookup() {
  const tagsByEnvironmentId = useAtomValue(projectTagsByEnvironmentAtom);
  return (memberRefs: ReadonlyArray<ScopedProjectRef>): string[] =>
    resolveProjectGroupTags(memberRefs, tagsByEnvironmentId);
}

export function useMobileProjectTags(
  memberRefLists?: ReadonlyArray<ReadonlyArray<ScopedProjectRef>>,
) {
  const m = useMessages();
  const tagsByEnvironmentId = useAtomValue(projectTagsByEnvironmentAtom);
  const writableEnvironmentIds = useAtomValue(writableConnectedEnvironmentIdsAtom);
  const persistSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "project tags update",
    reportFailure: false,
  });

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
    memberRefs.some((ref) => writableEnvironmentIds.has(ref.environmentId));

  const setProjectGroupTags = async (
    memberRefs: ReadonlyArray<ScopedProjectRef>,
    rawTags: ReadonlyArray<string>,
  ): Promise<boolean> => {
    const normalized = normalizeProjectTags(rawTags);
    const updatedAt = IsoDateTime.make(new Date().toISOString());

    // Write only to currently connected, writable environments; offline machines are skipped cleanly.
    const projectIdsByEnvironment = new Map<EnvironmentId, ProjectId[]>();
    for (const ref of memberRefs) {
      const presentation = appAtomRegistry.get(
        environmentPresentations.presentationAtom(ref.environmentId),
      );
      if (presentation?.connection.phase !== "connected" || presentation.serverConfig === null) {
        continue;
      }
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

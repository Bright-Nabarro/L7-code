import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ServerSettings } from "@t3tools/contracts/settings";

export type ProjectTagEntry = ServerSettings["l7ProjectTags"][ProjectId];
export type ProjectTagsByProjectId = Readonly<Record<string, ProjectTagEntry | undefined>>;

export const PROJECT_TAG_MAX_LENGTH = 64;
export const PROJECT_TAGS_MAX_COUNT = 24;

/** Normalize a single user-entered workspace tag; returns null when empty or invalid. */
export function normalizeProjectTag(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > PROJECT_TAG_MAX_LENGTH) return null;
  if (/[\p{Cc}]/u.test(trimmed)) return null;
  return trimmed;
}

/** Trim, validate, and deduplicate workspace tags while preserving entry order. */
export function normalizeProjectTags(rawTags: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of rawTags) {
    const tag = normalizeProjectTag(raw);
    if (tag === null || seen.has(tag)) continue;
    seen.add(tag);
    normalized.push(tag);
    if (normalized.length >= PROJECT_TAGS_MAX_COUNT) break;
  }
  return normalized;
}

/**
 * Resolve the effective tags for a logical project group spanning one or more environments.
 * When any member carries an `updatedAt` timestamp, the latest edit wins (LWW) so updating
 * while another machine is offline takes effect immediately, including clearing all tags.
 * Without timestamps, members' tags are unioned.
 */
export function resolveProjectGroupTags(
  memberRefs: ReadonlyArray<ScopedProjectRef>,
  tagsByEnvironmentId: ReadonlyMap<EnvironmentId, ProjectTagsByProjectId | undefined>,
): string[] {
  let latestEntry: ProjectTagEntry | null = null;
  let latestTimestamp = Number.NEGATIVE_INFINITY;
  const untimedTags: string[] = [];

  for (const ref of memberRefs) {
    const entry = tagsByEnvironmentId.get(ref.environmentId)?.[ref.projectId];
    if (!entry) continue;
    const parsedTime = entry.updatedAt ? Date.parse(entry.updatedAt) : Number.NaN;
    if (Number.isFinite(parsedTime)) {
      if (parsedTime > latestTimestamp) {
        latestTimestamp = parsedTime;
        latestEntry = entry;
      }
    } else {
      untimedTags.push(...entry.tags);
    }
  }

  if (latestEntry !== null) {
    return normalizeProjectTags(latestEntry.tags);
  }
  return normalizeProjectTags(untimedTags);
}

/** Collect all distinct tag names across project groups, sorted alphabetically. */
export function collectAllProjectTags(tagLists: ReadonlyArray<ReadonlyArray<string>>): string[] {
  const unique = new Set<string>();
  for (const list of tagLists) {
    for (const tag of list) {
      const normalized = normalizeProjectTag(tag);
      if (normalized !== null) unique.add(normalized);
    }
  }
  return [...unique].sort((left, right) => left.localeCompare(right));
}

export interface ProjectTagSection<TProject> {
  readonly tag: string;
  readonly projects: readonly TProject[];
}

export interface PartitionedTaggedProjects<TProject> {
  readonly hasAnyTags: boolean;
  readonly pinned: readonly TProject[];
  readonly tagSections: readonly ProjectTagSection<TProject>[];
  readonly untagged: readonly TProject[];
}

/**
 * Partition projects into:
 * - `pinned`: pinned projects shown directly at the top;
 * - `tagSections`: one section per tag containing every project with that tag (including pinned ones);
 * - `untagged`: non-pinned projects that have no tags.
 */
export function partitionProjectsByTags<TProject>(
  projects: ReadonlyArray<TProject>,
  options: {
    readonly isPinned: (project: TProject) => boolean;
    readonly getTags: (project: TProject) => ReadonlyArray<string>;
  },
): PartitionedTaggedProjects<TProject> {
  const pinned: TProject[] = [];
  const untagged: TProject[] = [];
  const byTag = new Map<string, TProject[]>();

  for (const project of projects) {
    const isPinned = options.isPinned(project);
    if (isPinned) pinned.push(project);
    const tags = options.getTags(project);
    if (tags.length === 0) {
      if (!isPinned) untagged.push(project);
      continue;
    }
    for (const tag of tags) {
      let bucket = byTag.get(tag);
      if (!bucket) {
        bucket = [];
        byTag.set(tag, bucket);
      }
      bucket.push(project);
    }
  }

  const tagSections: ProjectTagSection<TProject>[] = [...byTag.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([tag, bucket]) => ({ tag, projects: bucket }));

  return {
    hasAnyTags: tagSections.length > 0,
    pinned,
    tagSections,
    untagged,
  };
}

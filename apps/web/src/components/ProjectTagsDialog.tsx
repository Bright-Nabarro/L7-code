import {
  normalizeProjectTag,
  normalizeProjectTags,
  PROJECT_TAG_MAX_LENGTH,
  PROJECT_TAGS_MAX_COUNT,
} from "@t3tools/client-runtime/state/project-tags";
import { T, useGT } from "gt-react";
import { CheckIcon, PlusIcon, TagIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";

import { useProjectTags } from "../hooks/useProjectTags";
import { cn, randomUUID } from "../lib/utils";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { DialogWindow } from "./DialogWindow";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";

interface ProjectTagsDialogRequest {
  readonly key: string;
  readonly group: SidebarProjectSnapshot;
}

const useProjectTagsDialogStore = create<{ request: ProjectTagsDialogRequest | null }>(() => ({
  request: null,
}));

export function openProjectTagsDialog(group: SidebarProjectSnapshot) {
  useProjectTagsDialogStore.setState({ request: { key: randomUUID(), group } });
}

export function ProjectTagsDialogHost() {
  const request = useProjectTagsDialogStore((state) => state.request);
  if (!request) return null;
  const close = () => {
    if (useProjectTagsDialogStore.getState().request === request) {
      useProjectTagsDialogStore.setState({ request: null });
    }
  };
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <ProjectTagsDialog group={request.group} close={close} />
    </DialogWindow>
  );
}

export function ProjectTagsEditor(props: {
  readonly tags: ReadonlyArray<string>;
  readonly allTags: ReadonlyArray<string>;
  readonly disabled?: boolean;
  readonly onChange: (nextTags: string[]) => void;
  readonly inputDraft?: string;
  readonly onInputDraftChange?: (value: string) => void;
  readonly autoFocus?: boolean;
}) {
  const gt = useGT();
  const [internalDraft, setInternalDraft] = useState("");
  const draft = props.inputDraft ?? internalDraft;
  const setDraft = props.onInputDraftChange ?? setInternalDraft;

  const commitDraft = () => {
    const pieces = draft
      .split(/[,，]/)
      .map((part) => normalizeProjectTag(part))
      .filter((part): part is string => part !== null);
    if (pieces.length === 0) return;
    props.onChange(normalizeProjectTags([...props.tags, ...pieces]));
    setDraft("");
  };

  const toggleTag = (tag: string) => {
    if (props.disabled) return;
    const exists = props.tags.includes(tag);
    props.onChange(
      exists
        ? props.tags.filter((item) => item !== tag)
        : normalizeProjectTags([...props.tags, tag]),
    );
  };

  const availableSuggestions = props.allTags.filter((tag) => !props.tags.includes(tag));
  const atLimit = props.tags.length >= PROJECT_TAGS_MAX_COUNT;

  return (
    <div className="space-y-3">
      {props.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {props.tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-secondary/70 px-2.5 py-0.5 text-xs font-medium text-foreground"
            >
              <TagIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate" dir="auto">
                {tag}
              </span>
              <button
                type="button"
                disabled={props.disabled}
                aria-label={gt`Remove tag ${{ tag }}`}
                onClick={() => toggleTag(tag)}
                className="ml-0.5 rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                <XIcon className="size-3" aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>No tags yet. Add one below to group this project.</T>
        </p>
      )}

      <div className="flex items-center gap-2">
        <Input
          size="sm"
          autoFocus={props.autoFocus}
          disabled={props.disabled || atLimit}
          maxLength={PROJECT_TAG_MAX_LENGTH}
          placeholder={gt`Add tag...`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") {
              if (draft.trim().length > 0) {
                event.preventDefault();
                commitDraft();
              }
            }
          }}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.disabled || atLimit || normalizeProjectTag(draft) === null}
          onClick={commitDraft}
        >
          <PlusIcon className="size-3.5" aria-hidden />
          <T>Add</T>
        </Button>
      </div>

      {availableSuggestions.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-xs text-muted-foreground">
            <T>Existing tags</T>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {availableSuggestions.map((tag) => (
              <button
                key={tag}
                type="button"
                disabled={props.disabled || atLimit}
                onClick={() => toggleTag(tag)}
                className={cn(
                  "inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full border border-border/80 bg-background px-2.5 py-0.5 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50",
                )}
              >
                <PlusIcon className="size-3 shrink-0" aria-hidden />
                <span className="truncate" dir="auto">
                  {tag}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ProjectTagsDialog({
  group,
  close,
}: {
  readonly group: SidebarProjectSnapshot;
  readonly close: () => void;
}) {
  const gt = useGT();
  const { allTags, getGroupTags, canEditProjectTags, setProjectGroupTags } = useProjectTags();
  const [tags, setTags] = useState<string[]>(() => getGroupTags(group));
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const canEdit = canEditProjectTags(group);

  const save = async () => {
    if (saving || !canEdit) return;
    const pending = draft
      .split(/[,，]/)
      .map((part) => normalizeProjectTag(part))
      .filter((part): part is string => part !== null);
    const nextTags = normalizeProjectTags([...tags, ...pending]);
    setSaving(true);
    const ok = await setProjectGroupTags(group, nextTags);
    setSaving(false);
    if (ok) close();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt`Tags for ${{ project: group.displayName }}`}</DialogTitle>
          <DialogDescription>
            <T>Organize workspaces with flat tags. Tags sync across connected machines.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ProjectTagsEditor
            tags={tags}
            allTags={allTags}
            disabled={!canEdit || saving}
            onChange={setTags}
            inputDraft={draft}
            onInputDraftChange={setDraft}
            autoFocus
          />
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={saving} onClick={close}>
            <T>Cancel</T>
          </Button>
          <Button type="button" disabled={!canEdit || saving} onClick={() => void save()}>
            <CheckIcon className="size-3.5" aria-hidden />
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

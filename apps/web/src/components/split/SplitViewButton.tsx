import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { T, useGT } from "gt-react";
import { Columns2Icon } from "lucide-react";
import { useState } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { MAX_SPLIT_PANES, useSplitViewStore } from "../../splitViewStore";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";

/** Rows the picker shows at once; the search narrows the rest. */
const PICKER_LIMIT = 50;

/** Threads a pane can show: live top-level threads other than the ones already on screen. */
function splitPickerThreads(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly shownKeys: ReadonlySet<string>;
  readonly projectTitleOf: (thread: EnvironmentThreadShell) => string | null;
  readonly query: string;
}): EnvironmentThreadShell[] {
  const query = input.query.trim().toLowerCase();
  return input.threads
    .filter(
      (thread) =>
        thread.archivedAt === null &&
        thread.deletedAt == null &&
        // Side chats and subagents open beside their parent thread already.
        thread.lineage.sideChat !== true &&
        thread.lineage.relationshipToParent !== "subagent" &&
        !input.shownKeys.has(
          scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id }),
        ),
    )
    .filter(
      (thread) =>
        query.length === 0 ||
        thread.title.toLowerCase().includes(query) ||
        (input.projectTitleOf(thread)?.toLowerCase().includes(query) ?? false),
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, PICKER_LIMIT);
}

/** Opens another thread in a column beside the main view. */
export function SplitViewButton(props: { readonly primaryThreadKey: string }) {
  const gt = useGT();
  const wideEnough = useMediaQuery("lg");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const paneKeys = useSplitViewStore((state) => state.paneKeys);
  const threads = useVisibleThreadShells(open);
  const projects = useProjects();
  if (!wideEnough) return null;

  const projectTitles = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project.title]),
  );
  const projectTitleOf = (thread: EnvironmentThreadShell) =>
    projectTitles.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
  const shownKeys = new Set([props.primaryThreadKey, ...paneKeys]);
  const items = open ? splitPickerThreads({ threads, shownKeys, projectTitleOf, query }) : [];
  const full = paneKeys.filter((key) => key !== props.primaryThreadKey).length >= MAX_SPLIT_PANES;
  const label = full
    ? gt("Open in split view (replaces the rightmost pane)")
    : gt("Open in split view");

  return (
    <Combobox<EnvironmentThreadShell>
      items={items}
      filteredItems={items}
      autoHighlight
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery("");
      }}
      value={null}
      itemToStringLabel={(thread) => thread.title}
      onValueChange={(thread) => {
        if (thread === null) return;
        setOpen(false);
        useSplitViewStore
          .getState()
          .openPane({ environmentId: thread.environmentId, threadId: thread.id });
      }}
    >
      <SharedTooltipTrigger render={<span className="flex shrink-0" />} label={label} side="bottom">
        <ComboboxTrigger
          aria-label={label}
          render={
            <Toggle
              className="shrink-0 [-webkit-app-region:no-drag]"
              pressed={open}
              variant="ghost"
              size="sm"
            />
          }
        >
          <Columns2Icon className="size-4" />
        </ComboboxTrigger>
      </SharedTooltipTrigger>
      <ComboboxPopup align="end" className="flex w-80 flex-col">
        <ComboboxSearchInput
          placeholder={gt("Search threads…")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>
          <T>No threads found.</T>
        </ComboboxEmpty>
        <ComboboxList scrollAreaClassName="max-h-80">
          {(thread: EnvironmentThreadShell) => {
            const projectTitle = projectTitleOf(thread);
            return (
              <ComboboxItem
                hideIndicator
                key={scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id })}
                value={thread}
              >
                <div className="flex w-full min-w-0 flex-col">
                  <span className="truncate">{thread.title}</span>
                  {projectTitle ? (
                    <span className="truncate text-xs text-muted-foreground">{projectTitle}</span>
                  ) : null}
                </div>
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

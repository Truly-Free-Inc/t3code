import type {
  EnvironmentId,
  TeamRelayChatOverview,
  TeamRelayChatSearchHit,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { channelTitle, displayName } from "./teamRelayChat.logic";
import { useTeamRelayChatAction } from "./useTeamRelayChatAction";

const DEBOUNCE_MS = 200;

/**
 * Messaging search (Mod+F while Messaging is open). The relay searches only what this person
 * may read; scoping goes in the request's fields, never in the query text.
 */
export function TeamRelaySearchDialog({
  environmentId,
  overview,
  currentGroupId,
  initialQuery = "",
  onClose,
  onJump,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  /** The channel on screen, offered as a scope. */
  readonly currentGroupId: string | null;
  readonly initialQuery?: string;
  readonly onClose: () => void;
  readonly onJump: (groupId: string, messageId: string) => void;
}) {
  const gt = useGT();
  const { act, failure, busy } = useTeamRelayChatAction(environmentId);
  const [query, setQuery] = useState(initialQuery);
  const [here, setHere] = useState(currentGroupId !== null && initialQuery.trim() === "");
  const [hits, setHits] = useState<ReadonlyArray<TeamRelayChatSearchHit> | null>(null);
  const [searched, setSearched] = useState("");
  const [active, setActive] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the pending relay search when the dialog closes.
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const search = async (text: string, scoped: boolean) => {
    if (timer.current !== null) clearTimeout(timer.current);
    const trimmed = text.trim();
    if (trimmed === "") {
      setHits(null);
      return;
    }
    const result = await act({
      _tag: "search",
      search: {
        query: trimmed,
        limit: 50,
        ...(scoped && currentGroupId !== null ? { groupIds: [currentGroupId] } : {}),
      },
    });
    setSearched(trimmed);
    setActive(0);
    setHits(result?.found ?? []);
  };
  const schedule = (text: string, scoped: boolean) => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => void search(text, scoped), DEBOUNCE_MS);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fires the server search when opened with a pre-filled query from the sidebar search row
  useEffect(() => {
    const trimmed = initialQuery.trim();
    if (trimmed === "") return;
    let cancelled = false;
    void act({ _tag: "search", search: { query: trimmed, limit: 50 } }).then((result) => {
      if (cancelled) return;
      setSearched(trimmed);
      setActive(0);
      setHits(result?.found ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [act, initialQuery]);

  const jump = (hit: TeamRelayChatSearchHit) => {
    onJump(hit.groupId, hit.message.id);
    onClose();
  };
  const channelName = (groupId: string) => {
    const channel = overview.channels.find((c) => c.groupId === groupId);
    return channel ? channelTitle(channel, overview) : groupId;
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Search Messaging</T>
          </DialogTitle>
          <DialogDescription>
            <T>Searches the channels and DMs you can read. Confidential DMs aren't searched.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <Input
              autoFocus
              aria-label={gt`Search messages`}
              placeholder={gt`Search messages`}
              value={query}
              maxLength={256}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                schedule(event.currentTarget.value, here);
              }}
              onKeyDown={(event) => {
                const list = hits ?? [];
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  if (list.length === 0) return;
                  event.preventDefault();
                  const step = event.key === "ArrowDown" ? 1 : -1;
                  setActive((active + step + list.length) % list.length);
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const hit = list[active];
                  if (hit && searched === query.trim()) jump(hit);
                  else void search(query, here);
                }
              }}
            />
            {currentGroupId !== null ? (
              <label className="flex items-center gap-2 text-sm">
                <Switch
                  size="sm"
                  checked={here}
                  onCheckedChange={(checked) => {
                    setHere(checked);
                    schedule(query, checked);
                  }}
                />
                {gt`Only in ${{ channel: channelName(currentGroupId) }}`}
              </label>
            ) : null}
            {failure ? (
              <p className="text-destructive text-sm" role="alert">
                {failure}
              </p>
            ) : busy ? (
              <p className="text-muted-foreground text-sm" role="status">
                {gt`Searching…`}
              </p>
            ) : hits !== null && hits.length === 0 ? (
              <p className="text-muted-foreground text-sm" role="status">
                {gt`No messages matched "${{ query: searched }}" in conversations you can see.`}
              </p>
            ) : null}
            {hits !== null && hits.length > 0 ? (
              <ul
                role="listbox"
                aria-label={gt`Results`}
                className="grid max-h-96 gap-0.5 overflow-y-auto"
              >
                {hits.map((hit, index) => (
                  <li
                    key={`${hit.groupId}:${hit.message.id}`}
                    role="option"
                    aria-selected={index === active}
                  >
                    <button
                      type="button"
                      className={cn(
                        "grid w-full gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-accent",
                        index === active && "bg-accent",
                      )}
                      onClick={() => jump(hit)}
                    >
                      <span className="flex gap-2 text-muted-foreground text-xs">
                        <span className="truncate font-medium text-foreground">
                          {displayName(hit.message.author, overview.people)}
                        </span>
                        <span className="truncate">{channelName(hit.groupId)}</span>
                        <time className="ml-auto shrink-0">
                          {new Date(hit.message.createdAt * 1000).toLocaleString([], {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}
                        </time>
                      </span>
                      <span className="line-clamp-2 text-sm">{hit.message.content}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

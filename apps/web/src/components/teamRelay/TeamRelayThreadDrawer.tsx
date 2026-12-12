import type { EnvironmentId, TeamRelayChatOverview } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { TeamRelayComposer, type TeamRelayComposerSubmit } from "./TeamRelayComposer";
import {
  TeamRelayMessageRow,
  type TeamRelayMessageCapabilities,
  type TeamRelayMessageHandlers,
} from "./TeamRelayMessageRow";
import { threadOf, type TeamRelayTimelineItem } from "./teamRelayChat.logic";

/**
 * A thread beside the channel when there's room, over it when there isn't: below 1024px the
 * stream keeps at least 420px, so the drawer becomes a sheet, and below 768px it fills the pane.
 */
export function TeamRelayThreadDrawer({
  environmentId,
  overview,
  groupId,
  channelName,
  members,
  rootId,
  items,
  can,
  handlers,
  canWrite,
  busy,
  onPost,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly groupId: string;
  readonly channelName: string;
  readonly members: ReadonlyArray<string>;
  readonly rootId: string;
  readonly items: ReadonlyArray<TeamRelayTimelineItem>;
  readonly can: TeamRelayMessageCapabilities;
  readonly handlers: TeamRelayMessageHandlers;
  readonly canWrite: boolean;
  readonly busy: boolean;
  readonly onPost: (submit: TeamRelayComposerSubmit, alsoToChannel: boolean) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [alsoToChannel, setAlsoToChannel] = useState(false);
  const { root, replies } = threadOf(items, rootId);
  const threadCan = { ...can, reply: false };

  return (
    <aside
      aria-label={gt`Thread`}
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-background @3xl/messaging:inset-y-0 @3xl/messaging:right-0 @3xl/messaging:left-auto @3xl/messaging:w-96 @3xl/messaging:border-l @3xl/messaging:shadow-lg @5xl/messaging:static @5xl/messaging:shadow-none"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div className="flex min-h-11 items-center gap-2 border-b px-2 py-2">
        <Button
          size="sm"
          variant="ghost"
          className="@3xl/messaging:hidden"
          onClick={onClose}
          aria-label={gt`Back to ${{ channel: channelName }}`}
        >
          <ArrowLeftIcon />
          <span className="truncate">{channelName}</span>
        </Button>
        <h3 className="hidden flex-1 px-2 font-medium text-sm @3xl/messaging:block">
          <T>Thread</T>
        </h3>
        <Button
          size="icon-sm"
          variant="ghost"
          className="ml-auto hidden @3xl/messaging:inline-flex"
          aria-label={gt`Close thread`}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-2">
        {root ? (
          <TeamRelayMessageRow
            item={root}
            overview={overview}
            replyCount={null}
            can={threadCan}
            handlers={handlers}
            highlighted={false}
            busy={busy}
          />
        ) : (
          <p className="px-4 py-2 text-muted-foreground text-sm">
            {gt`This thread's first message isn't loaded. Scroll the channel back to find it.`}
          </p>
        )}
        <div className="my-2 flex items-center gap-2 px-4 text-muted-foreground text-xs">
          <span>
            {replies.length === 1 ? gt`1 reply` : gt`${{ count: replies.length }} replies`}
          </span>
          <span className="h-px flex-1 bg-border" />
        </div>
        {replies.map((reply) => (
          <TeamRelayMessageRow
            key={reply.id}
            item={reply}
            overview={overview}
            replyCount={null}
            can={threadCan}
            handlers={handlers}
            highlighted={false}
            busy={busy}
          />
        ))}
      </div>
      {canWrite ? (
        <div className="@container/pane border-t p-3">
          <TeamRelayComposer
            environmentId={environmentId}
            overview={overview}
            groupId={groupId}
            channelName={channelName}
            members={members}
            label={gt`Reply in thread`}
            placeholder={gt`Reply…`}
            submitLabel={gt`Reply`}
            allowAttachments
            allowMentions
            busy={busy}
            autoFocus
            onSubmit={async (submit) => {
              const ok = await onPost(submit, alsoToChannel);
              if (ok) setAlsoToChannel(false);
              return ok;
            }}
            onEscape={onClose}
          />
          <label className="mt-2 flex items-center gap-2 text-muted-foreground text-xs">
            <Checkbox
              checked={alsoToChannel}
              onCheckedChange={(checked) => setAlsoToChannel(checked === true)}
            />
            {gt`Also send to ${{ channel: channelName }}`}
          </label>
        </div>
      ) : null}
    </aside>
  );
}

import type { EnvironmentId, TeamRelayChatOverview } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  TeamRelayComposer,
  type RelayDrafts,
  type TeamRelayComposerSubmit,
} from "./TeamRelayComposer";
import {
  TeamRelayMessageRow,
  type TeamRelayMessageCapabilities,
  type TeamRelayMessageHandlers,
} from "./TeamRelayMessageRow";
import { threadOf, type TeamRelayTimelineItem } from "./teamRelayChat.logic";

export function TeamRelayThreadDrawer({
  drafts,
  environmentId,
  overview,
  groupId,
  channelName,
  members,
  rootId,
  highlightedId,
  items,
  can,
  handlers,
  canWrite,
  busy,
  onPost,
  onClose,
}: {
  readonly drafts: RelayDrafts;
  readonly environmentId: EnvironmentId;
  readonly overview: TeamRelayChatOverview;
  readonly groupId: string;
  readonly channelName: string;
  readonly members: ReadonlyArray<string>;
  readonly highlightedId: string | undefined;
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
      className="flex min-h-0 min-w-0 flex-1 flex-col @3xl/messaging:w-96 @3xl/messaging:flex-none @3xl/messaging:border-s"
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
      <div className="messages-timeline-scroll min-h-0 flex-1 overflow-y-auto overscroll-y-contain py-2">
        <div className="chat-content-lane">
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
              highlighted={reply.id === highlightedId}
              busy={busy}
            />
          ))}
        </div>
      </div>
      {canWrite ? (
        <div className="@container/pane chat-composer-lane pt-2 pb-3">
          <div className="chat-content-lane">
            <TeamRelayComposer
              drafts={drafts}
              draftKey={JSON.stringify([environmentId, overview.me, groupId, rootId])}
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
        </div>
      ) : null}
    </aside>
  );
}

import type {
  TeamRelayChatChannel,
  TeamRelayChatOverview,
  TeamRelayConversation,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  CompassIcon,
  HashIcon,
  LockIcon,
  PencilIcon,
  ShieldIcon,
  UserPlusIcon,
} from "lucide-react";

import { Button } from "../ui/button";
import { TeamRelayAvatar, TeamRelayAvatarStack } from "./TeamRelayAvatar";

/**
 * The top of a conversation's history, and the whole of an empty one: what this place is and
 * who is in it, as Slack opens every channel and DM.
 */
export function TeamRelayConversationIntro({
  overview,
  conversation,
  channel,
  title,
  canEdit,
  onAddPeople,
  onEditDetails,
  onBrowse,
}: {
  readonly overview: TeamRelayChatOverview;
  readonly conversation: TeamRelayConversation;
  readonly channel: TeamRelayChatChannel | undefined;
  readonly title: string;
  /** A member of a live channel: they can add people and edit its details. */
  readonly canEdit: boolean;
  readonly onAddPeople: () => void;
  readonly onEditDetails: () => void;
  readonly onBrowse: () => void;
}) {
  const gt = useGT();
  const confidential = conversation._tag === "confidential";
  const others = confidential
    ? [conversation.peer]
    : (channel?.members ?? []).filter((member) => member !== overview.me);

  if (confidential || channel?.kind === "dm") {
    return (
      <section
        aria-label={gt`Conversation start`}
        className="grid justify-items-start gap-3 px-3 pt-8 pb-4 @md/pane:px-5"
      >
        {others.length === 1 ? (
          <TeamRelayAvatar pubkey={others[0]!} people={overview.people} size={72} />
        ) : (
          <TeamRelayAvatarStack
            pubkeys={others}
            people={overview.people}
            size={72}
            max={3}
            className="-space-x-2"
          />
        )}
        <div className="grid gap-1">
          <h2 className="font-bold text-xl">{title}</h2>
          <p className="flex items-center gap-1.5 text-messaging-muted text-sm">
            {confidential ? (
              <>
                <LockIcon aria-hidden className="size-3.5 shrink-0" />
                {gt`End-to-end encrypted. Only you and this person can read it.`}
              </>
            ) : (
              <>
                <ShieldIcon aria-hidden className="size-3.5 shrink-0" />
                {gt`Your org can read standard DMs. Messages are kept forever and legal holds apply.`}
              </>
            )}
          </p>
        </div>
      </section>
    );
  }

  if (!channel || channel.kind === "t3_thread") return null;
  const Icon = channel.kind === "private" ? LockIcon : HashIcon;
  return (
    <section
      aria-label={gt`Channel start`}
      className="grid justify-items-start gap-3 px-3 pt-8 pb-4 @md/pane:px-5"
    >
      <div className="grid gap-1">
        <h2 className="flex items-center gap-1.5 font-bold text-2xl">
          <Icon aria-hidden className="size-6 shrink-0 text-messaging-muted" />
          <span className="min-w-0 truncate">{channel.name}</span>
        </h2>
        {channel.about ? <p className="text-foreground text-relay">{channel.about}</p> : null}
        <p className="text-messaging-muted text-sm">
          {gt`This is the start of #${{ channel: channel.name }}.`}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {canEdit ? (
          <>
            <Button size="sm" variant="outline" onClick={onAddPeople}>
              <UserPlusIcon />
              <T>Add people</T>
            </Button>
            <Button size="sm" variant="outline" onClick={onEditDetails}>
              <PencilIcon />
              <T>Edit details</T>
            </Button>
          </>
        ) : null}
        <Button size="sm" variant="outline" onClick={onBrowse}>
          <CompassIcon />
          <T>Browse channels</T>
        </Button>
      </div>
    </section>
  );
}

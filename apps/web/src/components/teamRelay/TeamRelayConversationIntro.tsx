import type {
  TeamRelayChatChannel,
  TeamRelayChatOverview,
  TeamRelayConversation,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { HashIcon, LockIcon, ShieldIcon, UserPlusIcon } from "lucide-react";

import { Button } from "../ui/button";
import { TeamRelayAvatar, TeamRelayAvatarStack } from "./TeamRelayAvatar";
import { displayName } from "./teamRelayChat.logic";

/**
 * The top of a conversation's history, and the whole of an empty one: what this place is and
 * who is in it, as Slack opens every channel and DM.
 */
export function TeamRelayConversationIntro({
  overview,
  conversation,
  channel,
  title,
  canAddPeople,
  onAddPeople,
}: {
  readonly overview: TeamRelayChatOverview;
  readonly conversation: TeamRelayConversation;
  readonly channel: TeamRelayChatChannel | undefined;
  readonly title: string;
  readonly canAddPeople: boolean;
  readonly onAddPeople: () => void;
}) {
  const gt = useGT();
  const confidential = conversation._tag === "confidential";
  const others = confidential
    ? [conversation.peer]
    : (channel?.members ?? []).filter((member) => member !== overview.me);

  if (confidential || channel?.kind === "dm") {
    const names = others.map((key) => displayName(key, overview.people));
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
            className="-space-x-4"
          />
        )}
        <div className="grid gap-1">
          <h2 className="font-bold text-xl">{title}</h2>
          <p className="text-muted-foreground text-sm">
            {others.length === 1
              ? gt`This is the start of your conversation with ${{ name: names[0] ?? title }}.`
              : gt`This is the start of your group conversation with ${{ names: names.join(", ") }}.`}
          </p>
        </div>
        <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
          {confidential ? (
            <>
              <LockIcon aria-hidden className="size-3.5" />
              {gt`End-to-end encrypted. Only you and this person can read it.`}
            </>
          ) : (
            <>
              <ShieldIcon aria-hidden className="size-3.5" />
              {gt`Your org can read standard DMs. Messages are kept forever and legal holds apply.`}
            </>
          )}
        </p>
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
          <Icon aria-hidden className="size-6 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{channel.name}</span>
        </h2>
        {channel.about ? <p className="text-foreground text-sm">{channel.about}</p> : null}
        <p className="text-muted-foreground text-sm">
          {gt`This is the start of #${{ channel: channel.name }}. Type @ to mention someone or a bot.`}
        </p>
      </div>
      {canAddPeople ? (
        <Button size="sm" variant="outline" onClick={onAddPeople}>
          <UserPlusIcon />
          <T>Add people</T>
        </Button>
      ) : null}
    </section>
  );
}

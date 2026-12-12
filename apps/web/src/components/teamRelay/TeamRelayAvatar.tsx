import type { TeamRelayChatPerson } from "@t3tools/contracts";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { BotAvatar } from "../bots/botPresentation";
import {
  avatarFill,
  distinctPeople,
  initialsFor,
  personKey,
  personOf,
  personPicture,
} from "./teamRelayAvatar.logic";

export type TeamRelayAvatarSize = 20 | 24 | 32 | 36 | 72;
export type TeamRelayPresence = "online" | "away" | "dnd" | "offline";

/** Radii near 22% of the side, kept on the radius scale. */
const SIZE_CLASSES: Record<TeamRelayAvatarSize, string> = {
  20: "size-5 rounded-sm text-3xs",
  24: "size-6 rounded-md text-2xs",
  32: "size-8 rounded-lg text-xs",
  36: "size-9 rounded-lg text-sm",
  72: "size-18 rounded-2xl text-2xl",
};

const PRESENCE_CLASSES: Record<TeamRelayPresence, string> = {
  online: "bg-success",
  away: "bg-warning",
  dnd: "bg-destructive",
  offline: "bg-background border border-muted-foreground/60",
};

/** URLs that failed once; every later avatar for them shows initials without asking again. */
const failedPictures = new Set<string>();

/**
 * A person or bot in Messaging: their profile picture, or white initials on their own colour.
 * Picture and colour come from the person, not the key, so every device of theirs looks the same.
 */
export function TeamRelayAvatar({
  pubkey,
  people,
  size,
  presence,
  ring = false,
  className,
}: {
  readonly pubkey: string;
  readonly people: ReadonlyArray<TeamRelayChatPerson>;
  readonly size: TeamRelayAvatarSize;
  readonly presence?: TeamRelayPresence | undefined;
  /** A background-coloured ring, for avatars that overlap in a stack. */
  readonly ring?: boolean;
  readonly className?: string | undefined;
}) {
  const person = personOf(pubkey, people);
  const picture = personPicture(pubkey, people);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showPicture =
    picture !== undefined && failedUrl !== picture && !failedPictures.has(picture);
  const frame = cn(
    "relative inline-flex shrink-0 select-none items-center justify-center",
    SIZE_CLASSES[size],
    ring && "ring-2 ring-background",
    className,
  );
  const dot = presence ? (
    <span
      data-presence-dot={presence}
      className={cn(
        "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background",
        size >= 36 && "size-2.5",
        PRESENCE_CLASSES[presence],
      )}
    />
  ) : null;

  if (person?.bot) {
    return (
      <span data-dm-avatar="bot" aria-hidden className={frame}>
        <BotAvatar
          seed={personKey(pubkey, people)}
          size="xs"
          animated={false}
          className="size-full rounded-[inherit]"
        />
        {dot}
      </span>
    );
  }
  return (
    <span
      data-dm-avatar="person"
      data-person={personKey(pubkey, people)}
      aria-hidden
      className={cn(
        frame,
        !showPicture && ["font-semibold text-white", avatarFill(pubkey, people)],
      )}
    >
      {showPicture ? (
        <img
          src={picture}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          className="size-full rounded-[inherit] bg-muted object-cover"
          onError={() => {
            failedPictures.add(picture);
            setFailedUrl(picture);
          }}
        />
      ) : (
        initialsFor(person?.displayName ?? pubkey.slice(0, 2))
      )}
      {dot}
    </span>
  );
}

/** Up to `max` distinct people, overlapping; one per person even across their device keys. */
export function TeamRelayAvatarStack({
  pubkeys,
  people,
  size,
  max = 3,
  className,
}: {
  readonly pubkeys: ReadonlyArray<string>;
  readonly people: ReadonlyArray<TeamRelayChatPerson>;
  readonly size: TeamRelayAvatarSize;
  readonly max?: number;
  readonly className?: string | undefined;
}) {
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center -space-x-1.5", className)}>
      {distinctPeople(pubkeys, people)
        .slice(0, max)
        .map((key) => (
          <TeamRelayAvatar key={key} pubkey={key} people={people} size={size} ring />
        ))}
    </span>
  );
}

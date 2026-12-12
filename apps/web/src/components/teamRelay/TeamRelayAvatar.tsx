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
  offline: "border border-muted-foreground/70",
};

/** URLs that failed once; every later avatar for them shows initials without asking again. */
const failedPictures = new Set<string>();

/**
 * A person or bot in Messaging: their profile picture, or initials on their own calm tint.
 * Picture and colour come from the person, not the key, so every device of theirs looks the same.
 */
export function TeamRelayAvatar({
  pubkey,
  people,
  size,
  presence,
  ring = false,
  surface = "background",
  className,
}: {
  readonly pubkey: string;
  readonly people: ReadonlyArray<TeamRelayChatPerson>;
  readonly size: TeamRelayAvatarSize;
  readonly presence?: TeamRelayPresence | undefined;
  /** A background-coloured ring, for avatars that overlap in a stack. */
  readonly ring?: boolean;
  /** The surface behind the avatar, so rings and the presence dot cut out cleanly. */
  readonly surface?: "background" | "sidebar" | "elevated" | undefined;
  readonly className?: string | undefined;
}) {
  const ringColor =
    surface === "sidebar"
      ? "ring-sidebar"
      : surface === "elevated"
        ? "ring-messaging-elevated"
        : "ring-background";
  const person = personOf(pubkey, people);
  const picture = personPicture(pubkey, people);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showPicture =
    picture !== undefined && failedUrl !== picture && !failedPictures.has(picture);
  const frame = cn(
    "relative inline-flex shrink-0 select-none items-center justify-center",
    SIZE_CLASSES[size],
    ring && ["ring-2", ringColor],
    className,
  );
  const dot = presence ? (
    <span
      data-presence-dot={presence}
      className={cn(
        "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2",
        ringColor,
        size >= 36 && "size-2.5",
        PRESENCE_CLASSES[presence],
        presence === "offline" &&
          (surface === "sidebar"
            ? "bg-sidebar"
            : surface === "elevated"
              ? "bg-messaging-elevated"
              : "bg-background"),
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
      className={cn(frame, !showPicture && ["font-semibold", avatarFill(pubkey, people)])}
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

/**
 * Up to `max` distinct people, one per person even across their device keys. They overlap only
 * by their background-coloured rings, so no face or initials is cut.
 */
export function TeamRelayAvatarStack({
  pubkeys,
  people,
  size,
  max = 3,
  surface,
  className,
}: {
  readonly pubkeys: ReadonlyArray<string>;
  readonly people: ReadonlyArray<TeamRelayChatPerson>;
  readonly size: TeamRelayAvatarSize;
  readonly max?: number;
  readonly surface?: "background" | "sidebar" | "elevated" | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center -space-x-0.5", className)}>
      {distinctPeople(pubkeys, people)
        .slice(0, max)
        .map((key) => (
          <TeamRelayAvatar
            key={key}
            pubkey={key}
            people={people}
            size={size}
            surface={surface}
            ring
          />
        ))}
    </span>
  );
}

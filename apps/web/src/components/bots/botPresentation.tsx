import {
  BOT_AVATAR_IDS,
  type Bot,
  type BotAvatarId,
  type BotId,
  type EnvironmentId,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { useServerConfigs } from "~/state/entities";

export type BotSpriteState = "idle" | "working" | "ready" | "off";

interface BotMascot {
  readonly id: BotAvatarId;
  readonly name: string;
  readonly tagline: string;
  readonly row: number;
  readonly toneClass: string;
}

export const BOT_MASCOTS: ReadonlyArray<BotMascot> = [
  {
    id: "pip",
    name: "Pip",
    tagline: msg("Cyber droid"),
    row: 0,
    toneClass: "bg-sky-500/15 text-sky-700 ring-sky-500/25 dark:text-sky-300",
  },
  {
    id: "ember",
    name: "Ember",
    tagline: msg("Flame kitsune"),
    row: 1,
    toneClass: "bg-orange-500/15 text-orange-700 ring-orange-500/25 dark:text-orange-300",
  },
  {
    id: "moss",
    name: "Moss",
    tagline: msg("Rune knight"),
    row: 2,
    toneClass: "bg-emerald-500/15 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300",
  },
  {
    id: "nova",
    name: "Nova",
    tagline: msg("Star voyager"),
    row: 3,
    toneClass: "bg-violet-500/15 text-violet-700 ring-violet-500/25 dark:text-violet-300",
  },
  {
    id: "bolt",
    name: "Bolt",
    tagline: msg("Arc raven"),
    row: 4,
    toneClass: "bg-amber-500/15 text-amber-700 ring-amber-500/25 dark:text-amber-300",
  },
  {
    id: "coral",
    name: "Coral",
    tagline: msg("Magma kaiju"),
    row: 5,
    toneClass: "bg-rose-500/15 text-rose-700 ring-rose-500/25 dark:text-rose-300",
  },
  {
    id: "frost",
    name: "Frost",
    tagline: msg("Cryo wolf"),
    row: 6,
    toneClass: "bg-cyan-500/15 text-cyan-700 ring-cyan-500/25 dark:text-cyan-300",
  },
  {
    id: "terry",
    name: "Terry",
    tagline: msg("Ace corgi"),
    row: 7,
    toneClass: "bg-indigo-500/15 text-indigo-700 ring-indigo-500/25 dark:text-indigo-300",
  },
] as const;

const BOT_MASCOT_BY_ID: Readonly<Record<BotAvatarId, BotMascot>> = Object.fromEntries(
  BOT_MASCOTS.map((mascot) => [mascot.id, mascot]),
) as Record<BotAvatarId, BotMascot>;

const SPRITE_COLUMN_BY_STATE: Readonly<Record<BotSpriteState, number>> = {
  idle: 0,
  working: 1,
  ready: 2,
  off: 3,
};

function hashBotKey(key: string): number {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function resolveBotAvatarId(
  avatar: BotAvatarId | null | undefined,
  seed: string,
): BotAvatarId {
  if (avatar != null && Object.hasOwn(BOT_MASCOT_BY_ID, avatar)) {
    return avatar;
  }
  return BOT_AVATAR_IDS[hashBotKey(seed) % BOT_AVATAR_IDS.length]!;
}

export function botAvatarToneClass(seed: string, avatar?: BotAvatarId | null | undefined): string {
  return BOT_MASCOT_BY_ID[resolveBotAvatarId(avatar, seed)].toneClass;
}

const FRAME_CLASS_BY_SIZE = {
  xs: "size-5 rounded-md",
  sm: "size-7 rounded-lg",
  md: "size-10 rounded-xl",
  lg: "size-12 rounded-xl",
  xl: "size-14 rounded-2xl",
} as const;

const SPRITE_ANIMATION_BY_STATE: Readonly<Record<BotSpriteState, string | undefined>> = {
  idle: "bot-sprite-idle",
  working: "bot-sprite-working",
  ready: "bot-sprite-ready",
  off: undefined,
};

export function BotAvatar({
  seed,
  avatar,
  enabled = true,
  state,
  size = "sm",
  interactive = false,
  animated = true,
  className,
}: {
  readonly seed: string;
  readonly avatar?: BotAvatarId | null | undefined;
  readonly enabled?: boolean | undefined;
  readonly state?: BotSpriteState | undefined;
  readonly size?: "xs" | "sm" | "md" | "lg" | "xl" | undefined;
  readonly interactive?: boolean | undefined;
  readonly animated?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const [hovered, setHovered] = useState(false);
  const avatarId = resolveBotAvatarId(avatar, seed);
  const mascot = BOT_MASCOT_BY_ID[avatarId];
  const baseState: BotSpriteState = state ?? (enabled ? "idle" : "off");
  const effectiveState: BotSpriteState =
    interactive && hovered && baseState === "idle" ? "ready" : baseState;
  const col = SPRITE_COLUMN_BY_STATE[effectiveState];
  const backgroundPosition = `${(col / 3) * 100}% ${(mascot.row / 7) * 100}%`;
  const animationClass =
    animated && enabled ? SPRITE_ANIMATION_BY_STATE[effectiveState] : undefined;

  return (
    <span
      aria-hidden="true"
      data-bot-avatar={avatarId}
      data-bot-state={effectiveState}
      onPointerEnter={interactive ? () => setHovered(true) : undefined}
      onPointerLeave={interactive ? () => setHovered(false) : undefined}
      className={cn(
        "inline-flex shrink-0 items-center justify-center p-0.5 ring-1 ring-inset",
        FRAME_CLASS_BY_SIZE[size],
        enabled ? mascot.toneClass : "bg-muted text-muted-foreground ring-border/70",
        className,
      )}
    >
      <span
        ref={animationClass !== undefined ? observeVisibleAnimation : undefined}
        aria-hidden="true"
        className={cn("block size-full bg-no-repeat", animationClass)}
        style={{
          backgroundImage: 'url("/bot-sprites.png?v=2")',
          backgroundSize: "400% 800%",
          backgroundPosition,
        }}
      />
    </span>
  );
}

/** Concise one-line subtitle for a bot row in the sidebar or directory. */
export function botPreviewText(bot: Pick<Bot, "instructions" | "modelSelection">): string {
  const firstLine = bot.instructions
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
  return firstLine ?? bot.modelSelection.model;
}

/** Connected environments where Settings → Labs → Bots is turned on. */
export function useBotsEnabledEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  const connectedIds = useConnectedEnvironmentIds();
  const serverConfigs = useServerConfigs();
  return connectedIds.filter(
    (environmentId) => serverConfigs.get(environmentId)?.settings.botsEnabled === true,
  );
}

export function buildBotRouteParams(environmentId: EnvironmentId, botId: BotId) {
  return { environmentId, botId };
}

/** `computer` is WS-08's tab; the hub reserves the slot. */
export type BotDrawerSection =
  | "brain"
  | "routines"
  | "skills"
  | "tools"
  | "safety"
  | "hosting"
  | "computer"
  | "settings";

const BOT_DRAWER_SECTIONS: ReadonlySet<unknown> = new Set<BotDrawerSection>([
  "brain",
  "routines",
  "skills",
  "tools",
  "safety",
  "hosting",
  "computer",
  "settings",
]);

export function parseBotDrawerSection(value: unknown): BotDrawerSection | null {
  return BOT_DRAWER_SECTIONS.has(value) ? (value as BotDrawerSection) : null;
}

import type { Bot, BotId, EnvironmentId } from "@t3tools/contracts";
import { BotIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { useServerConfigs } from "~/state/entities";

const BOT_AVATAR_TONES = [
  "bg-emerald-500/15 text-emerald-700 ring-emerald-500/20 dark:text-emerald-300",
  "bg-sky-500/15 text-sky-700 ring-sky-500/20 dark:text-sky-300",
  "bg-violet-500/15 text-violet-700 ring-violet-500/20 dark:text-violet-300",
  "bg-amber-500/15 text-amber-700 ring-amber-500/20 dark:text-amber-300",
  "bg-rose-500/15 text-rose-700 ring-rose-500/20 dark:text-rose-300",
  "bg-cyan-500/15 text-cyan-700 ring-cyan-500/20 dark:text-cyan-300",
  "bg-indigo-500/15 text-indigo-700 ring-indigo-500/20 dark:text-indigo-300",
  "bg-orange-500/15 text-orange-700 ring-orange-500/20 dark:text-orange-300",
] as const;

function hashBotKey(key: string): number {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function botAvatarToneClass(key: string): string {
  return BOT_AVATAR_TONES[hashBotKey(key) % BOT_AVATAR_TONES.length]!;
}

export function BotAvatar({
  seed,
  enabled = true,
  size = "sm",
  className,
}: {
  readonly seed: string;
  readonly enabled?: boolean;
  readonly size?: "xs" | "sm" | "md" | "lg";
  readonly className?: string;
}) {
  const frameClass =
    size === "xs"
      ? "size-5 rounded-md"
      : size === "sm"
        ? "size-7 rounded-lg"
        : size === "md"
          ? "size-8 rounded-lg"
          : "size-11 rounded-xl";
  const iconClass =
    size === "xs" ? "size-3" : size === "sm" ? "size-3.5" : size === "md" ? "size-4" : "size-5";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center ring-1 ring-inset",
        frameClass,
        enabled ? botAvatarToneClass(seed) : "bg-muted text-muted-foreground ring-border/70",
        className,
      )}
    >
      <BotIcon className={iconClass} />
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

export type BotDrawerSection = "brain" | "routines" | "skills" | "tools" | "settings";

export function parseBotDrawerSection(value: unknown): BotDrawerSection | null {
  if (
    value === "brain" ||
    value === "routines" ||
    value === "skills" ||
    value === "tools" ||
    value === "settings"
  ) {
    return value;
  }
  return null;
}

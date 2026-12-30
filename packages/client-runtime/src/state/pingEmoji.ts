import type { PingEmoji, PingRegistration } from "@t3tools/contracts/pingAdmin";
import type { TeamRelayChatChannel } from "@t3tools/contracts/teamRelayChat";

export const pingRepliesOnly = (channel: TeamRelayChatChannel | undefined) =>
  channel?.posting === "admins" && !channel.admin;

export function pingEmojiMatches(emoji: ReadonlyArray<PingEmoji>, query: string, limit: number) {
  const prefix = query.trim().toLowerCase().replace(/^:|:$/g, "");
  return emoji
    .filter((e) => e.name.startsWith(prefix))
    .slice(0, limit)
    .map(({ name }) => ({ alias: name, emoji: ":" + name + ":" }));
}

export function pingEmojiIn(text: string, catalog: ReadonlyMap<string, PingEmoji>) {
  if (!catalog.size || !text.includes(":")) return [];
  const found = new Set<PingEmoji>();
  for (const match of text.matchAll(/:([a-z0-9_+-]{2,32}):/g)) {
    const item = catalog.get(match[1]!);
    if (item) found.add(item);
  }
  return [...found];
}

/** An ambiguous command must never silently send arguments to a different bot. */
export function pingBotCommands(registrations: ReadonlyArray<PingRegistration> | undefined) {
  const all = (registrations ?? []).flatMap(({ bot, commands }) =>
    commands.map((command) => ({
      ...command,
      bot,
      id: "bot:" + bot + ":" + command.name,
      sends: true,
    })),
  );
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const command of all) {
    if (seen.has(command.name)) duplicates.add(command.name);
    seen.add(command.name);
  }
  return all.filter((c) => !duplicates.has(c.name));
}

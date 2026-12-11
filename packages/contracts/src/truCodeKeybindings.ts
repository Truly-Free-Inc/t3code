/**
 * TruCode's own keybinding commands, kept apart from upstream's list to keep the daily sync
 * clean. None has a default shortcut yet: each owning stream picks one that collides with none.
 */
export const TRUCODE_KEYBINDING_COMMANDS = [
  "code.open",
  "bots.open",
  "bots.new",
  "messaging.search",
] as const;
export type TruCodeKeybindingCommand = (typeof TRUCODE_KEYBINDING_COMMANDS)[number];

/**
 * TruCode's own keybinding commands, kept apart from upstream's list to keep the daily sync
 * clean. Defaults live with the rest in `@t3tools/shared/keybindings`.
 */
export const TRUCODE_KEYBINDING_COMMANDS = [
  "code.open",
  "bots.open",
  "bots.new",
  "messaging.search",
  "messaging.previous",
  "messaging.next",
] as const;
export type TruCodeKeybindingCommand = (typeof TRUCODE_KEYBINDING_COMMANDS)[number];

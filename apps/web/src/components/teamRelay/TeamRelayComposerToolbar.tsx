import { useGT } from "gt-react";
import {
  BoldIcon,
  CodeIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  SendHorizontalIcon,
  SmileIcon,
  SquareCodeIcon,
  StrikethroughIcon,
  TextQuoteIcon,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useState, type ReactElement, type ReactNode, type RefObject } from "react";

import { formatShortcutLabel } from "~/keybindings";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { TeamRelayEmojiPicker } from "./TeamRelayEmojiPicker";
import { FORMAT_SHORTCUT_KEYS, type TeamRelayFormat } from "./teamRelayComposerFormat";

const modShortcut = (key: string) =>
  formatShortcutLabel({
    key,
    modKey: true,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  });
const SHORTCUTS = new Map(
  [...FORMAT_SHORTCUT_KEYS].map(([key, format]) => [format, modShortcut(key)] as const),
);

/** Toolbar glyphs: 18px on the `icon` button's 32px desktop and 36px phone targets. */
export const COMPOSER_ICON = "size-4.5 text-messaging-muted [button:hover>&]:text-foreground";

/** A toolbar control with a tooltip naming it, and its shortcut when it has one. */
export function ComposerTool({
  label,
  shortcut,
  render,
  children,
}: {
  readonly label: string;
  readonly shortcut?: string | undefined;
  readonly render: ReactElement;
  readonly children?: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      variant="inverted"
      render={render}
      label={
        shortcut ? (
          <span className="flex items-center gap-2">
            {label}
            <Kbd>{shortcut}</Kbd>
          </span>
        ) : (
          label
        )
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

/** Keeps the textarea focused and its selection intact while a toolbar button is pressed. */
export const keepComposerFocus = (event: { preventDefault: () => void }) => event.preventDefault();

/** The strip above the input: each button wraps the selection in Markdown. */
export function TeamRelayFormattingBar({
  onFormat,
}: {
  readonly onFormat: (format: TeamRelayFormat) => void;
}) {
  const gt = useGT();
  const groups: ReadonlyArray<ReadonlyArray<[TeamRelayFormat, LucideIcon, string]>> = [
    [
      ["bold", BoldIcon, gt`Bold`],
      ["italic", ItalicIcon, gt`Italic`],
      ["strike", StrikethroughIcon, gt`Strikethrough`],
    ],
    [["link", LinkIcon, gt`Link`]],
    [
      ["bullets", ListIcon, gt`Bulleted list`],
      ["numbers", ListOrderedIcon, gt`Numbered list`],
    ],
    [["quote", TextQuoteIcon, gt`Quote`]],
    [
      ["code", CodeIcon, gt`Code`],
      ["codeBlock", SquareCodeIcon, gt`Code block`],
    ],
  ];
  return (
    <div
      role="toolbar"
      aria-label={gt`Formatting`}
      className="flex flex-wrap items-center gap-0.5 rounded-t-2xl border-b px-1.5 py-1"
    >
      {groups.map((group, index) => (
        <Fragment key={group[0]![0]}>
          {index > 0 ? <ComposerToolDivider /> : null}
          {group.map(([format, Icon, label]) => (
            <ComposerTool
              key={format}
              label={label}
              shortcut={SHORTCUTS.get(format)}
              render={
                <Button
                  type="button"
                  size="icon"
                  variant="ghost-muted"
                  aria-label={label}
                  onMouseDown={keepComposerFocus}
                  onClick={() => onFormat(format)}
                />
              }
            >
              <Icon className="size-4 text-messaging-muted [button:hover>&]:text-foreground" />
            </ComposerTool>
          ))}
        </Fragment>
      ))}
    </div>
  );
}

/** The emoji picker, inserting at the caret instead of reacting. */
export function TeamRelayComposerEmoji({
  onPick,
  returnFocus,
}: {
  readonly onPick: (emoji: string) => void;
  readonly returnFocus: RefObject<HTMLTextAreaElement | null>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const pick = (emoji: string) => {
    setOpen(false);
    onPick(emoji);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ComposerTool
        label={gt`Emoji`}
        render={
          <PopoverTrigger
            render={<Button type="button" size="icon" variant="ghost-muted" />}
            aria-label={gt`Insert emoji`}
          />
        }
      >
        <SmileIcon className={COMPOSER_ICON} />
      </ComposerTool>
      <PopoverPopup width="md" side="top" align="start" padding="compact" finalFocus={returnFocus}>
        <TeamRelayEmojiPicker onPick={pick} pickLabel={(emoji) => gt`Insert ${{ emoji }}`} />
      </PopoverPopup>
    </Popover>
  );
}

/** A rule between groups of toolbar controls, dark enough to read on the elevated composer. */
export function ComposerToolDivider() {
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      className="mx-1 h-4 w-px shrink-0 bg-messaging-muted/40"
    />
  );
}

/**
 * Send: a quiet filled square while there's nothing to send, the primary colour once there is.
 * A native button, so the empty state stays legible instead of taking the primitive's disabled fade.
 */
export function TeamRelaySendButton({
  label,
  ready,
}: {
  readonly label: string;
  readonly ready: boolean;
}) {
  return (
    <ComposerTool
      label={label}
      shortcut="Enter"
      render={
        <button
          type="submit"
          disabled={!ready}
          aria-label={label}
          className={cn(
            "relative inline-flex size-9 shrink-0 items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 sm:size-8",
            ready
              ? "cursor-pointer bg-primary text-primary-foreground hover:bg-primary/90"
              : "cursor-not-allowed bg-messaging-muted/12 text-messaging-muted",
          )}
        />
      }
    >
      <SendHorizontalIcon aria-hidden className="size-4.5 sm:size-4" />
    </ComposerTool>
  );
}

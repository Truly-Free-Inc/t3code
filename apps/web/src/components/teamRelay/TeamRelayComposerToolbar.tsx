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
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Separator } from "../ui/separator";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { emojiMatches } from "./teamRelayEmoji";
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
      className="flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1"
    >
      {groups.map((group, index) => (
        <Fragment key={group[0]![0]}>
          {index > 0 ? <Separator orientation="vertical" className="mx-1 h-4" /> : null}
          {group.map(([format, Icon, label]) => (
            <ComposerTool
              key={format}
              label={label}
              shortcut={SHORTCUTS.get(format)}
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={label}
                  onMouseDown={keepComposerFocus}
                  onClick={() => onFormat(format)}
                />
              }
            >
              <Icon />
            </ComposerTool>
          ))}
        </Fragment>
      ))}
    </div>
  );
}

/** The existing emoji search, inserting at the caret instead of reacting. */
export function TeamRelayComposerEmoji({
  onPick,
  returnFocus,
}: {
  readonly onPick: (emoji: string) => void;
  readonly returnFocus: RefObject<HTMLTextAreaElement | null>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const matches = open ? emojiMatches(query, 48) : [];
  const pick = (emoji: string) => {
    setOpen(false);
    onPick(emoji);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
      }}
    >
      <ComposerTool
        label={gt`Emoji`}
        render={
          <PopoverTrigger
            render={<Button type="button" size="icon-sm" variant="ghost-muted" />}
            aria-label={gt`Insert emoji`}
          />
        }
      >
        <SmileIcon />
      </ComposerTool>
      <PopoverPopup width="sm" side="top" align="start" padding="compact" finalFocus={returnFocus}>
        <Input
          size="sm"
          aria-label={gt`Search emoji`}
          placeholder={gt`Search emoji`}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && matches[0]) {
              event.preventDefault();
              pick(matches[0].emoji);
            }
          }}
        />
        <div className="mt-2 grid grid-cols-8">
          {matches.map(({ alias, emoji }) => (
            <Button
              key={alias}
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Insert ${{ emoji }}`}
              onClick={() => pick(emoji)}
            >
              {emoji}
            </Button>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** A send icon: muted while there's nothing to send, the primary colour once there is. */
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
        <Button
          type="submit"
          size="icon-sm"
          variant={ready ? "default" : "ghost-muted"}
          disabled={!ready}
          aria-label={label}
        />
      }
    >
      <SendHorizontalIcon />
    </ComposerTool>
  );
}

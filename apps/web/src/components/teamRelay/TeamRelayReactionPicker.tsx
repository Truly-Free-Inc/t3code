import { useGT } from "gt-react";
import { SmilePlusIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { emojiMatches } from "./teamRelayEmoji";

/** `toolbar` sits in a message's hover toolbar; `pill` ends the row of reaction pills. */
export function TeamRelayReactionPicker({
  onPick,
  variant = "toolbar",
  disabled = false,
}: {
  readonly onPick: (emoji: string) => void;
  readonly variant?: "toolbar" | "pill";
  readonly disabled?: boolean;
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
      {variant === "pill" ? (
        <PopoverTrigger
          render={
            <button
              type="button"
              disabled={disabled}
              aria-label={gt`Add reaction`}
              className="inline-flex h-6 items-center rounded-full border border-transparent bg-accent px-2 text-muted-foreground outline-none hover:border-input hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50"
            />
          }
        >
          <SmilePlusIcon aria-hidden className="size-3.5" />
        </PopoverTrigger>
      ) : (
        <PopoverTrigger
          render={<Button size="icon-xs" variant="ghost-muted" aria-label={gt`Emoji`} />}
        >
          <SmilePlusIcon />
        </PopoverTrigger>
      )}
      <PopoverPopup width="sm" align={variant === "pill" ? "start" : "end"} padding="compact">
        <Input
          size="sm"
          aria-label={gt`Search emoji`}
          placeholder={gt`Search emoji`}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && matches[0]) pick(matches[0].emoji);
          }}
        />
        <div className="mt-2 grid grid-cols-8">
          {matches.map(({ alias, emoji }) => (
            <Button
              key={alias}
              size="icon-xs"
              variant="ghost"
              aria-label={gt`React with ${{ emoji }}`}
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

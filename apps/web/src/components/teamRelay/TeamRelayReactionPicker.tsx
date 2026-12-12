import { useGT } from "gt-react";
import { SmilePlusIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { TeamRelayEmojiPicker } from "./TeamRelayEmojiPicker";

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
  const pick = (emoji: string) => {
    setOpen(false);
    onPick(emoji);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {variant === "pill" ? (
        <PopoverTrigger
          render={
            <button
              type="button"
              disabled={disabled}
              aria-label={gt`Add reaction`}
              className="inline-flex h-6 items-center rounded-full border border-border bg-messaging-elevated px-2 text-messaging-muted outline-none hover:border-input hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50"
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
      <PopoverPopup width="md" align={variant === "pill" ? "start" : "end"} padding="compact">
        <TeamRelayEmojiPicker onPick={pick} pickLabel={(emoji) => gt`React with ${{ emoji }}`} />
      </PopoverPopup>
    </Popover>
  );
}

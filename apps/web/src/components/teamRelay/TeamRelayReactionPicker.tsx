import { useGT } from "gt-react";
import { SmilePlusIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { emojiMatches } from "./teamRelayEmoji";

export function TeamRelayReactionPicker({ onPick }: { readonly onPick: (emoji: string) => void }) {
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
      <PopoverTrigger
        render={<Button size="icon-xs" variant="ghost-muted" aria-label={gt`Emoji`} />}
      >
        <SmilePlusIcon />
      </PopoverTrigger>
      <PopoverPopup width="sm" align="end" padding="compact">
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

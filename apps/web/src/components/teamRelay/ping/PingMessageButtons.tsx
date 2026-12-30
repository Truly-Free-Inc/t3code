import type { PingButton } from "@t3tools/contracts/pingAdmin";
import { Button } from "../../ui/button";

export function PingMessageButtons({
  buttons,
  disabled,
  onPick,
}: {
  buttons: ReadonlyArray<PingButton>;
  disabled: boolean;
  onPick: (id: string) => void;
}) {
  return (
    <div className="mt-1 flex max-h-36 flex-wrap gap-1 overflow-auto">
      {buttons.map((button) => (
        <Button
          key={button.id}
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => onPick(button.id)}
        >
          {button.label}
        </Button>
      ))}
    </div>
  );
}

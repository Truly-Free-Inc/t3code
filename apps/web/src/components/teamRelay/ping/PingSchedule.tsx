import { useAtomValue } from "@effect/atom-react";
import { isPingFeatureOn } from "@t3tools/client-runtime/ping-features";
import { localTimeInput, tomorrowMorning } from "@t3tools/client-runtime/state/ping-later";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { teamRelayFailure } from "@t3tools/client-runtime/state/team-relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PingStateUpdate } from "@t3tools/contracts/pingState";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useServerConfigs } from "~/state/entities";
import { teamRelayEnvironment } from "~/state/teamRelay";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { toastManager } from "../../ui/toast";

const disabled = Atom.make(false);

export function usePingActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const config = useServerConfigs().get(environmentId);
  const later = isPingFeatureOn(config, "later");
  const drafts = isPingFeatureOn(config, "drafts");
  const scheduled = isPingFeatureOn(config, "scheduledSend");
  const allowed = useAtomValue(
    later || drafts || scheduled
      ? teamRelayEnvironment.updatePingState.permissionAtom(environmentId)
      : disabled,
  );
  const update = useAtomCommand(teamRelayEnvironment.updatePingState, { reportFailure: false });
  const save = async (input: PingStateUpdate) => {
    const result = await update({ environmentId, input });
    if (result._tag === "Success") return true;
    toastManager.add({
      type: "error",
      title: gt`Could not save changes`,
      description:
        teamRelayFailure(squashAtomCommandFailure(result)) ?? gt`Try again when connected.`,
    });
    return false;
  };
  return {
    save,
    allowed,
    later: allowed && later,
    drafts: allowed && drafts,
    scheduled: allowed && scheduled,
  };
}

export function PingTimePicker({ choose, label }: { choose: (at: number) => void; label: string }) {
  const gt = useGT();
  const [custom, setCustom] = useState(() => localTimeInput(Date.now() + 3600000));
  const [invalid, setInvalid] = useState(false);
  return (
    <div className="grid gap-2">
      <div className="grid gap-1">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => choose(Date.now() + 1800000)}
        >{gt`In 30 minutes`}</Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => choose(Date.now() + 3600000)}
        >{gt`In one hour`}</Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => choose(tomorrowMorning(Date.now()))}
        >{gt`Tomorrow at 9 AM`}</Button>
      </div>
      <Input
        type="datetime-local"
        nativeInput
        aria-label={gt`Custom date and time`}
        value={custom}
        onChange={(event) => {
          setCustom(event.target.value);
          setInvalid(false);
        }}
      />
      {invalid ? (
        <p role="alert" className="text-sm text-destructive">{gt`Choose a future time.`}</p>
      ) : null}
      <Button
        type="button"
        size="sm"
        onClick={() => {
          const time = Date.parse(custom);
          if (time > Date.now()) choose(time);
          else setInvalid(true);
        }}
      >
        {label}
      </Button>
    </div>
  );
}

export function PingSchedule({
  choose,
  disabled,
  trigger,
}: {
  choose: (at: number) => void;
  disabled?: boolean;
  trigger?: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const label = trigger ? gt`Remind me` : gt`Schedule send`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          trigger ? (
            <Button type="button" size="sm" variant="ghost" />
          ) : (
            <Button
              aria-label={label}
              type="button"
              size="icon-sm"
              variant="ghost-muted"
              disabled={disabled}
            />
          )
        }
      >
        {trigger ?? <ChevronDownIcon />}
      </PopoverTrigger>
      <PopoverPopup width="sm" align="end" side="top">
        <p className="font-medium text-sm">{label}</p>
        {!trigger ? (
          <p className="mt-1 text-xs text-muted-foreground">{gt`This computer must be on. If it’s offline, the message sends when it reconnects.`}</p>
        ) : null}
        <PingTimePicker
          label={label}
          choose={(at) => {
            setOpen(false);
            choose(at);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}

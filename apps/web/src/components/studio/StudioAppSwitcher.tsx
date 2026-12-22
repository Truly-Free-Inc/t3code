import { isStudioAppId, STUDIO_APPS, type StudioAppId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { studioAppInitial } from "./studioPanelModel";

/** The five Craft apps; choosing one asks the panel to switch, which may ask first. */
export function StudioAppSwitcher(props: {
  readonly activeAppId: StudioAppId;
  readonly onSelect: (appId: StudioAppId) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Studio app`}
      className="min-w-0 overflow-x-auto"
      value={[props.activeAppId]}
      onValueChange={(next) => {
        const value = next[0];
        if (isStudioAppId(value) && value !== props.activeAppId) props.onSelect(value);
      }}
    >
      {STUDIO_APPS.map((app) => (
        <Tooltip key={app.id}>
          <TooltipTrigger
            render={
              <Toggle value={app.id} aria-label={app.name}>
                <span
                  aria-hidden
                  className="flex size-4 items-center justify-center rounded-sm bg-foreground/10 font-semibold text-3xs"
                >
                  {studioAppInitial(app)}
                </span>
                <span className="max-sm:hidden">{app.name}</span>
              </Toggle>
            }
          />
          <TooltipPopup>{app.summary}</TooltipPopup>
        </Tooltip>
      ))}
    </ToggleGroup>
  );
}

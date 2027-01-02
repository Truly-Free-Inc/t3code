import {
  isStudioPaneId,
  studioPanes,
  studioPane,
  type StudioPaneId,
} from "@t3tools/contracts/studio";
import { useGT } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { studioAppInitial } from "./studioPanelModel";

const APP_NAMES = Object.fromEntries(studioPanes(true).map((app) => [app.id, app.name]));

function AppInitial(props: { readonly initial: string }) {
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center rounded-sm bg-foreground/10 font-semibold text-3xs"
    >
      {props.initial}
    </span>
  );
}

/** Picks the Craft app; choosing one asks the panel to switch, which may ask first. */
export function StudioAppSwitcher(props: {
  readonly voiceEnabled: boolean;
  readonly activeAppId: StudioPaneId;
  readonly onSelect: (appId: StudioPaneId) => void;
}) {
  const gt = useGT();
  const active = studioPane(props.activeAppId);
  return (
    <Select
      value={props.activeAppId}
      items={APP_NAMES}
      onValueChange={(value) => {
        if (isStudioPaneId(value) && value !== props.activeAppId) props.onSelect(value);
      }}
    >
      <SelectTrigger size="sm" aria-label={gt`Studio app`} className="w-48 shrink-0">
        <span className="flex min-w-0 items-center gap-2">
          <AppInitial initial={studioAppInitial(active)} />
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {studioPanes(props.voiceEnabled).map((app) => (
          <SelectItem key={app.id} value={app.id}>
            <span className="flex min-w-0 items-center gap-2">
              <AppInitial initial={studioAppInitial(app)} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{app.name}</span>
                <span className="truncate text-muted-foreground text-xs">{app.summary}</span>
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

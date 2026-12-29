import { useIsFocused } from "@react-navigation/native";
import { createContext, use, type ReactNode } from "react";
import { NativeWorkspaceTabActivityContext } from "../../../native/v5-workspace-context";

export const PLACES_TITLE = "The Hub";
export const PlacesButtonContext = createContext<ReactNode>(null);

export function usePlacesButton() {
  const active = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const button = use(PlacesButtonContext);
  return useIsFocused() && active ? button : null;
}

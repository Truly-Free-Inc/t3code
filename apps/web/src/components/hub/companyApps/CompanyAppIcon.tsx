import type { CompanyApp } from "@t3tools/client-runtime/company-apps";
import { AppWindowIcon, ChartLineIcon, HeadsetIcon, type LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

const ICONS: Readonly<Record<string, LucideIcon>> = { chart: ChartLineIcon, headset: HeadsetIcon };

export function CompanyAppIcon({
  app,
  ...props
}: { readonly app: CompanyApp } & ComponentProps<LucideIcon>) {
  const Icon = ICONS[app.icon ?? ""] ?? AppWindowIcon;
  return <Icon aria-hidden {...props} />;
}

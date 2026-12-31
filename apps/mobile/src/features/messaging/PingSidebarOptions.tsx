import type { PingMenuChoice, mobilePingList } from "@t3tools/client-runtime/state/ping-sidebar";
import {
  placeConversation,
  prefsChange,
  sectionSettingsChange,
  sortChanges,
} from "@t3tools/client-runtime/state/ping-sidebar-document";
import type { PingRow } from "@t3tools/client-runtime/state/team-relay-messaging";
import type { PingSidebarSort } from "@t3tools/contracts/pingState";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import type { MobileSidebar } from "./usePingSidebar";

type Section = ReturnType<typeof mobilePingList>["sections"][number];
export function useRowOrder(synced: MobileSidebar | null) {
  const gt = useGT();
  return (section: Section, row: PingRow, index: number): PingMenuChoice[] => {
    if (!synced || !row.joined || row.archived || row.muted) return [];
    const move = (to: number) =>
      synced.update(
        placeConversation(
          synced.entries,
          row.key,
          section.kind === "custom" || section.kind === "pinned" ? section.id : null,
          section.rows.map((r) => r.key),
          section.rows[to]?.key ?? null,
        ),
      );
    return [
      ...(index > 0 ? [{ id: "up", title: gt`Move up`, select: () => move(index - 1) }] : []),
      ...(index + 1 < section.rows.length
        ? [{ id: "down", title: gt`Move down`, select: () => move(index + 2) }]
        : []),
    ];
  };
}

export function PingSidebarOptions({
  synced,
  rows,
  section,
  onClose,
}: {
  synced: MobileSidebar;
  rows: readonly PingRow[];
  section: Pick<Section, "id" | "name"> | null;
  onClose: () => void;
}) {
  const gt = useGT();
  const { settings, entries, update } = synced;
  const own = section ? settings.sections.get(section.id) : undefined;
  const sort = section ? own?.sort : settings.prefs.sort;
  const days = section ? (own?.hideInactiveDays ?? "default") : settings.prefs.hideInactiveDays;
  const filter = section ? own?.filter : settings.prefs.unreadOnly ? "unread" : "all";
  const sorts: readonly [PingSidebarSort | undefined, string][] = [
    [undefined, section ? gt`Same as sidebar` : gt`Default`],
    ["name", gt`A to Z`],
    ["recent", gt`Most recent`],
    ["priority", gt`Mentions, then unread`],
  ];
  const choose = (label: string, active: boolean, onPress: () => void) => (
    <Button
      key={label}
      label={label}
      size="compact"
      tone={active ? "primary" : "secondary"}
      accessibilityLabel={active ? gt`${{ label }}, selected` : label}
      onPress={onPress}
    />
  );
  return (
    <Sheet open title={section?.name ?? gt`Sidebar options`} onClose={onClose}>
      <SheetScrollView contentContainerClassName="gap-3 px-5 pb-8 pt-2">
        <Text className="font-t3-medium">{gt`Show`}</Text>
        <View className="flex-row flex-wrap gap-2">
          {section &&
            choose(gt`Same as sidebar`, filter === undefined, () =>
              update(sectionSettingsChange(entries, section.id, { filter: undefined })),
            )}
          {(["all", "unread"] as const).map((value) =>
            choose(
              value === "all" ? gt`All conversations` : gt`Unread only`,
              filter === value,
              () =>
                update(
                  section
                    ? sectionSettingsChange(entries, section.id, { filter: value })
                    : prefsChange(entries, { unreadOnly: value === "unread" }),
                ),
            ),
          )}
          {!section &&
            choose(gt`Show muted`, settings.prefs.showMuted, () =>
              update(prefsChange(entries, { showMuted: !settings.prefs.showMuted })),
            )}
        </View>
        <Text className="font-t3-medium">{gt`Sort`}</Text>
        <View className="flex-row flex-wrap gap-2">
          {sorts.map(([value, label]) =>
            choose(label, sort === value, () =>
              update(sortChanges(entries, rows, section?.id ?? null, value)),
            ),
          )}
        </View>
        {section?.id !== "pinned" && section?.id !== "muted" ? (
          <>
            <Text className="font-t3-medium">{gt`Hide inactive`}</Text>
            <View className="flex-row flex-wrap gap-2">
              {section &&
                choose(gt`Same as sidebar`, days === "default", () =>
                  update(
                    sectionSettingsChange(entries, section.id, { hideInactiveDays: undefined }),
                  ),
                )}
              {(["never", 7, 14, 30, 60, 90] as const).map((value) =>
                choose(
                  value === "never" ? gt`Never` : gt`After ${{ count: value }} days`,
                  days === value,
                  () =>
                    update(
                      section
                        ? sectionSettingsChange(entries, section.id, { hideInactiveDays: value })
                        : prefsChange(entries, { hideInactiveDays: value }),
                    ),
                ),
              )}
            </View>
          </>
        ) : null}
        <Button label={gt`Done`} onPress={onClose} />
      </SheetScrollView>
    </Sheet>
  );
}

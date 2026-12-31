import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import { tomorrowMorning } from "@t3tools/client-runtime/state/ping-later";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View, Platform } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { runtime } from "../../lib/runtime";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";

export function PingTime({
  close,
  choose,
  reminder = false,
  initial,
  children,
}: {
  close: () => void;
  choose: (at: number) => Promise<boolean>;
  reminder?: boolean;
  initial?: number;
  children?: React.ReactNode;
}) {
  const gt = useGT();
  const [when, setWhen] = useState(() => new Date(initial ?? Date.now() + 3600000));
  const [field, pick] = useState<"date" | "time" | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (at: number) => {
    if (at <= Date.now()) {
      setInvalid(true);
      return;
    }
    setBusy(true);
    if (reminder) await runtime.runPromiseExit(requestAgentNotificationPermission);
    if (await choose(at)) close();
    setBusy(false);
  };
  const label = reminder ? gt`Set reminder` : gt`Schedule send`;
  return (
    <Sheet open title={label} onClose={close}>
      <SheetScrollView contentContainerClassName="gap-3 px-5 pb-8">
        {!reminder ? (
          <Text>{gt`This computer sends the message, even if your phone is offline. If the computer is off, it sends when it comes back online.`}</Text>
        ) : null}
        {children}
        <Button
          label={gt`In 30 minutes`}
          disabled={busy}
          onPress={() => void submit(Date.now() + 1800000)}
        />
        <Button
          label={gt`In one hour`}
          disabled={busy}
          onPress={() => void submit(Date.now() + 3600000)}
        />
        <Button
          label={gt`Tomorrow at 9 AM`}
          disabled={busy}
          onPress={() => void submit(tomorrowMorning(Date.now()))}
        />
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={when.toLocaleDateString()}
            onPress={() => pick(field === "date" ? null : "date")}
          />
          <Button
            label={when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            onPress={() => pick(field === "time" ? null : "time")}
          />
        </View>
        {field ? (
          <DateTimePicker
            value={when}
            mode={field}
            display={Platform.OS === "ios" ? "spinner" : "default"}
            onDismiss={() => pick(null)}
            onValueChange={(_, value) => {
              if (Platform.OS === "android") pick(null);
              setWhen(value);
              setInvalid(false);
            }}
          />
        ) : null}
        {invalid ? (
          <Text className="text-danger-foreground">{gt`Choose a future time.`}</Text>
        ) : null}
        <Button
          label={label}
          loading={busy}
          tone="primary"
          onPress={() => void submit(when.getTime())}
        />
      </SheetScrollView>
    </Sheet>
  );
}

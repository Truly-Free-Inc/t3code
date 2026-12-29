import { matchingBots } from "@t3tools/client-runtime/state/bots";
import { useRef, useState } from "react";
import { SearchField } from "../../components/ui/SearchField";
import { RelativeTime } from "../../components/RelativeTime";
import { BotAvatar, useBotStatus } from "./BotChat";
import type { Bot } from "@t3tools/contracts/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenEmptyState } from "../../components/ui/ScreenEmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { TruSphereSignInButton } from "../cloud/TruSphereSignInButton";
import { useCloudAccount } from "../cloud/useCloudAccount";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { openAccount } from "../layout/account-presentation";
import { botsEnvironment } from "./botsState";

export function BotsScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const clearance = useWorkspaceTabControls()?.bottomClearance ?? 0;
  const [query, setQuery] = useState("");
  const search = useRef<TextInputInstance>(null);
  const { mode, isSignedIn } = useCloudAccount();
  const { environments, isReady } = useEnvironments();
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  if (isReady && connected.length === 0) {
    if (mode === "team-relay" && !isSignedIn) {
      return (
        <ScreenEmptyState
          title={gt`Sign in to see your bots`}
          detail={gt`Sign in with TruSphere to view your personal bots and team bots.`}
          action={<TruSphereSignInButton onPress={openAccount} />}
        />
      );
    }
    return (
      <ScreenEmptyState
        title={gt`No environment connected`}
        detail={gt`Connect an environment to see its bots.`}
      />
    );
  }
  return (
    <ScreenScrollView
      keyboardShouldPersistTaps="handled"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, clearance) + 16 }}
    >
      <View className="flex-row px-4 py-3">
        <SearchField
          autoFocus={false}
          inputRef={search}
          accessibilityLabel={gt`Search bots`}
          placeholder={gt`Search bots`}
          clearAccessibilityLabel={gt`Clear search`}
          value={query}
          onChangeText={setQuery}
        />
      </View>
      {connected.map((environment) => (
        <EnvironmentBots
          key={environment.environmentId}
          query={query}
          environmentId={environment.environmentId}
          label={connected.length > 1 ? environment.label : null}
        />
      ))}
    </ScreenScrollView>
  );
}

function EnvironmentBots(props: {
  readonly query: string;
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
}) {
  const gt = useGT();
  const list = useEnvironmentQuery(
    botsEnvironment.list({ environmentId: props.environmentId, input: {} }),
  );
  if (list.data === null) {
    return list.error === null ? null : (
      <Text className="px-5 py-3 text-sm text-danger-foreground">
        {props.label === null ? list.error : `${props.label}: ${list.error}`}
      </Text>
    );
  }
  const matches = matchingBots(list.data.bots, props.query);
  return (
    <View className="pb-2">
      {props.label === null ? null : (
        <Text className="px-5 pb-1 pt-3 text-xs uppercase text-foreground-muted">
          {props.label}
        </Text>
      )}
      {list.data.bots.length === 0 ? (
        <EmptyState
          variant="plain"
          title={gt`No bots yet`}
          detail={gt`Make a bot on your computer under Bots. It shows up here to chat with and control.`}
        />
      ) : matches.length === 0 ? (
        <EmptyState
          variant="plain"
          title={gt`No matching bots`}
          detail={gt`Try a different name.`}
        />
      ) : (
        matches.map((bot) => <BotRow key={bot.id} environmentId={props.environmentId} bot={bot} />)
      )}
    </View>
  );
}

function BotRow(props: { readonly environmentId: EnvironmentId; readonly bot: Bot }) {
  const { bot, environmentId } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const status = useBotStatus(environmentId, bot);
  const owner = bot.kind === "team" ? gt`Team bot` : gt`Your bot`;
  const openChat = () => {
    const params = { environmentId, botId: bot.id };
    if (bot.latestThreadId)
      navigation.dispatch(StackActions.push("Thread", { ...params, threadId: bot.latestThreadId }));
    else navigation.navigate("NewBotChat", params);
  };
  return (
    <Pressable
      accessibilityRole="button"
      className="flex-row items-center gap-3 px-4 active:bg-row-hover"
      onPress={openChat}
    >
      <BotAvatar />
      <View className="min-w-0 flex-1 flex-row items-center gap-2 border-b border-border-subtle py-3">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text
            className={cn(
              "text-base text-foreground",
              status.waiting ? "font-t3-bold" : "font-t3-medium",
            )}
          >
            {bot.name}
          </Text>
          <Text className="text-sm text-foreground-secondary">
            {status.label}
            {status.at ? (
              <>
                {" "}
                · <RelativeTime timestamp={status.at} />
              </>
            ) : null}
          </Text>
        </View>
        <View className="items-end gap-1">
          <Text className="text-xs text-foreground-muted">{owner}</Text>
          {status.waiting ? <View className="size-2.5 rounded-full bg-primary" /> : null}
        </View>
      </View>
    </Pressable>
  );
}

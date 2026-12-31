import { useGT } from "gt-react-native";
import { Image, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { cn } from "../../lib/cn";

// Official TruSphere wordmarks copied verbatim from the TruSphere repo (1872 x 348).
const TRUSPHERE_WORDMARK_LIGHT = require("../../../assets/truhub/trusphere-wordmark-light.png");
const TRUSPHERE_WORDMARK_DARK = require("../../../assets/truhub/trusphere-wordmark-dark.png");
const WORDMARK_ASPECT_RATIO = 1872 / 348;

/**
 * Official TruSphere wordmark PNG, picking the light-surface or dark-surface variant so both
 * "Tru" and the vibrant blue "Sphere" stay sharp.
 */
export function TruSphereWordmark(props: {
  /** Surface the logo sits on: "light" uses navy+blue; "dark" uses white+blue. */
  readonly surface: "light" | "dark";
  readonly height?: number;
}) {
  const height = props.height ?? 18;
  return (
    <Image
      accessibilityElementsHidden
      importantForAccessibility="no"
      resizeMode="contain"
      source={props.surface === "light" ? TRUSPHERE_WORDMARK_LIGHT : TRUSPHERE_WORDMARK_DARK}
      style={{ height, width: Math.round(height * WORDMARK_ASPECT_RATIO) }}
    />
  );
}

/**
 * High-contrast sign-in CTA carrying the official TruSphere wordmark inside the button. Uses a
 * neutral surface (white in dark mode, black in light mode) so the blue "Sphere" stays readable.
 */
export function TruSphereSignInButton(props: {
  readonly action?: "sign-in" | "continue";
  readonly fullWidth?: boolean;
  readonly loading?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { colorScheme } = useControlTheme();
  const isDark = colorScheme === "dark";
  const surface = isDark ? "light" : "dark";
  const background = isDark ? "#ffffff" : "#000000";
  const foreground = isDark ? "#000000" : "#ffffff";
  const isDisabled = Boolean(props.disabled || props.loading);
  const action = props.action ?? "sign-in";
  const prefix = action === "continue" ? gt`Continue with` : gt`Sign in with`;
  const accessibilityLabel =
    action === "continue" ? gt`Continue with TruSphere` : gt`Sign in with TruSphere`;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: isDisabled, busy: Boolean(props.loading) }}
      disabled={isDisabled}
      onPress={props.onPress}
      className={cn(
        "flex-row items-center justify-center gap-2 active:opacity-75 disabled:opacity-50",
        "min-h-[46px] rounded-full px-6 py-2.5 android:min-h-[48px]",
        props.fullWidth ? "w-full" : "self-center",
      )}
      style={{ backgroundColor: background }}
    >
      {props.loading ? (
        <View className="flex-row items-center gap-2.5">
          <AppActivityIndicator size="small" color={foreground} />
          <Text className="font-t3-bold" style={{ fontSize: 15, color: foreground }}>
            {gt`Signing in…`}
          </Text>
        </View>
      ) : (
        <>
          <Text className="font-t3-bold" style={{ fontSize: 15, color: foreground }}>
            {prefix}
          </Text>
          <TruSphereWordmark surface={surface} />
        </>
      )}
    </Pressable>
  );
}

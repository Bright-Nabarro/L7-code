import { useAtomValue } from "@effect/atom-react";
import { appCommitUrl, COMMIT_TAP_COUNT } from "@t3tools/client-runtime/app-commit";
import { T, useGT, useMessages } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import * as Application from "expo-application";
import Constants from "expo-constants";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { commit } from "@t3tools/mobile-build-info";
import { useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { useDeadlinePassed } from "../../lib/clock";
import {
  androidReleaseUpdateAtom,
  checkForAndroidReleaseUpdate,
  openStorePage,
  startAndroidReleaseUpdate,
  storeUpdateAtom,
} from "../app-store/storeUpdate";
import {
  type AppUpdateCheckState,
  registerHiddenUpdateTap,
  runAppUpdateCheck,
} from "../updates/app-updates";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsScreen } from "./components/SettingsScreen";

export function SettingsAboutRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={gt`About`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <AppSettingsSection />
      </ScrollView>
    </SettingsScreen>
  );
}

function AppSettingsSection() {
  const gt = useGT();
  const m = useMessages();
  const [checkState, setCheckState] = useState<{
    readonly state: AppUpdateCheckState;
    // "Up to date" is a confirmation that fades back to idle.
    readonly settledUntil: number | null;
  }>({ state: "idle", settledUntil: null });
  const confirmationExpired = useDeadlinePassed(checkState.settledUntil);
  const updateState =
    checkState.state === "current" && confirmationExpired ? "idle" : checkState.state;
  const storeUpdate = useAtomValue(storeUpdateAtom);
  const androidUpdate = useAtomValue(androidReleaseUpdateAtom);
  const isAndroid = Platform.OS === "android";
  const androidUpToDateExpired = useDeadlinePassed(
    androidUpdate.phase === "up-to-date" ? androidUpdate.checkedAt + 3_000 : null,
  );
  const updateInFlight = useRef(false);
  const hiddenUpdateTapCount = useRef(0);
  const [commitShown, setCommitShown] = useState(false);

  const version = Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? "0.0.0";
  // Match app.config.ts's production fallback to avoid mislabeling builds as development.
  const variant = (Constants.expoConfig?.extra?.appVariant as string | undefined) ?? "production";
  const variantLabel = variant === "production" ? "" : capitalize(variant);
  // EAS assigns build numbers remotely; only the installed binary knows its own.
  const build = Application.nativeBuildVersion;
  const versionWithBuild = build ? `${version} (${build})` : version;
  const versionLabel = variantLabel ? `${versionWithBuild} · ${variantLabel}` : versionWithBuild;
  const busy =
    updateState === "checking" || updateState === "downloading" || updateState === "restarting";

  async function checkForUpdate() {
    // disabled updates next render; the ref blocks same-frame double taps.
    if (updateInFlight.current) return;
    updateInFlight.current = true;
    // Failures arrive through onFailure; the settled result only matters for unlocking.
    await settlePromise(() =>
      runAppUpdateCheck({
        applyMode: "immediate",
        onFailure: (message) => Dialog.alert(gt`Update failed`, message),
        onStateChange: (state) =>
          setCheckState({
            state,
            settledUntil: state === "current" ? Date.now() + 3000 : null,
          }),
      }),
    );
    updateInFlight.current = false;
  }

  function handleVersionPress() {
    if (updateInFlight.current) return;
    const tap = registerHiddenUpdateTap(hiddenUpdateTapCount.current);
    hiddenUpdateTapCount.current = tap.nextCount;
    if (tap.nextCount === COMMIT_TAP_COUNT) setCommitShown(true);
    if (tap.shouldCheck) {
      void checkForUpdate();
    }
  }

  const handleAndroidUpdateAction = () => {
    if (
      androidUpdate.phase === "available" ||
      androidUpdate.phase === "ready" ||
      androidUpdate.phase === "permission-required" ||
      (androidUpdate.phase === "error" && androidUpdate.release !== null)
    ) {
      void startAndroidReleaseUpdate({
        permissionTitle: gt`Allow app installs`,
        permissionMessage: gt`Enable “Install unknown apps” for L7 Code in Android Settings, then return to complete the update.`,
        openSettingsLabel: gt`Open Settings`,
        errorTitle: gt`Update failed`,
        openBrowserLabel: gt`Download in browser`,
        cancelLabel: gt`Cancel`,
      });
      return;
    }
    void checkForAndroidReleaseUpdate({ manual: true });
  };

  const androidUpdateRow = (() => {
    if (!isAndroid) return null;
    switch (androidUpdate.phase) {
      case "checking":
        return (
          <ListActionRow
            icon="arrow.down.circle"
            label={gt`Checking for updates…`}
            loading
            onPress={handleAndroidUpdateAction}
          />
        );
      case "downloading": {
        const percent =
          androidUpdate.progress !== null ? Math.round(androidUpdate.progress * 100) : null;
        return (
          <ListActionRow
            icon="arrow.down.circle"
            label={gt`Downloading v${{ version: androidUpdate.release.version }}…`}
            detail={percent !== null ? `${percent}%` : undefined}
            loading
            onPress={handleAndroidUpdateAction}
          />
        );
      }
      case "available":
        return (
          <ListActionRow
            icon="arrow.down.circle"
            label={gt`Update to v${{ version: androidUpdate.release.version }}`}
            description={gt`Download and install the latest L7 Code APK`}
            onPress={handleAndroidUpdateAction}
          />
        );
      case "permission-required":
        return (
          <ListActionRow
            icon="arrow.down.circle"
            label={gt`Allow app installs`}
            description={gt`Enable installing updates from L7 Code, then tap to install v${{ version: androidUpdate.release.version }}`}
            onPress={handleAndroidUpdateAction}
          />
        );
      case "ready":
        return (
          <ListActionRow
            icon="arrow.down.circle"
            label={gt`Install v${{ version: androidUpdate.release.version }}`}
            description={gt`Update downloaded and verified. Tap to install.`}
            onPress={handleAndroidUpdateAction}
          />
        );
      case "error":
        return (
          <ListActionRow
            icon="arrow.down.circle"
            label={
              androidUpdate.release
                ? gt`Retry update to v${{ version: androidUpdate.release.version }}`
                : gt`Check for updates`
            }
            problem={m(androidUpdate.message)}
            onPress={handleAndroidUpdateAction}
          />
        );
      case "up-to-date":
      case "idle":
        return (
          <ListActionRow
            icon="arrow.down.circle"
            label={gt`Check for updates`}
            detail={
              androidUpdate.phase === "up-to-date" && !androidUpToDateExpired
                ? gt`Up to date`
                : undefined
            }
            onPress={handleAndroidUpdateAction}
          />
        );
    }
  })();

  const statusLabel =
    updateState === "checking"
      ? gt`Checking…`
      : updateState === "downloading"
        ? gt`Downloading…`
        : updateState === "ready"
          ? gt`Update ready`
          : updateState === "restarting"
            ? gt`Restarting…`
            : updateState === "current" && storeUpdate === null
              ? gt`Up to date`
              : null;

  const versionRow = (
    <View className="flex-row items-center gap-4 p-4">
      <SymbolView
        name="info.circle"
        size={22}
        tintColorClassName="accent-icon"
        type="monochrome"
        weight="regular"
      />
      <Text className="flex-1 text-lg text-foreground">
        <T>Version</T>
      </Text>
      <View className="items-end">
        <Text className="text-lg text-foreground-muted">{versionLabel}</Text>
        {statusLabel ? (
          <Text className="text-xs text-foreground-muted/70">{statusLabel}</Text>
        ) : null}
      </View>
    </View>
  );

  return (
    <SettingsSection title={gt({ context: "settings section about this mobile app" })`App`}>
      {isAndroid ? (
        androidUpdateRow
      ) : storeUpdate === null ? null : (
        <SettingsRow
          icon="arrow.down.circle"
          label={gt`Update available`}
          onPress={openStorePage}
        />
      )}
      <SettingsRow icon="internaldrive" label={gt`Client Storage`} target="SettingsClientStorage" />
      <SettingsRow icon="stethoscope" label={gt`Diagnostics`} target="SettingsDiagnostics" />
      <SettingsRow
        icon="doc.on.doc"
        label={gt`Open source licenses`}
        target="SettingsOpenSourceLicenses"
      />
      <SettingsRow icon="doc.text" label={gt`Legal`} fullScreenTarget="SettingsLegal" />
      <Pressable
        accessibilityLabel={gt`Version ${{ version: versionLabel }}`}
        accessibilityRole="text"
        disabled={busy}
        onPress={handleVersionPress}
      >
        {versionRow}
      </Pressable>
      {commitShown && commit ? (
        <SettingsRow
          icon="git.commit"
          label={gt({ context: "a git commit" })`Commit`}
          value={commit}
          onPress={() => void tryOpenExternalUrl(appCommitUrl(commit))}
        />
      ) : null}
    </SettingsSection>
  );
}

function capitalize(value: string): string {
  return value.length > 0 ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

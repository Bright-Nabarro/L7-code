import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { Platform } from "react-native";

import { Toast } from "../../components/ui/Toast";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  androidReleaseUpdateAtom,
  openStorePage,
  startAndroidReleaseUpdate,
  storeUpdateAtom,
} from "./storeUpdate";

/** Offers a newer store release until the user swipes that release away. */
export function StoreUpdateToast(props: {
  readonly onCollapsedHeightChange: (height: number) => void;
}) {
  const gt = useGT();
  const update = useAtomValue(storeUpdateAtom);
  const androidUpdate = useAtomValue(androidReleaseUpdateAtom);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const isAndroid = Platform.OS === "android";
  const isDownloading = isAndroid && androidUpdate.phase === "downloading";
  if (
    update === null ||
    !AsyncResult.isSuccess(preferences) ||
    (!isDownloading && preferences.value.dismissedStoreUpdate === update)
  ) {
    return null;
  }
  const handleUpdatePress = () => {
    if (!isAndroid) {
      openStorePage();
      return;
    }
    void startAndroidReleaseUpdate({
      permissionTitle: gt`Allow app installs`,
      permissionMessage: gt`Enable “Install unknown apps” for L7 Code in Android Settings, then return to complete the update.`,
      openSettingsLabel: gt`Open Settings`,
      errorTitle: gt`Update failed`,
      openBrowserLabel: gt`Download in browser`,
      cancelLabel: gt`Cancel`,
    });
  };
  const downloadPercent =
    isDownloading && androidUpdate.progress !== null
      ? Math.round(androidUpdate.progress * 100)
      : null;
  const message = isDownloading
    ? downloadPercent !== null
      ? gt`Downloading update… ${{ percent: String(downloadPercent) }}%`
      : gt`Downloading update…`
    : isAndroid && androidUpdate.phase === "ready"
      ? gt`Update ready to install`
      : isAndroid && androidUpdate.phase === "permission-required"
        ? gt`Allow app installs to continue`
        : gt`Update available`;
  const actionLabel =
    isAndroid && androidUpdate.phase === "ready"
      ? gt`Install`
      : isAndroid && androidUpdate.phase === "permission-required"
        ? gt`Settings`
        : gt`Update`;
  if (isDownloading) {
    return (
      <Toast
        key={`${update}-downloading`}
        message={message}
        icon="arrow.down.circle"
        busy
        singleLine
        onCollapsedHeightChange={props.onCollapsedHeightChange}
      />
    );
  }
  return (
    <Toast
      key={update}
      message={message}
      icon="arrow.down.circle"
      singleLine
      action={{ label: actionLabel, onPress: handleUpdatePress }}
      dismissMode="swipe"
      onDismiss={() => void savePreferences({ dismissedStoreUpdate: update })}
      onCollapsedHeightChange={props.onCollapsedHeightChange}
    />
  );
}

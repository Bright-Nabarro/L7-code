import {
  createAndroidReleaseUpdater,
  createHourlyCheck,
  fetchAppStoreUpdate,
  storePageUrl,
  type AndroidNativeUpdater,
  type AndroidReleaseUpdateState,
  type GitHubAndroidReleaseUpdate,
} from "@t3tools/client-runtime/app-store";
import * as Atom from "effect/reactivity/Atom";
import { requireNativeModule } from "expo";
import * as Application from "expo-application";
import Constants from "expo-constants";
import { getMessages } from "gt-react-native";
import { Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { subscribeAppActive } from "../../lib/appState";
import { whenLaunchSettled } from "../../lib/launchSettled";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { appAtomRegistry } from "../../state/atom-registry";

export const storePlatform = Platform.OS === "ios" ? "ios" : "android";

export type { AndroidReleaseUpdateState };

export interface AndroidUpdatePromptCopy {
  readonly permissionTitle: string;
  readonly permissionMessage: string;
  readonly openSettingsLabel: string;
  readonly errorTitle: string;
  readonly openBrowserLabel: string;
  readonly cancelLabel: string;
}

/** The newer store release this device can install, or null. */
export const storeUpdateAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:store-update"),
);

/** Detailed state for L7 Android GitHub Releases in-app updates. */
export const androidReleaseUpdateAtom = Atom.make<AndroidReleaseUpdateState>({
  phase: "idle",
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:android-release-update"));

function getNativeStoreUpdate(): AndroidNativeUpdater | null {
  if (Platform.OS !== "android") return null;
  try {
    return requireNativeModule<AndroidNativeUpdater>("T3StoreUpdate");
  } catch {
    return null;
  }
}

function currentInstalledVersion(): string {
  return Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? "0.0.0";
}

function releaseFromState(state: AndroidReleaseUpdateState): GitHubAndroidReleaseUpdate | null {
  return "release" in state ? state.release : null;
}

const androidUpdater = createAndroidReleaseUpdater({
  getState: () => appAtomRegistry.get(androidReleaseUpdateAtom),
  setState: (next) => appAtomRegistry.set(androidReleaseUpdateAtom, next),
  setAvailableVersion: (version) => appAtomRegistry.set(storeUpdateAtom, version),
  getCurrentVersion: currentInstalledVersion,
  getNative: getNativeStoreUpdate,
  openExternalUrl: (url) => {
    void tryOpenExternalUrl(url);
  },
});

export async function checkForAndroidReleaseUpdate(
  options: { readonly manual?: boolean } = {},
): Promise<GitHubAndroidReleaseUpdate | null> {
  if (Platform.OS !== "android") return null;
  return androidUpdater.check(options);
}

/** Downloads, verifies, and launches the Android system installer for the latest L7 release. */
export async function startAndroidReleaseUpdate(copy?: AndroidUpdatePromptCopy): Promise<void> {
  if (Platform.OS !== "android") {
    openStorePage();
    return;
  }
  return androidUpdater.startUpdate({
    onPermissionRequired: (openSettings) => {
      if (!copy) {
        openSettings();
        return;
      }
      Dialog.confirm({
        title: copy.permissionTitle,
        message: copy.permissionMessage,
        confirmText: copy.openSettingsLabel,
        cancelText: copy.cancelLabel,
        onConfirm: openSettings,
      });
    },
    onError: (message, releaseUrl) => {
      if (!copy) return;
      void getMessages()
        .then((m) => m(message))
        .catch(() => message)
        .then((localizedMessage) => {
          Dialog.confirm({
            title: copy.errorTitle,
            message: localizedMessage,
            confirmText: copy.openBrowserLabel,
            cancelText: copy.cancelLabel,
            onConfirm: () => {
              void tryOpenExternalUrl(releaseUrl);
            },
          });
        });
    },
  });
}

async function readStoreUpdate(): Promise<string | null> {
  if (Platform.OS === "android") {
    const release = await checkForAndroidReleaseUpdate({ manual: false });
    return release?.version ?? null;
  }
  if (!hasCloudPublicConfig()) return null;
  // The binary's own version: an over-the-air update can change the one in the Expo config.
  const { applicationId, nativeApplicationVersion } = Application;
  if (applicationId === null || nativeApplicationVersion === null) return null;
  return fetchAppStoreUpdate({
    bundleId: applicationId,
    appVersion: nativeApplicationVersion,
    osVersion: String(Platform.Version),
  });
}

export function installStoreUpdateChecks(): () => void {
  const check = createHourlyCheck(async () => {
    appAtomRegistry.set(storeUpdateAtom, await readStoreUpdate());
  });
  const checkAfterLaunch = () => void whenLaunchSettled().then(check);
  checkAfterLaunch();
  return subscribeAppActive(() => {
    if (Platform.OS === "android") {
      void androidUpdater.resumePendingInstallIfPermitted();
    }
    checkAfterLaunch();
  });
}

export function openStorePage(): void {
  const release = releaseFromState(appAtomRegistry.get(androidReleaseUpdateAtom));
  void tryOpenExternalUrl(release?.releaseUrl ?? storePageUrl(storePlatform));
}

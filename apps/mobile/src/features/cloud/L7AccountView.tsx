import type { MenuAction } from "@react-native-menu/menu";
import { errorDisplayMessage, findErrorTraceId } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView, ScreenScrollViewSurface } from "../../components/ui/ScreenScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import type { MessageResolver } from "../../i18n/messages";
import { copyTextWithHaptic, tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import { ConnectionStatusDot } from "../connection/ConnectionStatusDot";
import {
  clearMobileL7ConnectError,
  signInMobileL7Connect,
  signOutMobileL7Connect,
  useMobileL7ConnectState,
} from "./l7ConnectSession";
import {
  deregisterManagedRelayEnvironmentCommand,
  useManagedRelayEnvironments,
} from "./managedRelayState";

function linkedAtLabel(value: string, locale: string, resolve: MessageResolver): string {
  const linkedAt = new Date(value);
  return Number.isNaN(linkedAt.getTime())
    ? resolve(msg("Link date unavailable"))
    : resolve(
        msg`Linked ${{ date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(linkedAt) }}`,
      );
}

export function L7AccountView(props: {
  readonly onClose: () => void;
  readonly presentation?: "native" | "inline";
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const insets = useSafeAreaInsets();
  const l7 = useMobileL7ConnectState();
  const environmentsState = useManagedRelayEnvironments();
  const deregisterEnvironment = useAtomCommand(deregisterManagedRelayEnvironmentCommand, {
    reportFailure: false,
  });
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refreshAfterMutation, {
    reportFailure: false,
  });

  const [draftServerUrl, setDraftServerUrl] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [copiedServerUrl, setCopiedServerUrl] = useState(false);
  // Freeze the initially shown mode so dismissing after sign-in/sign-out does not flash the opposite view.
  const [shownSignedIn, setShownSignedIn] = useState<boolean | null>(null);
  const [signedInSnapshot, setSignedInSnapshot] = useState<{
    readonly username: string;
    readonly role: string;
    readonly serverUrl: string;
  } | null>(null);
  const [deregisteringEnvironmentId, setDeregisteringEnvironmentId] =
    useState<EnvironmentId | null>(null);
  const [removedEnvironments, setRemovedEnvironments] = useState<{
    readonly accountId: string | null;
    readonly linkedAtById: ReadonlyMap<EnvironmentId, string>;
  }>({ accountId: null, linkedAtById: new Map() });

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mutationPendingRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending copy-feedback timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const serverUrl = draftServerUrl ?? l7.serverUrl;
  const signedIn = l7.configured && l7.user !== null;
  if (l7.hydrated && shownSignedIn === null) {
    setShownSignedIn(signedIn);
  }
  if (
    signedIn &&
    l7.user &&
    (signedInSnapshot?.username !== l7.user.username ||
      signedInSnapshot.role !== l7.user.role ||
      signedInSnapshot.serverUrl !== l7.serverUrl)
  ) {
    setSignedInSnapshot({
      username: l7.user.username,
      role: l7.user.role,
      serverUrl: l7.serverUrl,
    });
  }
  const showingSignedIn = shownSignedIn ?? signedIn;
  const displayAccount =
    l7.user !== null
      ? { username: l7.user.username, role: l7.user.role, serverUrl: l7.serverUrl }
      : signedInSnapshot;
  const canSubmit =
    serverUrl.trim().length > 0 && username.trim().length > 0 && password.length > 0 && !l7.busy;
  const isRefreshing = environmentsState.isPending && environmentsState.data !== null;

  const handleRefresh = () => {
    environmentsState.refresh();
    void refreshRelayEnvironments();
  };

  const handleCopyServerUrl = () => {
    const targetUrl = displayAccount?.serverUrl ?? "";
    if (!targetUrl) return;
    void tryCopyTextWithHaptic(targetUrl, { target: "l7-connect-server-url" }).then((copied) => {
      if (!copied) return;
      setCopiedServerUrl(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedServerUrl(false);
      }, 1_800);
    });
  };

  const handleOpenConsole = () => {
    const baseUrl = (displayAccount?.serverUrl ?? "").replace(/\/+$/, "");
    if (!baseUrl) return;
    const consoleUrl = `${baseUrl}/console/`;
    void Linking.openURL(consoleUrl).catch(() => {
      Dialog.alert(gt`Could not open console`, gt`Unable to open ${{ url: consoleUrl }}.`);
    });
  };

  const handleSignIn = async () => {
    if (!canSubmit) return;
    const ok = await signInMobileL7Connect({ serverUrl, username, password });
    if (ok) {
      setPassword("");
      setDraftServerUrl(null);
      props.onClose();
    }
  };

  const handleSignOut = async () => {
    await signOutMobileL7Connect();
    props.onClose();
  };

  const handleConfirmSignOut = () => {
    Dialog.confirm({
      title: gt`Sign out of L7 Connect?`,
      message: gt`Online computers connected through this account will disconnect until you sign in again.`,
      confirmText: gt`Sign out`,
      destructive: true,
      onConfirm: () => {
        void handleSignOut();
      },
    });
  };

  const handleDeregister = async (environment: RelayClientEnvironmentRecord) => {
    const accountId = environmentsState.accountId;
    if (!accountId || mutationPendingRef.current) return;

    mutationPendingRef.current = true;
    setDeregisteringEnvironmentId(environment.environmentId);
    const result = await deregisterEnvironment({
      accountId,
      environmentId: environment.environmentId,
      linkedAt: environment.linkedAt,
    });
    mutationPendingRef.current = false;
    setDeregisteringEnvironmentId(null);

    if (result._tag === "Success") {
      setRemovedEnvironments((current) => {
        const linkedAtById = new Map(current.accountId === accountId ? current.linkedAtById : []);
        linkedAtById.set(environment.environmentId, environment.linkedAt);
        return { accountId, linkedAtById };
      });
      environmentsState.refresh();
      void refreshRelayEnvironments();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;

    const cause = squashAtomCommandFailure(result);
    const message =
      cause instanceof Error
        ? (errorDisplayMessage(cause, m) ?? cause.message)
        : gt`Could not deregister the server.`;
    const traceId = findErrorTraceId(cause);
    Dialog.alert(
      gt`Could not deregister server`,
      traceId
        ? gt`${{ message }}

Trace ID: ${{ traceId }}`
        : message,
      traceId
        ? [
            {
              text: gt`Copy trace ID`,
              onPress: () => copyTextWithHaptic(traceId, { target: "connection-trace-id" }),
            },
            { text: gt`OK`, style: "cancel" },
          ]
        : undefined,
    );
  };

  const confirmDeregister = (environment: RelayClientEnvironmentRecord) => {
    Dialog.confirm({
      title: gt`Deregister server?`,
      message: gt`“${{ environment: environment.label }}” will be removed from this account. ${{ product: "L7 Connect" }} access will be revoked and any managed tunnel will be removed. Local connections on your devices are not changed.`,
      confirmText: gt`Deregister`,
      destructive: true,
      onConfirm: () => {
        void handleDeregister(environment);
      },
    });
  };

  const removedEnvironmentLinkedAt =
    removedEnvironments.accountId === environmentsState.accountId
      ? removedEnvironments.linkedAtById
      : new Map<EnvironmentId, string>();
  const environments = (environmentsState.data ?? []).filter(
    (environment) =>
      removedEnvironmentLinkedAt.get(environment.environmentId) !== environment.linkedAt,
  );
  const isInitialEnvironmentLoad =
    !environmentsState.accountId || (environmentsState.data === null && !environmentsState.error);
  const environmentMenuActions = [
    {
      id: "deregister",
      title: gt`Deregister`,
      image: "trash",
      attributes: { destructive: true },
    },
  ] satisfies MenuAction[];
  const errorMessage = l7.error ? m(l7.error) : undefined;

  return (
    <View collapsable={false} className="flex-1 bg-sheet-solid">
      <SheetHeader
        presentation={props.presentation}
        title={gt`L7 Connect`}
        onClose={props.onClose}
        dismissDisabled={l7.busy}
        actions={
          showingSignedIn
            ? [
                {
                  accessibilityLabel: gt`Refresh`,
                  icon: "arrow.clockwise",
                  loading: isRefreshing,
                  disabled: l7.busy,
                  onPress: handleRefresh,
                },
              ]
            : undefined
        }
      />
      <ScreenScrollViewSurface value="bg-sheet-solid">
        <ScreenScrollView
          className="flex-1 bg-sheet-solid"
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerClassName="gap-5 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
          refreshControl={
            showingSignedIn ? (
              <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />
            ) : undefined
          }
        >
          {!l7.hydrated ? (
            <View className="items-center justify-center gap-3 py-12">
              <AppActivityIndicator colorClassName="accent-icon" />
              <AppText textRole="footnote" className="text-foreground-muted">
                <T>Loading session…</T>
              </AppText>
            </View>
          ) : showingSignedIn && displayAccount ? (
            <>
              <ListSection title={gt`Account`} separated>
                <ListRowLayout
                  icon="person.crop.circle"
                  mark={<ConnectionStatusDot state="connected" pulse={false} size={7} />}
                  label={displayAccount.username}
                  description={gt`Signed in`}
                  detail={displayAccount.role || undefined}
                />
                <ListActionRow
                  icon="server.rack"
                  label={gt`Server URL`}
                  description={displayAccount.serverUrl}
                  detail={copiedServerUrl ? gt`Copied` : gt`Copy`}
                  onPress={handleCopyServerUrl}
                />
                {displayAccount.serverUrl ? (
                  <ListActionRow
                    icon="arrow.up.right"
                    label={gt`Open console`}
                    description={gt`Manage hosts, sessions, and password in your browser`}
                    onPress={handleOpenConsole}
                  />
                ) : null}
              </ListSection>

              <ListSection
                title={gt`Registered servers`}
                footer={gt`Computers linked to this account appear automatically in Environments.`}
                separated
              >
                {environmentsState.error ? (
                  [
                    <ListRowLayout
                      key="error"
                      label={gt`Could not load ${{ product: "L7 Connect" }} environments`}
                      problem={environmentsState.error}
                    />,
                    <ListActionRow key="retry" label={gt`Try again`} onPress={handleRefresh} />,
                  ]
                ) : isInitialEnvironmentLoad ? (
                  <View className="flex-row items-center gap-3 px-4 py-4">
                    <AppActivityIndicator colorClassName="accent-icon" size="small" />
                    <AppText textRole="footnote" className="text-foreground-muted">
                      <T>Loading environments</T>
                    </AppText>
                  </View>
                ) : environments.length > 0 ? (
                  environments.map((environment) => (
                    <ListRowLayout
                      key={environment.environmentId}
                      icon="desktopcomputer"
                      label={environment.label}
                      description={linkedAtLabel(environment.linkedAt, locale, m)}
                      accessory={
                        deregisteringEnvironmentId === environment.environmentId ? (
                          <AppActivityIndicator colorClassName="accent-icon" size="small" />
                        ) : (
                          <View
                            pointerEvents={deregisteringEnvironmentId === null ? "auto" : "none"}
                          >
                            <Menu
                              actions={environmentMenuActions}
                              isAnchoredToRight
                              onPressAction={() => confirmDeregister(environment)}
                            >
                              <Pressable
                                accessibilityLabel={gt`Actions for ${{ environment: environment.label }}`}
                                accessibilityRole="button"
                                disabled={deregisteringEnvironmentId !== null}
                                className="size-[30px] items-center justify-center active:opacity-60 disabled:opacity-50"
                              >
                                <View className="rotate-90">
                                  <SymbolView
                                    name="ellipsis"
                                    size={18}
                                    tintColorClassName="accent-icon-muted"
                                    type="monochrome"
                                  />
                                </View>
                              </Pressable>
                            </Menu>
                          </View>
                        )
                      }
                    />
                  ))
                ) : (
                  <ListRowLayout
                    label={gt`No servers registered`}
                    description={gt`Sign in to this L7 Connect server from L7 Code on your computer to link it.`}
                  />
                )}
              </ListSection>

              <ListSection>
                <ListActionRow
                  tone="danger"
                  label={gt`Sign out`}
                  loading={l7.busy}
                  onPress={handleConfirmSignOut}
                />
              </ListSection>
            </>
          ) : (
            <>
              <AppText textRole="footnote" className="px-2 text-foreground-muted">
                <T>
                  Sign in to your self-hosted L7 Connect server to access your online computers.
                </T>
              </AppText>

              <ListSection problem={errorMessage} separated>
                <ListInputRow
                  label={gt`Server URL`}
                  value={serverUrl}
                  onChangeText={(next) => {
                    clearMobileL7ConnectError();
                    setDraftServerUrl(next);
                  }}
                  placeholder="https://connect.example.com"
                  keyboard="url"
                  returnKeyType="next"
                  disabled={l7.busy}
                />
                <ListInputRow
                  label={gt`Username`}
                  value={username}
                  onChangeText={(next) => {
                    clearMobileL7ConnectError();
                    setUsername(next);
                  }}
                  placeholder={gt`username`}
                  keyboard="verbatim"
                  returnKeyType="next"
                  disabled={l7.busy}
                />
                <ListInputRow
                  label={gt`Password`}
                  value={password}
                  onChangeText={(next) => {
                    clearMobileL7ConnectError();
                    setPassword(next);
                  }}
                  placeholder="••••••••"
                  secret
                  saving={l7.busy}
                  returnKeyType="done"
                  disabled={l7.busy}
                  onSubmit={() => {
                    void handleSignIn();
                  }}
                />
              </ListSection>

              <Button
                label={l7.busy ? gt`Signing in…` : gt`Sign in`}
                tone="primary"
                fullWidth
                loading={l7.busy}
                disabled={!canSubmit}
                onPress={() => void handleSignIn()}
              />
            </>
          )}
        </ScreenScrollView>
      </ScreenScrollViewSurface>
    </View>
  );
}

import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import {
  signInMobileL7Connect,
  signOutMobileL7Connect,
  useMobileL7ConnectState,
} from "./l7ConnectSession";

export function L7AccountView(props: { readonly onClose: () => void }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const l7 = useMobileL7ConnectState();
  const [serverUrl, setServerUrl] = useState(l7.serverUrl);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const handleSignIn = async () => {
    const ok = await signInMobileL7Connect({ serverUrl, username, password });
    if (ok) {
      setPassword("");
      props.onClose();
    }
  };

  const handleSignOut = async () => {
    await signOutMobileL7Connect();
    props.onClose();
  };

  return (
    <ScreenScrollView
      className="flex-1 bg-sheet"
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-5 px-5 pt-6"
      contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
    >
      <View className="gap-1">
        <AppText className="text-xl font-semibold text-foreground">
          <T>L7 Connect</T>
        </AppText>
        <AppText className="text-sm text-muted-foreground">
          <T>Sign in to your self-hosted L7 Connect server to access your online computers.</T>
        </AppText>
      </View>

      {l7.configured && l7.user ? (
        <View className="gap-4 rounded-2xl border border-border bg-card p-4">
          <View className="gap-1">
            <AppText className="text-base font-medium text-foreground">{l7.user.username}</AppText>
            <AppText className="text-xs text-muted-foreground">{l7.serverUrl}</AppText>
          </View>
          <View className="flex-row gap-3">
            <Button
              label={gt`Sign out`}
              tone="danger"
              loading={l7.busy}
              onPress={() => void handleSignOut()}
            />
            <Button label={gt`Done`} tone="secondary" onPress={props.onClose} />
          </View>
        </View>
      ) : (
        <View className="gap-4 rounded-2xl border border-border bg-card p-4">
          <View className="gap-1.5">
            <AppText className="text-xs font-medium text-muted-foreground">
              <T>Server URL</T>
            </AppText>
            <TextInput
              value={serverUrl}
              onChangeText={setServerUrl}
              placeholder="https://connect.example.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              className="rounded-xl border border-border bg-screen px-3.5 py-3 text-sm text-foreground"
            />
          </View>
          <View className="gap-1.5">
            <AppText className="text-xs font-medium text-muted-foreground">
              <T>Username</T>
            </AppText>
            <TextInput
              value={username}
              onChangeText={setUsername}
              placeholder={gt`username`}
              autoCapitalize="none"
              autoCorrect={false}
              className="rounded-xl border border-border bg-screen px-3.5 py-3 text-sm text-foreground"
            />
          </View>
          <View className="gap-1.5">
            <AppText className="text-xs font-medium text-muted-foreground">
              <T>Password</T>
            </AppText>
            <TextInput
              value={password}
              onChangeText={setPassword}
              placeholder="••••••••"
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              className="rounded-xl border border-border bg-screen px-3.5 py-3 text-sm text-foreground"
            />
          </View>
          {l7.error ? <AppText className="text-xs text-danger">{l7.error}</AppText> : null}
          <View className="flex-row gap-3">
            <Button
              label={l7.busy ? gt`Signing in…` : gt`Sign in`}
              tone="primary"
              loading={l7.busy}
              onPress={() => void handleSignIn()}
            />
            <Button label={gt`Cancel`} tone="secondary" onPress={props.onClose} />
          </View>
        </View>
      )}
    </ScreenScrollView>
  );
}

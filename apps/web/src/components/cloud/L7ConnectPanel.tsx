import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { CloudIcon, ExternalLinkIcon, LogInIcon, LogOutIcon, RefreshCwIcon } from "lucide-react";
import { type FormEvent, useState } from "react";

import {
  hydrateL7ConnectSession,
  signInL7Connect,
  signOutL7Connect,
  updateL7ConnectPolicy,
  useL7ConnectState,
} from "../../cloud/l7ConnectSession";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { Switch } from "../ui/switch";
import { CloudEnvironmentConnectRows } from "./CloudEnvironmentConnectList";

function L7ConnectSignInForm({ onSuccess }: { readonly onSuccess?: () => void }) {
  const l7 = useL7ConnectState();
  const gt = useGT();
  const [serverUrl, setServerUrl] = useState(() => l7.serverUrl);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [allowControlled, setAllowControlled] = useState(l7.allowControlled);
  const [allowControlOthers, setAllowControlOthers] = useState(l7.allowControlOthers);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const ok = await signInL7Connect({
      serverUrl,
      username,
      password,
      allowControlled,
      allowControlOthers,
    });
    if (ok) {
      setPassword("");
      onSuccess?.();
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground" htmlFor="l7-server-url">
          <T>L7 Connect Server</T>
        </label>
        <Input
          id="l7-server-url"
          type="url"
          required
          value={serverUrl}
          onChange={(e) => setServerUrl(e.target.value)}
          placeholder="https://connect.example.com"
          autoComplete="url"
        />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="l7-username">
            <T>Username</T>
          </label>
          <Input
            id="l7-username"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={gt`username`}
            autoComplete="username"
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="l7-password">
            <T>Password</T>
          </label>
          <Input
            id="l7-password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            autoComplete="current-password"
          />
        </div>
      </div>

      {l7.mode === "host" ? (
        <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-foreground">
                <T>Allow this machine to be controlled</T>
              </div>
              <div className="text-xs text-muted-foreground">
                <T>Expose this host over the built-in L7 Connect reverse tunnel</T>
              </div>
            </div>
            <Switch checked={allowControlled} onCheckedChange={setAllowControlled} />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-foreground">
                <T>Allow controlling other machines</T>
              </div>
              <div className="text-xs text-muted-foreground">
                <T>Discover and connect to other devices under this account</T>
              </div>
            </div>
            <Switch checked={allowControlOthers} onCheckedChange={setAllowControlOthers} />
          </div>
        </div>
      ) : null}

      {l7.error ? <p className="text-xs text-destructive">{l7.error}</p> : null}

      <div className="flex items-center justify-end gap-2">
        <Button type="submit" size="sm" disabled={l7.busy}>
          <LogInIcon className="size-3.5" />
          <span>{l7.busy ? <T>Signing in…</T> : <T>Sign in to L7 Connect</T>}</span>
        </Button>
      </div>
    </form>
  );
}

export function L7ConnectSettingsSection() {
  const l7 = useL7ConnectState();
  const gt = useGT();
  const [dialogOpen, setDialogOpen] = useState(false);

  if (hasCloudPublicConfig()) return null;
  const tunnelSuffix =
    l7.mode === "host"
      ? l7.tunnelConnected
        ? ` · ${gt`Tunnel online`}`
        : ` · ${gt`Tunnel connecting`}`
      : "";

  return (
    <>
      <SettingsSection
        title={gt`L7 Connect`}
        description={
          l7.mode === "host"
            ? gt`Unified self-hosted account shared across L7 Desktop and local Web.`
            : gt`Sign in to your self-hosted L7 Connect server to access all your online machines.`
        }
        headerAction={
          l7.configured ? (
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="ghost"
                disabled={l7.busy}
                onClick={() => void hydrateL7ConnectSession()}
              >
                <RefreshCwIcon className="size-3.5" />
                <span>
                  <T>Refresh</T>
                </span>
              </Button>
              {l7.serverUrl ? (
                <Button
                  size="xs"
                  variant="ghost"
                  render={<a href={l7.serverUrl} target="_blank" rel="noreferrer noopener" />}
                >
                  <ExternalLinkIcon className="size-3.5" />
                  <span>
                    <T>Console</T>
                  </span>
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={l7.busy}
                onClick={() => void signOutL7Connect()}
              >
                <LogOutIcon className="size-3.5" />
                <span>
                  <T>Sign out</T>
                </span>
              </Button>
            </div>
          ) : (
            <Button size="xs" onClick={() => setDialogOpen(true)}>
              <LogInIcon className="size-3.5" />
              <span>
                <T>Sign in</T>
              </span>
            </Button>
          )
        }
      >
        {l7.configured && l7.user ? (
          <>
            <SettingsRow
              title={gt`Signed in as ${l7.user.username}`}
              description={`${l7.serverUrl}${tunnelSuffix}`}
            />
            {l7.mode === "host" ? (
              <>
                <SettingsRow
                  title={gt`Allow this machine to be controlled`}
                  description={gt`Allow your other signed-in devices to connect to this host via L7 Connect.`}
                  control={
                    <Switch
                      checked={l7.allowControlled}
                      disabled={l7.busy}
                      onCheckedChange={(checked) =>
                        void updateL7ConnectPolicy({ allowControlled: checked })
                      }
                    />
                  }
                />
                <SettingsRow
                  title={gt`Allow controlling other machines`}
                  description={gt`Automatically discover and control your other online machines in this sidebar.`}
                  control={
                    <Switch
                      checked={l7.allowControlOthers}
                      disabled={l7.busy}
                      onCheckedChange={(checked) =>
                        void updateL7ConnectPolicy({ allowControlOthers: checked })
                      }
                    />
                  }
                />
              </>
            ) : null}
            {l7.error ? <div className="px-4 py-2 text-xs text-destructive">{l7.error}</div> : null}
          </>
        ) : (
          <SettingsRow
            title={gt`Not signed in`}
            description={gt`Connect this device to your self-hosted L7 Connect server for one-login multi-machine access.`}
            control={
              <Button size="sm" variant="outline" onClick={() => setDialogOpen(true)}>
                <CloudIcon className="size-3.5" />
                <span>
                  <T>Sign in</T>
                </span>
              </Button>
            }
          />
        )}
      </SettingsSection>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>Sign in to L7 Connect</T>
            </DialogTitle>
            <DialogDescription>
              <T>Enter your self-hosted L7 Connect server URL and account credentials.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <L7ConnectSignInForm onSuccess={() => setDialogOpen(false)} />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function L7ConnectHostedSteps() {
  const l7 = useL7ConnectState();
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<EnvironmentId>>(() => new Set());

  if (!l7.hydrated) {
    return null;
  }

  if (!l7.configured || !l7.user) {
    return (
      <div className="w-full max-w-sm rounded-xl border border-border bg-card p-5 text-left shadow-sm">
        <L7ConnectSignInForm />
      </div>
    );
  }

  return (
    <div className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 text-left shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-foreground">{l7.user.username}</div>
          <div className="truncate text-xs text-muted-foreground">{l7.serverUrl}</div>
        </div>
        <Button
          size="xs"
          variant="outline"
          disabled={l7.busy}
          onClick={() => void signOutL7Connect()}
        >
          <LogOutIcon className="size-3.5" />
          <span>
            <T>Sign out</T>
          </span>
        </Button>
      </div>
      <CloudEnvironmentConnectRows
        primaryEnvironmentId={null}
        savedEnvironments={[]}
        refreshWhileEmpty
        selection={{
          selectedIds,
          onChange: (environmentId, selected) =>
            setSelectedIds((current) => {
              const next = new Set(current);
              if (selected) next.add(environmentId);
              else next.delete(environmentId);
              return next;
            }),
        }}
        empty={
          <p className="text-xs text-muted-foreground">
            <T>Waiting for an online L7 Code computer to link with this account…</T>
          </p>
        }
      />
    </div>
  );
}

export function L7ConnectSidebarButton() {
  const l7 = useL7ConnectState();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const gt = useGT();
  const [open, setOpen] = useState(false);

  if (hasCloudPublicConfig()) return null;
  const savedEnvironments = environments.filter(
    (environment) => environment.entry.target._tag !== "PrimaryConnectionTarget",
  );
  const showRemoteList = l7.configured && (l7.mode === "hosted" || l7.allowControlOthers);

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={() => setOpen(true)}>
            <CloudIcon />
            <span className="truncate">
              {l7.configured && l7.user ? `L7 · ${l7.user.username}` : <T>Sign in to L7 Connect</T>}
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <T>L7 Connect</T>
            </DialogTitle>
            <DialogDescription>
              {l7.configured && l7.user
                ? gt`Signed in as ${l7.user.username} on ${l7.serverUrl}`
                : gt`Sign in to your self-hosted L7 Connect server.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {l7.configured && l7.user ? (
              <div className="space-y-3">
                {l7.mode === "host" ? (
                  <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-medium text-foreground">
                        <T>Allow this machine to be controlled</T>
                      </span>
                      <Switch
                        checked={l7.allowControlled}
                        disabled={l7.busy}
                        onCheckedChange={(checked) =>
                          void updateL7ConnectPolicy({ allowControlled: checked })
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-medium text-foreground">
                        <T>Allow controlling other machines</T>
                      </span>
                      <Switch
                        checked={l7.allowControlOthers}
                        disabled={l7.busy}
                        onCheckedChange={(checked) =>
                          void updateL7ConnectPolicy({ allowControlOthers: checked })
                        }
                      />
                    </div>
                  </div>
                ) : null}
                {l7.error ? <p className="text-xs text-destructive">{l7.error}</p> : null}
                {showRemoteList ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">
                        <T>Remote machines</T>
                      </span>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={l7.busy}
                        onClick={() => void hydrateL7ConnectSession()}
                      >
                        <RefreshCwIcon className="size-3" />
                        <span>
                          <T>Refresh</T>
                        </span>
                      </Button>
                    </div>
                    <div className="overflow-hidden rounded-lg border border-border/60">
                      <CloudEnvironmentConnectRows
                        primaryEnvironmentId={primaryEnvironmentId}
                        savedEnvironments={savedEnvironments}
                        showSavedEnvironments
                        refreshWhileEmpty
                        empty={
                          <p className="px-3 py-2 text-xs text-muted-foreground">
                            <T>No other online machines found yet.</T>
                          </p>
                        }
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <L7ConnectSignInForm onSuccess={() => setOpen(false)} />
            )}
          </DialogPanel>
          {l7.configured ? (
            <DialogFooter>
              {l7.serverUrl ? (
                <Button
                  size="sm"
                  variant="ghost"
                  render={<a href={l7.serverUrl} target="_blank" rel="noreferrer noopener" />}
                >
                  <ExternalLinkIcon className="size-3.5" />
                  <span>
                    <T>Console</T>
                  </span>
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                disabled={l7.busy}
                onClick={() => {
                  void signOutL7Connect();
                  setOpen(false);
                }}
              >
                <LogOutIcon className="size-3.5" />
                <span>
                  <T>Sign out</T>
                </span>
              </Button>
            </DialogFooter>
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

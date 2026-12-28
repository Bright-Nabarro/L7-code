import { normalizeL7ServerUrl } from "@t3tools/client-runtime/relay";

let activeL7ConnectRelayUrl: string | null = null;

export function getL7ConnectRelayUrl(): string | null {
  return activeL7ConnectRelayUrl;
}

export function setL7ConnectRelayUrl(url: string | null): void {
  activeL7ConnectRelayUrl = url ? normalizeL7ServerUrl(url) : null;
}

import * as NodeNet from "node:net";
import type { WebSocket as UndiciWebSocket } from "undici";

const RuntimeWebSocket = globalThis.WebSocket as unknown as typeof UndiciWebSocket;

const FRAME_OPEN = 0x01;
const FRAME_OPEN_OK = 0x02;
const FRAME_DATA = 0x03;
const FRAME_FIN = 0x04;
const FRAME_RST = 0x05;
const FRAME_PING = 0x06;
const FRAME_PONG = 0x07;
const FRAME_POLICY = 0x08;

const HEADER_SIZE = 9;
const MAX_DATA_CHUNK = 32 * 1024;
const PING_INTERVAL_MS = 20_000;
const MIN_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;

export interface SelfHostedTunnelPolicy {
  readonly allowControlled: boolean;
  readonly allowControlOthers: boolean;
}

export interface SelfHostedTunnelOptions {
  readonly relayUrl: string;
  readonly environmentId: string;
  readonly connectorToken: string;
  readonly localHost: string;
  readonly localPort: number;
  readonly initialPolicy: SelfHostedTunnelPolicy;
  readonly onConnected?: () => void;
  readonly onDisconnected?: () => void;
  readonly onRemotePolicy?: (policy: SelfHostedTunnelPolicy) => void;
}

function encodeFrame(frameType: number, streamId: number, payload?: Uint8Array): Buffer {
  const len = payload?.byteLength ?? 0;
  const buf = Buffer.allocUnsafe(HEADER_SIZE + len);
  buf.writeUInt8(frameType, 0);
  buf.writeUInt32BE(streamId >>> 0, 1);
  buf.writeUInt32BE(len >>> 0, 5);
  if (payload && len > 0) {
    buf.set(payload, HEADER_SIZE);
  }
  return buf;
}

function toWsTunnelUrl(relayUrl: string): string {
  const url = new URL(relayUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/v1/tunnel";
  url.search = "";
  url.hash = "";
  return url.toString();
}

export class SelfHostedTunnelClient {
  private readonly options: SelfHostedTunnelOptions;
  private policy: SelfHostedTunnelPolicy;
  private ws: UndiciWebSocket | null = null;
  private readonly streams = new Map<number, NodeNet.Socket>();
  private stopped = false;
  private connected = false;
  private reconnectDelayMs = MIN_RECONNECT_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: SelfHostedTunnelOptions) {
    this.options = options;
    this.policy = { ...options.initialPolicy };
  }

  start(): void {
    if (this.stopped) return;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPing();
    this.closeAllStreams();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close(1000, "stopped");
      } catch {
        // ignore close errors during teardown
      }
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  getPolicy(): SelfHostedTunnelPolicy {
    return { ...this.policy };
  }

  setPolicy(next: SelfHostedTunnelPolicy): void {
    this.policy = { ...next };
    if (!this.policy.allowControlled) {
      this.closeAllStreams();
    }
    if (this.ws && this.ws.readyState === RuntimeWebSocket.OPEN) {
      const payload = Buffer.from(
        JSON.stringify({
          allow_controlled: this.policy.allowControlled,
          allow_control_others: this.policy.allowControlOthers,
        }),
      );
      this.sendRaw(encodeFrame(FRAME_POLICY, 0, payload));
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const wsUrl = toWsTunnelUrl(this.options.relayUrl);
    const ws = new RuntimeWebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${this.options.connectorToken}`,
        "X-L7-Environment-Id": this.options.environmentId,
        "X-L7-Allow-Controlled": String(this.policy.allowControlled),
        "X-L7-Allow-Control-Others": String(this.policy.allowControlOthers),
      },
    });
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.stopped || this.ws !== ws) {
        ws.close();
        return;
      }
      this.connected = true;
      this.reconnectDelayMs = MIN_RECONNECT_MS;
      this.startPing();
      this.options.onConnected?.();
    });

    ws.addEventListener("message", (event) => {
      if (this.ws !== ws) return;
      const raw = event.data;
      let buf: Buffer;
      if (raw instanceof ArrayBuffer) {
        buf = Buffer.from(raw);
      } else if (ArrayBuffer.isView(raw)) {
        buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
      } else {
        return;
      }
      this.handleFrame(buf);
    });

    const handleDisconnect = () => {
      if (this.ws !== ws) return;
      const wasConnected = this.connected;
      this.connected = false;
      this.ws = null;
      this.stopPing();
      this.closeAllStreams();
      if (wasConnected) {
        this.options.onDisconnected?.();
      }
      if (!this.stopped) {
        this.scheduleReconnect();
      }
    };

    ws.addEventListener("close", handleDisconnect);
    ws.addEventListener("error", handleDisconnect);
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, MAX_RECONNECT_MS);
    // oxlint-disable-next-line effecttsgo/global-timers -- imperative WebSocket/TCP socket bridge outside Effect fibers
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private startPing(): void {
    this.stopPing();
    // oxlint-disable-next-line effecttsgo/global-timers -- imperative WebSocket keepalive loop outside Effect fibers
    this.pingTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== RuntimeWebSocket.OPEN) return;
      const payload = Buffer.from(
        JSON.stringify({
          allow_controlled: this.policy.allowControlled,
          allow_control_others: this.policy.allowControlOthers,
        }),
      );
      this.sendRaw(encodeFrame(FRAME_PING, 0, payload));
    }, PING_INTERVAL_MS);
    this.pingTimer.unref?.();
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private sendRaw(buf: Buffer): void {
    if (!this.ws || this.ws.readyState !== RuntimeWebSocket.OPEN) return;
    try {
      this.ws.send(buf);
    } catch {
      // socket closed concurrently; disconnect handler cleans up
    }
  }

  private handleFrame(buf: Buffer): void {
    if (buf.byteLength < HEADER_SIZE) return;
    const frameType = buf.readUInt8(0);
    const streamId = buf.readUInt32BE(1);
    const payloadLen = buf.readUInt32BE(5);
    if (buf.byteLength - HEADER_SIZE < payloadLen) return;
    const payload = buf.subarray(HEADER_SIZE, HEADER_SIZE + payloadLen);

    switch (frameType) {
      case FRAME_OPEN:
        this.handleOpen(streamId);
        break;
      case FRAME_DATA: {
        const sock = this.streams.get(streamId);
        if (sock && !sock.destroyed) {
          sock.write(payload);
        }
        break;
      }
      case FRAME_FIN: {
        const sock = this.streams.get(streamId);
        if (sock && !sock.destroyed) {
          sock.end();
        }
        break;
      }
      case FRAME_RST: {
        const sock = this.streams.get(streamId);
        if (sock) {
          this.streams.delete(streamId);
          sock.destroy();
        }
        break;
      }
      case FRAME_PING: {
        const pongPayload = Buffer.from(
          JSON.stringify({
            allow_controlled: this.policy.allowControlled,
            allow_control_others: this.policy.allowControlOthers,
          }),
        );
        this.sendRaw(encodeFrame(FRAME_PONG, 0, pongPayload));
        break;
      }
      case FRAME_PONG:
        break;
      case FRAME_POLICY: {
        try {
          const parsed = JSON.parse(payload.toString("utf8")) as {
            allow_controlled?: unknown;
            allow_control_others?: unknown;
          };
          if (
            typeof parsed.allow_controlled === "boolean" &&
            typeof parsed.allow_control_others === "boolean"
          ) {
            this.options.onRemotePolicy?.({
              allowControlled: parsed.allow_controlled,
              allowControlOthers: parsed.allow_control_others,
            });
          }
        } catch {
          // ignore malformed policy frames
        }
        break;
      }
    }
  }

  private handleOpen(streamId: number): void {
    if (!this.policy.allowControlled) {
      this.sendRaw(encodeFrame(FRAME_RST, streamId, Buffer.from("inbound control disabled")));
      return;
    }
    const sock = NodeNet.connect({
      host: this.options.localHost,
      port: this.options.localPort,
    });
    this.streams.set(streamId, sock);
    let opened = false;

    sock.on("connect", () => {
      opened = true;
      this.sendRaw(encodeFrame(FRAME_OPEN_OK, streamId));
    });

    sock.on("data", (chunk: Buffer) => {
      for (let offset = 0; offset < chunk.byteLength; offset += MAX_DATA_CHUNK) {
        const slice = chunk.subarray(offset, Math.min(offset + MAX_DATA_CHUNK, chunk.byteLength));
        this.sendRaw(encodeFrame(FRAME_DATA, streamId, slice));
      }
    });

    sock.on("end", () => {
      this.sendRaw(encodeFrame(FRAME_FIN, streamId));
    });

    sock.on("error", (err) => {
      this.streams.delete(streamId);
      const reason = opened ? "upstream error" : err.message || "connect failed";
      this.sendRaw(encodeFrame(FRAME_RST, streamId, Buffer.from(reason)));
    });

    sock.on("close", () => {
      this.streams.delete(streamId);
    });
  }

  private closeAllStreams(): void {
    for (const [id, sock] of this.streams) {
      this.streams.delete(id);
      try {
        sock.destroy();
      } catch {
        // ignore socket destroy errors
      }
      this.sendRaw(encodeFrame(FRAME_RST, id, Buffer.from("closed")));
    }
  }
}

// Module-level bridge so local L7 Connect policy updates reach the active host tunnel immediately.
let activeSelfHostedTunnel: SelfHostedTunnelClient | null = null;

export function registerActiveSelfHostedTunnel(client: SelfHostedTunnelClient | null): void {
  activeSelfHostedTunnel = client;
}

export function getActiveSelfHostedTunnel(): SelfHostedTunnelClient | null {
  return activeSelfHostedTunnel;
}

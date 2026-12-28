// oxlint-disable-next-line effecttsgo/node-builtin-import -- standalone RFC 6455 test server handshake
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { SelfHostedTunnelClient } from "./SelfHostedTunnel.ts";

const FRAME_OPEN = 0x01;
const FRAME_OPEN_OK = 0x02;
const FRAME_DATA = 0x03;
const FRAME_FIN = 0x04;
const FRAME_RST = 0x05;

function encodeFrame(type: number, streamId: number, payload?: Buffer): Buffer {
  const len = payload?.byteLength ?? 0;
  const buf = Buffer.alloc(9 + len);
  buf.writeUInt8(type, 0);
  buf.writeUInt32BE(streamId >>> 0, 1);
  buf.writeUInt32BE(len >>> 0, 5);
  if (payload && len > 0) payload.copy(buf, 9);
  return buf;
}

function decodeFrame(buf: Buffer) {
  return {
    type: buf.readUInt8(0),
    streamId: buf.readUInt32BE(1),
    payload: buf.subarray(9, 9 + buf.readUInt32BE(5)),
  };
}

function encodeWsBinaryFrame(payload: Buffer): Buffer {
  const len = payload.byteLength;
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x82, len]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x82;
  header[1] = 126;
  header.writeUInt16BE(len, 2);
  return Buffer.concat([header, payload]);
}

function parseMaskedWsFrames(state: { buf: Buffer }): Array<Buffer> {
  const out: Array<Buffer> = [];
  while (state.buf.byteLength >= 2) {
    const b0 = state.buf[0]!;
    const b1 = state.buf[1]!;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (state.buf.byteLength < 4) break;
      len = state.buf.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (state.buf.byteLength < 10) break;
      len = Number(state.buf.readBigUInt64BE(2));
      offset = 10;
    }
    const maskLen = masked ? 4 : 0;
    if (state.buf.byteLength < offset + maskLen + len) break;
    const mask = masked ? state.buf.subarray(offset, offset + 4) : null;
    offset += maskLen;
    const payload = Buffer.from(state.buf.subarray(offset, offset + len));
    if (mask) {
      for (let i = 0; i < payload.byteLength; i += 1) {
        payload[i] = payload[i]! ^ mask[i % 4]!;
      }
    }
    state.buf = state.buf.subarray(offset + len);
    if (opcode === 0x02) {
      out.push(payload);
    }
  }
  return out;
}

describe("SelfHostedTunnelClient", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  it("bridges multiplexed streams to local TCP and enforces allowControlled", async () => {
    const localServer = NodeNet.createServer((socket) => {
      socket.on("data", (chunk) => {
        socket.write(Buffer.concat([Buffer.from("echo:"), chunk]));
      });
    });
    await new Promise<void>((resolve) => localServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => localServer.close(() => resolve())));
    const localPort = (localServer.address() as NodeNet.AddressInfo).port;

    const receivedFrames: Array<{ type: number; streamId: number; payload: Buffer }> = [];
    let notifyFrame: (() => void) | null = null;
    const waitForFrame = (
      predicate: (frame: { type: number; streamId: number; payload: Buffer }) => boolean,
    ) =>
      new Promise<{ type: number; streamId: number; payload: Buffer }>((resolve) => {
        const existing = receivedFrames.find(predicate);
        if (existing) {
          resolve(existing);
          return;
        }
        notifyFrame = () => {
          const found = receivedFrames.find(predicate);
          if (found) {
            notifyFrame = null;
            resolve(found);
          }
        };
      });

    let resolveServerSock!: (sock: NodeNet.Socket) => void;
    const serverSocketPromise = new Promise<NodeNet.Socket>((resolve) => {
      resolveServerSock = resolve;
    });

    const wsServer = NodeNet.createServer((sock) => {
      let upgraded = false;
      let headerBuf = Buffer.alloc(0);
      const frameState = { buf: Buffer.alloc(0) };
      sock.on("data", (chunk) => {
        if (!upgraded) {
          headerBuf = Buffer.concat([headerBuf, chunk]);
          const endIdx = headerBuf.indexOf("\r\n\r\n");
          if (endIdx === -1) return;
          const headerText = headerBuf.subarray(0, endIdx).toString("utf8");
          const keyMatch = /^sec-websocket-key:\s*(.+)$/im.exec(headerText);
          const accept = NodeCrypto.createHash("sha1")
            .update(`${keyMatch?.[1]?.trim() ?? ""}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
            .digest("base64");
          sock.write(
            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
          );
          upgraded = true;
          frameState.buf = headerBuf.subarray(endIdx + 4);
          resolveServerSock(sock);
        } else {
          frameState.buf = Buffer.concat([frameState.buf, chunk]);
        }
        for (const payload of parseMaskedWsFrames(frameState)) {
          receivedFrames.push(decodeFrame(payload));
          notifyFrame?.();
        }
      });
    });
    await new Promise<void>((resolve) => wsServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => wsServer.close(() => resolve())));
    const relayPort = (wsServer.address() as NodeNet.AddressInfo).port;

    const client = new SelfHostedTunnelClient({
      relayUrl: `http://127.0.0.1:${relayPort}`,
      environmentId: "env-test-1",
      connectorToken: "tok-123",
      localHost: "127.0.0.1",
      localPort,
      initialPolicy: { allowControlled: true, allowControlOthers: true },
    });
    cleanups.push(() => client.stop());
    client.start();

    const serverSock = await serverSocketPromise;
    cleanups.push(() => {
      serverSock.destroy();
    });
    serverSock.write(encodeWsBinaryFrame(encodeFrame(FRAME_OPEN, 1)));
    await waitForFrame((f) => f.type === FRAME_OPEN_OK && f.streamId === 1);

    serverSock.write(encodeWsBinaryFrame(encodeFrame(FRAME_DATA, 1, Buffer.from("hello-l7"))));
    const dataFrame = await waitForFrame(
      (f) =>
        f.type === FRAME_DATA &&
        f.streamId === 1 &&
        f.payload.toString("utf8").includes("echo:hello-l7"),
    );
    expect(dataFrame.payload.toString("utf8")).toBe("echo:hello-l7");
    serverSock.write(encodeWsBinaryFrame(encodeFrame(FRAME_FIN, 1)));

    client.setPolicy({ allowControlled: false, allowControlOthers: true });
    serverSock.write(encodeWsBinaryFrame(encodeFrame(FRAME_OPEN, 2)));
    const rstFrame = await waitForFrame((f) => f.type === FRAME_RST && f.streamId === 2);
    expect(rstFrame.payload.toString("utf8")).toContain("inbound control disabled");
  });
});

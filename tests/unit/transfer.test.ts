import type { DataConnection } from "peerjs";
import { beforeEach, describe, expect, it } from "vitest";

import {
  asTransferAccept,
  asTransferRequest,
  receiveOverConnection,
  resetTransferState,
  serveFile,
  tokensMatch,
  type ShareEntry,
} from "../../src/lib/client/transfer";
import { MAX_FILE_BYTES } from "../../src/lib/shared/limits";

/**
 * The direct-transfer protocol, tested without a browser.
 *
 * Two fake data channels are wired to each other the way WebRTC would wire
 * them: a `send` on one arrives asynchronously as `data` on the other. That is
 * enough to exercise the handshake, the token check, the size cap, and the
 * "all bytes but no done" case that a flaky close produces.
 */

type Handler = (argument?: unknown) => void;

class FakeConnection {
  open = true;
  readonly sent: unknown[] = [];
  peer = "fake-peer";
  dataChannel = undefined;

  target: FakeConnection | null = null;

  private readonly handlers = new Map<string, Set<Handler>>();

  on(event: string, handler: Handler): this {
    const set = this.handlers.get(event) ?? new Set<Handler>();
    set.add(handler);
    this.handlers.set(event, set);

    return this;
  }

  off(event: string, handler: Handler): this {
    this.handlers.get(event)?.delete(handler);

    return this;
  }

  emit(event: string, argument?: unknown): void {
    for (const handler of [...(this.handlers.get(event) ?? [])]) {
      handler(argument);
    }
  }

  send(data: unknown): void {
    this.sent.push(data);

    const target = this.target;

    if (target !== null) {
      queueMicrotask(() => {
        if (target.open) {
          target.emit("data", data);
        }
      });
    }
  }

  close(): void {
    if (!this.open) {
      return;
    }

    this.open = false;
    this.emit("close");
  }
}

function pair(): [DataConnection, DataConnection] {
  const sender = new FakeConnection();
  const receiver = new FakeConnection();

  sender.target = receiver;
  receiver.target = sender;

  return [
    sender as unknown as DataConnection,
    receiver as unknown as DataConnection,
  ];
}

function entryFor(body: string, token = "correct-token"): ShareEntry {
  return {
    file: new Blob([body], { type: "text/plain" }),
    fileName: "notes.txt",
    mimeType: "text/plain",
    token,
    registeredAt: Date.now(),
  };
}

describe("tokensMatch", () => {
  it("accepts only the exact token", () => {
    expect(tokensMatch("abc123", "abc123")).toBe(true);
    expect(tokensMatch("abc123", "abc124")).toBe(false);
    expect(tokensMatch("abc123", "abc12")).toBe(false);
    expect(tokensMatch("", "")).toBe(true);
  });
});

describe("asTransferRequest", () => {
  it("accepts a well-formed request", () => {
    expect(
      asTransferRequest({
        type: "request",
        itemId: "jd7abc",
        token: "token-value",
      }),
    ).toEqual({ type: "request", itemId: "jd7abc", token: "token-value" });
  });

  it("rejects binary frames and malformed shapes", () => {
    for (const bad of [
      null,
      undefined,
      "request",
      new ArrayBuffer(8),
      { type: "request" },
      { type: "request", itemId: "", token: "x" },
      { type: "request", itemId: "a", token: "" },
      { type: "other", itemId: "a", token: "b" },
    ]) {
      expect(asTransferRequest(bad)).toBeNull();
    }
  });
});

describe("asTransferAccept", () => {
  it("refuses a file larger than the share limit", () => {
    expect(
      asTransferAccept({
        type: "accept",
        size: MAX_FILE_BYTES + 1,
        fileName: "huge.bin",
        mimeType: "application/octet-stream",
      }),
    ).toBeNull();
  });

  it("refuses a zero or fractional size", () => {
    for (const size of [0, -1, 1.5, Number.NaN]) {
      expect(
        asTransferAccept({
          type: "accept",
          size,
          fileName: "x",
          mimeType: "text/plain",
        }),
      ).toBeNull();
    }
  });
});

describe("direct transfer", () => {
  beforeEach(() => {
    resetTransferState();
  });

  it("moves a file and reports progress", async () => {
    const [sender, receiver] = pair();
    const body = "shared over the local network";

    const progress: number[] = [];

    const senderDone = serveFile(sender, () => entryFor(body));

    const received = await receiveOverConnection(receiver, {
      itemId: "item-1",
      token: "correct-token",
      onProgress: (percent) => progress.push(percent),
    });

    await senderDone;

    expect(await received.blob.text()).toBe(body);
    expect(received.fileName).toBe("notes.txt");
    expect(received.mimeType).toBe("text/plain");
    expect(received.size).toBe(body.length);
    expect(progress.at(-1)).toBe(100);
  });

  it("refuses a request with the wrong token", async () => {
    const [sender, receiver] = pair();

    const senderDone = serveFile(sender, () => entryFor("secret"));

    await expect(
      receiveOverConnection(receiver, {
        itemId: "item-1",
        token: "wrong-token",
      }),
    ).rejects.toThrow(/refused/i);

    await senderDone;
  });

  it("refuses an item this tab is not serving", async () => {
    const [sender, receiver] = pair();

    const senderDone = serveFile(sender, () => undefined);

    await expect(
      receiveOverConnection(receiver, {
        itemId: "unknown-item",
        token: "anything",
      }),
    ).rejects.toThrow(/could not provide/i);

    await senderDone;
  });

  it("rejects a stream that exceeds the announced size", async () => {
    const [sender, receiver] = pair();

    // The sender is not involved: this drives the receiver directly.
    queueMicrotask(() => {
      receiver.emit("data", {
        type: "accept",
        size: 4,
        fileName: "tiny.bin",
        mimeType: "application/octet-stream",
      });
      receiver.emit("data", new Uint8Array([1, 2, 3, 4, 5, 6]).buffer);
    });

    await expect(
      receiveOverConnection(receiver, {
        itemId: "item-1",
        token: "token",
      }),
    ).rejects.toThrow(/more data/i);

    sender.close();
  });

  it("accepts a close that arrives after every byte", async () => {
    const [sender, receiver] = pair();

    queueMicrotask(() => {
      receiver.emit("data", {
        type: "accept",
        size: 3,
        fileName: "abc.txt",
        mimeType: "text/plain",
      });
      receiver.emit("data", new TextEncoder().encode("abc").buffer);
      // No `done`: the last frame and the close raced.
      receiver.close();
    });

    const received = await receiveOverConnection(receiver, {
      itemId: "item-1",
      token: "token",
    });

    expect(await received.blob.text()).toBe("abc");
    sender.close();
  });
});

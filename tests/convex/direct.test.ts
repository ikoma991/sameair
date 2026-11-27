import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it } from "vitest";

import { api } from "../../convex/_generated/api";
import { resetConvexEnv } from "../../convex/lib/env";
import schema from "../../convex/schema";
import { createSessionToken } from "../../src/lib/shared/token";

/**
 * Direct downloads, as the server describes them.
 *
 * The browser side of a transfer is covered by `tests/unit/transfer.test.ts`;
 * this file pins the rules that decide whether a direct route is offered at
 * all. The unit under test is `files.downloadInfo`, which is the only thing that
 * hands out the per-item transfer token.
 */

const modules = import.meta.glob("../../convex/**/*.ts");

const SECRET = "s".repeat(32);
const SENDER_DEVICE = "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f";
const RECEIVER_DEVICE = "8b1c2d3e-4f50-4a6b-9c8d-7e6f5a4b3c2d";
const SENDER_TAB = "tab-sender";
const RECEIVER_TAB = "tab-receiver";
const SENDER_PEER = "peer-sender";
const LABEL = "Laptop";
const SPACE_NAME = "Quiet Maple";

type TestConvex = ReturnType<typeof newSpace>;

const newSpace = () => convexTest(schema, modules);

function tokenFor(network: string): string {
  return createSessionToken(
    { spaceKey: `key-for-${network}`.padEnd(43, "0"), spaceName: SPACE_NAME },
    SECRET,
  ).token;
}

async function join(
  t: TestConvex,
  options: {
    network?: string;
    deviceId: string;
    tabId: string;
    peerId?: string;
  },
) {
  const token = tokenFor(options.network ?? "laptop");

  await t.mutation(api.session.join, {
    token,
    deviceId: options.deviceId,
    tabId: options.tabId,
    label: LABEL,
  });

  if (options.peerId !== undefined) {
    await t.mutation(api.presence.heartbeat, {
      token,
      deviceId: options.deviceId,
      tabId: options.tabId,
      peerId: options.peerId,
    });
  }

  return token;
}

/** Reserve and announce a direct-only file, the way the upload hook does. */
async function shareDirect(t: TestConvex, token: string) {
  const reservation = await t.action(api.uploads.start, {
    token,
    deviceId: SENDER_DEVICE,
    peerId: SENDER_PEER,
    fileName: "holiday photo.jpg",
    mimeType: "image/jpeg",
    size: 4 * 1024 * 1024,
    keepInCloud: false,
  });

  await t.mutation(api.uploads.ready, {
    token,
    deviceId: SENDER_DEVICE,
    itemId: reservation.itemId,
  });

  return reservation.itemId;
}

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  process.env.P2P_TOKEN_SECRET = "p".repeat(32);
  resetConvexEnv();
});

describe("direct downloads", () => {
  it("offers the sender's peer and a transfer token to another device", async () => {
    const t = newSpace();
    const sender = await join(t, {
      deviceId: SENDER_DEVICE,
      tabId: SENDER_TAB,
      peerId: SENDER_PEER,
    });
    const receiver = await join(t, {
      deviceId: RECEIVER_DEVICE,
      tabId: RECEIVER_TAB,
    });

    const itemId = await shareDirect(t, sender);

    const info = await t.action(api.files.downloadInfo, {
      token: receiver,
      itemId,
    });

    expect(info.p2p?.peerId).toBe(SENDER_PEER);
    expect(info.p2p?.token).toEqual(expect.any(String));
    expect(info.cloud).toBeUndefined();
  });

  it("gives every device in the space the same token for an item", async () => {
    const t = newSpace();
    const sender = await join(t, {
      deviceId: SENDER_DEVICE,
      tabId: SENDER_TAB,
      peerId: SENDER_PEER,
    });
    const receiver = await join(t, {
      deviceId: RECEIVER_DEVICE,
      tabId: RECEIVER_TAB,
    });

    const itemId = await shareDirect(t, sender);

    const first = await t.action(api.files.downloadInfo, {
      token: sender,
      itemId,
    });
    const second = await t.action(api.files.downloadInfo, {
      token: receiver,
      itemId,
    });

    // Tokens are per item, not per receiver: the sender was given the same
    // value at reservation time and compares against it.
    expect(second.p2p?.token).toBe(first.p2p?.token);
  });

  it("stops offering the route once the reservation is not ready", async () => {
    const t = newSpace();
    const sender = await join(t, {
      deviceId: SENDER_DEVICE,
      tabId: SENDER_TAB,
      peerId: SENDER_PEER,
    });

    const reservation = await t.action(api.uploads.start, {
      token: sender,
      deviceId: SENDER_DEVICE,
      peerId: SENDER_PEER,
      fileName: "draft.bin",
      mimeType: "application/octet-stream",
      size: 1024,
      keepInCloud: false,
    });

    // Registered but not yet announced: a downloader would connect to a tab
    // that is not listening, so there is no route to describe.
    await expect(
      t.action(api.files.downloadInfo, {
        token: sender,
        itemId: reservation.itemId,
      }),
    ).rejects.toMatchObject({ data: { code: "GONE" } });
  });

  it("ends the route when the sender's last tab goes away", async () => {
    const t = newSpace();
    const sender = await join(t, {
      deviceId: SENDER_DEVICE,
      tabId: SENDER_TAB,
      peerId: SENDER_PEER,
    });
    const receiver = await join(t, {
      deviceId: RECEIVER_DEVICE,
      tabId: RECEIVER_TAB,
    });

    const itemId = await shareDirect(t, sender);

    await t.mutation(api.presence.leave, {
      token: sender,
      deviceId: SENDER_DEVICE,
      tabId: SENDER_TAB,
    });

    // A direct-only row is deleted with its peer, so the receiver is told the
    // file is gone rather than being sent to a peer id nobody answers.
    await expect(
      t.action(api.files.downloadInfo, { token: receiver, itemId }),
    ).rejects.toMatchObject({ data: { code: "GONE" } });
  });

  it("does not reveal another network's direct file", async () => {
    const t = newSpace();
    const sender = await join(t, {
      deviceId: SENDER_DEVICE,
      tabId: SENDER_TAB,
      peerId: SENDER_PEER,
    });
    const stranger = await join(t, {
      network: "other",
      deviceId: RECEIVER_DEVICE,
      tabId: RECEIVER_TAB,
    });

    const itemId = await shareDirect(t, sender);

    await expect(
      t.action(api.files.downloadInfo, { token: stranger, itemId }),
    ).rejects.toMatchObject({ data: { code: "GONE" } });
  });
});

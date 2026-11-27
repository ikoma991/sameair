import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// `env.ts` and `token.ts` are `server-only`; the route is what's under test.
vi.mock("server-only", () => ({}));

import { POST } from "../../src/app/api/session/route";
import { deriveDevSpaceKey, deriveSpace } from "../../src/lib/server/network";
import { verifySessionToken } from "../../src/lib/shared/token";

const SECRET = "s".repeat(32);
const SALT = "n".repeat(32);
const DEVICE_ID = "3f2f0f3e-9c1a-4c3e-8f77-2a1b3c4d5e6f";

const ENV = {
  NETWORK_SALT: SALT,
  SESSION_SECRET: SECRET,
  APP_ORIGIN: "http://localhost:3000",
  NEXT_PUBLIC_CONVEX_URL: "https://example.convex.cloud",
  NEXT_PUBLIC_CONVEX_SITE_URL: "https://example.convex.site",
  DEV_NETWORK_OVERRIDE: "1",
} as const;

beforeAll(() => {
  Object.assign(process.env, ENV);
});

afterAll(() => {
  for (const key of Object.keys(ENV)) {
    delete process.env[key];
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
});

type SessionResponse = {
  token: string;
  space: { name: string };
  expiresAt: number;
};

async function post(
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return POST(
    new Request("http://localhost:3000/api/session", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

const validBody = () => ({ deviceId: DEVICE_ID, label: "Chrome on macOS" });

function payloadOf(response: SessionResponse) {
  const verified = verifySessionToken(response.token, SECRET);

  expect(verified.ok).toBe(true);

  return verified.ok ? verified.payload : null;
}

describe("POST /api/session", () => {
  it("signs a 12-hour token for the IP-derived space", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const response = await post(validBody());

    expect(response.status).toBe(200);

    const body = (await response.json()) as SessionResponse;
    const payload = payloadOf(body);
    const space = deriveSpace("127.0.0.1", SALT);

    expect(payload).toMatchObject({ h: space.key, n: space.name });
    expect(body.space).toEqual({ name: space.name });
    expect(body.expiresAt).toBe(payload!.exp);
    expect(payload!.exp - payload!.iat).toBe(12 * 60 * 60 * 1000);
  });

  it("does not cache the token", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const response = await post(validBody());

    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returns only the token, the cosmetic name, and the expiry", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const response = await post(validBody());
    const body = (await response.json()) as SessionResponse;

    expect(Object.keys(body).sort()).toEqual(["expiresAt", "space", "token"]);
    expect(Object.keys(body.space)).toEqual(["name"]);

    // The raw address and the key must not appear as JSON fields.
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("127.0.0.1");
    expect(raw).not.toContain(SALT);
  });

  it.each([
    ["not json", "not json"],
    ["a JSON array", []],
    ["a missing deviceId", { label: "Chrome" }],
    ["a non-UUID deviceId", { deviceId: "laptop", label: "Chrome" }],
    ["an empty label", { deviceId: DEVICE_ID, label: "   " }],
    ["an overlong label", { deviceId: DEVICE_ID, label: "x".repeat(65) }],
  ])("rejects %s with 400", async (_name, body) => {
    vi.stubEnv("NODE_ENV", "development");

    const response = await post(body);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION" });
  });

  it("honors distinct dev network overrides", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const laptop = (await (
      await post(validBody(), { "x-sameair-dev-network": "laptop" })
    ).json()) as SessionResponse;
    const phone = (await (
      await post(validBody(), { "x-sameair-dev-network": "phone" })
    ).json()) as SessionResponse;

    expect(laptop.space.name).not.toBeUndefined();
    expect(payloadOf(laptop)!.h).toBe(deriveDevSpaceKey("laptop", SALT));
    expect(payloadOf(phone)!.h).toBe(deriveDevSpaceKey("phone", SALT));
    expect(payloadOf(laptop)!.h).not.toBe(payloadOf(phone)!.h);
  });

  it("rejects a malformed dev network header", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const response = await post(validBody(), {
      "x-sameair-dev-network": "not a network",
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION" });
  });

  it("accepts a request from the app origin", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const response = await post(validBody(), { origin: ENV.APP_ORIGIN });

    expect(response.status).toBe(200);
  });

  it("refuses a request from another origin", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const response = await post(validBody(), {
      origin: "https://evil.example",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("accepts a page loaded from the LAN address of the dev server", async () => {
    vi.stubEnv("NODE_ENV", "development");

    // A phone opens `http://192.168.18.78:3000`, not localhost, so its Origin
    // can never equal APP_ORIGIN. Refusing it locked the phone out of the one
    // device combination the app is built for.
    const response = await post(validBody(), {
      origin: "http://192.168.18.78:3000",
      host: "192.168.18.78:3000",
    });

    expect(response.status).toBe(200);
  });

  it("still refuses a LAN-origin page served by another host", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const response = await post(validBody(), {
      origin: "http://192.168.18.99:3000",
      host: "192.168.18.78:3000",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("refuses a same-host origin whose scheme differs from the forward", async () => {
    vi.stubEnv("NODE_ENV", "development");

    const response = await post(validBody(), {
      origin: "https://sameair.example",
      host: "sameair.example",
      "x-forwarded-proto": "http",
    });

    expect(response.status).toBe(403);
  });

  it("uses x-real-ip in production", async () => {
    vi.stubEnv("NODE_ENV", "production");

    const response = await post(validBody(), {
      "x-real-ip": "203.0.113.9",
    });
    const body = (await response.json()) as SessionResponse;

    expect(payloadOf(body)!.h).toBe(deriveSpace("203.0.113.9", SALT).key);
  });

  it("rejects a production request without a trusted address", async () => {
    vi.stubEnv("NODE_ENV", "production");

    const response = await post(validBody());

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION" });
  });

  it("ignores the dev override in production", async () => {
    vi.stubEnv("NODE_ENV", "production");

    const response = await post(validBody(), {
      "x-sameair-dev-network": "laptop",
      "x-real-ip": "203.0.113.9",
    });
    const body = (await response.json()) as SessionResponse;

    expect(payloadOf(body)!.h).toBe(deriveSpace("203.0.113.9", SALT).key);
  });
});

import { describe, expect, it } from "vitest";

import { createB2Adapter } from "../../convex/lib/storage/b2";

/**
 * The URL shape of a presigned request decides whether the browser sends it at
 * all: the app's CSP `connect-src` allowlists one storage origin, the value of
 * `B2_ENDPOINT`. Virtual-hosted-style URLs move the bucket into the hostname
 * (`<bucket>.<endpoint>`), which that allowlist does not match, so the upload is
 * blocked before it leaves the browser.
 *
 * These tests sign with dummy credentials — `getSignedUrl` computes the
 * signature locally and performs no request — so they pin the origin without
 * needing a bucket.
 */

const ENDPOINT = "https://s3.us-east-005.backblazeb2.com";

function adapter() {
  return createB2Adapter({
    endpoint: ENDPOINT,
    region: "us-east-005",
    bucket: "sameair",
    keyId: "test-key-id",
    applicationKey: "test-application-key",
  });
}

describe("presigned storage URLs", () => {
  it("signs a PUT on the configured endpoint host, with the bucket in the path", async () => {
    const { url } = await adapter().presignPut({
      key: "items/item-id/abc-report.pdf",
      contentType: "application/pdf",
      contentDisposition: 'attachment; filename="report.pdf"',
      expiresIn: 600,
    });

    const parsed = new URL(url);

    expect(parsed.origin).toBe(ENDPOINT);
    expect(parsed.pathname).toBe("/sameair/items/item-id/abc-report.pdf");
  });

  it("signs a GET on the same host as the PUT", async () => {
    const storage = adapter();

    const { url: putUrl } = await storage.presignPut({
      key: "items/item-id/abc-report.pdf",
      contentType: "application/pdf",
      contentDisposition: 'attachment; filename="report.pdf"',
      expiresIn: 600,
    });
    const getUrl = await storage.presignGet({
      key: "items/item-id/abc-report.pdf",
      expiresIn: 300,
    });

    expect(new URL(getUrl).origin).toBe(new URL(putUrl).origin);
    expect(new URL(getUrl).origin).toBe(ENDPOINT);
  });

  it("keeps the signed headers the browser is told to send", async () => {
    const { headers, method, expiresIn } = await adapter().presignPut({
      key: "items/item-id/abc-report.pdf",
      contentType: "application/pdf",
      contentDisposition: 'attachment; filename="report.pdf"',
      expiresIn: 600,
    });

    expect(method).toBe("PUT");
    expect(expiresIn).toBe(600);
    expect(Object.keys(headers).sort()).toEqual([
      "Content-Disposition",
      "Content-Type",
    ]);
  });
});

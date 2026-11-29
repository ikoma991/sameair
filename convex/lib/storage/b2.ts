import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import type { B2Config } from "../env";
import type { ObjectStat, PresignedUpload, StorageAdapter } from "./types";

/**
 * Backblaze B2 through its S3-compatible API.
 *
 * A client is built per adapter rather than shared: constructing one performs
 * no I/O, and a module-level cache would outlive a deployment's environment
 * during a rollout.
 *
 * Checksums are pinned to `WHEN_REQUIRED`. Recent AWS SDK versions add a
 * flexible-checksum header to `PutObject` by default, which a presigned URL
 * cannot satisfy — the browser would have to send a CRC it has no way to
 * compute. Forcing the old behaviour keeps the PUT signable by a plain XHR.
 *
 * `forcePathStyle` is not cosmetic: it keeps every presigned URL on the bare
 * `B2_ENDPOINT` host, as `https://<endpoint>/<bucket>/<key>`. The S3 SDK
 * otherwise defaults to virtual-hosted style, `https://<bucket>.<endpoint>/<key>`,
 * which the browser blocks before the request is sent — the app's CSP
 * `connect-src` allowlists exactly one storage origin, the configured endpoint,
 * and a wildcard would have to be widened to cover a second host. One shape
 * also means the PUT and the GET are always the same origin.
 */
export function createB2Adapter(config: B2Config): StorageAdapter {
  const client = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.keyId,
      secretAccessKey: config.applicationKey,
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });

  return {
    async presignPut(input): Promise<PresignedUpload> {
      const headers: Record<string, string> = {
        "Content-Type": input.contentType,
        "Content-Disposition": input.contentDisposition,
      };

      const url = await getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: input.key,
          ContentType: input.contentType,
          ContentDisposition: input.contentDisposition,
        }),
        {
          expiresIn: input.expiresIn,
          // Signed, not merely sent: the bucket then stores exactly the type
          // and disposition that were verified server-side, and a client
          // cannot swap either after the fact.
          signableHeaders: new Set(["content-type", "content-disposition"]),
        },
      );

      return { url, method: "PUT", headers, expiresIn: input.expiresIn };
    },

    async presignGet(input): Promise<string> {
      return await getSignedUrl(
        client,
        new GetObjectCommand({ Bucket: config.bucket, Key: input.key }),
        { expiresIn: input.expiresIn },
      );
    },

    async stat(key): Promise<ObjectStat | null> {
      try {
        const head = await client.send(
          new HeadObjectCommand({ Bucket: config.bucket, Key: key }),
        );

        return {
          contentLength: head.ContentLength ?? 0,
          contentType: head.ContentType ?? null,
        };
      } catch (error) {
        // A missing object is an expected answer, not a failure: the upload
        // may have been cancelled before its first byte landed.
        if (statusOf(error) === 404) {
          return null;
        }

        throw error;
      }
    },

    async remove(key): Promise<void> {
      try {
        await client.send(
          new DeleteObjectCommand({ Bucket: config.bucket, Key: key }),
        );
      } catch (error) {
        // Delete is idempotent in S3: a 404 means the object is already gone,
        // which is the outcome the caller wanted.
        if (statusOf(error) !== 404) {
          throw error;
        }
      }
    },
  };
}

function statusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }

  const metadata = (error as { $metadata?: { httpStatusCode?: unknown } })
    .$metadata;

  return typeof metadata?.httpStatusCode === "number"
    ? metadata.httpStatusCode
    : null;
}

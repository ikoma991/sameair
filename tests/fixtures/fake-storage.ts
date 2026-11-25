import { resetConvexEnv } from "../../convex/lib/env";
import { setStorageAdapter } from "../../convex/lib/storage/adapter";
import type {
  ObjectStat,
  PresignedUpload,
  StorageAdapter,
} from "../../convex/lib/storage/types";

/**
 * A Backblaze stand-in that records every call.
 *
 * The product promise is that a direct share makes *zero* storage requests, and
 * that promise is only worth anything if a test can observe a violation. So the
 * fake keeps a log rather than silently succeeding: a test asserts the log is
 * empty for a direct upload, and asserts the exact key for a cloud one.
 *
 * Installing the fake also supplies the deployment environment a cloud upload
 * needs, because `hasCloudStorage()` reads it before signing anything.
 */

export type FakeStorage = {
  adapter: StorageAdapter;
  /** Keys whose PUT was signed, in order. */
  puts: Array<{
    key: string;
    contentType: string;
    contentDisposition: string;
  }>;
  /** Keys whose GET was signed. */
  gets: string[];
  /** Keys that were HEADed. */
  stats: string[];
  /** Keys that were deleted. */
  removes: string[];
  /** What HEAD sees. A missing key means the object does not exist. */
  objects: Map<string, ObjectStat>;
};

export const FAKE_STORAGE_ORIGIN = "https://storage.test";

export function createFakeStorage(): FakeStorage {
  const objects = new Map<string, ObjectStat>();
  const puts: FakeStorage["puts"] = [];
  const gets: string[] = [];
  const stats: string[] = [];
  const removes: string[] = [];

  const adapter: StorageAdapter = {
    async presignPut(input): Promise<PresignedUpload> {
      puts.push({
        key: input.key,
        contentType: input.contentType,
        contentDisposition: input.contentDisposition,
      });

      return {
        url: `${FAKE_STORAGE_ORIGIN}/put/${input.key}`,
        method: "PUT",
        headers: {
          "Content-Type": input.contentType,
          "Content-Disposition": input.contentDisposition,
        },
        expiresIn: input.expiresIn,
      };
    },

    async presignGet(input) {
      gets.push(input.key);

      return `${FAKE_STORAGE_ORIGIN}/get/${input.key}`;
    },

    async stat(key) {
      stats.push(key);

      return objects.get(key) ?? null;
    },

    async remove(key) {
      removes.push(key);
      objects.delete(key);
    },
  };

  return { adapter, puts, gets, stats, removes, objects };
}

/**
 * Put the deployment into "cloud storage is configured" mode and hand every
 * storage action the fake.
 *
 * Call from `beforeEach`; `resetConvexEnv()` drops the memoized environment so
 * one test file's settings cannot leak into the next.
 */
export function installFakeStorage(
  fake: FakeStorage = createFakeStorage(),
): FakeStorage {
  process.env.P2P_TOKEN_SECRET = "p".repeat(32);
  process.env.B2_ENDPOINT = "https://s3.us-west-004.backblazeb2.com";
  process.env.B2_REGION = "us-west-004";
  process.env.B2_BUCKET = "sameair-test";
  process.env.B2_KEY_ID = "test-key-id";
  process.env.B2_APPLICATION_KEY = "test-application-key";

  resetConvexEnv();
  setStorageAdapter(fake.adapter);

  return fake;
}

/** Undo `installFakeStorage` so a later test cannot inherit the fake bucket. */
export function removeFakeStorage(): void {
  setStorageAdapter(null);
}

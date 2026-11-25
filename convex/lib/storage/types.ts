/**
 * The object-storage seam.
 *
 * Everything that touches Backblaze sits behind this interface so the actions
 * can be tested without a bucket: a test swaps in a fake, asserts which keys
 * were signed or deleted, and can prove that a direct (P2P) upload never calls
 * storage at all. That last case is the product promise, so it needs a test
 * that can fail.
 *
 * The interface is deliberately small and object-shaped. There is no "list"
 * and no "copy": SameAir stores one object per file and needs to sign a PUT,
 * sign a GET, check a HEAD, and delete.
 */

export type PresignedUpload = {
  url: string;
  method: "PUT";
  /**
   * Headers the browser must send verbatim. They are part of the signature, so
   * `Content-Type` here is the *normalized* type the server stored — not
   * necessarily the one the browser reported for the file.
   */
  headers: Record<string, string>;
  /** Seconds until the URL stops working. */
  expiresIn: number;
};

export type ObjectStat = {
  contentLength: number;
  contentType: string | null;
};

export type StorageAdapter = {
  presignPut(input: {
    key: string;
    contentType: string;
    contentDisposition: string;
    expiresIn: number;
  }): Promise<PresignedUpload>;

  presignGet(input: { key: string; expiresIn: number }): Promise<string>;

  /** `null` when the object does not exist. */
  stat(key: string): Promise<ObjectStat | null>;

  /** Idempotent: removing a missing object is not an error. */
  remove(key: string): Promise<void>;
};

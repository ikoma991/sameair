import { z } from "zod";

/**
 * Input contracts shared by route handlers and (later) the client.
 *
 * These describe shape only. Server-side limits live in
 * `src/lib/shared/limits.ts` so the backend and the UI cannot disagree.
 */

/**
 * `deviceId` is a browser identity generated once and kept in
 * `localStorage`. It is an anti-abuse key, not a security boundary, but a
 * UUID-shaped value is easy to validate and hard to confuse with a label.
 */
export const deviceIdSchema = z.uuid("deviceId must be a UUID");

/** Human-readable device label, e.g. "Chrome on macOS". */
export const labelSchema = z
  .string()
  .trim()
  .min(1, "label must not be empty")
  .max(64, "label must be at most 64 characters");

/** Body of `POST /api/session`. */
export const sessionRequestSchema = z.object({
  deviceId: deviceIdSchema,
  label: labelSchema,
});

export type SessionRequest = z.infer<typeof sessionRequestSchema>;

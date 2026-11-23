import { z } from "zod";

import { DEVICE_ID_REGEX, MAX_LABEL_LENGTH, normalizeLabel } from "./ids";

/**
 * Input contracts shared by route handlers and (later) the client.
 *
 * These describe shape only. Server-side limits live in
 * `src/lib/shared/limits.ts` so the backend and the UI cannot disagree.
 *
 * The patterns come from `./ids`, which the Convex backend inlines too: the
 * browser, the route handler, and `convex/session.ts` validate the same shapes.
 */

/**
 * `deviceId` is a browser identity generated once and kept in
 * `localStorage`. It is an anti-abuse key, not a security boundary, but a
 * UUID-shaped value is easy to validate and hard to confuse with a label.
 */
export const deviceIdSchema = z
  .string()
  .regex(DEVICE_ID_REGEX, "deviceId must be a UUID");

/** Human-readable device label, e.g. "Chrome on macOS". */
export const labelSchema = z
  .string()
  .trim()
  .min(1, "label must not be empty")
  .max(MAX_LABEL_LENGTH, `label must be at most ${MAX_LABEL_LENGTH} characters`)
  .refine(
    (value) => normalizeLabel(value) !== null,
    "label has invalid characters",
  );

/** Body of `POST /api/session`. */
export const sessionRequestSchema = z.object({
  deviceId: deviceIdSchema,
  label: labelSchema,
});

export type SessionRequest = z.infer<typeof sessionRequestSchema>;

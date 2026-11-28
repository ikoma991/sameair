/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as board from "../board.js";
import type * as cleanup from "../cleanup.js";
import type * as crons from "../crons.js";
import type * as files from "../files.js";
import type * as items from "../items.js";
import type * as lib_env from "../lib/env.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_limits from "../lib/limits.js";
import type * as lib_liveness from "../lib/liveness.js";
import type * as lib_p2pToken from "../lib/p2pToken.js";
import type * as lib_rateLimit from "../lib/rateLimit.js";
import type * as lib_sanitize from "../lib/sanitize.js";
import type * as lib_space from "../lib/space.js";
import type * as lib_spaceSweep from "../lib/spaceSweep.js";
import type * as lib_storage_adapter from "../lib/storage/adapter.js";
import type * as lib_storage_b2 from "../lib/storage/b2.js";
import type * as lib_storage_key from "../lib/storage/key.js";
import type * as lib_storage_removal from "../lib/storage/removal.js";
import type * as lib_storage_types from "../lib/storage/types.js";
import type * as lib_token from "../lib/token.js";
import type * as lib_usage from "../lib/usage.js";
import type * as presence from "../presence.js";
import type * as rateLimits from "../rateLimits.js";
import type * as session from "../session.js";
import type * as storage from "../storage.js";
import type * as text from "../text.js";
import type * as uploads from "../uploads.js";
import type * as uploadsDb from "../uploadsDb.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  board: typeof board;
  cleanup: typeof cleanup;
  crons: typeof crons;
  files: typeof files;
  items: typeof items;
  "lib/env": typeof lib_env;
  "lib/errors": typeof lib_errors;
  "lib/limits": typeof lib_limits;
  "lib/liveness": typeof lib_liveness;
  "lib/p2pToken": typeof lib_p2pToken;
  "lib/rateLimit": typeof lib_rateLimit;
  "lib/sanitize": typeof lib_sanitize;
  "lib/space": typeof lib_space;
  "lib/spaceSweep": typeof lib_spaceSweep;
  "lib/storage/adapter": typeof lib_storage_adapter;
  "lib/storage/b2": typeof lib_storage_b2;
  "lib/storage/key": typeof lib_storage_key;
  "lib/storage/removal": typeof lib_storage_removal;
  "lib/storage/types": typeof lib_storage_types;
  "lib/token": typeof lib_token;
  "lib/usage": typeof lib_usage;
  presence: typeof presence;
  rateLimits: typeof rateLimits;
  session: typeof session;
  storage: typeof storage;
  text: typeof text;
  uploads: typeof uploads;
  uploadsDb: typeof uploadsDb;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};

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
import type * as items from "../items.js";
import type * as lib_env from "../lib/env.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_limits from "../lib/limits.js";
import type * as lib_liveness from "../lib/liveness.js";
import type * as lib_space from "../lib/space.js";
import type * as lib_token from "../lib/token.js";
import type * as presence from "../presence.js";
import type * as session from "../session.js";
import type * as text from "../text.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  board: typeof board;
  cleanup: typeof cleanup;
  crons: typeof crons;
  items: typeof items;
  "lib/env": typeof lib_env;
  "lib/errors": typeof lib_errors;
  "lib/limits": typeof lib_limits;
  "lib/liveness": typeof lib_liveness;
  "lib/space": typeof lib_space;
  "lib/token": typeof lib_token;
  presence: typeof presence;
  session: typeof session;
  text: typeof text;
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

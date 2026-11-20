// Server-side import path for the shared limits. The values live in
// `src/lib/shared/limits.ts` and are inlined into the Convex bundle at push
// time; this re-export keeps backend imports short (`./lib/limits`).
//
// Convex's bundler resolves relative paths, not the `@/` alias, so the path
// below must stay relative.
export * from "../../src/lib/shared/limits";

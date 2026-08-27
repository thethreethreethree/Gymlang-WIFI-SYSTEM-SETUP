/**
 * Auth constants with NO runtime dependencies.
 *
 * Split out of lib/auth.ts on purpose: that file imports lib/db, which imports
 * `pg`, which cannot exist in the EDGE runtime the proxy/middleware runs in.
 * Importing a constant should never drag a database driver across a runtime
 * boundary — the build failure that causes reads like a bundler bug rather than
 * an import mistake.
 */
export const SESSION_COOKIE = "luduzo_session";

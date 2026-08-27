import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 02-BACKEND-BLUEPRINT §1: never bundle a native database driver — mark it
  // external or the binding breaks at runtime, and it breaks in production
  // rather than in dev. `pg` is pulled in by lib/db.ts (Phase 1).
  serverExternalPackages: ["pg"],
  experimental: {
    // Gym logo uploads (Settings) POST an image through a server action; default is 1MB.
    serverActions: { bodySizeLimit: "2mb" },
  },
};

export default nextConfig;

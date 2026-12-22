import type { NextConfig } from "next";

/**
 * Dev-preview hosts: the sandbox exposes the dev server through a proxied host name,
 * and Next 16 blocks unknown cross-origin dev requests (HMR/fonts) by default. The
 * patterns below only affect *development*; production builds ignore them.
 */
const devOrigins = [
  "localhost",
  "127.0.0.1",
  ...(process.env.ALLOWED_DEV_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // `pg` is a native-ish server dependency: keep it out of the bundler.
  serverExternalPackages: ["pg"],
  allowedDevOrigins: devOrigins,
  // Type checking runs as part of `next build`. In memory-constrained sandboxes that
  // second process tips the box over the OOM killer, so it can be skipped with
  // SKIP_TYPE_CHECK=1 — `npx tsc --noEmit` covers exactly the same ground and is run
  // separately in CI. Never set this in a real deployment.
  typescript: {
    ignoreBuildErrors: process.env.SKIP_TYPE_CHECK === "1",
  },
  // Dev only: keep the file watcher off big dependency trees and cap worker memory.
  // (A free deployment runs `next build` + `next start`, so none of this ships.)
  experimental: {
    webpackMemoryOptimizations: true,
    webpackBuildWorker: false,
    // One minifier worker instead of one per core: halves the build's peak memory.
    // Slower, but the build is not on the critical path of a deployment pipeline.
    cpus: 1,
    // Run the page-data / static-generation workers as threads inside this process
    // instead of spawning a second Node process (another ~200 MB of RSS).
    workerThreads: true,
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;

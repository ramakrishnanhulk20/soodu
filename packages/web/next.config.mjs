import { createMDX } from "fumadocs-mdx/next";

/** @type {import("next").NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Next 16 writes an AGENTS.md into the project on every dev start. It is scaffold text we do not ship.
  agentRules: false,
  devIndicators: false,
  // Sent with every page, the landing page and the docs included, so none of them can be drawn inside another
  // site's frame. The game, check and peek screens add their strict content security policy on top (src/proxy.ts).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

// The /docs route reads its pages from content/docs through Fumadocs MDX, which is ESM only: hence this file is .mjs.
const withMDX = createMDX();

export default withMDX(nextConfig);

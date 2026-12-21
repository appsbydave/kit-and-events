import type { NextConfig } from "next";

// cacheComponents is deliberately OFF: this is an operational app where almost
// every page reads live stock data per request. See docs/DECISIONS.md (D-004).
const nextConfig: NextConfig = {
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  serverExternalPackages: ["postgres", "bcryptjs"],
};

export default nextConfig;

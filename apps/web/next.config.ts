import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

/**
 * Where the Express API listens. The browser never talks to it directly: see rewrites.
 * Rewrites are resolved at build time, so set this when building (the Dockerfile does).
 */
const API_URL = process.env.API_URL ?? "http://localhost:4000";

/**
 * connect-src, img-src and form-action 'self' mean the page can't send anything (say, text
 * a malicious document talked the model into writing) to another origin. Scripts still need
 * 'unsafe-inline' for Next.js hydration without per-request nonces. Development is exempt:
 * hot reload needs eval and websockets.
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Content-Security-Policy", value: contentSecurityPolicy }]
    : []),
];

const nextConfig: NextConfig = {
  output: "standalone",
  // The standalone build must include the workspace packages from the repository root.
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  poweredByHeader: false,
  // Compression would buffer the answer stream (server-sent events) proxied from the API.
  compress: false,
  async rewrites() {
    // One origin for the browser: cookies stay first-party and there is no CORS to configure.
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;

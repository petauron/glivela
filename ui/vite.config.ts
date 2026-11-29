import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import manifest from "./package.json" with { type: "json" };

function isLoopbackAddress(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.trim().toLowerCase();
  return (
    host === "127.0.0.1" ||
    host.startsWith("127.0.0.1:") ||
    host === "localhost" ||
    host.startsWith("localhost:") ||
    host === "[::1]" ||
    host.startsWith("[::1]:")
  );
}

// Dev-server-only endpoint for reading an optional out-of-repo local snapshot on loopback.
function localPreviewSnapshotPlugin(): Plugin {
  return {
    name: "glivela-local-preview-snapshot",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? "").split("?")[0];
        if (pathname !== "/preview/local-snapshot.json") {
          next();
          return;
        }
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.statusCode = 405;
          res.end('{"error":"method_not_allowed"}');
          return;
        }
        if (!isLoopbackAddress(req.socket.remoteAddress) || !isLoopbackHost(req.headers.host)) {
          res.statusCode = 403;
          res.end('{"error":"loopback_only"}');
          return;
        }
        const configuredPath = process.env.GLIVELA_LOCAL_SNAPSHOT_FILE?.trim();
        if (!configuredPath) {
          res.statusCode = 404;
          res.end('{"error":"not_configured"}');
          return;
        }
        try {
          const resolved = path.resolve(configuredPath);
          const stat = fs.statSync(resolved);
          if (!stat.isFile()) {
            res.statusCode = 404;
            res.end('{"error":"not_found"}');
            return;
          }
          const body = fs.readFileSync(resolved, "utf-8");
          res.statusCode = 200;
          res.end(req.method === "HEAD" ? "" : body);
        } catch {
          res.statusCode = 404;
          res.end('{"error":"not_found"}');
        }
      });
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [tailwindcss(), react(), ...(command === "serve" ? [localPreviewSnapshotPlugin()] : [])],
  define: command === "build" ? { "process.env.NODE_ENV": JSON.stringify("production") } : undefined,
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    dedupe: ["react", "react-dom"],
  },
  test: { include: ["src/**/*.test.{ts,tsx}"] },
  build: {
    lib: {
      entry: fileURLToPath(new URL("./src/index.tsx", import.meta.url)),
      formats: ["es"],
      fileName: () => `ui-glivela-${manifest.version}.js`,
      cssFileName: `ui-glivela-${manifest.version}`,
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
}));

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Project } from "../schemas/project.js";

export const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
};

export type StaticServer = {
  port: number;
  origin: string;
  close(): Promise<void>;
};

/** Serve a built Storybook directory on a free local port. */
export async function serveStaticDirectory(
  directory: string,
): Promise<StaticServer> {
  const root = resolve(directory);
  const server = createServer((request, response) => {
    void (async () => {
      let pathname: string;
      try {
        pathname = decodeURIComponent(
          new URL(request.url ?? "/", "http://localhost").pathname,
        );
      } catch {
        response.writeHead(400).end();
        return;
      }
      if (pathname.endsWith("/")) pathname += "index.html";
      const file = normalize(join(root, pathname));
      if (file !== root && !file.startsWith(root + sep)) {
        response.writeHead(403).end();
        return;
      }
      try {
        if (!(await stat(file)).isFile()) throw new Error("not a file");
      } catch {
        response
          .writeHead(404, { "content-type": "text/plain" })
          .end("not found");
        return;
      }
      response.writeHead(200, {
        "content-type":
          CONTENT_TYPES[extname(file).toLowerCase()] ??
          "application/octet-stream",
        "cache-control": "no-store",
      });
      if (request.method === "HEAD") {
        response.end();
        return;
      }
      createReadStream(file)
        .on("error", () => response.destroy())
        .pipe(response);
    })();
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => done());
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

/**
 * The project as a Storybook flow captures it: the Storybook is the server,
 * already answering, never built, started or re-ported.
 */
export function storybookProject(project: Project, readyUrl: string): Project {
  const ready = new URL(readyUrl);
  const port =
    ready.port === ""
      ? ready.protocol === "https:"
        ? 443
        : 80
      : Number(ready.port);
  return {
    ...project,
    server: {
      ...project.server,
      readyUrl: ready.href,
      port,
      reuse: true,
      fixedPort: true,
      build: "",
      start: "",
    },
  };
}

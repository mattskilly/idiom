// Static server for public/, with no dependencies.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { parseArgs } from "node:util";

const root = join(import.meta.dirname, "public");
// `--host`/`--port` because the GitHub-synced rehearsal (check:partner-kit)
// runs the docs' `npm run dev -- --host … --port …` as written; PORT is what
// check:pipelines sets.
const { values: flags } = parseArgs({
  options: { host: { type: "string" }, port: { type: "string" } },
  strict: false,
  allowPositionals: true,
});
const host = typeof flags.host === "string" ? flags.host : "127.0.0.1";
const port = Number(
  typeof flags.port === "string" ? flags.port : (process.env.PORT ?? 4317),
);
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

createServer(async (request, response) => {
  request.resume();
  let path = decodeURIComponent((request.url ?? "/").split("?")[0]);
  if (path.endsWith("/")) path += "index.html";
  const file = normalize(join(root, path));
  if (!file.startsWith(root)) {
    response.statusCode = 403;
    response.end("forbidden");
    return;
  }
  try {
    const body = await readFile(file);
    response.setHeader("content-type", types[extname(file)] ?? "text/plain");
    response.end(body);
  } catch {
    response.statusCode = 404;
    response.end("not found");
  }
}).listen(port, host, () => {
  console.log(`sample listening on http://${host}:${port}/`);
});

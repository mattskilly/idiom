import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { runCapture } from "../src/capture/run.js";
import { collectRun } from "../src/maintainer-report/collect.js";
import { flowSchema } from "../src/schemas/flow.js";
import { projectSchema } from "../src/schemas/project.js";

const SECRET = "idiom-secret-cookie-7f3a91";
const EXPIRED = "expired-value-33c1";
let server: Server;
let port: number;
let directory: string;

const page = (body: string) =>
  `<!doctype html><html lang="en"><head><title>Fixture</title></head><body><main>${body}</main></body></html>`;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path === "/account") {
      if ((request.headers.cookie ?? "").includes(`session=${SECRET}`)) {
        response.setHeader("content-type", "text/html");
        return response.end(
          page('<h1>Your account</h1><button id="save">Save</button>'),
        );
      }
      response.writeHead(302, { location: "/login?next=/account" });
      return response.end();
    }
    response.setHeader("content-type", "text/html");
    response.end(page("<h1>Sign in</h1>"));
  });
  await new Promise<void>((accept) => server.listen(0, "127.0.0.1", accept));
  const address = server.address();
  if (address === null || typeof address === "string") throw Error("no port");
  port = address.port;
  directory = await mkdtemp(join(tmpdir(), "idiom-storage-browser-"));
  await mkdir(join(directory, "playwright/.auth"), { recursive: true });
  for (const [name, value] of [
    ["user", SECRET],
    ["expired", EXPIRED],
  ])
    await writeFile(
      join(directory, `playwright/.auth/${name}.json`),
      JSON.stringify({
        cookies: [
          {
            name: "session",
            value,
            domain: "127.0.0.1",
            path: "/",
            expires: -1,
            httpOnly: false,
            secure: false,
            sameSite: "Lax",
          },
        ],
        origins: [],
      }),
    );
});

afterAll(async () => {
  await new Promise<void>((accept) => server?.close(() => accept()));
  if (directory) await rm(directory, { recursive: true, force: true });
});

function project() {
  return projectSchema.parse({
    version: 1,
    app: { name: "Fixture", framework: "other" },
    // Reused: the fixture server is already listening; never started.
    server: {
      build: "node -e 0",
      start: "node -e 0",
      readyUrl: `http://127.0.0.1:${port}/login`,
      port,
      env: {},
    },
    viewports: [{ name: "desktop", width: 800, height: 600 }],
    capture: { settleMs: 0 },
    checks: { loadingStuck: { enabled: false } },
    design: {},
    model: { provider: "anthropic", model: "unused" },
  });
}

async function capture(
  target: Record<string, unknown>,
  states: unknown[],
  notices: string[],
) {
  return runCapture({
    projectDirectory: directory,
    project: project(),
    reuseServer: true,
    probeDisabled: true,
    flow: flowSchema.parse({
      id: "account",
      title: "Account",
      intent: [],
      setup: [],
      target: { kind: "web", ...target },
      states,
    }),
    dependencies: {
      snapshotSource: async () => ({ commit: "fixture", dirty: false }),
      inheritedEnvironment: { PATH: process.env.PATH },
      onNotice: (line) => notices.push(line),
    },
  });
}

async function failure(runDirectory: string, state: string) {
  const metadata = JSON.parse(
    await readFile(join(runDirectory, state, "desktop/metadata.json"), "utf8"),
  );
  return (metadata.failure ?? undefined) as
    | { stage: string; message: string }
    | undefined;
}

async function textFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return Promise.all(
    entries
      .filter((entry) => entry.isFile() && !entry.name.endsWith(".png"))
      .map((entry) => readFile(join(entry.parentPath, entry.name), "utf8")),
  );
}

test("a flow captures signed in from a Playwright storage state; an expired session errors as signed out; nothing leaks the cookie", async () => {
  const notices: string[] = [];
  const stderr: string[] = [];
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: never[]) => {
    stderr.push(String(chunk));
    return write(chunk, ...rest);
  }) as typeof process.stderr.write;
  const startedAt = Date.now();
  try {
    const account = {
      id: "account",
      description: "Account",
      url: "/account",
      expect: { textPresent: ["Your account"] },
    };
    const signedIn = await capture(
      { storageState: "playwright/.auth/user.json" },
      [
        account,
        // A per-state storage state overrides the flow's (a second role).
        {
          ...account,
          id: "other-role",
          storageState: "playwright/.auth/expired.json",
          expect: {},
        },
      ],
      notices,
    );
    expect(await failure(signedIn.runDirectory, "account")).toBeUndefined();
    expect(
      await readFile(
        join(signedIn.runDirectory, "account/desktop/dom.html"),
        "utf8",
      ),
    ).toContain("Your account");
    expect(
      await readFile(
        join(signedIn.runDirectory, "other-role/desktop/dom.html"),
        "utf8",
      ),
    ).toContain("Sign in");
    const record = await readFile(
      join(signedIn.runDirectory, "run.json"),
      "utf8",
    );
    expect(JSON.parse(record).storageState).toBe(true);
    expect(record).not.toContain(".auth");

    // Expired session with loginUrl: unjudged, even with expect.path and a
    // step that only the account page could satisfy.
    const signedOut = await capture(
      { storageState: "playwright/.auth/expired.json", loginUrl: "/login" },
      [
        { ...account, expect: { path: "/account" } },
        {
          ...account,
          id: "save",
          steps: [{ action: "click", selector: "#save" }],
        },
        // Capturing the login page on purpose is not signed out.
        { id: "login", description: "Login", url: "/login", expect: {} },
      ],
      notices,
    );
    for (const state of ["account", "save"]) {
      const failed = await failure(signedOut.runDirectory, state);
      expect(failed?.stage).toBe("errored");
      expect(failed?.message).toMatch(
        /^signed out: landed on http:\/\/127\.0\.0\.1:\d+\/login \(target\.loginUrl\)/,
      );
    }
    expect(await failure(signedOut.runDirectory, "login")).toBeUndefined();

    const report = await collectRun({
      projectDirectory: directory,
      facts: { command: "check", mode: "check" },
      exitCode: 1,
      startedAt,
      endedAt: Date.now(),
      hostLoad: null,
    });
    const outputs = [
      ...(await textFiles(signedIn.runDirectory)),
      ...(await textFiles(signedOut.runDirectory)),
      JSON.stringify(report),
      ...notices,
      ...stderr,
    ].join("\n");
    expect(outputs).not.toContain(SECRET);
    expect(outputs).not.toContain(EXPIRED);
    expect(JSON.stringify(report)).not.toContain(".auth");
  } finally {
    process.stderr.write = write;
  }
}, 60_000);

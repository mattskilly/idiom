import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import { resolveCaptureScope } from "../src/capture/scope.js";
import { collectChanges } from "../src/changed/git.js";
import { selectChangedStates } from "../src/changed/select.js";
import { initProject } from "../src/commands/init.js";
import type { Flow } from "../src/schemas/flow.js";
import { loadFlows, loadProjectContext } from "../src/validation.js";

const exec = promisify(execFile);
const fixture = join(import.meta.dirname, "fixtures/storybook");
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function project(options: { copy?: boolean } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "idiom-storybook-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  if (options.copy !== false) await cp(fixture, directory, { recursive: true });
  await initProject({ project: directory, yes: true, write: () => {} });
  return directory;
}

async function writeFlow(directory: string, target: Record<string, unknown>) {
  await writeFile(
    join(directory, ".idiom/flows/components.json"),
    JSON.stringify({
      id: "components",
      title: "Components",
      intent: [],
      setup: [],
      target: { kind: "storybook", ...target },
    }),
  );
}

async function flows(directory: string, flow?: string) {
  return loadFlows(await loadProjectContext({ project: directory }), flow);
}

test("a built Storybook's stories load as states; docs are skipped", async () => {
  const directory = await project();
  await writeFlow(directory, { staticDir: "storybook-static" });
  const [record] = await flows(directory);
  expect(record?.flow.states.map((state) => [state.id, state.url])).toEqual([
    [
      "components-button--primary",
      "/iframe.html?id=components-button--primary&viewMode=story",
    ],
    [
      "components-card--default",
      "/iframe.html?id=components-card--default&viewMode=story",
    ],
  ]);
  await writeFlow(directory, { staticDir: "missing" });
  await expect(flows(directory, "components")).rejects.toThrow(
    /components\.json: missing: no index\.json or stories\.json; build Storybook first/,
  );
  await writeFlow(directory, {
    staticDir: "storybook-static",
    include: ["nothing-*"],
  });
  await expect(flows(directory, "components")).rejects.toThrow(
    /no stories match include nothing-\*/,
  );
});

test("a running Storybook's index is fetched; one that is down says how to start it", async () => {
  const directory = await project();
  const index = await readFile(
    join(fixture, "storybook-static/index.json"),
    "utf8",
  );
  const server = createServer((request, response) => {
    if (request.url === "/sb/index.json")
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(index);
    else response.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  cleanups.push(
    () => new Promise((done) => server.close(() => done(undefined))),
  );
  await writeFlow(directory, {
    url: `http://127.0.0.1:${port}/sb`,
    tags: ["button"],
  });
  const [record] = await flows(directory);
  expect(record?.flow.states.map((state) => state.url)).toEqual([
    "/sb/iframe.html?id=components-button--primary&viewMode=story",
  ]);
  await writeFlow(directory, { url: "http://127.0.0.1:9/" });
  await expect(flows(directory, "components")).rejects.toThrow(
    /Storybook is not answering at http:\/\/127\.0\.0\.1:9\/; start it/,
  );
});

test("check --changed selects the stories that import a changed component", async () => {
  const directory = await project();
  await writeFlow(directory, { staticDir: "storybook-static" });
  const git = (...args: string[]) => exec("git", args, { cwd: directory });
  await git("init", "--quiet");
  await git("add", ".");
  await git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  );
  const select = async () =>
    selectChangedStates(
      directory,
      (await flows(directory)).map((record) => record.flow),
      await collectChanges(directory),
    );
  await writeFile(
    join(directory, "src/Card.js"),
    "export function Card() { return '<article></article>'; }\n",
  );
  const selection = await select();
  expect(selection.selected.map((state) => state.state)).toEqual([
    "components-card--default",
  ]);
  expect(selection.files[0]).toMatchObject({
    kind: "import",
    importChains: [["src/Card.stories.js", "src/Card.js"]],
  });
  await git("checkout", "--", "src/Card.js");
  await writeFile(
    join(directory, "src/Card.stories.js"),
    "export default { title: 'Components/Card' };\n",
  );
  expect((await select()).selected.map((state) => state.state)).toEqual([
    "components-card--default",
  ]);
});

test("init --flows proposes a components Storybook flow when .storybook/ exists", async () => {
  const noRoutes = async () => ({
    routeCount: 0,
    stateCount: 0,
    warnings: [],
    todos: [],
    setup: [],
  });
  const built = await project();
  const result = await initProject({
    project: built,
    flows: true,
    yes: true,
    write: () => {},
    generateFlows: noRoutes,
  });
  expect(result.storybook).toMatchObject({
    kind: "generated",
    mode: "staticDir",
  });
  const written = JSON.parse(
    await readFile(join(built, ".idiom/flows/components.json"), "utf8"),
  );
  expect(written.target).toEqual({
    kind: "storybook",
    staticDir: "storybook-static",
  });
  // The proposed flow loads as the fixture's two stories.
  expect((await flows(built))[0]?.flow.states).toHaveLength(2);

  const running = await project({ copy: false });
  await mkdir(join(running, ".storybook"));
  await writeFile(
    join(running, "package.json"),
    JSON.stringify({ scripts: { storybook: "storybook dev -p 6007" } }),
  );
  const proposed = await initProject({
    project: running,
    flows: true,
    yes: true,
    write: () => {},
    generateFlows: noRoutes,
  });
  expect(proposed.storybook).toMatchObject({
    mode: "url",
    note: "Start it with npm run storybook before checking.",
  });
  expect(
    JSON.parse(
      await readFile(join(running, ".idiom/flows/components.json"), "utf8"),
    ).target,
  ).toEqual({ kind: "storybook", url: "http://localhost:6007" });

  const plain = await project({ copy: false });
  const none = await initProject({
    project: plain,
    flows: true,
    yes: true,
    write: () => {},
    generateFlows: noRoutes,
  });
  expect(none.storybook).toBeUndefined();
});

test("a Storybook that cannot be read leaves the project's other flows working", async () => {
  const directory = await project({ copy: false });
  await writeFile(
    join(directory, ".idiom/flows/site.json"),
    JSON.stringify({
      id: "site",
      title: "Site",
      intent: [],
      setup: [],
      states: [{ id: "home", description: "Home", url: "/", expect: {} }],
    }),
  );
  await writeFlow(directory, { staticDir: "storybook-static" });
  const context = await loadProjectContext({ project: directory });
  const records = await loadFlows(context, undefined);
  const components = records.find((record) => record.flow.id === "components");
  expect(components?.flow.states).toEqual([]);
  expect(
    records.find((record) => record.flow.id === "site")?.flow.states,
  ).toHaveLength(1);
  // Named, or captured, it still says how to build Storybook.
  await expect(loadFlows(context, "components")).rejects.toThrow(
    /build Storybook first/,
  );
  expect(() =>
    resolveCaptureScope({
      project: context.project,
      flow: components?.flow as Flow,
    }),
  ).toThrow(/build Storybook first/);
  // check --changed still selects the other flow's states.
  const git = (...args: string[]) => exec("git", args, { cwd: directory });
  await git("init", "--quiet");
  await git("add", ".");
  await git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  );
  await writeFile(
    join(directory, "tailwind.config.js"),
    "export default {};\n",
  );
  await git("add", ".");
  const selection = await selectChangedStates(
    directory,
    records.map((record) => record.flow),
    await collectChanges(directory),
  );
  expect(selection.selected).toEqual([{ flow: "site", state: "home" }]);
});

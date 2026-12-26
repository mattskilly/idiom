import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  autobuildTracker,
  resolveAutobuildTracker,
} from "../src/nightly/autobuild.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

type Reply = unknown | { fail: { code: number; stderr: string } };

/** An `ab` that answers every call with one reply and records argv and bodies. */
function stub(reply: Reply) {
  const calls: string[][] = [];
  const bodies: string[] = [];
  return {
    calls,
    bodies,
    /** argv with the temporary body path replaced. */
    argv: () =>
      calls[0]?.map((part) => (part.endsWith("body.md") ? "<path>" : part)),
    exec: async (_file: string, args: string[]) => {
      calls.push(args);
      const path = args.find((part) => part.endsWith("body.md"));
      if (path !== undefined) bodies.push(await readFile(path, "utf8"));
      if (typeof reply === "object" && reply !== null && "fail" in reply)
        throw Object.assign(new Error("Command failed"), reply.fail);
      return { stdout: JSON.stringify(reply) };
    },
  };
}

const version = (value: string | undefined) => async () =>
  value === undefined
    ? undefined
    : { version: value, source: "node_modules" as const };

const tracker2 = (exec: ReturnType<typeof stub>["exec"]) =>
  resolveAutobuildTracker({
    root: "/repo",
    environment: {},
    exec,
    version: version("2.1.1"),
  });

/** The fields `ab 2.1.1` prints that matter here. */
const ticket2 = (id: string, status: string, labels: string[]) => ({
  id,
  title: `Ticket ${id}`,
  body: `body ${id}\n`,
  status,
  target_branch: "main",
  labels,
  parent_id: null,
});

test("Autobuild 2: list reads every status, filters by label itself and maps status", async () => {
  const statuses = [
    "triage",
    "icebox",
    "ready",
    "in_progress",
    "done",
    "closed",
  ];
  const ab = stub({
    tickets: [
      ...statuses.map((status) => ticket2(status, status, ["x", "idiom"])),
      ticket2("other", "triage", ["idiom-other"]),
      ticket2("bare", "triage", []),
    ],
    diagnostics: [],
  });
  const listed = await (await tracker2(ab.exec)).listLabelled("idiom");
  expect(ab.calls).toEqual([["--json", "ticket", "list", "--all"]]);
  expect(
    listed.map(({ ref, state, resolved }) => [ref.id, state, resolved]),
  ).toEqual(
    statuses.map((status) => [
      status,
      status,
      status === "done" || status === "closed",
    ]),
  );
});

test("Autobuild 2: create names the status and repeats --label; update replaces the body and labels", async () => {
  const created = stub(ticket2("T-1", "triage", ["idiom", "idiom-nightly"]));
  const ticket = await (await tracker2(created.exec)).create({
    title: "Small targets",
    body: "the body",
    state: "triage",
    labels: ["idiom", "idiom-nightly"],
  });
  expect(created.argv()).toEqual([
    "--json",
    "ticket",
    "create",
    "Small targets",
    "--body-file",
    "<path>",
    "--status",
    "triage",
    "--label",
    "idiom",
    "--label",
    "idiom-nightly",
  ]);
  expect(created.bodies).toEqual(["the body"]);
  expect(ticket).toEqual({
    ref: { id: "T-1" },
    title: "Ticket T-1",
    state: "triage",
    resolved: false,
    labels: ["idiom", "idiom-nightly"],
    body: "body T-1\n",
  });

  const update = ["--json", "ticket", "update", "T-1", "--body-file", "<path>"];
  for (const title of [undefined, "Renamed"]) {
    const updated = stub(ticket2("T-1", "triage", ["a", "b"]));
    await (await tracker2(updated.exec)).update({
      id: "T-1",
      body: "new body",
      labels: ["a", "b"],
      title,
    });
    expect(updated.argv()).toEqual([
      ...update,
      "--labels",
      "a,b",
      ...(title === undefined ? [] : ["--title", title]),
    ]);
    expect(updated.bodies).toEqual(["new body"]);
  }
});

test("Autobuild 2: a ticket that is not found is absent; other failures are errors", async () => {
  const show = async (reply: Reply) => {
    const ab = stub(reply);
    return (await tracker2(ab.exec)).show("T-99");
  };
  expect(
    await show({ ticket: ticket2("T-99", "ready", []), diagnostics: [] }),
  ).toMatchObject({ ref: { id: "T-99" }, state: "ready" });
  expect(
    await show({
      fail: { code: 1, stderr: "Error: ticket not found: T-99\n" },
    }),
  ).toBeUndefined();
  await expect(
    show({ fail: { code: 1, stderr: "Error: store is locked\n" } }),
  ).rejects.toThrow("ab ticket show failed (exit 1): Error: store is locked");
  await expect(show([])).rejects.toThrow(
    "ab ticket show printed unexpected JSON",
  );
});

test("Autobuild 2: the triage status is known without asking ab", async () => {
  const ab = stub([]);
  expect(await (await tracker2(ab.exec)).triageStates()).toEqual(["triage"]);
  expect(ab.calls).toEqual([]);
});

test("Autobuild 1 keeps its commands", async () => {
  const ticket = {
    ref: { id: "file-1" },
    state: "Inbox",
    resolved: false,
    labels: ["a", "b"],
    body: "",
  };
  const on = (reply: Reply) => {
    const ab = stub(reply);
    return {
      ab,
      tracker: autobuildTracker({
        root: "/repo",
        environment: {},
        exec: ab.exec,
      }),
    };
  };
  const states = on([
    { name: "Inbox", roles: ["triage"] },
    { name: "ready", roles: ["ready"] },
  ]);
  expect(await states.tracker.triageStates()).toEqual(["Inbox"]);
  expect(states.ab.argv()).toEqual(["ticket", "states", "--json"]);

  const list = on([ticket]);
  await list.tracker.listLabelled("a");
  expect(list.ab.argv()).toEqual(["ticket", "list", "--labels", "a", "--json"]);

  const create = on(ticket);
  await create.tracker.create({
    title: "Title",
    body: "body",
    state: "Inbox",
    labels: ["a", "b"],
  });
  expect(create.ab.argv()).toEqual(
    "ticket create Title --body <path> --state Inbox --labels a,b --json".split(
      " ",
    ),
  );

  const update = on(ticket);
  await update.tracker.update({
    id: "file-1",
    body: "body",
    labels: ["a", "b"],
  });
  expect(update.ab.argv()).toEqual(
    "ticket update file-1 --body <path> --labels a,b --json".split(" "),
  );

  const missing = on({ fail: { code: 1, stderr: 'no ticket "file-9"' } });
  expect(await missing.tracker.show("file-9")).toBeUndefined();
});

test("the installed Autobuild version picks the ticket commands", async () => {
  const first = async (
    options: Partial<Parameters<typeof resolveAutobuildTracker>[0]>,
  ) => {
    const ab = stub({ fail: { code: 1, stderr: "not found" } });
    const tracker = await resolveAutobuildTracker({
      root: "/repo",
      environment: { PATH: "" },
      exec: ab.exec,
      ...options,
    });
    await tracker.show("T-1").catch(() => undefined);
    return ab.calls[0]?.[0];
  };
  expect(await first({ version: version("2.1.1") })).toBe("--json");
  expect(await first({ version: version("1.11.1") })).toBe("ticket");
  expect(await first({ version: version(undefined) })).toBe("ticket");

  const root = await mkdtemp(join(tmpdir(), "idiom-tracker-"));
  directories.push(root);
  const installed = join(root, "node_modules/@defrex/autobuild");
  await mkdir(installed, { recursive: true });
  await writeFile(
    join(installed, "package.json"),
    JSON.stringify({ version: "2.1.1" }),
  );
  expect(await first({ root })).toBe("--json");
});

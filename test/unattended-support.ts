import type {
  AutobuildTracker,
  TrackerTicket,
} from "../src/nightly/autobuild.js";

/** An in-memory autobuild tracker that records every call. */
export function memoryTracker(
  options: { triage?: string[]; failCreate?: boolean } = {},
) {
  const tickets: TrackerTicket[] = [];
  const calls: string[] = [];
  let next = 1;
  const tracker: AutobuildTracker = {
    async triageStates() {
      calls.push("states");
      return options.triage ?? ["triage"];
    },
    async listLabelled(label) {
      calls.push("list");
      return tickets.filter((ticket) => ticket.labels.includes(label));
    },
    async show(id) {
      calls.push("show");
      return tickets.find((ticket) => ticket.ref.id === id);
    },
    async create({ title, body, state, labels }) {
      calls.push("create");
      if (options.failCreate) throw new Error("tracker unavailable");
      const ticket: TrackerTicket = {
        ref: { id: `file-${next++}` },
        title,
        state,
        resolved: false,
        labels: [...labels],
        body,
      };
      tickets.push(ticket);
      return ticket;
    },
    async update({ id, body, labels, title }) {
      calls.push("update");
      const ticket = tickets.find((entry) => entry.ref.id === id);
      if (ticket === undefined) throw new Error(`no ticket ${id}`);
      if (title !== undefined) ticket.title = title;
      ticket.body = body;
      ticket.labels = [...labels];
      return ticket;
    },
  };
  return { tracker, tickets, calls };
}

/** A store-backed fake `ab` on PATH; returns its environment and tickets. */
export async function fakeAbBin(directory: string) {
  const { chmod, readFile, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const store = join(directory, "store.json");
  await writeFile(
    store,
    JSON.stringify({
      states: [{ name: "Inbox", roles: ["create", "triage"] }],
      tickets: [],
      next: 1,
      verbs: [],
    }),
  );
  await writeFile(
    join(directory, "ab"),
    `#!${process.execPath}
const fs = require("node:fs");
if (process.argv[2] === "--version") { process.stdout.write("ab 1.11.1\\n"); process.exit(0); }
const [, , group, verb, ...rest] = process.argv;
const store = JSON.parse(fs.readFileSync(process.env.AB_STORE, "utf8"));
store.verbs.push(verb);
const save = () => fs.writeFileSync(process.env.AB_STORE, JSON.stringify(store));
const flag = (name) => { const i = rest.indexOf(name); return i === -1 ? undefined : rest[i + 1]; };
const print = (value) => { save(); process.stdout.write(JSON.stringify(value)); };
if (verb === "states") print(store.states);
else if (verb === "list") print(store.tickets.filter((t) => t.labels.includes(flag("--labels"))));
else if (verb === "show" || verb === "update") {
  const ticket = store.tickets.find((t) => t.ref.id === rest[0]);
  if (!ticket) { save(); process.stderr.write("no ticket " + rest[0]); process.exit(1); }
  if (verb === "update") { ticket.body = fs.readFileSync(flag("--body"), "utf8"); ticket.labels = flag("--labels").split(",").filter(Boolean); if (flag("--title") !== undefined) ticket.title = flag("--title"); }
  print(ticket);
} else if (verb === "create") {
  const ticket = { ref: { source: "file", id: "file-" + store.next++ }, title: rest[0], body: fs.readFileSync(flag("--body"), "utf8"), state: flag("--state"), resolved: false, labels: flag("--labels").split(",").filter(Boolean) };
  store.tickets.push(ticket);
  print(ticket);
} else { save(); process.exit(2); }
`,
  );
  await chmod(join(directory, "ab"), 0o755);
  return {
    environment: {
      PATH: `${directory}:/usr/bin:/bin`,
      AB_STORE: store,
    } as NodeJS.ProcessEnv,
    store: async () =>
      JSON.parse(await readFile(store, "utf8")) as {
        tickets: Array<{
          ref: { id: string };
          title: string;
          body: string;
          state: string;
          labels: string[];
        }>;
        verbs: string[];
      },
  };
}

export type FakeTicket2 = {
  id: string;
  title: string;
  body: string;
  status: string;
  labels: string[];
};

/**
 * A store-backed Autobuild 2 `ab` with the output shapes of 2.1.1. It exits 2
 * on `states` and on Autobuild 1 flags, so a 1.x call fails the test.
 */
export async function fakeAb2Bin(directory: string) {
  const { readFile, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const storePath = join(directory, "store.json");
  const log = join(directory, "log.jsonl");
  await writeFile(storePath, JSON.stringify({ tickets: [], next: 1 }));
  await writeFile(log, "");
  await writeFile(
    join(directory, "ab"),
    `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
const { AB_BUILD, AB_PHASE, AB_SESSION, AB_STORE, AB_LOG } = process.env;
fs.appendFileSync(AB_LOG, JSON.stringify({ argv, identity: [AB_BUILD, AB_PHASE, AB_SESSION].filter(Boolean) }) + "\\n");
const fail = (code, message) => { process.stderr.write(message + "\\n"); process.exit(code); };
if (argv[0] === "--version") { process.stdout.write("ab 2.1.1\\n"); process.exit(0); }
const [json, group, verb, ...rest] = argv;
if (json !== "--json" || group !== "ticket") fail(2, "error: unexpected call");
const allowed = {
  list: ["--all"],
  show: [],
  create: ["--body-file", "--status", "--label"],
  update: ["--body-file", "--labels", "--title"],
}[verb];
if (!allowed) fail(2, "error: unrecognized subcommand '" + verb + "'");
const flags = {};
const positional = [];
for (let i = 0; i < rest.length; i += 1) {
  if (!rest[i].startsWith("--")) { positional.push(rest[i]); continue; }
  if (!allowed.includes(rest[i])) fail(2, "error: unexpected argument '" + rest[i] + "' found");
  if (rest[i] === "--all") flags["--all"] = ["yes"];
  else (flags[rest[i]] ??= []).push(rest[++i]);
}
const one = (name) => flags[name]?.[0];
const store = JSON.parse(fs.readFileSync(AB_STORE, "utf8"));
const save = () => fs.writeFileSync(AB_STORE, JSON.stringify(store));
const print = (value) => process.stdout.write(JSON.stringify(value, null, 2) + "\\n");
if (verb === "list") {
  print({ tickets: store.tickets.filter((t) => one("--all") || !["done", "closed"].includes(t.status)), diagnostics: [] });
} else if (verb === "create") {
  const ticket = { id: "T-" + store.next++, title: positional[0], body: fs.readFileSync(one("--body-file"), "utf8"), status: one("--status") ?? "ready", labels: flags["--label"] ?? [] };
  store.tickets.push(ticket);
  save();
  print(ticket);
} else {
  const ticket = store.tickets.find((t) => t.id === positional[0]);
  if (!ticket) {
    if (verb === "show") print({ ticket: null, diagnostics: [] });
    fail(1, "Error: ticket not found: " + positional[0]);
  }
  if (verb === "show") print({ ticket, diagnostics: [] });
  else {
    if (one("--body-file") !== undefined) ticket.body = fs.readFileSync(one("--body-file"), "utf8");
    if (one("--labels") !== undefined) ticket.labels = one("--labels").split(",").filter(Boolean);
    if (one("--title") !== undefined) ticket.title = one("--title");
    save();
    print(ticket);
  }
}
`,
    { mode: 0o755 },
  );
  const read = async () =>
    JSON.parse(await readFile(storePath, "utf8")) as {
      tickets: FakeTicket2[];
      next: number;
    };
  return {
    environment: {
      PATH: `${directory}:/usr/bin:/bin`,
      AB_STORE: storePath,
      AB_LOG: log,
    } as NodeJS.ProcessEnv,
    tickets: async () => (await read()).tickets,
    edit: async (change: (tickets: FakeTicket2[]) => FakeTicket2[]) => {
      const store = await read();
      store.tickets = change(store.tickets);
      await writeFile(storePath, JSON.stringify(store));
    },
    calls: async () =>
      (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(
          (line) => JSON.parse(line) as { argv: string[]; identity: string[] },
        ),
  };
}

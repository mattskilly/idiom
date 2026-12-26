import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  autobuildFeatures,
  detectAutobuildVersion,
} from "../autobuild/version.js";
import { IdiomError } from "../errors.js";
import { defaultExec, type Exec } from "../learn/harvest-sources.js";

/** The `Ticket` fields Autobuild 1's `ab ticket … --json` prints that filing reads. */
const ticketSchema = z.looseObject({
  ref: z.looseObject({ id: z.string().min(1) }),
  state: z.string().optional(),
  resolved: z.boolean(),
  labels: z.array(z.string()).default([]),
  body: z.string().default(""),
});
export type TrackerTicket = z.infer<typeof ticketSchema>;
const statesSchema = z.array(
  z.looseObject({ name: z.string().min(1), roles: z.array(z.string()) }),
);

/** Autobuild 2's fixed statuses: the triage one, and those that mean resolved. */
const AUTOBUILD_2_TRIAGE = "triage";
const AUTOBUILD_2_RESOLVED: readonly string[] = ["done", "closed"];

/** An Autobuild 2 ticket, read into the shape filing already uses. */
const ticket2Schema = z
  .looseObject({
    id: z.string().min(1),
    title: z.string().optional(),
    status: z.string(),
    labels: z.array(z.string()).default([]),
    body: z.string().nullish(),
  })
  .transform(
    ({ id, title, status, labels, body }): TrackerTicket => ({
      ref: { id },
      ...(title === undefined ? {} : { title }),
      state: status,
      resolved: AUTOBUILD_2_RESOLVED.includes(status),
      labels,
      body: body ?? "",
    }),
  );

/**
 * The sessionless `ab ticket` verbs `idiom nightly` runs. It never runs
 * `move`: tickets are filed in triage and humans promote them.
 */
export type AutobuildTracker = {
  /**
   * Every state whose roles include triage: in `ab ticket states` order on
   * Autobuild 1, always `["triage"]` on Autobuild 2, whose statuses are fixed.
   */
  triageStates(): Promise<string[]>;
  listLabelled(label: string): Promise<TrackerTicket[]>;
  /** undefined when the source has no such ticket. */
  show(id: string): Promise<TrackerTicket | undefined>;
  create(options: {
    title: string;
    body: string;
    state: string;
    labels: readonly string[];
  }): Promise<TrackerTicket>;
  update(options: {
    id: string;
    body: string;
    labels: readonly string[];
    /** Retitle the ticket too; omitted, the title is left as it is. */
    title?: string | undefined;
  }): Promise<TrackerTicket>;
};

class AbFailure extends IdiomError {
  constructor(
    verb: string,
    readonly code: unknown,
    readonly stderr: string,
  ) {
    super(
      `ab ticket ${verb} failed (exit ${typeof code === "number" ? code : "unknown"}): ${stderr}`,
    );
  }
}

export type AutobuildTrackerOptions = {
  root: string;
  environment: NodeJS.ProcessEnv;
  /** Test seam; defaults to running the process. */
  exec?: Exec | undefined;
};

/** Runs `ab <argv>` and returns its JSON; `verb` names it in errors. */
type RunAb = (verb: string, argv: string[]) => Promise<unknown>;

function abRunner(options: AutobuildTrackerOptions): RunAb {
  const exec = options.exec ?? defaultExec;
  return async (verb, argv) => {
    let stdout: string;
    try {
      ({ stdout } = await exec("ab", argv, {
        cwd: options.root,
        env: options.environment,
      }));
    } catch (error) {
      const failure = error as { code?: unknown; stderr?: unknown };
      const stderr =
        typeof failure.stderr === "string" ? failure.stderr.trim() : "";
      throw new AbFailure(verb, failure.code, stderr || String(error));
    }
    try {
      return JSON.parse(stdout);
    } catch {
      throw new IdiomError(
        `ab ticket ${verb} printed no JSON: ${stdout.trim().slice(0, 200)}`,
      );
    }
  };
}

function parse<T>(verb: string, schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new IdiomError(
      `ab ticket ${verb} printed unexpected JSON: ${parsed.error.message}`,
    );
  return parsed.data;
}

async function withBody<T>(
  body: string,
  use: (path: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "idiom-nightly-"));
  try {
    const path = join(directory, "body.md");
    await writeFile(path, body);
    return await use(path);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The tracker for the installed Autobuild major; no version found reads as 1.x. */
export async function resolveAutobuildTracker(
  options: AutobuildTrackerOptions & {
    /** Test seam; defaults to detectAutobuildVersion. */
    version?: typeof detectAutobuildVersion | undefined;
  },
): Promise<AutobuildTracker> {
  const found = await (options.version ?? detectAutobuildVersion)(
    options.root,
    { environment: options.environment },
  );
  return autobuildFeatures(found?.version).schema2
    ? autobuild2Tracker(options)
    : autobuildTracker(options);
}

/** Autobuild 1's ticket CLI. */
export function autobuildTracker(
  options: AutobuildTrackerOptions,
): AutobuildTracker {
  const run = abRunner(options);
  const ab = (verb: string, args: string[]) =>
    run(verb, ["ticket", verb, ...args]);
  return {
    async triageStates() {
      const states = parse(
        "states",
        statesSchema,
        await ab("states", ["--json"]),
      );
      return states
        .filter((state) => state.roles.includes("triage"))
        .map((state) => state.name);
    },
    async listLabelled(label) {
      return parse(
        "list",
        z.array(ticketSchema),
        await ab("list", ["--labels", label, "--json"]),
      );
    },
    async show(id) {
      try {
        return parse("show", ticketSchema, await ab("show", [id, "--json"]));
      } catch (error) {
        if (
          error instanceof AbFailure &&
          /\bno ticket\b|not found/i.test(error.stderr)
        )
          return undefined;
        throw error;
      }
    },
    create({ title, body, state, labels }) {
      return withBody(body, async (path) =>
        parse(
          "create",
          ticketSchema,
          await ab("create", [
            title,
            "--body",
            path,
            "--state",
            state,
            "--labels",
            labels.join(","),
            "--json",
          ]),
        ),
      );
    },
    update({ id, body, labels, title }) {
      return withBody(body, async (path) =>
        parse(
          "update",
          ticketSchema,
          await ab("update", [
            id,
            "--body",
            path,
            "--labels",
            labels.join(","),
            ...(title === undefined ? [] : ["--title", title]),
            "--json",
          ]),
        ),
      );
    },
  };
}

/** Autobuild 2's ticket CLI: no `states` verb, no label filter, new flags. */
function autobuild2Tracker(options: AutobuildTrackerOptions): AutobuildTracker {
  const run = abRunner(options);
  const ab = (verb: string, args: string[]) =>
    run(verb, ["--json", "ticket", verb, ...args]);
  return {
    async triageStates() {
      return [AUTOBUILD_2_TRIAGE];
    },
    async listLabelled(label) {
      // Without --all, done and closed tickets are left out, and a regression
      // would be filed as new instead of as reappeared.
      const { tickets } = parse(
        "list",
        z.looseObject({ tickets: z.array(ticket2Schema) }),
        await ab("list", ["--all"]),
      );
      return tickets.filter((ticket) => ticket.labels.includes(label));
    },
    async show(id) {
      try {
        const { ticket } = parse(
          "show",
          z.looseObject({ ticket: ticket2Schema.nullable() }),
          await ab("show", [id]),
        );
        return ticket ?? undefined;
      } catch (error) {
        if (
          error instanceof AbFailure &&
          /ticket not found/i.test(error.stderr)
        )
          return undefined;
        throw error;
      }
    },
    create({ title, body, state, labels }) {
      return withBody(body, async (path) =>
        parse(
          "create",
          ticket2Schema,
          await ab("create", [
            title,
            "--body-file",
            path,
            // Always named: the default status is ready, which gets built.
            "--status",
            state,
            ...labels.flatMap((label) => ["--label", label]),
          ]),
        ),
      );
    },
    update({ id, body, labels, title }) {
      return withBody(body, async (path) =>
        parse(
          "update",
          ticket2Schema,
          await ab("update", [
            id,
            "--body-file",
            path,
            "--labels",
            labels.join(","),
            ...(title === undefined ? [] : ["--title", title]),
          ]),
        ),
      );
    },
  };
}

import { createHash } from "node:crypto";
import { z } from "zod";
import { IdiomError } from "../errors.js";
import {
  defaultExec,
  type Exec,
  harvestEnvironment,
} from "../learn/harvest-sources.js";
import { executableOnPath } from "../wiring/detect.js";

/** The `source` of an escalation synthesized from an Autobuild 2 `blocked_reason`. */
export const BLOCKED_REASON_SOURCE = "blocked-reason";

/**
 * An open autobuild escalation: as `ab build status <slug> --json` prints it
 * on Autobuild 1, or synthesized from a blocked build's reason on Autobuild 2,
 * which has no escalation id, phase or source.
 */
export type OpenEscalation = {
  id: string;
  phase: string;
  round?: number | undefined;
  source: string;
  question: string;
  refs?: string[] | undefined;
};

export type BuildEscalations = {
  slug: string;
  /** The build's status in the same read as its escalations. */
  status: string;
  escalations: OpenEscalation[];
};

export type OpenEscalationsResult =
  | { status: "read"; builds: BuildEscalations[]; skipped: string[] }
  | { status: "unavailable"; reason: string };

type AbOptions = {
  root: string;
  environment: NodeJS.ProcessEnv;
  exec?: Exec | undefined;
  /** Speak the Autobuild 2 CLI; otherwise the 1.x one. */
  autobuild2?: boolean | undefined;
};

/** The first stderr line of a failed command, else its message. */
function reason(error: unknown): string {
  const failed = error as { code?: unknown; stderr?: unknown };
  if (failed.code === "ENOENT") return "ab is not installed";
  const stderr = typeof failed.stderr === "string" ? failed.stderr : "";
  const line = stderr
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "");
  return line ?? (error instanceof Error ? error.message : String(error));
}

/**
 * Run `ab` without the ambient 1.x build identity: inside a phase `ab builds`
 * is denied and `ab answer` refuses to answer the phase's own build. An
 * Autobuild 2 turn's identity is kept, so `ab msg post --as` is refused there.
 */
function ab(options: AbOptions) {
  const exec = options.exec ?? defaultExec;
  const env = harvestEnvironment(options.environment);
  return async (args: string[]): Promise<string> =>
    (await exec("ab", args, { cwd: options.root, env })).stdout;
}

function json(args: string[], stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(`ab ${args.slice(0, 2).join(" ")} printed non-JSON output`);
  }
}

const buildListSchema = z.array(
  z.looseObject({ slug: z.string().min(1), status: z.string().min(1) }),
);
const escalationSchema = z.looseObject({
  id: z.string().min(1),
  phase: z.string().min(1),
  round: z.number().int().optional(),
  source: z.string().min(1),
  question: z.string(),
  refs: z.array(z.string()).optional(),
});
const statusSchema = z.looseObject({
  status: z.string().min(1),
  openEscalations: z.array(escalationSchema).default([]),
});

const buildList2Schema = z.array(
  z.looseObject({
    id: z.string().min(1),
    slug: z.string().min(1),
    status: z.string().min(1),
    stage: z.string().nullish(),
    blocked_reason: z.string().nullish(),
  }),
);

/** The key of one Autobuild 2 blocked reason: build id plus a short reason hash. */
export function blockedReasonKey(buildId: string, reason: string): string {
  const hash = createHash("sha256").update(reason.trim(), "utf8").digest("hex");
  return `${buildId}-${hash.slice(0, 8)}`;
}

/** Autobuild 2: each blocked build's `blocked_reason` is its one escalation. */
async function readBlockedBuilds(
  run: (args: string[]) => Promise<string>,
): Promise<OpenEscalationsResult> {
  try {
    const stdout = await run(["--json", "build", "list"]);
    const parsed = buildList2Schema.safeParse(json(["build", "list"], stdout));
    if (!parsed.success)
      return {
        status: "unavailable",
        reason: "ab build list --json printed an unknown shape",
      };
    const builds = parsed.data
      .filter((build) => build.status === "blocked")
      .map((build): BuildEscalations => {
        const question = build.blocked_reason ?? "";
        return {
          slug: build.slug,
          status: build.status,
          escalations:
            question.trim() === ""
              ? []
              : [
                  {
                    id: blockedReasonKey(build.id, question),
                    phase: build.stage?.trim() || "blocked",
                    source: BLOCKED_REASON_SOURCE,
                    question,
                  },
                ],
        };
      });
    return { status: "read", builds, skipped: [] };
  } catch (error) {
    return { status: "unavailable", reason: reason(error) };
  }
}

/** Builds that can hold an open escalation. */
const WAITING = new Set(["blocked", "paused"]);

/**
 * Every open escalation on the repository's active builds, read offline
 * through the local `ab` CLI. Read-only.
 */
export async function readOpenEscalations(
  options: AbOptions,
): Promise<OpenEscalationsResult> {
  if (!(await executableOnPath("ab", { environment: options.environment })))
    return { status: "unavailable", reason: "ab is not installed" };
  const run = ab(options);
  if (options.autobuild2) return readBlockedBuilds(run);
  let list: z.infer<typeof buildListSchema>;
  try {
    const args = ["builds", "--json"];
    const parsed = buildListSchema.safeParse(json(args, await run(args)));
    if (!parsed.success)
      return {
        status: "unavailable",
        reason: "ab builds --json printed an unknown shape",
      };
    list = parsed.data;
  } catch (error) {
    return { status: "unavailable", reason: reason(error) };
  }
  const builds: BuildEscalations[] = [];
  const skipped: string[] = [];
  for (const build of list) {
    if (!WAITING.has(build.status)) continue;
    const args = ["build", "status", build.slug, "--json"];
    try {
      const parsed = statusSchema.safeParse(json(args, await run(args)));
      if (!parsed.success) throw new Error("unknown status shape");
      builds.push({
        slug: build.slug,
        status: parsed.data.status,
        escalations: parsed.data.openEscalations.map((escalation) => ({
          id: escalation.id,
          phase: escalation.phase,
          ...(escalation.round === undefined
            ? {}
            : { round: escalation.round }),
          source: escalation.source,
          question: escalation.question,
          ...(escalation.refs === undefined ? {} : { refs: escalation.refs }),
        })),
      });
    } catch (error) {
      // One unreadable build does not hide the rest.
      skipped.push(`${build.slug}: ${reason(error)}`);
    }
  }
  return { status: "read", builds, skipped };
}

export type AnswerResult =
  | { status: "answered" }
  /** Posted to the build's channel; the build stays blocked and its lead decides. */
  | { status: "posted"; channel: string }
  | { status: "unavailable"; reason: string };

/**
 * Send guidance to a blocked build: `ab answer <slug> <text>`, or on
 * Autobuild 2, which has no answer command, a post to the build's channel.
 * Never a bare retry, a dismissal, a spec revision or an abort.
 */
export async function answerBuild(
  options: AbOptions & { slug: string; text: string },
): Promise<AnswerResult> {
  const { slug, text } = options;
  if (text.trim() === "")
    throw new IdiomError("refusing to answer an escalation with blank text");
  const channel = `build-${slug}`;
  const [command, args] = options.autobuild2
    ? [`msg post ${channel}`, ["msg", "post", channel, text, "--as", "idiom"]]
    : [`answer ${slug}`, ["answer", slug, text]];
  try {
    await ab(options)(args);
  } catch (error) {
    return {
      status: "unavailable",
      reason: `ab ${command} failed: ${reason(error)}`,
    };
  }
  return options.autobuild2
    ? { status: "posted", channel }
    : { status: "answered" };
}

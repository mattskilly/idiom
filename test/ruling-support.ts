import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writeUnruledDecisions } from "../src/rulings/artifacts.js";
import type { RulingResolution } from "../src/schemas/ruling.js";

/** `ruling-<n>`, whose fingerprint is `print-<n>`. */
export function ruling(
  n: number,
  extra: Partial<RulingResolution> = {},
): RulingResolution {
  return {
    id: `ruling-${n}`,
    fingerprint: `print-${n}`,
    choiceKey: `choice-${n}`,
    outcome: "rule",
    wording: `Rule number ${n}.`,
    recordedAt: "2026-08-20T12:00:00.000Z",
    ...extra,
  };
}

/** Name `ruling-<n>` for every number given. */
export async function nameRulings(directory: string, numbers: number[]) {
  await mkdir(join(directory, ".idiom"), { recursive: true });
  await writeFile(
    join(directory, ".idiom", "ruling-names.json"),
    JSON.stringify({
      version: 1,
      next: Math.max(0, ...numbers) + 1,
      entries: numbers.map((n) => ({
        name: `ruling-${n}`,
        fingerprint: `print-${n}`,
      })),
    }),
  );
}

const phase = { status: "skipped", ms: 0 };

/** A stored run of `flow` that asks the numbered questions. */
export async function askingRun(
  directory: string,
  name: string,
  flow: string,
  asks: number[],
  status?: "running",
): Promise<string> {
  const run = join(directory, ".idiom", "reports", name);
  await mkdir(run, { recursive: true });
  await writeFile(
    join(run, "run.json"),
    JSON.stringify({
      version: 1,
      // No status is a finished run from before the field existed.
      ...(status === undefined ? {} : { status }),
      flow,
      source: { commit: "abc", dirty: false },
      declared: [],
      selected: [],
      viewports: [],
      probe: {
        policy: "everywhere",
        fallback: false,
        intended: [],
        executed: [],
      },
      timings: {
        build: phase,
        start: phase,
        tuples: [],
        probe: phase,
        checks: phase,
      },
    }),
  );
  await writeUnruledDecisions(
    run,
    asks.map((n) => ({
      id: `ruling-${n}`,
      fingerprint: `print-${n}`,
      choiceKey: `choice-${n}`,
      question: "Which one?",
      nearestLawExcerpt: "Law.",
      occurrences: ["a", "b"].map((state) => ({
        state,
        viewport: "mobile",
        screenshot: `${state}/mobile`,
      })),
      candidates: [],
    })),
  );
  return run;
}

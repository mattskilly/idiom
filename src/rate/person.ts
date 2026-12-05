import { resolveActor } from "../decisions/actor.js";

export type PersonCheck =
  | { person: true }
  | {
      person: false;
      reason: "no-terminal" | "ci" | "agent";
      agent?: string | undefined;
    };

const enabled = (value: string | undefined): boolean =>
  value !== undefined &&
  value.trim() !== "" &&
  !["0", "false"].includes(value.trim().toLowerCase());

/**
 * Whether a person is at this terminal: stdin is a TTY, CI is not set, and no
 * agent session is detected. Nothing overrides it: ratings are a person's.
 */
export async function personAtTerminal(options: {
  stdinIsTTY: boolean;
  env: NodeJS.ProcessEnv;
  cwd: string;
  projectDirectory?: string | undefined;
}): Promise<PersonCheck> {
  if (!options.stdinIsTTY) return { person: false, reason: "no-terminal" };
  if (enabled(options.env.CI)) return { person: false, reason: "ci" };
  const actor = await resolveActor({
    cwd: options.cwd,
    projectDirectory: options.projectDirectory,
    dependencies: { env: options.env },
  });
  if (actor.actor !== "human")
    return { person: false, reason: "agent", agent: actor.agent };
  return { person: true };
}

export function notPersonMessage(check: PersonCheck): string {
  const cause =
    check.person === true
      ? ""
      : check.reason === "no-terminal"
        ? "stdin is not a TTY"
        : check.reason === "ci"
          ? "CI is set"
          : `an agent session was detected${check.agent === undefined ? "" : ` (${check.agent})`}`;
  return `idiom rate needs a person at a terminal: ${cause}. Ratings are a person's judgment, so agents and CI cannot record them.`;
}

/**
 * The bare run's rules: a pure walk from signals to two or three commands,
 * each with a one-line reason. It never runs any of them.
 */
import type { NextSignals } from "./signals.js";

export type Recommendation = { command: string; reason: string };

/** The most a bare run recommends. */
export const MAX_RECOMMENDATIONS = 3;

/** `45s`, `12m`, `3h`, `2d`. */
export function formatAge(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const QUICK_PLACEHOLDER = "idiom quick <url>";

/** Up to three recommendations, first the one that fits best; never empty. */
export function recommend(signals: NextSignals): Recommendation[] {
  const out: Recommendation[] = [];
  const add = (command: string, reason: string) => {
    if (!out.some((entry) => entry.command === command))
      out.push({ command, reason });
  };
  const done = () => out.slice(0, MAX_RECOMMENDATIONS);
  const server = signals.server;

  // 1. No project yet.
  if (!signals.project.found) {
    if (server.up && server.url !== null) {
      add(
        `idiom quick ${server.url}`,
        `review the page running at ${server.url}, no setup`,
      );
      add("idiom init", "set up a project so checks run on every change");
    } else {
      add("idiom init", "set up a project here: flows, design context, checks");
      add(QUICK_PLACEHOLDER, "review any page by URL, no setup");
    }
    return done();
  }

  // 2. A project that does not parse.
  if (!signals.project.valid) {
    const first = (signals.project.error ?? "the project does not validate")
      .split("\n")[0]
      ?.trim();
    add("idiom validate", first || "the project does not validate");
    add("idiom doctor", "see what else stands between you and a run");
    return done();
  }

  // 3. No flows to check.
  if (signals.flows.ids.length === 0) {
    add(
      "idiom init --flows",
      server.up && server.url !== null
        ? `write first flows from the app answering at ${server.url}`
        : "write first flows; start the app first so they come from what it renders",
    );
    add("idiom doctor", "confirm the app boots the way a check will start it");
    return done();
  }

  const blocking = signals.unattended.open.filter(
    (entry) => entry.advisory !== true,
  );
  // 4. An unattended run hit something that needs a person.
  const newestCondition = blocking[0];
  if (newestCondition !== undefined) {
    const more =
      blocking.length > 1 ? ` (+${blocking.length - 1} more open)` : "";
    add("idiom doctor", `${newestCondition.line}${more}`);
  }

  // 5. UI changed since the latest report (a partial `check --changed` counts).
  const since = signals.git.uiFilesSinceReport;
  const latest = signals.report.latest;
  if (since !== null && since.count > 0 && latest !== null) {
    // Committed changes are only in --changed's set from the report's commit:
    // with no base, a run on the default branch sees the dirty tree alone.
    const base = signals.git.changedBase;
    add(
      base === null
        ? "idiom check --changed"
        : `idiom check --changed=${base.slice(0, 12)}`,
      `${plural(since.count, "UI file")} changed since the last report, ${formatAge(latest.ageMs)} ago`,
    );
  }

  // 6. Blocker or major findings still open.
  const worst = [...signals.report.flows]
    .filter((flow) => flow.open.blocker + flow.open.major > 0)
    .sort(
      (left, right) =>
        right.open.blocker +
          right.open.major -
          (left.open.blocker + left.open.major) ||
        left.flow.localeCompare(right.flow),
    )[0];
  if (worst !== undefined) {
    const parts = [
      worst.open.blocker > 0 ? plural(worst.open.blocker, "blocker") : "",
      worst.open.major > 0 ? plural(worst.open.major, "major") : "",
    ].filter(Boolean);
    add(
      `idiom fix ${worst.flow}`,
      `${parts.join(" and ")} open in ${worst.flow}'s last report`,
    );
    add(
      // verify requires --spec, so the placeholder stays visible.
      `idiom verify ${worst.flow} --spec <ticket-or-spec>`,
      "after the repair, prove the findings in that ticket or spec are resolved",
    );
  }

  // 7. A flow with no baseline.
  const missing = [...signals.baselines.missing].sort()[0];
  if (missing !== undefined) {
    add(
      `idiom baseline record ${missing}`,
      `${missing} has no baseline, so a check cannot tell new findings from old`,
    );
  }

  // 8. A flow never checked.
  const reported = new Set(signals.report.flows.map((flow) => flow.flow));
  const unchecked = signals.flows.ids.find((flow) => !reported.has(flow));
  if (unchecked !== undefined)
    add(`idiom check ${unchecked}`, `${unchecked} has no report yet`);

  // 9. Only advisory conditions open.
  if (blocking.length === 0 && signals.unattended.open.length > 0)
    add(
      "idiom doctor",
      `${plural(signals.unattended.open.length, "advisory note")} from unattended runs`,
    );

  // 10. Nothing pending.
  if (out.length === 0) {
    const first = signals.flows.ids[0] ?? "<flow>";
    add(
      signals.git.repository ? "idiom check --changed" : `idiom check ${first}`,
      "nothing pending; check before your next change",
    );
  }
  return done();
}

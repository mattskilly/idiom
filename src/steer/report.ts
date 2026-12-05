import { escapeHtml } from "../report/html.js";
import { formatValue } from "./spec.js";
import type { SteerVerification } from "./types.js";

function lines(steer: SteerVerification): {
  verdict: string;
  metrics: string[];
  offSystem: string[];
  derived: string[];
} {
  return {
    verdict: `Steer ${steer.verb}: **${steer.passed ? "passed" : "failed"}** — direction ${steer.direction.met ? "met" : "not met"}; ${steer.offSystem.length} off-system value(s).`,
    metrics: steer.direction.metrics.map(
      ({ name, before, after }) => `${name}: ${before} → ${after}`,
    ),
    offSystem: steer.offSystem.map(
      (entry) =>
        `${formatValue(entry.dimension, entry.value)} ${entry.dimension} on ${entry.selector} at ${entry.coordinate}${entry.reason === undefined ? "" : ` (${entry.reason})`}`,
    ),
    derived: steer.derived.map(
      (entry) =>
        `${formatValue(entry.dimension, entry.value)} ${entry.dimension} on ${entry.selector} follows ${entry.anchor} (×${entry.ratio})`,
    ),
  };
}

export function steerMarkdown(steer: SteerVerification): string {
  const parts = lines(steer);
  return [
    "## Steer",
    "",
    parts.verdict,
    "",
    ...parts.metrics.map((line) => `- ${line}`),
    ...(parts.offSystem.length === 0
      ? []
      : [
          "",
          "Off-system values:",
          "",
          ...parts.offSystem.map((l) => `- ${l}`),
        ]),
    ...(parts.derived.length === 0
      ? []
      : [
          "",
          "Derived values (scale with a changed size, not off-system):",
          "",
          ...parts.derived.map((line) => `- ${line}`),
        ]),
    "",
  ].join("\n");
}

export function steerHtml(steer: SteerVerification): string {
  const parts = lines(steer);
  const list = (items: string[]) =>
    `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
  return `<section><h2>Steer</h2><p>${escapeHtml(parts.verdict.replaceAll("**", ""))}</p>${list(parts.metrics)}${parts.offSystem.length === 0 ? "" : `<h3>Off-system values</h3>${list(parts.offSystem)}`}${parts.derived.length === 0 ? "" : `<h3>Derived values</h3>${list(parts.derived)}`}</section>`;
}

import { clippedTextCheck } from "./clipped-text.js";
import { elementOverlapCheck } from "./element-overlap.js";
import { overflowClipCheck } from "./overflow-clip.js";
import { textOcclusionCheck } from "./text-occlusion.js";
import type {
  CheckTuple,
  DeterministicCheck,
  FindingCandidate,
  TextSetting,
} from "./types.js";

/** How each setting reads in a finding and in coverage. */
export const TEXT_SETTING_LABEL: Record<TextSetting, string> = {
  spacing: "under text spacing (WCAG 1.4.12)",
  resize: "at 200% text size (WCAG 1.4.4)",
};

/** The checks a text-setting observation is judged by: clipping and overlap. */
export const textSettingChecks: DeterministicCheck[] = [
  clippedTextCheck,
  overflowClipCheck,
  elementOverlapCheck,
  textOcclusionCheck,
];

/**
 * Every observed text setting on a tuple, as a synthetic tuple carrying the
 * setting's observation (shaped like a revealed state's).
 */
export function textSettingTuples(
  tuple: CheckTuple,
): Array<{ setting: TextSetting; tuple: CheckTuple }> {
  const observation = tuple.observations;
  if (observation?.version !== 2) return [];
  return (observation.textSettings ?? []).flatMap((record) =>
    record.status === "observed"
      ? [
          {
            setting: record.setting,
            tuple: {
              ...tuple,
              observations: record.observation,
              screenshotPath: undefined,
              pendingScreenshots: undefined,
              pendingRestScreenshots: undefined,
              textSettingScreenshots: undefined,
              timelines: undefined,
              filmstrips: undefined,
              axe: undefined,
              design: undefined,
              designs: undefined,
              console: [],
            },
          },
        ]
      : [],
  );
}

/**
 * A candidate found only under a text setting: the explanation opens with
 * the setting, the fingerprint is scoped by it (no volatile values), and
 * verification data names it so evidence uses the setting's screenshot.
 */
export function scopeTextSettingCandidate(
  setting: TextSetting,
  candidate: FindingCandidate,
): FindingCandidate {
  const label = TEXT_SETTING_LABEL[setting];
  const prefix = `${label[0]?.toUpperCase() ?? ""}${label.slice(1)}`;
  return {
    ...candidate,
    explanation: `${prefix}: ${candidate.explanation}`,
    acceptance: candidate.acceptance.map((line) =>
      /[.!?]$/.test(line)
        ? `${line.slice(0, -1)}, ${label}${line.slice(-1)}`
        : `${line}, ${label}`,
    ),
    fingerprintHint: `text-${setting} | ${candidate.fingerprintHint ?? candidate.selectorHint}`,
    verification: {
      ...candidate.verification,
      params: { ...candidate.verification.params, textSetting: setting },
    },
  };
}

/** The text setting a candidate's or finding's verification params name. */
export function textSettingOf(
  params: Record<string, unknown> | undefined,
): TextSetting | undefined {
  const setting = params?.textSetting;
  return setting === "spacing" || setting === "resize" ? setting : undefined;
}

import type { ObservedControlFacts } from "../checks/types.js";
import { foldText, normalizeText } from "./match.js";

/** What a finding calls each compared fact. */
export const controlFactLabels = {
  icon: "icon",
  "icon-size": "icon size",
  tooltip: "tooltip",
  name: "accessible name",
} as const;
export type ControlFact = keyof typeof controlFactLabels;
export type ControlFactComparison = {
  fact: ControlFact;
  designValue: string;
  /** In the same form, or "none" when the app's control lacks the fact. */
  appValue: string;
  within: boolean;
};

const NONE = "none";
const ICON_TOLERANCE = 1;
const sizeText = ({ width, height }: { width: number; height: number }) =>
  `${width}×${height}`;

/**
 * Every fact the board states about a control, against the paired app
 * control. A fact the board leaves out is not compared.
 */
export function compareControlFacts(
  board: ObservedControlFacts,
  app: ObservedControlFacts,
  /** Another finding on the pair already names its accessible names. */
  { nameReported }: { nameReported: boolean },
): ControlFactComparison[] {
  const result: ControlFactComparison[] = [];
  const nameDiffers = foldText(board.name) !== foldText(app.name);
  // Capitals are the label findings' concern.
  if (!nameReported && normalizeText(board.name))
    result.push({
      fact: "name",
      designValue: normalizeText(board.name),
      appValue: normalizeText(app.name) || NONE,
      within: !nameDiffers,
    });
  // A name that falls back to the tooltip or the icon's own name repeats it.
  const repeatsName = (dv: string, av: string | undefined) =>
    nameDiffers &&
    foldText(dv) === foldText(board.name) &&
    foldText(av ?? "") === foldText(app.name);

  if (board.graphics === 1 && app.graphics === 0)
    result.push({
      fact: "icon",
      designValue:
        board.icon ?? (board.iconSize ? sizeText(board.iconSize) : "icon"),
      appValue: NONE,
      within: false,
    });
  else if (board.graphics === 1 && app.graphics === 1) {
    if (board.iconSize && app.iconSize)
      result.push({
        fact: "icon-size",
        designValue: sizeText(board.iconSize),
        appValue: sizeText(app.iconSize),
        within:
          Math.abs(board.iconSize.width - app.iconSize.width) <=
            ICON_TOLERANCE &&
          Math.abs(board.iconSize.height - app.iconSize.height) <=
            ICON_TOLERANCE,
      });
    if (board.icon && app.icon && !repeatsName(board.icon, app.icon))
      result.push({
        fact: "icon",
        designValue: board.icon,
        appValue: app.icon,
        within: foldText(board.icon) === foldText(app.icon),
      });
  }

  if (board.tooltip && !repeatsName(board.tooltip, app.tooltip))
    result.push({
      fact: "tooltip",
      designValue: normalizeText(board.tooltip),
      appValue: normalizeText(app.tooltip ?? "") || NONE,
      within: normalizeText(board.tooltip) === normalizeText(app.tooltip ?? ""),
    });
  return result;
}

import type { CheckTuple } from "../checks/types.js";

/**
 * Selectors of the captured interactions that contained `selector`'s element:
 * a finding on a button's label shares the button's fate when the button is
 * deleted. The element itself is matched by selector, so it is not listed.
 */
export function interactionSubjects(
  tuple: Pick<CheckTuple, "observations"> | undefined,
  selector: string,
): string[] {
  const observations = tuple?.observations;
  const inventory = observations?.interactionContract;
  if (!observations || inventory?.status !== "ran") return [];
  const ancestors = new Set(
    observations.elements
      .filter((element) => element.selector === selector)
      .flatMap((element) => element.ancestorSelectors),
  );
  return [
    ...new Set(
      inventory.entries
        .map((entry) => entry.selector)
        .filter(
          (candidate) => candidate !== selector && ancestors.has(candidate),
        ),
    ),
  ];
}

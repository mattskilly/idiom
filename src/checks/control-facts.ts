import type { Page } from "playwright";
import { collectDesignControls } from "../design/controls.js";
import type { ObservationArtifactV2 } from "./types.js";

/** Record the icon, tooltip and name facts of each observed control. */
export async function markControlFacts(
  page: Page,
  artifact: ObservationArtifactV2,
): Promise<void> {
  const { elements = [] } = await page.evaluate(
    collectDesignControls,
    artifact.elements.map((element) => element.selector),
  );
  artifact.controlFacts = true;
  artifact.elements.forEach((element, index) => {
    const facts = elements[index];
    if (!facts) return;
    const { name, tooltip, iconName, iconSize, graphics } = facts;
    element.control = {
      name,
      ...(tooltip === undefined ? {} : { tooltip }),
      ...(iconName === undefined ? {} : { icon: iconName }),
      ...(iconSize === undefined ? {} : { iconSize }),
      ...(graphics === undefined ? {} : { graphics }),
    };
  });
}

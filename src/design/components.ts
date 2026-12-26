/** What a board's components are, and whether the app uses them. */
import type {
  ObservationArtifactV2,
  ObservedElementV2,
} from "../checks/types.js";
import type { AppComponent, AppComponents } from "../schemas/design.js";
import {
  type BoardComponent,
  boardComponent,
  componentLabel,
} from "./markers.js";
import { contentElements } from "./match.js";
import type { LoadedDesign } from "./types.js";

/** The app signature for a board component: its scoped name, then its name. */
export function appSignature(
  appComponents: AppComponents | undefined,
  board: Pick<BoardComponent, "name" | "scope">,
): { key: string; signature: AppComponent } | undefined {
  const folded = (value: string) => value.trim().toLowerCase();
  for (const name of [
    ...(board.scope === undefined ? [] : [`${board.scope}.${board.name}`]),
    board.name,
  ])
    for (const [key, signature] of Object.entries(appComponents ?? {}))
      if (folded(key) === folded(name)) return { key, signature };
  return undefined;
}

/** The component of each visible tagged element on a board. */
export function boardComponents(
  design: ObservationArtifactV2,
): BoardComponent[] {
  return contentElements(design).flatMap(
    (element) => boardComponent(element) ?? [],
  );
}

function counted(components: BoardComponent[]): string[] {
  const counts = new Map<string, number>();
  for (const component of components) {
    const label = componentLabel(component);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) =>
    count === 1 ? label : `${label} ×${count}`,
  );
}

/** `Button neutral icon-sm ×2, Card`; undefined when the board names none. */
function boardComponentSummary(
  design: ObservationArtifactV2,
): string | undefined {
  return counted(boardComponents(design)).join(", ") || undefined;
}

/** Report lines for one reference: its components and any untied markers. */
export function designNotes(design: LoadedDesign): string[] {
  const components =
    design.observations?.version === 2
      ? boardComponentSummary(design.observations)
      : undefined;
  return [
    ...(components === undefined ? [] : [`Board components: ${components}`]),
    ...(design.descriptor.notes ?? []).map((note) => `Design note: ${note}`),
  ];
}

/** Labels of the board's components that `design.appComponents` leaves out. */
export function unmappedBoardComponents(
  design: ObservationArtifactV2,
  appComponents: AppComponents | undefined,
): string[] {
  return counted(
    boardComponents(design).filter(
      (component) => appSignature(appComponents, component) === undefined,
    ),
  );
}

/** How the app marks a component, in words a fix can use. */
export function signatureText(signature: AppComponent): string {
  if (signature.classPrefix !== undefined)
    return `a class starting with \`${signature.classPrefix}\``;
  return `\`${signature.selector ?? signature.attribute}\``;
}

export type ComponentComparison = {
  designValue: string;
  appValue: string;
  within: boolean;
  /** Another component altogether, not only its variant or size. */
  major: boolean;
};

export function compareComponent(
  board: BoardComponent,
  app: Pick<ObservedElementV2, "components">,
  { key, signature }: { key: string; signature: AppComponent },
): ComponentComparison {
  const designValue = componentLabel(board);
  const mark = app.components?.find((component) => component.name === key);
  if (!mark)
    return {
      designValue,
      appValue: `no ${board.name}`,
      within: false,
      major: true,
    };
  // Compared only where the board states a value and the app says where its own is.
  const parts = (["variant", "size"] as const).filter(
    (part) => board[part] !== undefined && signature[part] !== undefined,
  );
  return {
    designValue,
    appValue: [
      board.name,
      ...parts.map((part) => mark[part] ?? `no ${part}`),
    ].join(" "),
    within: parts.every(
      (part) =>
        mark[part]?.trim().toLowerCase() === board[part]?.trim().toLowerCase(),
    ),
    major: false,
  };
}

import type {
  ContractAuthorization,
  InteractionComparison,
  InteractionContract,
  InteractionEntry,
  InteractionInventory,
} from "./schema.js";
import { interactionKey } from "./schema.js";

export type ContractTuple = {
  state: string;
  viewport: string;
  colorScheme?: string | undefined;
  interactionContract?: InteractionInventory | undefined;
  observations?:
    | { interactionContract?: InteractionInventory | undefined }
    | undefined;
  failure?: unknown;
};
export function inventoryOf(
  tuple: ContractTuple | undefined,
): InteractionInventory | undefined {
  return tuple?.failure === undefined
    ? (tuple?.interactionContract ?? tuple?.observations?.interactionContract)
    : undefined;
}
const keyOf = (tuple: ContractTuple, scheme: string) =>
  `${tuple.state}\0${tuple.viewport}\0${tuple.colorScheme ?? scheme}`;
const positionsMatch = (a: InteractionEntry, b: InteractionEntry) =>
  a.role === b.role &&
  Math.abs(Math.round(a.rect.x) - Math.round(b.rect.x)) <= 1 &&
  Math.abs(Math.round(a.rect.y) - Math.round(b.rect.y)) <= 1;
export function semanticInventoryKey(
  inventory: InteractionInventory | undefined,
): string | undefined {
  return inventory?.status === "ran"
    ? JSON.stringify([...new Set(inventory.entries.map(interactionKey))].sort())
    : undefined;
}

/** Membership is a set; occurrences are used only for unambiguous rename evidence. */
export function compareInteractions(options: {
  flow: string;
  before: readonly ContractTuple[];
  after: readonly ContractTuple[];
  confirmation?: readonly ContractTuple[] | undefined;
  legacyColorScheme: string;
  authorize?:
    | ((entry: InteractionEntry) => ContractAuthorization | undefined)
    | undefined;
  /**
   * Every coordinate the before side declares (state, viewport and scheme
   * keys). A coordinate it does not declare was added by the change, so its
   * controls are all additions. Absent, every missing before tuple is lost
   * evidence and stays unjudged.
   */
  beforeDeclared?: ReadonlySet<string> | undefined;
}): InteractionContract {
  const comparisons: InteractionComparison[] = options.after.map((tuple) => {
    const coordinate = {
      flow: options.flow,
      state: tuple.state,
      viewport: tuple.viewport,
      colorScheme: tuple.colorScheme ?? options.legacyColorScheme,
    };
    const result: InteractionComparison = {
      ...coordinate,
      status: "ran",
      preserved: [],
      removed: [],
      renamed: [],
      added: [],
    };
    const beforeTuple = options.before.find(
      (old) =>
        keyOf(old, options.legacyColorScheme) ===
        keyOf(tuple, options.legacyColorScheme),
    );
    const before: InteractionInventory | undefined =
      beforeTuple === undefined &&
      options.beforeDeclared !== undefined &&
      !options.beforeDeclared.has(keyOf(tuple, options.legacyColorScheme))
        ? { version: 1, status: "ran", entries: [] }
        : inventoryOf(beforeTuple);
    const after = inventoryOf(tuple);
    const confirmation =
      options.confirmation === undefined
        ? undefined
        : inventoryOf(
            options.confirmation.find(
              (fresh) =>
                keyOf(fresh, options.legacyColorScheme) ===
                keyOf(tuple, options.legacyColorScheme),
            ),
          );
    if (
      before?.status !== "ran" ||
      after?.status !== "ran" ||
      (options.confirmation !== undefined &&
        (semanticInventoryKey(after) !== semanticInventoryKey(confirmation) ||
          confirmation?.status !== "ran"))
    ) {
      result.status = "unavailable";
      result.reason =
        before?.status !== "ran"
          ? `before interaction inventory unavailable${before?.status === "unavailable" ? `: ${before.reason}` : ""}; recapture the base or run idiom baseline advance, or provide --against <capture>`
          : after?.status !== "ran"
            ? "current interaction inventory unavailable; recapture this state"
            : "fresh A/B interaction inventories disagree; recapture this state";
      return result;
    }
    const oldKeys = new Set(before.entries.map(interactionKey));
    const newKeys = new Set(after.entries.map(interactionKey));
    result.preserved = before.entries.filter((entry) =>
      newKeys.has(interactionKey(entry)),
    );
    const old = before.entries.filter(
      (entry) => !newKeys.has(interactionKey(entry)),
    );
    const added = after.entries.filter(
      (entry) => !oldKeys.has(interactionKey(entry)),
    );
    const pairedOld = new Set<string>();
    const pairedNew = new Set<string>();
    for (const entry of old) {
      const candidates = added.filter((fresh) => positionsMatch(entry, fresh));
      const fresh = candidates[0];
      if (
        candidates.length !== 1 ||
        !fresh ||
        old.filter((candidate) => positionsMatch(candidate, fresh)).length !== 1
      )
        continue;
      // A duplicate-name key cannot be renamed to several different names.
      if (
        old.filter(
          (candidate) => interactionKey(candidate) === interactionKey(entry),
        ).length !== 1 ||
        added.filter(
          (candidate) => interactionKey(candidate) === interactionKey(fresh),
        ).length !== 1
      )
        continue;
      // The second capture must independently confirm this positional rename.
      if (
        confirmation?.status === "ran" &&
        confirmation.entries.filter(
          (candidate) =>
            interactionKey(candidate) === interactionKey(fresh) &&
            positionsMatch(entry, candidate),
        ).length !== 1
      )
        continue;
      result.renamed.push({ before: entry, after: fresh });
      pairedOld.add(interactionKey(entry));
      pairedNew.add(interactionKey(fresh));
    }
    const seenOld = new Set<string>();
    for (const entry of old) {
      const key = interactionKey(entry);
      if (pairedOld.has(key) || seenOld.has(key)) continue;
      seenOld.add(key);
      const authorization = options.authorize?.(entry);
      result.removed.push({
        entry,
        authorized: authorization !== undefined,
        ...(authorization ? { authorization } : {}),
      });
    }
    const seenNew = new Set<string>();
    result.added = added.filter((entry) => {
      const key = interactionKey(entry);
      if (pairedNew.has(key) || seenNew.has(key)) return false;
      seenNew.add(key);
      return true;
    });
    return result;
  });
  const states = new Map<string, { flow: string; state: string }>();
  for (const comparison of comparisons)
    if (
      comparison.status === "unavailable" ||
      comparison.removed.some((entry) => !entry.authorized)
    )
      states.set(`${comparison.flow}\0${comparison.state}`, {
        flow: comparison.flow,
        state: comparison.state,
      });
  return { version: 1, comparisons, unjudgedStates: [...states.values()] };
}

import { APPROVE_ALL_CAP } from "../capture/approved-look.js";
import { styleProjection } from "./compare.js";
import type {
  ApprovedLookDiscovery,
  ApprovedLookFingerprint,
} from "./schema.js";

type Discovered = ApprovedLookDiscovery["controls"][number];
type Rect = Discovered["rect"];

export type DiscoveredTuple = {
  viewport: string;
  colorScheme: "light" | "dark";
  discovery: ApprovedLookDiscovery;
};

/** Members a partition needs before it is approved as one repeated group. */
export const GROUP_MIN = 3;

export type ApprovableGroup = {
  selector: string;
  attributes: Record<string, string>;
  copies: number;
};

export type ApprovableControl = {
  target: string;
  match: "selector" | "name";
  selector: string;
  name: string;
  /** One per tuple where the control was found. */
  looks: Array<{
    viewport: string;
    colorScheme: "light" | "dark";
    selector: string;
    rect: Rect;
    fingerprint: ApprovedLookFingerprint;
    /** A repeated group at this tuple; absent: approved on its own here. */
    group?: ApprovableGroup | undefined;
  }>;
};

export type SkippedControl = {
  selector: string;
  name: string;
  reason: string;
  /** The control's target, when the skip is of a control that had one. */
  target?: string | undefined;
};

/** One repeated group at one tuple: which elements it covers. */
export type ApprovableGroupMembership = {
  viewport: string;
  colorScheme: "light" | "dark";
  /** The representative's target. */
  target: string;
  /** The group selector. */
  selector: string;
  /** Every member's own selector, the representative's included. */
  members: string[];
};

/**
 * Turn each tuple's discovered controls into approvals. Within a tuple,
 * controls sharing a group selector and state attributes form one repeated
 * group, approved through its first targetable member, when there are at
 * least `GROUP_MIN` of them, every member has the same style
 * (`styleProjection`, the projection the check compares copies on) and the
 * page shows exactly that many matches. Any other partition, and any control
 * with no group selector, is approved member by member. Groups are per
 * tuple: a control can lead a group at one viewport and stand alone at
 * another, where its copies differ. Across tuples, approvals union by
 * target, with looks only where the control was found. At most
 * `APPROVE_ALL_CAP` approvals, in the first tuple's DOM order; the rest are
 * skipped with their target. `groups` lists each group's members per tuple.
 */
export function groupApprovableControls(tuples: readonly DiscoveredTuple[]): {
  controls: ApprovableControl[];
  skipped: SkippedControl[];
  groups: ApprovableGroupMembership[];
  truncated: boolean;
} {
  const groups: ApprovableGroupMembership[] = [];
  const byTarget = new Map<string, ApprovableControl>();
  const skipped = new Map<string, SkippedControl>();
  const skip = (control: Discovered, reason: string) =>
    skipped.set(`${control.selector}\n${reason}`, {
      selector: control.selector,
      name: control.name,
      reason,
    });
  const add = (
    tuple: DiscoveredTuple,
    control: Discovered & {
      target: string;
      fingerprint: ApprovedLookFingerprint;
    },
    group?: ApprovableGroup,
  ) => {
    let entry = byTarget.get(control.target);
    if (!entry) {
      entry = {
        target: control.target,
        match: control.match ?? "selector",
        selector: control.selector,
        name: control.name,
        looks: [],
      };
      byTarget.set(control.target, entry);
    }
    if (
      !entry.looks.some(
        (look) =>
          look.viewport === tuple.viewport &&
          look.colorScheme === tuple.colorScheme,
      )
    )
      entry.looks.push({
        viewport: tuple.viewport,
        colorScheme: tuple.colorScheme,
        selector: control.selector,
        rect: control.rect,
        fingerprint: control.fingerprint,
        ...(group ? { group } : {}),
      });
  };
  const targetable = (
    control: Discovered,
  ): control is Discovered & {
    target: string;
    fingerprint: ApprovedLookFingerprint;
  } => control.target !== undefined && control.fingerprint !== undefined;
  const individually = (tuple: DiscoveredTuple, control: Discovered) => {
    if (targetable(control)) add(tuple, control);
    else skip(control, control.skipped ?? "no target resolves to it");
  };

  for (const tuple of tuples) {
    const partitions = new Map<string, Discovered[]>();
    for (const control of tuple.discovery.controls) {
      if (control.fingerprint === undefined) {
        skip(control, control.skipped ?? "not measured");
        continue;
      }
      if (control.groupSelector === "") {
        individually(tuple, control);
        continue;
      }
      const key = JSON.stringify([
        control.groupSelector,
        Object.entries(control.attributes).sort(([a], [b]) =>
          a.localeCompare(b),
        ),
      ]);
      const members = partitions.get(key) ?? [];
      members.push(control);
      partitions.set(key, members);
    }
    for (const members of partitions.values()) {
      const [first] = members;
      const representative = members.find(targetable);
      const signature =
        first?.fingerprint && styleProjection(first.fingerprint);
      const clean =
        first !== undefined &&
        representative !== undefined &&
        members.length >= GROUP_MIN &&
        first.groupSelector.length <= 400 &&
        members.every(
          (member) =>
            member.groupMatches === members.length &&
            member.fingerprint !== undefined &&
            styleProjection(member.fingerprint) === signature,
        );
      if (clean) {
        add(tuple, representative, {
          selector: first.groupSelector,
          attributes: first.attributes,
          copies: members.length,
        });
        groups.push({
          viewport: tuple.viewport,
          colorScheme: tuple.colorScheme,
          target: representative.target,
          selector: first.groupSelector,
          members: members.map((member) => member.selector),
        });
      } else for (const member of members) individually(tuple, member);
    }
  }

  // Partitions were visited by key; restore the first tuple's DOM order.
  const order = new Map<string, number>();
  for (const tuple of tuples)
    for (const control of tuple.discovery.controls)
      if (control.target !== undefined && !order.has(control.target))
        order.set(control.target, order.size);
  const all = [...byTarget.values()].sort(
    (a, b) =>
      (order.get(a.target) ?? Number.MAX_SAFE_INTEGER) -
      (order.get(b.target) ?? Number.MAX_SAFE_INTEGER),
  );
  const controls = all.slice(0, APPROVE_ALL_CAP);
  for (const control of all.slice(APPROVE_ALL_CAP))
    skipped.set(`${control.selector}\ncap`, {
      selector: control.selector,
      name: control.name,
      reason: `over the ${APPROVE_ALL_CAP}-control cap`,
      target: control.target,
    });
  const approvedSelectors = new Set(
    controls.flatMap((control) => [
      control.selector,
      ...control.looks.map((look) => look.selector),
    ]),
  );
  return {
    controls,
    // A control skipped at one tuple but approved at another is approved.
    skipped: [...skipped.values()].filter(
      (entry) =>
        entry.reason.startsWith("over the") ||
        !approvedSelectors.has(entry.selector),
    ),
    groups,
    truncated: tuples.some((tuple) => tuple.discovery.truncated),
  };
}

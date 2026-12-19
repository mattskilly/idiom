import type { ReviewCatalog } from "./catalog.js";
import type { FindingGroupMember } from "./groups.js";

/** Keep the selected run's fingerprint and commit, even when its lineage moved on. */
export function resolveGroupMember(
  catalog: ReviewCatalog,
  member: FindingGroupMember,
) {
  const lineage = catalog.lineages.find(
    (candidate) =>
      candidate.ids.includes(member.id) ||
      candidate.fingerprints.includes(member.fingerprint),
  );
  return {
    lineage: lineage ?? {
      ids: [member.id],
      fingerprints: [member.fingerprint],
    },
    finding: { ...member, id: lineage?.id ?? member.id },
  };
}

import type { SurfaceKind } from "../schemas/surface-kind.js";

/**
 * What good looks like on each kind of surface, in the floor's format: one
 * line each, ending in the backticked rule ids that check it. Kept in code,
 * not in `templates/idiom/floor.md`, so only briefs whose states are of a
 * kind carry its lines (the hook's no-project fallback sends the raw floor).
 */
export const floorKindLines: Record<SurfaceKind, string[]> = {
  persuade: [
    "- One primary call to action stands out from every other action on the page. (`luminance-parity`, `target-size`)",
    "- The pitch reads in one h1 and an unbroken heading outline. (`heading-structure`, `heading-rhythm`)",
    "- Media loads sharp and fills its frame at every width. (`broken-image`, `image-distortion`, `media-fill`, `responsive-break`)",
    "- Claims, people and numbers are real, never placeholder. (`invented-content`)",
    "- Nothing shifts as the page loads. (`layout-shift`, `font-loading`)",
  ],
  operate: [
    "- The work area keeps most of the screen. (`primary-region`)",
    "- Warning colours and icons are kept for real warnings. (`alarm-at-rest`)",
    "- Repeated rows, fields and toolbars keep one size, gap and alignment. (`adjacent-gap`, `field-group`, `toolbar-layout`, `component-size`)",
    "- Every state of the work is designed: loading, empty, error. (`loading-state-missing`, `empty-state`, `error-state-missing`)",
    "- Dense text still fits its box. (`clipped-text`, `overflow-clip`)",
  ],
  read: [
    "- Body text keeps a readable measure. (`line-length`, `orphan-word`)",
    "- Headings descend in order with a steady rhythm. (`heading-structure`, `heading-rhythm`)",
    "- Body text meets contrast in both colour schemes. (`contrast`, `luminance-parity`)",
    "- Links resolve, and code or tables never push the page sideways. (`broken-link`, `overflow-clip`, `responsive-break`)",
  ],
};

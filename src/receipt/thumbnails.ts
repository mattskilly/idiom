import { PNG } from "pngjs";
import { screenshotScale } from "../capture/media-bands.js";
import type { CheckTuple, Rect } from "../checks/types.js";
import {
  cropBounds,
  paramsRect,
  screenshotPlacement,
  selectorsFor,
  union,
} from "../review/crops.js";
import type { Finding } from "../schemas/finding.js";

export function findingRect(
  finding: Finding,
  tuple: CheckTuple,
): Rect | undefined {
  const observations = tuple.observations;
  return (
    paramsRect(finding) ??
    (observations &&
      union(
        observations.elements
          .filter(
            (e) => e.visible && selectorsFor(finding).includes(e.selector),
          )
          .map((e) => screenshotPlacement(observations).rect(e)),
      ))
  );
}
export function thumbnailPlacement(tuple: CheckTuple) {
  return {
    width: tuple.width,
    height: tuple.height,
    documentWidth: tuple.observations?.document.scrollWidth ?? tuple.width,
    scale: tuple.observations && screenshotPlacement(tuple.observations).scale,
  };
}
/** Colour area averaging, composited on white; never enlarges the source. */
export function receiptThumbnail(
  source: Buffer | PNG,
  rect: Rect | undefined,
  placement: {
    width: number;
    height: number;
    documentWidth?: number;
    scale?: number | undefined;
  },
): Buffer {
  const image = Buffer.isBuffer(source) ? PNG.sync.read(source) : source;
  const scale =
    placement.scale ??
    screenshotScale(
      image,
      placement,
      placement.documentWidth ?? placement.width,
    );
  const bounds = cropBounds(
    image,
    rect ?? { x: 0, y: 0, width: placement.width, height: placement.height },
    scale,
    rect ? 24 : 0,
  );
  if (!bounds) throw new Error("thumbnail region is outside the screenshot");
  const factor = Math.min(1, 360 / bounds.width, 270 / bounds.height);
  const out = new PNG({
    width: Math.max(1, Math.floor(bounds.width * factor)),
    height: Math.max(1, Math.floor(bounds.height * factor)),
  });
  for (let y = 0; y < out.height; y++)
    for (let x = 0; x < out.width; x++) {
      const left = (x * bounds.width) / out.width,
        right = ((x + 1) * bounds.width) / out.width;
      const top = (y * bounds.height) / out.height,
        bottom = ((y + 1) * bounds.height) / out.height;
      const sums = [0, 0, 0];
      let area = 0;
      for (let sy = Math.floor(top); sy < Math.ceil(bottom); sy++)
        for (let sx = Math.floor(left); sx < Math.ceil(right); sx++) {
          const weight =
            (Math.min(right, sx + 1) - Math.max(left, sx)) *
            (Math.min(bottom, sy + 1) - Math.max(top, sy));
          const i = ((bounds.y + sy) * image.width + bounds.x + sx) * 4;
          const alpha = image.data[i + 3]! / 255;
          for (let c = 0; c < 3; c++)
            sums[c]! +=
              (image.data[i + c]! * alpha + 255 * (1 - alpha)) * weight;
          area += weight;
        }
      const i = (y * out.width + x) * 4;
      for (let c = 0; c < 3; c++) out.data[i + c] = Math.round(sums[c]! / area);
      out.data[i + 3] = 255;
    }
  return PNG.sync.write(out);
}

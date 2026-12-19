import type { Page } from "playwright";
import type {
  ObservationArtifactV2,
  ScreenshotGeometry,
  TextSetting,
  TextSettingObservation,
} from "../checks/types.js";
import type { Project } from "../schemas/project.js";
import type { SelectedViewport } from "./types.js";

export type { TextSetting } from "../checks/types.js";

export const TEXT_SETTINGS: readonly TextSetting[] = ["spacing", "resize"];

/**
 * The override each pass injects. `spacing` is the WCAG 1.4.12 test
 * stylesheet (paragraph spacing 2× the font size). `resize` sets the root
 * font size to twice the page's own computed root size (`rootPx`), so rem and
 * em text doubles from whatever root the author set (a 62.5% root goes from
 * 10px to 20px, not to 200% of the browser default); text sized in px does
 * not change.
 */
export function textSettingCss(setting: TextSetting, rootPx: number): string {
  return setting === "spacing"
    ? "*, *::before, *::after { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }"
    : `html { font-size: ${rootPx * 2}px !important; }`;
}

export const TEXT_SETTING_SCREENSHOT: Record<TextSetting, string> = {
  spacing: "text-spacing.png",
  resize: "text-resize.png",
};

/** The config key that scopes each pass. */
export const TEXT_SETTING_KEY = {
  spacing: "textSpacing",
  resize: "textResize",
} as const satisfies Record<TextSetting, string>;

/**
 * The passes a tuple at this viewport runs. Synthetic widths and stress
 * profiles never run them. Unset, a pass runs at the widest declared
 * viewport only (desktop by default); `true` every viewport; `false` none;
 * a list of names, those viewports.
 */
export function textSettingsFor(
  project: Pick<Project, "capture" | "viewports">,
  viewport: Pick<
    SelectedViewport,
    "name" | "width" | "intermediate" | "stress"
  >,
): TextSetting[] {
  if (viewport.intermediate === true || viewport.stress !== undefined)
    return [];
  const widest = Math.max(...project.viewports.map(({ width }) => width));
  return TEXT_SETTINGS.filter((setting) => {
    const scope = project.capture[TEXT_SETTING_KEY[setting]];
    if (scope === undefined) return viewport.width >= widest;
    if (typeof scope === "boolean") return scope;
    return scope.includes(viewport.name);
  });
}

/** The passes a page with no declared viewport runs: only those set to `true`. */
export function explicitTextSettings(
  project: Pick<Project, "capture">,
): TextSetting[] {
  return TEXT_SETTINGS.filter(
    (setting) => project.capture[TEXT_SETTING_KEY[setting]] === true,
  );
}

export type TextSettingsResult = {
  records: TextSettingObservation[];
  screenshots: Array<{ setting: TextSetting; screenshot: Buffer }>;
  /** False when a pass left the page at a different size than it found it. */
  restored: boolean;
};

const SETTLE_TIMEOUT_MS = 2_000;

function firstLine(error: unknown): string {
  return (
    (error instanceof Error ? error.message : String(error)).split("\n")[0] ||
    "failed"
  );
}

/** Fonts ready plus two frames, capped: the page's layout after a style change. */
async function settle(page: Page, fonts: boolean): Promise<void> {
  await page.evaluate(
    async ({ fonts, cap }) => {
      const frames = () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        (async () => {
          if (fonts) await document.fonts.ready;
          await frames();
        })(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, cap);
        }),
      ]);
      clearTimeout(timer);
    },
    { fonts, cap: SETTLE_TIMEOUT_MS },
  );
}

function scrollSize(page: Page): Promise<{ width: number; height: number }> {
  return page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
  }));
}

/**
 * Re-observe the page under each setting in turn: inject the override,
 * settle, observe, screenshot, remove it and confirm the page returned to its
 * resting size (within 1px). A failed pass is recorded `unavailable`; the
 * tag is removed either way.
 */
export async function observeTextSettings(
  page: Page,
  options: {
    settings: readonly TextSetting[];
    observe: (page: Page) => Promise<ObservationArtifactV2 | undefined>;
    screenshot: (page: Page) => Promise<{
      buffer: Buffer;
      geometry: Omit<ScreenshotGeometry, "drift" | "rects">;
    }>;
    signal?: AbortSignal | undefined;
    clock?: (() => number) | undefined;
  },
): Promise<TextSettingsResult> {
  const clock = options.clock ?? (() => performance.now());
  const records: TextSettingObservation[] = [];
  const screenshots: TextSettingsResult["screenshots"] = [];
  let restored = true;
  for (const setting of options.settings) {
    options.signal?.throwIfAborted();
    const started = clock();
    const ms = () => Math.max(0, Math.round(clock() - started));
    let resting: { width: number; height: number } | undefined;
    let tag: Awaited<ReturnType<Page["addStyleTag"]>> | undefined;
    try {
      resting = await scrollSize(page);
      const rootPx = await page.evaluate(() =>
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      );
      if (!Number.isFinite(rootPx) || rootPx <= 0)
        throw new Error("the root font size could not be read");
      tag = await page.addStyleTag({
        content: textSettingCss(setting, rootPx),
      });
      await settle(page, true);
      const observation = await options.observe(page);
      options.signal?.throwIfAborted();
      if (observation === undefined) {
        records.push({
          setting,
          status: "unavailable",
          elapsedMs: ms(),
          reason: "observation returned nothing",
        });
        continue;
      }
      try {
        const captured = await options.screenshot(page);
        const geometry: ScreenshotGeometry = captured.geometry;
        screenshots.push({ setting, screenshot: captured.buffer });
        records.push({
          setting,
          status: "observed",
          elapsedMs: ms(),
          screenshot: TEXT_SETTING_SCREENSHOT[setting],
          observation: { ...observation, screenshot: geometry },
        });
      } catch (error) {
        records.push({
          setting,
          status: "observed",
          elapsedMs: ms(),
          screenshotReason: firstLine(error),
          observation,
        });
      }
    } catch (error) {
      if (options.signal?.aborted) throw error;
      records.push({
        setting,
        status: "unavailable",
        elapsedMs: ms(),
        reason: `${setting} pass failed: ${firstLine(error)}`,
      });
    } finally {
      if (tag !== undefined) {
        const removed = await tag
          .evaluate((element) => (element as Element).remove())
          .then(() => true)
          .catch(() => false);
        await tag.dispose().catch(() => undefined);
        if (!removed) restored = false;
        else if (resting !== undefined) {
          const after = await settle(page, false)
            .then(() => scrollSize(page))
            .catch(() => undefined);
          if (
            after === undefined ||
            Math.abs(after.width - resting.width) > 1 ||
            Math.abs(after.height - resting.height) > 1
          )
            restored = false;
        }
      }
    }
    // The pass's whole wall time, removal included.
    const record = records.at(-1);
    if (record?.setting === setting) record.elapsedMs = ms();
  }
  return { records, screenshots, restored };
}

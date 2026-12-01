import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readBaselineFile } from "../src/baseline/store.js";
import { baselineRecordCommand } from "../src/commands/baseline.js";
import { contractAuthorizer } from "../src/interaction-contract/authorization.js";
import { compareInteractions } from "../src/interaction-contract/compare.js";
import { loadRunTuples } from "../src/review/artifacts.js";
import { validateProject } from "../src/validation.js";
import { baselineProject, storedBaselineRun } from "./baseline-support.js";

test("capture serializes named controls and landmarks through loader and retained baseline", async () => {
  const f = await baselineProject({
    required: [],
    states: ["editor", "removed"],
  });
  try {
    const html = `<!doctype html><html lang="en"><head><title>Contract</title></head><body>
      <header aria-label="Site header"></header><nav aria-label="Primary"></nav><main aria-label="Workspace">
      <button id="save" disabled>Save draft</button><label for="email">Email address</label><input id="email">
      <a href="/help" aria-label="Help link"></a><select aria-label="Category"><option>One</option></select><textarea aria-label="Notes"></textarea><input type="checkbox" aria-label="Agree"><input type="radio" aria-label="Choice"><input type="range" aria-label="Amount"><input type="number" aria-label="Quantity"><input type="search" aria-label="Search terms"><span id="label" hidden>Referenced label</span><button aria-label="Wrong" aria-labelledby="label">Visible</button>
      <div role="switch" aria-label="Notifications" tabindex="0"></div><aside aria-label="Help"></aside>
      <form aria-label="Booking"></form><section aria-label="Details"></section><search aria-label="Search area"></search>
      <div role="region" aria-label="Explicit region"></div><button style="position:absolute;top:2000px">Below fold</button>
      <div hidden><button>Hidden</button></div><div aria-hidden="true"><a href="/">Aria hidden</a></div><div inert><input aria-label="Inert"></div>
      <details><summary>Open details</summary><button>Closed child</button></details>
      <button style="display:none">Not rendered</button><h1>Heading</h1><button></button></main><footer aria-label="Site footer"></footer>
      <textarea placeholder="Draft notes"></textarea><textarea>Typed value</textarea>
      <textarea title="Titled notes" placeholder="Ignored placeholder">Other value</textarea>
      <label for="labelled-notes">Labelled notes</label><textarea id="labelled-notes">Labelled value</textarea>
      <select><option>One</option><option>Two</option></select><select multiple><option>Three</option></select>
      <select title="Titled select"><option>Four</option></select>
      <button id="contents-button" style="display:contents"><span style="color:#eee;background:#fff">Contents draft</span></button>
      <a id="contents-link" href="/draft" style="display:contents"><span>Draft link</span></a>
      <button id="contents-text" style="display:contents">Text draft</button>
      <div style="visibility:hidden"><button id="visible-draft" style="visibility:visible;color:#eee;background:#fff">Visible draft</button><button>Inherited hidden</button></div>
      <div style="display:none"><button style="visibility:visible">Display hidden override</button></div>
      <div aria-hidden="true"><button style="visibility:visible">Aria hidden override</button></div>
      <label for="labelled-draft"><span aria-hidden="true">*</span><span hidden>Hidden</span><span style="display:none">Display hidden</span><span style="visibility:hidden">Invisible</span>Labelled draft</label><input id="labelled-draft">
      <x-actions id="actions"><button slot="action">Slotted action</button><button>Unassigned action</button></x-actions>
      <x-actions hidden></x-actions><x-actions aria-hidden="true"></x-actions><x-actions inert></x-actions>
      <x-actions style="display:none"></x-actions><x-actions style="visibility:hidden"></x-actions>
      <details><summary>Shadow details</summary><x-actions></x-actions></details>
      <script>
        for (const host of document.querySelectorAll('x-actions')) {
          const root = host.attachShadow({mode:'open'});
          root.innerHTML = '<span id="draft-label">Shadow draft</span><button id="draft" aria-labelledby="draft-label" style="color:#eee;background:#fff">Unused text</button><slot name="action"><button>Fallback action</button></slot><x-nested></x-nested>';
          root.querySelector('x-nested').attachShadow({mode:'open'}).innerHTML = '<button><slot>Nested action</slot></button>';
        }
      </script>
      </body></html>`;
    const from = await storedBaselineRun(f.project, "contract", f.commit, [
      { html },
      {
        state: "removed",
        html: html
          .replace('<textarea placeholder="Draft notes"></textarea>', "")
          .replace(
            "<select><option>One</option><option>Two</option></select>",
            "",
          )
          .replace(/<button id="draft"[^>]*>Unused text<\/button>/, "")
          .replace(/<button id="contents-button"[^>]*>.*?<\/button>/, "")
          .replace(/<a id="contents-link"[^>]*>.*?<\/a>/, "")
          .replace(/<button id="contents-text"[^>]*>.*?<\/button>/, "")
          .replace(/<button id="visible-draft"[^>]*>.*?<\/button>/, "")
          .replace('<input id="labelled-draft">', ""),
      },
    ]);
    const validated = await validateProject({
      project: f.project,
      flow: "studio",
    });
    const flow = validated.flows[0]?.flow;
    if (!flow) throw new Error("missing fixture flow");
    const loaded = await loadRunTuples(validated, flow, from);
    const before = loaded.tuples.find((tuple) => tuple.state === "editor");
    if (!before) throw new Error("missing before tuple");
    const inventory = before.observations?.interactionContract;
    expect(inventory?.status).toBe("ran");
    if (inventory?.status !== "ran") throw new Error("inventory unavailable");
    expect(inventory.entries.map((entry) => [entry.role, entry.name])).toEqual(
      expect.arrayContaining([
        ["button", "Save draft"],
        ["link", "Help link"],
        ["combobox", "Category"],
        ["textbox", "Notes"],
        ["checkbox", "Agree"],
        ["radio", "Choice"],
        ["slider", "Amount"],
        ["spinbutton", "Quantity"],
        ["searchbox", "Search terms"],
        ["button", "Open details"],
        ["textbox", "Email address"],
        ["button", "Referenced label"],
        ["switch", "Notifications"],
        ["navigation", "Primary"],
        ["main", "Workspace"],
        ["banner", "Site header"],
        ["contentinfo", "Site footer"],
        ["complementary", "Help"],
        ["form", "Booking"],
        ["region", "Details"],
        ["search", "Search area"],
        ["region", "Explicit region"],
        ["button", "Below fold"],
        ["textbox", "Draft notes"],
        ["textbox", "Titled notes"],
        ["textbox", "Labelled notes"],
        ["combobox", "Titled select"],
        ["button", "Contents draft"],
        ["link", "Draft link"],
        ["button", "Text draft"],
        ["button", "Visible draft"],
        ["textbox", "Labelled draft"],
        ["button", "Shadow draft"],
        ["button", "Slotted action"],
        ["button", "Nested action"],
      ]),
    );
    expect(
      inventory.entries.some((entry) =>
        [
          "Hidden",
          "Aria hidden",
          "Inert",
          "Closed child",
          "Not rendered",
          "Heading",
          "Wrong",
          "Typed value",
          "Other value",
          "Labelled value",
          "Ignored placeholder",
          "One Two",
          "Three",
          "Unassigned action",
          "Fallback action",
          "Unused text",
          "Inherited hidden",
          "Display hidden override",
          "Aria hidden override",
        ].includes(entry.name),
      ),
    ).toBe(false);
    const shadow = inventory.entries.filter(
      (entry) => entry.name === "Shadow draft",
    );
    expect(shadow).toEqual([
      expect.objectContaining({
        selector: "#actions >>> #draft",
        position: expect.stringContaining("#shadow-root/"),
        rect: expect.objectContaining({ width: expect.any(Number) }),
      }),
    ]);
    expect(
      inventory.entries.filter((entry) => entry.name === "Nested action"),
    ).toHaveLength(1);
    for (const selector of [
      "#contents-button",
      "#contents-link",
      "#contents-text",
    ]) {
      const entry = inventory.entries.find(
        (entry) => entry.selector === selector,
      );
      expect(entry?.rect.width).toBeGreaterThan(0);
      expect(entry?.rect.height).toBeGreaterThan(0);
    }
    expect(
      inventory.entries.filter((entry) => entry.name === "Slotted action"),
    ).toHaveLength(1);
    const removed = loaded.tuples.find((tuple) => tuple.state === "removed");
    if (!removed) throw new Error("missing removal tuple");
    const comparison = compareInteractions({
      flow: "studio",
      before: [before],
      after: [{ ...removed, state: "editor" }],
      legacyColorScheme: "light",
    });
    expect(
      comparison.comparisons[0]?.removed.map(({ entry }) => [
        entry.role,
        entry.name,
      ]),
    ).toEqual([
      ["textbox", "Draft notes"],
      ["button", "Contents draft"],
      ["link", "Draft link"],
      ["button", "Text draft"],
      ["button", "Visible draft"],
      ["textbox", "Labelled draft"],
      ["button", "Shadow draft"],
    ]);
    expect(comparison.unjudgedStates).toEqual([
      { flow: "studio", state: "editor" },
    ]);
    // Authorize the actual captured field identity, not a hand-built entry.
    const labelled = comparison.comparisons[0]?.removed.find(
      ({ entry }) => entry.selector === "#labelled-draft",
    )?.entry;
    if (!labelled) throw new Error("missing labelled field removal");
    const spec = join(f.project, "spec.md");
    await writeFile(spec, "## Acceptance criteria\nRemove Labelled draft.\n");
    const bySpec = await contractAuthorizer({
      projectDirectory: f.project,
      spec,
      environment: {},
    });
    expect(bySpec(labelled)).toEqual({ kind: "spec", source: spec });
    await writeFile(
      join(f.project, ".idiom/decisions.jsonl"),
      `${JSON.stringify({
        at: "2026-11-30T12:00:00.000Z",
        commit: f.commit,
        findingId: "contract-removal:labelled-draft",
        fingerprint: "a".repeat(64),
        decision: "contract-removal",
        subject: { role: "textbox", name: "Labelled draft" },
        reason: "The draft workflow is retired",
        actor: "human",
      })}\n`,
    );
    const byDecision = await contractAuthorizer({
      projectDirectory: f.project,
      environment: {},
    });
    expect(byDecision(labelled)).toEqual({
      kind: "decision",
      source: "contract-removal:labelled-draft",
      reason: "The draft workflow is retired",
    });
    expect(
      inventory.entries.find((entry) => entry.name === "Below fold")?.rect.y,
    ).toBe(2000);
    const recorded = await baselineRecordCommand({
      project: f.project,
      flow: "studio",
      from: "contract",
    });
    const retained = await readBaselineFile(recorded.path);
    expect(retained?.records[0]?.tuples[0]?.interactionContract).toEqual(
      inventory,
    );
  } finally {
    await rm(f.project, { recursive: true, force: true });
  }
});

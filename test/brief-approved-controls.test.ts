import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  APPROVED_CONTROLS_HEADER,
  APPROVED_CONTROLS_REMINDER,
  type ApprovedControlCandidate,
  approvedControlMatcher,
  isCoverageLine,
  matchApprovedControls,
  renderApprovedControls,
  ticketPaths,
} from "../src/brief/approved-controls.js";
import { changedFixture } from "./changed-support.js";
import { approvedLooks } from "./support/approved-looks.js";

const book: ApprovedControlCandidate = {
  flow: "booking",
  state: "service-picker",
  target: "Book",
  name: "Book",
  route: "/book",
};
const pay: ApprovedControlCandidate = {
  flow: "booking",
  state: "confirm",
  target: "Pay deposit",
  name: "Pay deposit",
};
const controls = [book, pay];
const matched = (text: string, fileStates = []) =>
  matchApprovedControls({ text, controls, fileStates }).map((m) =>
    m.covered ? `${m.state}:covered` : m.state,
  );

test("matches control names, state ids and routes as whole phrases only", () => {
  expect(matched("Rename the book button to Reserve.")).toEqual([
    "service-picker",
  ]);
  expect(matched("Booking emails get a footer; ebook links too.")).toEqual([]);
  expect(matched("The service picker scrolls badly.")).toEqual([
    "service-picker",
  ]);
  expect(matched("Fix `service-picker` focus.")).toEqual(["service-picker"]);
  expect(matched("Add a toast on /book/ and the PAY DEPOSIT step.")).toEqual([
    "confirm",
    "service-picker",
  ]);
  expect(matched("Redirect /booking to /bookings.")).toEqual([]);
  // A flow holds every state; its id alone is no match.
  expect(matched("Every page in booking needs a skip link.")).toEqual([]);
  expect(
    matched("Refactor the tile.", [
      { flow: "booking", state: "confirm" },
    ] as never),
  ).toEqual(["confirm"]);
});

test("coverage: a line naming the control, a blanket line, or a design link", () => {
  const both = "Change the Book label and the Pay deposit copy.";
  expect(
    matched(`${both}\nKeep the current design of the Book button.`),
  ).toEqual(["confirm", "service-picker:covered"]);
  expect(matched(`${both}\n\n- Keep the current design.`)).toEqual([
    "confirm:covered",
    "service-picker:covered",
  ]);
  expect(matched(`${both}\nDesign: https://www.figma.com/file/x`)).toEqual([
    "confirm:covered",
    "service-picker:covered",
  ]);
  expect(matched(`${both}\n\`\`\`\nkeep the current design\n\`\`\``)).toEqual([
    "confirm",
    "service-picker",
  ]);
  expect(matched(`${both}\n${APPROVED_CONTROLS_REMINDER}`)).toEqual([
    "confirm",
    "service-picker",
  ]);
  expect(isCoverageLine("The look stays unchanged.")).toBe(true);
  expect(isCoverageLine("Mockup: designs/pay.png")).toBe(true);
  expect(isCoverageLine("![pay](pay.png)")).toBe(true);
  expect(isCoverageLine("Design the new flow.")).toBe(false);
});

test("renders only uncovered matches, and nothing when all are covered", () => {
  expect(
    renderApprovedControls([
      { flow: "f", state: "a", control: "One", covered: false },
      { flow: "f", state: "b", control: "Two", covered: true },
    ]),
  ).toEqual([
    APPROVED_CONTROLS_HEADER,
    "- f / a / One",
    APPROVED_CONTROLS_REMINDER,
  ]);
  expect(
    renderApprovedControls([
      { flow: "f", state: "b", control: "Two", covered: true },
    ]),
  ).toEqual([]);
});

test("ticketPaths extracts backticked and bare relative paths, not URLs or versions", () => {
  expect(
    ticketPaths(
      "Edit `src/components/Tile.tsx` and ./app/book/page.tsx, not https://x.com/a/b.png or v1.2.3.",
    ),
  ).toEqual(["src/components/Tile.tsx", "app/book/page.tsx"]);
});

test("the loader maps a named source file to its state through the import graph", async () => {
  const f = await changedFixture({
    "app/r0/page.tsx":
      "import Tile from '../../components/Tile'; export default Tile;",
    "components/Tile.tsx": "export default function Tile() { return null; }",
    "components/Other.tsx": "export default 1",
  });
  try {
    await mkdir(join(f.directory, ".idiom", "approved"), { recursive: true });
    await writeFile(
      join(f.directory, ".idiom", "approved", "site.json"),
      JSON.stringify(
        approvedLooks("site", [
          ["s0", "Reserve a table"],
          ["s1", "Pay deposit"],
        ]),
      ),
    );
    const matcher = await approvedControlMatcher(f.directory);
    expect(
      await matcher?.("Make `components/Tile.tsx` lazy-load its image."),
    ).toEqual([
      { flow: "site", state: "s0", control: "Reserve a table", covered: false },
    ]);
    expect(await matcher?.("Tidy components/Other.tsx.")).toEqual([]);
    expect(await matcher?.("Redirect /r1 to the new page.")).toEqual([
      { flow: "site", state: "s1", control: "Pay deposit", covered: false },
    ]);
  } finally {
    await f.cleanup();
  }
});

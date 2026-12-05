import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  resolveStorageStates,
  SignedOutError,
  STORAGE_STATE_FIX,
  signedOutCheck,
} from "../src/capture/storage-state.js";
import { IdiomError, RunFailure } from "../src/errors.js";
import { EXIT_CODES } from "../src/interface/version.js";
import { invalidConfig } from "../src/preflight.js";
import { flowSchema } from "../src/schemas/flow.js";

const SECRET = "idiom-secret-cookie-7f3a91";
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function project() {
  const directory = await mkdtemp(join(tmpdir(), "idiom-storage-"));
  directories.push(directory);
  await mkdir(join(directory, "playwright/.auth"), { recursive: true });
  return directory;
}

function flow(target: Record<string, unknown>, states?: unknown[]) {
  return flowSchema.parse({
    id: "account",
    title: "Account",
    intent: [],
    setup: [],
    target: { kind: "web", ...target },
    states: states ?? [
      { id: "account", description: "Account", url: "/account", expect: {} },
    ],
  });
}

const now = new Date("2026-12-04T12:00:00Z");
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);

test("a missing storage state is refused like every other config error, with the fix line", async () => {
  const directory = await project();
  const failure = await resolveStorageStates({
    projectDirectory: directory,
    flow: flow({ storageState: "playwright/.auth/user.json" }),
    stateIds: ["account"],
    now,
  }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(RunFailure);
  const config = invalidConfig(new IdiomError("x")) as RunFailure;
  expect(failure).toMatchObject({
    stage: config.stage,
    cause: config.cause,
    hint: STORAGE_STATE_FIX,
    headline:
      "config invalid: flow account: target.storageState: playwright/.auth/user.json not found",
  });
  expect(STORAGE_STATE_FIX).toBe(
    "run your Playwright auth setup (npx playwright test --project setup)",
  );
  expect(EXIT_CODES["run-failure"]).toBe(2);
});

test("stale storage states warn by age without reading the file; per-state overrides resolve", async () => {
  const directory = await project();
  const user = join(directory, "playwright/.auth/user.json");
  const admin = join(directory, "playwright/.auth/admin.json");
  await writeFile(user, JSON.stringify({ cookies: [{ value: SECRET }] }));
  await writeFile(admin, "{}");
  const states = [
    { id: "account", description: "A", url: "/account", expect: {} },
    {
      id: "admin",
      description: "B",
      url: "/admin",
      expect: {},
      storageState: "playwright/.auth/admin.json",
    },
  ];
  const run = (target: Record<string, unknown>) =>
    resolveStorageStates({
      projectDirectory: directory,
      flow: flow({ storageState: "playwright/.auth/user.json", ...target }, [
        ...states,
      ]),
      stateIds: ["account", "admin"],
      now,
    });

  await utimes(user, hoursAgo(25), hoursAgo(25));
  await utimes(admin, hoursAgo(23), hoursAgo(23));
  const stale = await run({});
  expect(stale.byState).toEqual(
    new Map([
      ["account", user],
      ["admin", admin],
    ]),
  );
  expect(stale.warnings).toEqual([
    `Warning: storage state playwright/.auth/user.json is 25 hours old (target.storageStateMaxAgeHours: 24); sessions may have expired — ${STORAGE_STATE_FIX}`,
  ]);
  expect(stale.warnings.join("\n")).not.toContain(SECRET);

  await utimes(user, hoursAgo(2), hoursAgo(2));
  expect((await run({})).warnings).toEqual([]);
  expect((await run({ storageStateMaxAgeHours: 1 })).warnings).toHaveLength(2);
});

test("signedOutCheck matches the login page by origin and path only", () => {
  let current = "http://127.0.0.1:3000/login/?next=/account&token=abc#x";
  const check = signedOutCheck({
    loginUrl: "/login",
    navigationUrl: "http://127.0.0.1:3000/account",
    currentUrl: () => current,
  });
  expect(check).toThrow(SignedOutError);
  expect(check).toThrow(
    `signed out: landed on http://127.0.0.1:3000/login (target.loginUrl); refresh the storage state — ${STORAGE_STATE_FIX}`,
  );
  current = "http://127.0.0.1:3000/account";
  expect(check).not.toThrow();
  current = "http://localhost:3000/login";
  expect(check).not.toThrow();

  current = "https://auth.example.com/login";
  expect(
    signedOutCheck({
      loginUrl: "https://auth.example.com/login",
      navigationUrl: "http://127.0.0.1:3000/account",
      currentUrl: () => current,
    }),
  ).toThrow(SignedOutError);
  for (const loginUrl of [undefined, "/login/"])
    expect(
      signedOutCheck({
        loginUrl,
        navigationUrl: "http://127.0.0.1:3000/login?next=/",
        currentUrl: () => current,
      }),
    ).toBeUndefined();
});

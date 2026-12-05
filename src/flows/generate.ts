import { createHash } from "node:crypto";
import {
  localOrigin,
  selectColorSchemes,
  selectViewports,
} from "../capture/resolve.js";
import { IdiomError } from "../errors.js";
import { flowSchema, routeStateId } from "../schemas/flow.js";
import type { Project } from "../schemas/project.js";
import type { SurfaceKind } from "../schemas/surface-kind.js";
import { openFlowBrowser } from "./browser.js";
import { type Discovery, discoverFlowRoutes } from "./discover.js";
import { detectPlaywrightStorageState } from "./playwright-auth.js";
import { proposeSurfaceKind } from "./surface-kind.js";

export type Generation = {
  content?: string;
  stateCount: number;
  routeCount: number;
  setup: string[];
  todos: string[];
  warnings: string[];
  /**
   * Proposed surface kinds, for confirmation. `content` stays kind-free;
   * `surfaceKinds.content` is the same manifest with the kinds declared.
   */
  surfaceKinds?: SurfaceKindsProposal | undefined;
  /** The Playwright storage state the flow's target loads, when one was found. */
  storageState?: StorageStateProposal | undefined;
};
export type StorageStateProposal = {
  /** Project-relative path, as `playwright.config.*` declares it. */
  path: string;
  /** The config file that declares it. */
  config: string;
  /** Where discovered routes redirected without a session. */
  loginUrl?: string | undefined;
};
export type SurfaceKindsProposal = {
  flow: SurfaceKind;
  states: Array<{
    id: string;
    route: string;
    kind: SurfaceKind;
    reason: string;
  }>;
  content: string;
};
export type GenerateFlow = (options: {
  directory: string;
  project: Project;
  surface?: string | undefined;
}) => Promise<Generation>;

export function constructSiteFlow(
  project: Project,
  discovery: Discovery,
  surface?: string,
  auth?: { path: string; config: string },
): Generation {
  const origin = new URL(project.server.readyUrl).origin;
  const display = (value: string) => value.replaceAll(origin, "");
  discovery = {
    routes: discovery.routes.map((route) => ({
      ...route,
      sources: route.sources.map(display),
      ...(route.setup ? { setup: display(route.setup) } : {}),
      ...(route.reason ? { reason: display(route.reason) } : {}),
    })),
    warnings: discovery.warnings.map(display),
  };
  const surfaces = project.surfaces.map((s) => s.id);
  const selected = surface ?? (surfaces.length === 1 ? surfaces[0] : undefined);
  if (
    (selected !== undefined && !surfaces.includes(selected)) ||
    (surfaces.length > 1 && selected === undefined)
  )
    throw new IdiomError(
      `Flow generation requires --surface <id>; choose from: ${surfaces.join(", ") || "(no declared surfaces)"}`,
    );
  const todos: string[] = [];
  const setup: string[] = [];
  const counts = new Map<string, number>();
  for (const route of discovery.routes)
    counts.set(
      routeStateId(route.route),
      (counts.get(routeStateId(route.route)) ?? 0) + 1,
    );
  const proposals: SurfaceKindsProposal["states"] = [];
  const states = discovery.routes.flatMap((route) => {
    if (!route.path || route.rejected) {
      todos.push(
        `TODO: ${route.route} (${route.sources.join(", ")}): ${route.reason}`,
      );
      return [];
    }
    const base = routeStateId(route.route);
    const id =
      (counts.get(base) ?? 0) > 1
        ? `${base}-${createHash("sha256").update(route.route).digest("hex").slice(0, 10)}`
        : base;
    if (route.setup)
      setup.push(
        auth
          ? `Signed in through target.storageState: ${route.route} redirected to ${route.setup} without a session.`
          : `TODO: requires setup for ${route.route}: redirected to ${route.setup}. Add your authentication/seed command to this flow's setup array before capture.`,
      );
    if (route.reason) todos.push(`Unverified ${route.route}: ${route.reason}`);
    proposals.push({
      id,
      route: route.route,
      ...proposeSurfaceKind({ path: route.path, setup: route.setup }),
    });
    return [
      {
        id,
        description: `${route.route} — ${route.sources.join(", ")}${route.setup ? (auth ? `; signed in (login destination ${route.setup})` : `; TODO: requires setup (login destination ${route.setup})`) : ""}${route.reason ? `; unverified: ${route.reason}` : ""}`,
        url: route.path,
        expect: { status: 200, path: route.expectedPath ?? route.path },
      },
    ];
  });
  if (discovery.routes.length === 0)
    return {
      routeCount: 0,
      stateCount: 0,
      setup,
      todos,
      warnings: discovery.warnings,
    };
  const loginUrl = auth
    ? discovery.routes.find(
        (route) =>
          route.path && !route.rejected && route.setup?.startsWith("/"),
      )?.setup
    : undefined;
  const storageState: StorageStateProposal | undefined = auth && {
    ...auth,
    ...(loginUrl === undefined ? {} : { loginUrl }),
  };
  const raw = {
    id: "site",
    title: "Site routes",
    intent: [
      "Generated route starting point. Add interaction states manually or with learn.",
      ...setup,
      ...todos,
      ...discovery.warnings,
    ],
    target: {
      kind: "web",
      ...(storageState === undefined
        ? {}
        : {
            storageState: storageState.path,
            ...(loginUrl === undefined ? {} : { loginUrl }),
          }),
    },
    setup: [],
    ...(selected === undefined ? {} : { surface: selected }),
    viewports: project.viewports.map((v) => v.name),
    colorSchemes: project.colorSchemes,
    states,
  };
  const parsed = flowSchema.parse(raw);
  selectViewports(project, parsed);
  selectColorSchemes(project, parsed);
  const surfaceKinds = proposeFlowSurfaceKinds(raw, proposals);
  return {
    content: `${JSON.stringify(raw, null, 2)}\n`,
    ...(surfaceKinds === undefined ? {} : { surfaceKinds }),
    ...(storageState === undefined ? {} : { storageState }),
    routeCount: discovery.routes.length,
    stateCount: states.length,
    setup,
    todos,
    warnings: discovery.warnings,
  };
}

/**
 * The flow-level kind is the most common proposal (ties go to `operate`);
 * states whose proposal differs carry their own `surfaceKind`.
 */
function proposeFlowSurfaceKinds(
  raw: { states: Array<Record<string, unknown> & { id: string }> },
  proposals: SurfaceKindsProposal["states"],
): SurfaceKindsProposal | undefined {
  if (proposals.length === 0) return undefined;
  const counts = new Map<SurfaceKind, number>();
  for (const proposal of proposals)
    counts.set(proposal.kind, (counts.get(proposal.kind) ?? 0) + 1);
  const most = Math.max(...counts.values());
  const leaders = [...counts.entries()]
    .filter(([, count]) => count === most)
    .map(([kind]) => kind);
  const flow: SurfaceKind =
    leaders.length === 1 ? (leaders[0] as SurfaceKind) : "operate";
  const byId = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const { states, ...rest } = raw;
  const declared = {
    ...rest,
    surfaceKind: flow,
    states: states.map((state) => {
      const kind = byId.get(state.id)?.kind;
      return kind === undefined || kind === flow
        ? state
        : { ...state, surfaceKind: kind };
    }),
  };
  flowSchema.parse(declared);
  return {
    flow,
    states: proposals,
    content: `${JSON.stringify(declared, null, 2)}\n`,
  };
}

export const generateSiteFlow: GenerateFlow = async ({
  directory,
  project,
  surface,
}) => {
  localOrigin(project.server.readyUrl);
  // Validate surface ownership before starting optional network work.
  constructSiteFlow(project, { routes: [], warnings: [] }, surface);
  const discovery = await discoverFlowRoutes({
    directory,
    readyUrl: project.server.readyUrl,
    exclude: project.coverage?.exclude ?? [],
    open: () => openFlowBrowser(project),
  });
  const auth = await detectPlaywrightStorageState(directory);
  return constructSiteFlow(project, discovery, surface, auth);
};

// src/playwright/reporter.ts
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "fs";
import { dirname, join, relative, sep } from "path";

// src/playwright/discovery-steps.ts
var PASSIVE = /^(?:Navigate to|Go back|Go forward|Reload|Wait for|Set viewport size|Take screenshot|Screenshot|Get |Query|Is |Count|Text content|Inner (?:text|HTML)|Bounding box|Close|Create|Launch|Expect|Attach|Set default)/i;
function isActingStep(step) {
  return step.category === "pw:api" && !PASSIVE.test(step.title);
}
function checkpointNeedsActions(steps, isCheckpoint) {
  const out = [];
  let acted = false;
  const walk = (list) => {
    for (const step of list) {
      if (isCheckpoint(step)) {
        if (step.category === "test.step") walk(step.steps);
        out.push({ step, acted });
        continue;
      }
      if (isActingStep(step)) acted = true;
      walk(step.steps);
    }
  };
  walk(steps);
  return out;
}

// src/playwright/env.ts
var DISCOVER_ENV = "IDIOM_PLAYWRIGHT_DISCOVER";
var CAPTURE_ENV = "IDIOM_PLAYWRIGHT_CAPTURE";
var LIST_ENV = "IDIOM_PLAYWRIGHT_LIST";
var CHECKPOINT_ATTACHMENT = "idiom-checkpoint";

// src/playwright/reporter.ts
var canonical = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
var isCheckpointStep = (step) => step.category === "test.step" || step.category === "expect" && /toHaveScreenshot|toPassIdiom/.test(step.title);
var escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function testGrep(test) {
  const tags = test.tags.length === 0 ? "" : `(?: (?:${test.tags.map(escapeRegex).join("|")}))*`;
  return `(?:^| )${test.titlePath().slice(2).map(escapeRegex).join(`${tags} `)}${tags}$`;
}
function firstLine(text) {
  if (text === void 0) return void 0;
  const plain = text.replace(/\u001b\[[0-9;]*m/g, "");
  return plain.split("\n").find((line) => line.trim() !== "")?.trim();
}
var IdiomReporter = class {
  #configDir = "";
  #projects = [];
  #checkpoints = [];
  #skipped = [];
  #failures = [];
  #capture;
  printsToStdio() {
    return false;
  }
  onBegin(config, suite) {
    this.#configDir = canonical(
      config.configFile === void 0 ? config.rootDir : dirname(config.configFile)
    );
    this.#projects = config.projects.map((project) => project.name);
    const list = process.env[LIST_ENV];
    if (list !== void 0 && list !== "") {
      const tests = suite.allTests().map((test) => ({
        id: test.id,
        file: this.#relative(test.location.file),
        line: test.location.line,
        title: test.title,
        project: test.parent.project()?.name ?? "",
        grep: testGrep(test)
      }));
      const listing = { configDir: this.#configDir, tests };
      writeFileSync(list, JSON.stringify(listing));
    }
  }
  #relative(file) {
    return relative(this.#configDir, canonical(file)).split(sep).join("/");
  }
  onTestEnd(test, result) {
    const error = firstLine(result.error?.message);
    if (result.status === "failed" || result.status === "timedOut")
      this.#failures.push({
        test: test.titlePath().filter(Boolean).join(" \u203A "),
        error: error ?? result.status
      });
    if (process.env[CAPTURE_ENV]) {
      const outcome = {
        status: result.status,
        ...error === void 0 ? {} : { error }
      };
      if (this.#capture === void 0 || outcome.error !== void 0)
        this.#capture = outcome;
      return;
    }
    if (!process.env[DISCOVER_ENV]) return;
    const records = /* @__PURE__ */ new Map();
    const attachments = [
      ...result.attachments,
      ...collectStepAttachments(result.steps)
    ];
    for (const attachment of attachments) {
      if (attachment.name !== CHECKPOINT_ATTACHMENT) continue;
      const body = attachment.body?.toString("utf8");
      if (body === void 0) continue;
      try {
        const record = JSON.parse(body);
        records.set(
          key(record.site.file, record.site.line, record.occurrence),
          record
        );
      } catch {
      }
    }
    const counts = /* @__PURE__ */ new Map();
    const testTitle = test.title;
    const seen = /* @__PURE__ */ new Set();
    for (const { step, acted } of checkpointNeedsActions(
      result.steps,
      isCheckpointStep
    )) {
      const location = step.location;
      if (location === void 0) continue;
      const file = canonical(location.file);
      const site = `${file}:${location.line}`;
      const occurrence = counts.get(site) ?? 0;
      counts.set(site, occurrence + 1);
      if (occurrence > 0) continue;
      const record = records.get(key(file, location.line, occurrence));
      if (record === void 0 || record.url === null) {
        this.#skipped.push({
          file: this.#relative(file),
          line: location.line,
          test: testTitle,
          title: step.title,
          reason: record === void 0 ? "uninstrumented" : "no-page"
        });
        continue;
      }
      const at = record.site;
      const id = `${at.file}:${at.line}:${record.project}`;
      if (seen.has(id)) continue;
      seen.add(id);
      this.#checkpoints.push({
        ...record,
        file: this.#relative(at.file),
        line: at.line,
        testTitle,
        test: `${this.#relative(test.location.file)}:${test.location.line}`,
        testPath: test.titlePath().slice(3),
        testId: test.id,
        needsActions: acted || record.storageState
      });
    }
  }
  onEnd(_result) {
    const capture = process.env[CAPTURE_ENV];
    if (capture) {
      const request = JSON.parse(
        readFileSync(capture, "utf8")
      );
      mkdirSync(request.out, { recursive: true });
      writeFileSync(
        join(request.out, "report.json"),
        JSON.stringify(this.#capture ?? { status: "not-run" })
      );
      return;
    }
    const directory = process.env[DISCOVER_ENV];
    if (!directory) return;
    const discovery = {
      version: 1,
      configDir: this.#configDir,
      projects: this.#projects,
      checkpoints: this.#checkpoints,
      skipped: this.#skipped,
      failures: this.#failures
    };
    writeFileSync(join(directory, "discovery.json"), JSON.stringify(discovery));
    process.stdout.write(
      `Idiom found ${this.#checkpoints.length} checkpoint${this.#checkpoints.length === 1 ? "" : "s"}.
`
    );
  }
};
function key(file, line, occurrence) {
  return `${file}:${line}#${occurrence}`;
}
function collectStepAttachments(steps) {
  const out = [];
  for (const step of steps) {
    const own = step.attachments;
    if (own !== void 0) out.push(...own);
    out.push(...collectStepAttachments(step.steps));
  }
  return out;
}
export {
  IdiomReporter as default
};

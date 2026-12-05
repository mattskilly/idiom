import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { readGit } from "../changed/git.js";
import { resolveActor } from "../decisions/actor.js";
import { appendIntentDecisions } from "../decisions/log.js";
import { IdiomError } from "../errors.js";
import { jsonPayload } from "../interface/version.js";
import { atomicWrite } from "../learn/write.js";
import { resolveProjectArgument } from "../project.js";
import type { IntentDecision } from "../schemas/decision.js";
import { parseReply } from "../start/answers.js";
import { learnStartFacts } from "../start/facts.js";
import { planInterview } from "../start/questions.js";
import {
  renderDesign,
  renderProduct,
  replaceManaged,
} from "../start/render.js";

export type StartDependencies = {
  reply?: (() => Promise<string>) | undefined;
  isTTY?: boolean | undefined;
  now?: (() => Date) | undefined;
  actor?: import("../decisions/actor.js").Actor | undefined;
};
export type StartOptions = {
  project?: string | undefined;
  cwd?: string | undefined;
  json?: boolean | undefined;
  answers?: string | undefined;
  dependencies?: StartDependencies | undefined;
  write?: ((message: string) => void) | undefined;
};
const revisionLine =
  'Design intent is already recorded. To revise, answer by number; "all recommended" keeps every recorded answer.';
async function terminalReply(): Promise<string> {
  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines: string[] = [];
  try {
    for await (const line of reader) {
      if (!line.trim()) break;
      lines.push(line);
    }
  } finally {
    reader.close();
  }
  return lines.join("\n");
}
export async function startCommand(options: StartOptions = {}) {
  const projectDirectory = resolveProjectArgument(options.project, options.cwd);
  const learned = await learnStartFacts(projectDirectory);
  const plan = planInterview(learned);
  const write = options.write ?? (() => undefined);
  const interview = {
    status: plan.status,
    docs: {
      product: learned.docs.product.state,
      design: learned.docs.design.state,
    },
    facts: plan.facts,
    questions: plan.questions,
    reply:
      plan.status === "existing"
        ? "Existing documents already state the design intent; preserved without changes."
        : `${plan.status === "recorded" ? `${revisionLine}\n` : ""}Reply "all recommended", or answer by number, for example "3: calm, exact, quiet".`,
    next:
      plan.status === "existing"
        ? "idiom init"
        : "idiom start --answers <file>",
  };
  const humanInterview = () => {
    write("Learned");
    for (const fact of plan.facts)
      write(`${fact.label}: ${fact.value} (${fact.source})`);
    if (plan.questions.length) write("\nQuestions");
    for (const q of plan.questions)
      write(
        `${q.number}. ${q.question}\n   Recommended: ${q.recommended} (${q.why})`,
      );
    write(interview.reply);
  };
  let reply: string | undefined;
  if (options.answers) {
    try {
      reply = await readFile(
        resolve(options.cwd ?? process.cwd(), options.answers),
        "utf8",
      );
    } catch {
      throw new IdiomError(`cannot read start answers file ${options.answers}`);
    }
  } else if (
    !options.json &&
    (options.dependencies?.isTTY ?? process.stdin.isTTY) &&
    plan.questions.length
  ) {
    humanInterview();
    write("Enter your reply, then a blank line:");
    reply = await (options.dependencies?.reply ?? terminalReply)();
  }
  if (reply === undefined || plan.status === "existing") {
    if (options.json) write(jsonPayload(interview));
    else humanInterview();
    return interview;
  }
  // Validate the complete reply before touching any output file.
  const answers = parseReply(reply, plan.questions);
  const values = { ...plan.resolved };
  for (const answer of answers)
    values[answer.id] = {
      value: answer.answer,
      source: `idiom start answer ${answer.number} (${answer.id})`,
    };
  const rendered = {
    product: renderProduct(learned, values),
    design: renderDesign(learned, values),
  };
  const written: string[] = [],
    unchanged: string[] = [],
    preserved: string[] = [];
  const commit = await readGit(projectDirectory, ["rev-parse", "HEAD"]).then(
    (s) => s.trim(),
    () => "unknown",
  );
  const actor = await resolveActor({
    projectDirectory,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.dependencies?.actor
      ? { actor: options.dependencies.actor }
      : {}),
  });
  const records: IntentDecision[] = [];
  for (const answer of answers) {
    const fingerprint = createHash("sha256")
      .update(`idiom-intent-v1\0${answer.id}\0${answer.answer}`)
      .digest("hex");
    if (learned.recorded.get(answer.id)?.fingerprint === fingerprint) continue;
    records.push({
      at: (options.dependencies?.now?.() ?? new Date()).toISOString(),
      commit,
      findingId: `intent:${answer.id}`,
      fingerprint,
      decision: "intent",
      subject: {
        question: answer.id,
        prompt: plan.questions.find((q) => q.id === answer.id)?.question ?? "",
        number: answer.number,
        answer: answer.answer,
        source: answer.source,
      },
      ...actor,
    });
  }
  for (const key of ["product", "design"] as const) {
    const doc = learned.docs[key];
    if (doc.state === "edited") {
      preserved.push(doc.path);
      continue;
    }
    const content =
      doc.state === "managed"
        ? replaceManaged(doc.content ?? "", rendered[key])
        : rendered[key];
    if (content === doc.content) unchanged.push(doc.path);
    else {
      await atomicWrite(join(projectDirectory, doc.path), content);
      written.push(doc.path);
    }
  }
  await mkdir(join(projectDirectory, ".idiom"), { recursive: true });
  if (records.length) await appendIntentDecisions(projectDirectory, records);
  const next = ["Commit PRODUCT.md, DESIGN.md and .idiom/decisions.jsonl."];
  if (
    !(await stat(join(projectDirectory, ".idiom/project.json")).catch(
      () => undefined,
    ))
  )
    next.push("idiom init");
  if (learned.signals.tokenSources.length) next.push("idiom system --learn");
  const report = {
    status:
      written.length || records.length
        ? ("written" as const)
        : ("unchanged" as const),
    written,
    unchanged,
    preserved,
    decisions: { path: ".idiom/decisions.jsonl", recorded: records.length },
    answers,
    next,
  };
  if (options.json) write(jsonPayload(report));
  else {
    for (const [label, paths] of [
      ["Written", written],
      ["Unchanged", unchanged],
      ["Preserved", preserved],
    ] as const)
      if (paths.length) write(`${label}: ${paths.join(", ")}`);
    write(
      `Recorded ${records.length} intent answers in .idiom/decisions.jsonl.`,
    );
    for (const line of next) write(line);
  }
  return report;
}

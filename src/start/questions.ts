import type { StartLearned } from "./facts.js";

export type QuestionId =
  | "audience"
  | "job"
  | "feel"
  | "density"
  | "references"
  | "anti-references"
  | "brand"
  | "accessibility"
  | "themes";
export type LearnedFact = {
  id: string;
  label: string;
  value: string;
  source: string;
  answers?: QuestionId;
};
export type ResolvedValue = { value: string; source: string };
export type IntentValues = Partial<Record<QuestionId, ResolvedValue>>;
export type Question = {
  number: number;
  id: QuestionId;
  question: string;
  recommended: string;
  why: string;
  recorded?: true;
};
type CatalogEntry = {
  id: QuestionId;
  doc: "product" | "design";
  prompt: string;
  recommend: (learned: StartLearned) => { answer: string; why: string };
};
const fallback = (answer: string) => ({
  answer,
  why: "no signal in the repository; a common default",
});
export const questionCatalog: readonly CatalogEntry[] = [
  {
    id: "audience",
    doc: "product",
    prompt: "Who is this for, and what situation are they in?",
    recommend: ({ signals }) =>
      signals.description || signals.readmeExcerpt
        ? {
            answer: `People who need ${signals.description || signals.readmeExcerpt}`,
            why: signals.description
              ? "package.json description"
              : signals.readmeSource,
          }
        : fallback("People using this product to complete its main task"),
  },
  {
    id: "job",
    doc: "product",
    prompt:
      "What outcome do they come for, and what must be obvious in the first seconds?",
    recommend: ({ signals }) =>
      signals.readmeExcerpt || signals.description
        ? {
            answer: signals.readmeExcerpt || signals.description,
            why: signals.readmeExcerpt
              ? signals.readmeSource
              : "package.json description",
          }
        : fallback(
            "Complete the main task; make the next action and its outcome obvious",
          ),
  },
  {
    id: "feel",
    doc: "design",
    prompt: "How should it feel, in three words?",
    recommend: ({ signals }) =>
      signals.surfaceKind
        ? {
            answer:
              signals.surfaceKind === "operate"
                ? "Clear, precise, calm"
                : signals.surfaceKind === "read"
                  ? "Quiet, readable, focused"
                  : "Confident, welcoming, clear",
            why: `${signals.routeSource}: proposed ${signals.surfaceKind} surfaces`,
          }
        : fallback("Clear, calm, focused"),
  },
  {
    id: "density",
    doc: "design",
    prompt: "Should the layout be compact, balanced or spacious?",
    recommend: ({ signals }) =>
      signals.surfaceKind
        ? {
            answer: signals.surfaceKind === "operate" ? "Compact" : "Spacious",
            why: `${signals.routeSource}: proposed ${signals.surfaceKind} surfaces`,
          }
        : fallback("Balanced"),
  },
  {
    id: "references",
    doc: "design",
    prompt:
      "Which products or links should we emulate, and why? Use name | URL | why for links.",
    recommend: () => fallback("None yet"),
  },
  {
    id: "anti-references",
    doc: "design",
    prompt: "What should we avoid, and why?",
    recommend: () => fallback("None yet"),
  },
  {
    id: "brand",
    doc: "design",
    prompt: "Which colors, type, logo or voice constraints must not change?",
    recommend: ({ signals }) =>
      signals.brand
        ? { answer: signals.brand, why: signals.tokenSources.join(", ") }
        : fallback("None yet"),
  },
  {
    id: "accessibility",
    doc: "design",
    prompt: "What accessibility target should the product meet?",
    recommend: () => fallback("WCAG 2.2 AA"),
  },
  {
    id: "themes",
    doc: "design",
    prompt: "Should it support light, dark or both themes?",
    recommend: () => fallback("Light only"),
  },
];

/** Human-owned documents, recorded answers, learned answers, then recommendations. */
export function planInterview(learned: StartLearned) {
  const facts = learned.facts.map(
    ({ answers: _answers, ...fact }) => ({ ...fact }) as LearnedFact,
  );
  const questions: Question[] = [];
  const resolved: IntentValues = {};
  for (const entry of questionCatalog) {
    if (learned.docs[entry.doc].state === "edited") {
      facts.push({
        id: `existing-${entry.id}`,
        label: entry.prompt,
        value: `${learned.docs[entry.doc].path} already states this`,
        source: learned.docs[entry.doc].path,
        answers: entry.id,
      });
      continue;
    }
    const recorded = learned.recorded.get(entry.id);
    const fact = learned.answeredBy[entry.id];
    if (!recorded && fact) {
      const listed = facts.find((candidate) => candidate.id === fact.id);
      if (listed) listed.answers = entry.id;
      else facts.push({ ...fact, answers: entry.id });
      resolved[entry.id] = { value: fact.value, source: fact.source };
      continue;
    }
    const recommendation = entry.recommend(learned);
    questions.push({
      number: questions.length + 1,
      id: entry.id,
      question: entry.prompt,
      recommended: recorded?.subject.answer ?? recommendation.answer,
      why: recorded
        ? `.idiom/decisions.jsonl: recorded answer to ${entry.id}`
        : recommendation.why,
      ...(recorded ? { recorded: true as const } : {}),
    });
  }
  const status =
    questions.length === 0
      ? ("existing" as const)
      : learned.recorded.size
        ? ("recorded" as const)
        : ("new" as const);
  return { status, facts, questions, resolved };
}

import { IdiomError } from "../errors.js";
import type { Question, QuestionId } from "./questions.js";

export type IntentAnswer = {
  number: number;
  id: QuestionId;
  answer: string;
  source: "answered" | "recommended";
};

export function parseReply(
  text: string,
  questions: readonly Question[],
): IntentAnswer[] {
  const supplied = new Map<QuestionId, string>();
  let all = false;
  const put = (key: string, value: unknown) => {
    const question = /^\d+$/.test(key)
      ? questions.find((q) => q.number === Number(key))
      : questions.find((q) => q.id === key);
    if (!question) throw new IdiomError(`unknown start question ${key}`);
    if (typeof value !== "string" || !value.trim())
      throw new IdiomError(`empty answer for question ${question.number}`);
    supplied.set(question.id, value.trim());
  };
  if (text.trim().startsWith("{")) {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new IdiomError("invalid JSON in start answers");
    }
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new IdiomError("start answers must be a JSON object");
    const object = data as Record<string, unknown>;
    if (Object.keys(object).some((key) => key !== "all" && key !== "answers"))
      throw new IdiomError("start answers accepts only all and answers");
    if (object.all !== undefined && object.all !== "recommended")
      throw new IdiomError('all must be "recommended"');
    all = object.all === "recommended";
    if (object.answers !== undefined) {
      if (
        !object.answers ||
        typeof object.answers !== "object" ||
        Array.isArray(object.answers)
      )
        throw new IdiomError(
          "answers must be an object keyed by question number or id",
        );
      for (const [key, value] of Object.entries(object.answers))
        put(key, value);
    }
  } else {
    let current: string | undefined;
    let lines: string[] = [];
    const flush = () => {
      if (current !== undefined) put(current, lines.join("\n"));
      current = undefined;
      lines = [];
    };
    for (const line of text.split(/\r?\n/)) {
      if (/^all recommended$/i.test(line.trim())) {
        flush();
        all = true;
        continue;
      }
      const match = /^\s*(\d+)\s*[:.)]\s*(.*)$/.exec(line);
      if (match) {
        flush();
        current = match[1];
        lines = [match[2] ?? ""];
      } else if (current !== undefined) lines.push(line);
      else if (line.trim())
        throw new IdiomError(
          'reply with numbered answers or "all recommended"',
        );
    }
    flush();
  }
  const missing = questions.filter((q) => !supplied.has(q.id));
  if (!all && missing.length)
    throw new IdiomError(
      `unanswered start questions: ${missing.map((q) => q.number).join(", ")}; answer them or add "all recommended"`,
    );
  return questions.map((q) => ({
    number: q.number,
    id: q.id,
    answer: supplied.get(q.id) ?? q.recommended,
    source: supplied.has(q.id) ? "answered" : "recommended",
  }));
}

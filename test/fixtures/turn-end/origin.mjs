// Stands in for `idiom turn-end`: logs the origin it was given, prints TURN_END_STUB.
import { appendFileSync } from "node:fs";

if (process.env.TURN_END_LOG)
  appendFileSync(
    process.env.TURN_END_LOG,
    `${JSON.stringify(process.env.IDIOM_TURN_END_ORIGIN ?? null)}\n`,
  );
process.stdout.write(process.env.TURN_END_STUB ?? "");

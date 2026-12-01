// Stands in for `idiom turn-end`: logs its argv, prints TURN_END_STUB.
import { appendFileSync } from "node:fs";

if (process.env.TURN_END_LOG)
  appendFileSync(
    process.env.TURN_END_LOG,
    `${JSON.stringify(process.argv.slice(2))}\n`,
  );
process.stdout.write(process.env.TURN_END_STUB ?? "");

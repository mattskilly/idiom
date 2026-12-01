// Never answers: records its PID and sleeps past any hook deadline.
// With TURN_END_IGNORE_TERM set it also ignores SIGTERM, so only SIGKILL stops it.
import { appendFileSync } from "node:fs";

if (process.env.TURN_END_IGNORE_TERM) process.on("SIGTERM", () => {});
if (process.env.TURN_END_LOG)
  appendFileSync(process.env.TURN_END_LOG, `${process.pid}\n`);
setTimeout(() => {}, 60_000);

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

// Runs once in the Vitest main process. Autobuild wiring reads `ab --version`
// for a project with no pinned version, and what it finds decides whether any
// 1.x writer runs. Without this, the suite would follow the host's Autobuild.
// A stub `ab` first on PATH answers only `--version`; every other command
// goes to the next `ab` on PATH, as before. Workers and the CLI processes they
// spawn inherit it. Tests that need another version inject one, or write a
// node_modules/@defrex/autobuild manifest, which is read first.
export default function setup() {
  // The stub is a shell script, and the suite does not run on Windows.
  if (process.platform === "win32") return;
  const directory = mkdtempSync(join(tmpdir(), "idiom-autobuild-version-"));
  const stub = join(directory, "ab");
  writeFileSync(
    stub,
    `#!/bin/sh
if [ "$#" -eq 1 ] && [ "$1" = "--version" ]; then
  printf 'autobuild 1.11.1\\nplugin API 1.11.0\\n'
  exit 0
fi
rest=
old_ifs=$IFS
IFS=:
for entry in $PATH; do
  [ "$entry" = '${directory}' ] || rest="\${rest:+$rest:}$entry"
done
IFS=$old_ifs
PATH=$rest
export PATH
command -v ab >/dev/null 2>&1 || exit 127
exec ab "$@"
`,
  );
  chmodSync(stub, 0o755);
  const previous = process.env.PATH;
  process.env.PATH = previous
    ? `${directory}${delimiter}${previous}`
    : directory;
  return () => {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
    rmSync(directory, { recursive: true, force: true });
  };
}

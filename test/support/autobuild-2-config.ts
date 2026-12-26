/** The shape `ab init --shared` writes on Autobuild 2.1.1. */
export const AUTOBUILD_2_CONFIG = `base_branch = "main"

[director]
mode = "local"
runner = "claude"

[runtime]
max_concurrent_turns = 4

[ui]
tui = true

[verify]
commands = []

[roles.default]
runner = "claude"

[roles.plan-reviewer]
runner = "codex"

[roles.code-reviewer]
runner = "codex"
`;

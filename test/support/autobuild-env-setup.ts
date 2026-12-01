// Inside an Autobuild 1.10+ verify step the `test` check itself receives
// AB_VERIFY_BASE (and every 1.1+ session sets AB_CONTEXT_DIR). Without this
// scrub, gate and context-path tests would silently change base or inputs
// inside builds while passing locally. Tests that need them inject their own.
delete process.env.AB_VERIFY_BASE;
delete process.env.AB_CONTEXT_DIR;

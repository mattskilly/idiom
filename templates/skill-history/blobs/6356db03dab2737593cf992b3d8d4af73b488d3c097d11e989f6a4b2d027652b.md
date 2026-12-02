# Idiom: verify

Read for `verify <flow> <ticket-or-spec>` and for verifying a requested repair.

## Verify mode

When `$ARGUMENTS` is `verify <flow> <ticket-or-spec>`, run exactly:

`idiom verify <flow> --spec <ticket-or-spec>`

Report the verdict and evidence paths. Do not repair anything yourself.

## Ownership

Verify mode owns verification only; fix-plan hands repairs to the caller only when requested.

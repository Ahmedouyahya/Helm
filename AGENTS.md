# Helm repository rules

## Writing

- Never use em dashes (U+2014). They read as AI-generated copy. Use a comma, colon, parentheses, or a plain hyphen.
- Keep UI copy in sentence case, plain words, no exclamation marks.
- Prefer concrete nouns over marketing language.

## Code

- Run `npm run verify` before claiming a change works. It runs typecheck, unit tests, build and E2E.
- The extension talks to the bridge over a local WebSocket. Keep the protocol in `packages/shared/src/protocol.ts` and the tool catalogue in `packages/shared/src/tools.ts` as the source of truth.
- Regenerate docs after tool schema changes: `node scripts/gen-tool-docs.mjs`.
- Keep every tool call visible in Activity and stoppable. Never add a hidden automation path.

## Git

- Do not add Claude or Anthropic attribution to commits or pull requests. The user owns every commit.

# Contributing

Thanks for taking the time to help.

## Setup

```bash
pnpm install
pnpm build:lib   # the demo and its type checks use the library's built output
pnpm dev         # demo at http://localhost:3000
```

## Before opening a pull request

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test:coverage
pnpm build && pnpm e2e
```

CI runs the same steps. Coverage thresholds are enforced for the library.

## Guidelines

- **Tests first for behaviour changes.** Stream bugs are usually about timing, so prefer
  deterministic tests with fake timers and the mock transport in
  `packages/stream-kit/test/helpers.ts` over real delays.
- **Keep the core framework-agnostic.** Nothing in `src/core` or `src/transports` may
  import React.
- **No runtime dependencies** in `react-stream-kit`.
- **Conventional Commits** (`feat(core): …`, `fix(react): …`, `docs: …`).
- **User-facing library changes need a changeset:** run `pnpm changeset`.
- **UI changes to the demo** should keep its accessibility behaviour: live regions,
  keyboard navigation, and text labels for every status.

## Reporting bugs

Please include the transport you use, what the server sends (a short SSE transcript helps),
and the sequence of `status` events you saw (`manager.on('status', console.log)`).

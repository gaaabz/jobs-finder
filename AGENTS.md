# jobs-finder

Single-user desktop app (Electron) to discover, score and track job opportunities. A pipeline discovers postings, normalizes and deduplicates them, and scores each 0-100 against the user's profile with an LLM. Product in `PRODUCT.md`, visual spec in `DESIGN.md`.

## Commands

| Command | What it does |
|---|---|
| `pnpm install` | install workspace dependencies |
| `pnpm verify` | Biome check and type check |
| `pnpm lint:fix` | Biome check with fixes |
| `pnpm --filter dashboard test` | dashboard tests |
| `pnpm --filter harness test` | harness tests |
| `pnpm --filter @jobs-finder/database test` | database tests |
| `pnpm desktop:dev` | the app in development, with hot reload and its own local database |
| `pnpm desktop:build`, then `pnpm desktop:package` | build the app (package alone does not rebuild) |
| `pnpm desktop:installer` | Windows installer from the packaged app |
| `pnpm desktop:test` / `pnpm desktop:smoke` | test the app / check the packaged app starts |
| `pnpm db:generate` | Prisma client |

## Layout

| Path | What lives there |
|---|---|
| `apps/desktop` | Electron shell: local database, dashboard server and harness process |
| `apps/dashboard` | Next.js 16 interface shown inside Electron (React 19, Tailwind 4, shadcn) |
| `apps/harness` | tsx worker: sources, pipeline, scoring |
| `packages/database` | Prisma schema, migrations, generated client (`@jobs-finder/database`) |

The `apps/dashboard/lib/*/actions.ts` files are the seam between data and interface: components import them and never query the database.

Read `apps/dashboard/AGENTS.md` before writing Next.js code.

## Rules

- Migrations: create them with `pnpm --filter @jobs-finder/database exec prisma migrate dev --create-only`. Never edit one that was already released: the app checks their checksums and refuses to start.
- Work on `dev` and open a PR to `main`. Merge it with a merge commit, so both branches keep the same history.
- Every push to `main` runs `.github/workflows/release.yml`: it tests, builds the Windows installer and publishes a release. The version is the major and minor of `apps/desktop/package.json` plus the run number.
- Conventional Commits in English. Each change lands with its tests and docs.
- Never commit `.env` files, CVs or profile data.

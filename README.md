# Jobs Finder

A desktop app that finds job postings, scores each one from 0 to 100 against your profile, and tells you why. You watch the work happen in a live 3D factory where every posting is a package.

![The Job Factory, with sample data](docs/job-factory.png)

## What it does

- **Searches six sources:** LinkedIn (public pages), Somewhere, Get on Board, company boards (Greenhouse, Lever, Ashby), Howdy and Strider. LinkedIn and Somewhere are on by default.
- **Scores with your own AI CLI:** Claude Code, Codex, OpenCode or Grok, using the account you already have. Every score comes with its reasons.
- **Builds one CV per position:** Frontend, Full Stack, Backend, Mobile, DevOps, QA, Data or AI Engineer, only when your CV supports it. It reorders and trims your own lines and never invents text.
- **Searches on its own (off by default):** pick the days and times. It can keep running next to the clock, start with Windows and tell you when there are new good jobs.
- **Filters what you do not want:** companies, locations, roles and technologies.
- **Helps you apply (off by default):** finds and fills in the form on the company site (never through LinkedIn or Indeed buttons) in a browser inside the app, asks you what it does not know, and lets you review the first form of each kind.
- **Keeps your data on your computer:** an embedded PostgreSQL database, with no account and no Jobs Finder server. You can delete it by parts or all at once.

## Download

**[Download for Windows](https://github.com/gaaabz/jobs-finder/releases/latest/download/Jobs-Finder-Setup.exe)** (64-bit)

You also need one AI CLI installed and signed in: Claude Code, Codex, OpenCode or Grok.

The installer is not signed yet, so Windows may show a warning: choose **More info**, then **Run anyway**. Each [release](https://github.com/gaaabz/jobs-finder/releases) includes a SHA-256 file to check the download. When there is a new version, the app shows an **Update** button at the top: click it to download, then restart to install. Your data stays. Version 0.1.9 and older do not have the button: install the new version over them.

## Build it yourself

You need Node.js 22 or newer, pnpm 12, and one AI CLI installed and signed in.

```bash
git clone https://github.com/gaaabz/jobs-finder.git
cd jobs-finder
pnpm install
pnpm desktop:build
pnpm desktop:package
```

Open `apps/desktop/release/Jobs Finder-<platform>-<arch>/`, choose a model, upload your CV and press **Start searching**.

To work on the code, run `pnpm db:generate` once and then `pnpm desktop:dev`.

## Before you use it

- **Privacy:** your CV and the postings are sent to the AI provider you choose. When you apply, your answers go to that company.
- **Usage limits:** scoring uses your own AI plan.
- **Site terms:** the app reads public job pages automatically. Some sites, LinkedIn among them, restrict automated access. Check their terms: you are responsible for how you use it. This project is not affiliated with any of these sites.
- **Status:** only Windows x64 has been tested. Scoring has been tested with Claude Code; Codex and OpenCode are less tested, and Grok has not been tested with a signed-in account.

## Project layout

| Path | What it holds |
|---|---|
| `apps/desktop` | Electron shell, local database and app windows ([details](apps/desktop/README.md)) |
| `apps/dashboard` | Interface: Next.js, React, Tailwind and Three.js |
| `apps/harness` | Sources, pipeline, scoring and applications |
| `packages/database` | Prisma schema, migrations and shared types |

See [PRODUCT.md](PRODUCT.md) for the product decisions and [DESIGN.md](DESIGN.md) for the visual ones.

## Checks

```bash
pnpm verify
pnpm --filter dashboard test
pnpm --filter harness test
pnpm --filter @jobs-finder/database test
pnpm desktop:test
```

## License and credit

[Apache License 2.0](LICENSE). You may use, change and share it, also commercially. If you share it or a version of it, keep the license and the credits in [NOTICE](NOTICE).

Created by [gaaabz](https://gaaabz.dev).

<div align="center">

<img src="apps/dashboard/app/icon.svg" alt="" width="88" height="88">

# Jobs Finder

**Stop reading job posts. Read the ten that fit you.**

A desktop app that searches job boards, scores every posting from 0 to 100 against your CV and tells you why.<br>
It uses the AI plan you already have, and your database stays on your computer.

[![Latest release](https://img.shields.io/github/v/release/gaaabz/jobs-finder?label=release&color=22d3ee&labelColor=0b1020)](https://github.com/gaaabz/jobs-finder/releases/latest)
[![Windows x64](https://img.shields.io/badge/Windows-x64-60a5fa?labelColor=0b1020)](https://github.com/gaaabz/jobs-finder/releases/latest/download/Jobs-Finder-Setup.exe)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache_2.0-34d399?labelColor=0b1020)](LICENSE)

### [⬇ Download for Windows](https://github.com/gaaabz/jobs-finder/releases/latest/download/Jobs-Finder-Setup.exe)

[Features](#features) · [Get started](#get-started) · [How it works](#how-it-works) · [Privacy](#privacy-and-limits) · [Build it](#build-it-yourself)

</div>

![The Job Factory: postings move on belts from six sources to AI scoring, then to Good Jobs or Rejected](docs/job-factory.png)

<p align="center"><sub>The Job Factory. Every package is a posting on its way through the app. The screenshots use made-up jobs.</sub></p>

## Every score comes with its reasons

A number alone is not enough to decide. Open any job, from the factory or from the list, to see how it scored on skills, experience, remote work and salary, which of your skills match, and what is missing.

![A job open next to the list, with its score breakdown, matching skills and missing skills](docs/job-detail.png)

## Features

| Feature | What it does |
|---|---|
| 🔎 **Six sources, one list** | LinkedIn (public pages), Somewhere, Get on Board, Howdy, Strider and company boards on Greenhouse, Lever and Ashby. |
| 🧠 **Your own AI** | Scores with Claude Code, Codex, OpenCode or Grok, using the account you are already signed in to. |
| 📄 **One CV per position** | Frontend, Full Stack, Backend, Mobile, DevOps, QA, Data or AI Engineer, when your CV supports it. It reorders and trims your own lines and never invents text. |
| ⏰ **Searches by itself** | Pick days and times. It can keep running next to the clock, start with Windows and tell you when there are new good jobs. *Off by default.* |
| ✍️ **Help with applications** | Fills in the form on the company site, in a browser inside the app. It asks what it does not know and shows you the first form of each kind before sending. *Off by default.* |
| 🚫 **Your filters** | Leave out companies, locations, roles and technologies you do not want. |
| 🏭 **A factory you can watch** | A live 3D floor shows where each posting is: found, queued, being scored, good or rejected. |
| 🔒 **Local data** | A PostgreSQL database inside the app. No Jobs Finder account and no Jobs Finder server. |

## Get started

**You need** 64-bit Windows and one AI CLI installed and signed in: [Claude Code](https://github.com/anthropics/claude-code), [Codex](https://github.com/openai/codex), [OpenCode](https://github.com/anomalyco/opencode) or Grok.

1. **Install.** [Download the installer](https://github.com/gaaabz/jobs-finder/releases/latest/download/Jobs-Finder-Setup.exe) and open it.
2. **Choose a model.** The app lists the ones your AI CLI offers.
3. **Upload your CV** as PDF, DOCX or HTML. In about a minute you get your profile and one CV per position.
4. **Press Start searching** and watch the first packages arrive.

> [!NOTE]
> The installer is not signed yet, so Windows may show a warning. Choose **More info**, then **Run anyway**. Each [release](https://github.com/gaaabz/jobs-finder/releases) includes a SHA-256 file to check the download.

### Updates

When there is a new version, an **Update** button appears at the top. Click it to download, then restart to install. Your data stays. To see your version or check right away, open **Settings > App updates**.

Version 0.1.9 and older do not have the button: install the new version over them.

## How it works

```mermaid
flowchart LR
  S["Six sources"] --> D["Read details<br>and apply filters"]
  D --> Q["Queue"]
  CV["Your CV<br>and profile"] --> AI
  Q --> AI["AI scoring<br>0 to 100"]
  AI --> R{"70 or more?"}
  R -- Yes --> G["Good Jobs"]
  R -- No --> X["Rejected"]
  G --> A["Apply or discard"]
```

- **You set the bar.** 70 is the default score for a good job. Change it in Settings.
- **The right CV for each job.** Each posting is scored with the version of your CV that fits it best.
- **Nothing disappears.** Rejected jobs stay, with the reason, until you delete them.
- **Unknown stays unknown.** If a posting does not give a salary, the app does not guess one.

## Privacy and limits

- **What leaves your computer:** your CV and the postings go to the AI provider you choose. When you apply, your answers go to that company.
- **What stays:** everything the app saves. You can delete it by parts or all at once in **Settings > Your data**.
- **Usage:** scoring counts against your own AI plan.
- **Site terms:** the app reads public job pages automatically. Some sites, LinkedIn among them, restrict automated access. Check their terms: you are responsible for how you use it. This project is not affiliated with any of these sites.
- **Status:** only Windows x64 has been tested. Scoring has been tested with Claude Code; Codex and OpenCode are less tested, and Grok has not been tested with a signed-in account.

## Build it yourself

You need Node.js 22 or newer, pnpm 12, and one AI CLI installed and signed in.

```bash
git clone https://github.com/gaaabz/jobs-finder.git
cd jobs-finder
pnpm install
pnpm desktop:build
pnpm desktop:package
```

Then open the app in `apps/desktop/release/Jobs Finder-<platform>-<arch>/`. A copy built this way does not update itself.

To work on the code with hot reload and a separate database:

```bash
pnpm db:generate
pnpm desktop:dev
```

<details>
<summary><b>Project layout</b></summary>

| Path | What it holds |
|---|---|
| `apps/desktop` | Electron shell, local database and app windows ([details](apps/desktop/README.md)) |
| `apps/dashboard` | Interface: Next.js, React, Tailwind and Three.js |
| `apps/harness` | Sources, pipeline, scoring and applications |
| `packages/database` | Prisma schema, migrations and shared types |

See [PRODUCT.md](PRODUCT.md) for the product decisions and [DESIGN.md](DESIGN.md) for the visual ones.

</details>

<details>
<summary><b>Checks</b></summary>

```bash
pnpm verify
pnpm --filter dashboard test
pnpm --filter harness test
pnpm --filter @jobs-finder/database test
pnpm desktop:test
```

</details>

## License and credit

[Apache License 2.0](LICENSE). You may use, change and share it, also commercially. If you share it or a version of it, keep the license and the credits in [NOTICE](NOTICE).

Created by [gaaabz](https://gaaabz.dev).

# Jobs Finder desktop

Electron app that runs the whole of Jobs Finder on your own device: the dashboard, the search pipeline, a local PostgreSQL database and scoring through the Claude Code, Codex, OpenCode or Grok command you already have installed.

## Quick path

1. `pnpm install` (this also downloads the Electron binary, see [Installation](#installation)).
2. `pnpm desktop:build`, then `pnpm desktop:package`.
3. Start `apps/desktop/release/Jobs Finder-<platform>-<arch>/` (`Jobs Finder.exe` on Windows).
4. Choose the AI model, upload your CV and press **Start searching**.

## Installation

| Requirement | Detail |
|---|---|
| Node.js | 22 or newer |
| pnpm | 12 (`packageManager` in the root `package.json`) |
| Electron binary | Downloaded by the `electron` package's postinstall during `pnpm install`. `electron: true` is already in `allowBuilds` in `pnpm-workspace.yaml`, so pnpm runs it. It needs network access once to the Electron release host (or your `ELECTRON_MIRROR`). |
| Electron binary skipped | If it is missing (install ran with scripts disabled, or no network), run `pnpm --filter desktop exec node node_modules/electron/install.js`. |
| Packaging download | `pnpm desktop:package` fetches the Electron zip for the host platform (cached afterwards). |
| Database engine | `@embedded-postgres/<platform>` for the host only; pnpm installs just the one that matches your OS and CPU. |
| AI CLI | `claude` (Claude Code), `codex` (Codex), `opencode` (OpenCode) or `grok` (Grok, signed in with `grok login`) on your `PATH`, already signed in. None is installed by this project. |

## Commands

Run from the repository root.

| Command | What it does |
|---|---|
| `pnpm desktop:build` | Next.js standalone build, esbuild bundles for Electron main and harness, filtered staging into `apps/desktop/stage/app`. |
| `pnpm desktop:package` | Packages the staged app for the host platform and architecture into `apps/desktop/release/`. No installer, signing or publishing. |
| `pnpm desktop:installer` | Builds `Jobs-Finder-Setup.exe` from the packaged app into `apps/desktop/release/installer/`. Windows only, not signed. |
| `pnpm desktop:smoke` | Launches the packaged app with a temporary `--user-data-dir` and checks window, token, isolation, database, harness and clean exit. |
| `pnpm --filter desktop smoke --stage` | Same smoke check against the staged app, using the installed Electron. |
| `pnpm desktop:dev` | Opens Electron with Next.js in development (HMR), the local embedded database, the harness and the preload. No build, staging or packaging. |
| `pnpm desktop:dev:smoke` | Runs a synthetic dev smoke in temporary data: checks startup, token guard, local database, harness, preload and a live HMR edit, then shuts down cleanly. |
| `pnpm desktop:test` | Unit tests plus the packaged first-run test (skipped when nothing is packaged). |
| `pnpm --filter desktop typecheck` | Type check of `apps/desktop`. |

`stage/` and `release/` are git-ignored. A packaged folder is about 520 MB because the runtime modules and PostgreSQL binaries ship as real files, without asar.

## Development mode

`pnpm desktop:dev` starts Electron, the local PostgreSQL cluster, `next dev` and the harness from the workspace sources. Bundles for the main process, preload and harness are written once to git-ignored `apps/desktop/dist/dev`; edits under `apps/dashboard` reload through Next.js HMR without `pnpm desktop:build`, staging or `pnpm desktop:package`. Changes to `apps/desktop/src` need restarting the command.

Dev uses its own git-ignored data folder, `apps/desktop/dist/dev-user-data`, not the packaged app's user data. Pass `--user-data-dir=<path>` to use another one (`pnpm desktop:dev -- --user-data-dir=<path>`). The window loads from the exact loopback origin; the HTTP token guard, sandboxed renderer and shutdown order are the same as the packaged app. Next dev listens only on `127.0.0.1`; its HMR socket shares that loopback origin and bypasses the HTTP token proxy, so it is exposed only on the local host. `apps/dashboard/next-env.d.ts` and `apps/dashboard/AGENTS.md` are restored after the dev command exits; `.next/` is left in place.

`pnpm desktop:dev:smoke` builds the dev bundles, launches the real dev app with temporary user data and home/CLI folders (no existing database, no credentials, no provider calls), verifies the token guard, local database, harness and preload, edits an existing client component temporarily (restored byte-for-byte) to confirm the page updates through Next dev without manual navigation or repackaging, then closes the window and checks clean exit, port and PostgreSQL shutdown.

## First run and onboarding

The database starts empty. The first start creates the PostgreSQL cluster and applies every migration, which takes several seconds; the window opens once the server is ready.

The app opens on the Job Factory as the fixed local user, with no sign-up or login. The factory is the only screen; everything else opens as a panel over it. While there is no profile, the setup panel opens first:

1. **Model**: pick an installed CLI, one of the models it lists and, if it has one, the effort. Change it later from the control strip or Settings; the star keeps a model in **Favorites**.
2. **CV**: upload your CV as it is today (PDF, DOCX or UTF-8 HTML, 5 MB). The chosen model fills in your profile and builds one CV per position. It takes about a minute.
3. **Search**: confirm position, location, date and the work modes you accept, then **Start searching**.

Closing the panel leaves the factory usable; **Add your CV** in the top bar reopens it. The profile can also be filled in by hand.

## CVs by position

The app builds up to five versions of the uploaded CV: Frontend, Full Stack, Backend, Mobile, DevOps, QA, Data or AI Engineer, and only those your CV supports. The panel says why the others are missing.

| Rule | Detail |
|---|---|
| No invented text | The model returns line numbers of your CV, never text. Each version reorders skills and achievements and leaves some out. |
| Only generated line | The title under your name: the position, with the seniority your own title states. |
| What was left out | Listed under each version. |
| Export | **PDF** (US Letter) or **HTML**, saved where you choose. |
| No tailoring per posting | A posting never changes a CV. |

Use a text PDF, not a scan. For DOCX, only the main document body is read. Uploading another CV rebuilds the versions; changes to an existing profile are shown for you to accept.

### Which CV scores a job

1. The CV you chose for that job in its detail panel, then the one you fixed for every job in **Your CV and profile**.
2. With **Best match**, the title decides when it names one position: React, Vue or front-end is Frontend; React with Node, or full stack, is Full Stack.
3. Otherwise the model compares the description with your CVs and picks one before scoring.

The detail panel shows the CV used and why. **Score again with** repeats the score with another one.

## Search settings

Everything about searching is in one panel: **Search settings**, in the top bar.

| Section | What you set |
|---|---|
| Where to search | One card per source: on or off, what it looks for and, for ATS boards, the companies. |
| Excluded companies | Companies whose jobs are never saved, for every source. |
| Automatic searches | When the app searches by itself. |

Saving a search of a source that is off turns it on. At least one source stays on.

These open the same panel, most of them at the right place:

- **Sources** in the control strip, which also turns each source on or off.
- The name of a source in the factory.
- **Next 08:00** in the control strip.
- **Settings → Searches** and **Search history**.

## Automatic searches

**Search settings → Automatic searches** runs your saved searches by itself. Add as many schedules as you need, up to 20. The next search shows in the control strip as **Next 08:00**.

Each schedule has its own options:

| Option | Behavior |
|---|---|
| Source | All the sources that are on, or only one. |
| Days and times | Any days, up to 24 times a day, in the computer's local time. **Once a day**, **Every 6 hours**, **Every 3 hours** and **Every hour** only fill in the times. |
| Catch up on missed searches | If the app was closed at one or more of those times, it searches once when it opens. When off, a search more than 10 minutes late is skipped, unless it was waiting for another search. |

What happens to a scheduled search in these cases:

| Case | Behavior |
|---|---|
| Two schedules at the same time | They run one after the other. A search of all sources goes first and counts for the schedules of a single source. |
| Search paused | That search is skipped, not saved for later. |
| Search already done | A search of the same source, or of all of them, that runs or ends after the scheduled time counts as that search. |

These options apply to all of them:

| Option | Behavior |
|---|---|
| Tell me when there are new good jobs | One Windows notification when searching and scoring finish, only if the window is not in front. Works for manual searches too. |
| Keep running when I close the window | Closing the window hides the app next to the clock. Right-click the icon and press **Quit** to stop it. Off by default, Windows only. |
| Start with Windows | Opens the app hidden when you sign in. Needs the option above and the installed app; uninstalling removes it. |

The app only searches while it is running, and new jobs use your AI plan.

## How application forms are filled in

There is no list of buttons per site. The app reads each page the way assistive technology does, so the same code works on sites it has never seen.

| Part of the page | How it is handled |
|---|---|
| Fields | Text, dates, lists (native and custom), radio buttons, checkboxes, lookups that search while you type, file inputs and drop zones. |
| Buttons | Known names first ("Next", "Submit application", "Enviar solicitud"), preferring the ones inside the form. When none matches, the AI model picks the button that moves the form forward, and you always review before it is pressed. |
| What it remembers | For each site you approved: the clicks that open the form and the questions left blank. Your answers are reused everywhere. |
| Accounts | When a site asks you to sign in, the application waits. Sign in in the page and press Continue; the job opens again by itself. |
| Hidden pages | Chromium stops drawing pages nobody is looking at, and some forms wait for that to load. `src/apply-frames.ts` stands in for the missing frames. |

## Easy Apply on LinkedIn

A job that only accepts Easy Apply is filled in inside the LinkedIn dialog, in the browser of the app. Sign in to LinkedIn there once.

| Case | Behavior |
|---|---|
| Order | One at a time. The next one starts when the one before it is sent, stopped or fails, also while it waits for your answer. Applications on company sites keep going meanwhile. |
| Restart | The queue is kept when the app closes. |
| First one | You review every step. Later ones are sent alone only when every answer is known. |
| Your CV | It is uploaded each time, named after you and the company, and the app checks that LinkedIn selected it. If not, it asks you. |
| Contact details | The ones LinkedIn already has are kept. |
| "Follow company" and "Top choice" | Never ticked; "Follow" is unticked. |
| Daily limit | When LinkedIn says you reached it, the queue waits and tries again every three hours. |

LinkedIn restricts automated activity and can limit an account for it. You are responsible for how you use it.

## When scoring stops by itself

| Reason | What happens |
|---|---|
| Your AI plan has no usage left | Scoring waits 15 minutes and tries again. |
| Three calls in a row fail | Scoring waits 5 minutes and tries again. |

The control strip says why, when it tries again, and links to **Settings**. Choosing another model ends the wait. Waiting jobs keep their place.

## The factory and CPU use

The 3D factory is almost all of the CPU the app uses, so it draws only while you look at it.

| Situation | What the factory does |
|---|---|
| The window has focus | Moves at 30 frames per second |
| Another window has focus, a panel is open, or the List tab is open | Stops. Searching and scoring go on |
| You come back | Shows every job where it is now, without replaying what happened |
| The computer has no graphics card, or Windows does not offer it to the app | The app opens in the List tab. The Factory tab works, but slowly and with high CPU use |

## Settings

### AI model

| Item | Behavior |
|---|---|
| Models | Asked to each installed CLI when the panel opens, and kept for 10 minutes. **Check again** asks now. Nothing is hard-coded: a model your CLI or account does not list is not offered. |
| Choice | Provider, model and, when the model supports it, effort. **CLI default** omits the model flag. |
| CV reading | Uses the same choice unless **Read my CV with a different model** is checked. |
| When it applies | New calls use the saved choice; calls in progress finish unchanged. |
| Other providers | Adds any CLI that reads a prompt on stdin and prints JSON. |

### Data exposure

The CLI runs on your device and uses your account with the selected provider. Reading a CV sends its text to the chosen provider. Scoring sends the posting, your profile and the CV for that position; when the title is not enough to pick one, all your position CVs are sent to compare them. Nothing goes to a Jobs Finder server.

| Guard | Detail |
|---|---|
| Child environment | Allowlist only (system, home, temp, locale, proxy, `CODEX_HOME`, `GROK_HOME`, `CLAUDE_CONFIG_DIR`). API keys and tokens in your shell are not passed on. |
| Execution | No shell, prompt on stdin, 600 s timeout per call, a temporary working directory removed after each call, no tools for Claude Code, OpenCode or Grok. |
| Codex | Runs with a temporary `CODEX_HOME`, so it does not load your `AGENTS.md`, skills or `config.toml`. It holds a copy of the sign-in without the refresh token, so a call can never rotate your session; when the session is about to expire, `codex debug models` renews it in your real folder first. Read-only sandbox, ephemeral run, shell, exec, browser, plugins, apps and analytics disabled. Verified against a loopback fake endpoint: no non-loopback connection was attempted. |
| OpenCode | Runs a private server with a temporary configuration that keeps only your provider and model settings, so it does not load your `AGENTS.md`, skills, plugins or MCP servers. Every tool is denied. Providers that need a plugin from your configuration do not work here. Checked against a loopback fake endpoint. |
| Grok | Runs with an empty temporary home that is removed after each call, so it does not load your rules, skills, hooks, MCP servers or `config.toml`, and keeps no session. Only the sign-in in `auth.json` is reused. Each call also makes Grok's own session-title request, which includes the prompt. Checked against a loopback fake endpoint. |
| Local services | Dashboard and database listen on `127.0.0.1` only. Every request to the dashboard needs a per-launch token that only the Electron window adds. |

## Public sources

Only sources reachable without a login or browser session are included. There is no password vault.

| Source | Default |
|---|---|
| LinkedIn (guest) | On |
| Somewhere | On |
| Get on Board, ATS boards, Howdy | Off |
| Strider | Off, opt-in |

Strider reads the public listing at `https://www.onstrider.com/jobs`, with no credentials or cookies, and refuses any URL outside that origin. To enable it:

1. Open **Search settings → Strider** and, if you want, enter comma-separated keywords.
2. Press **Save and turn on**, then **Run search**.

The source choice and saved searches live in the local database; both survive restarts.

## Local storage

Everything lives in the Electron user data folder, `Jobs Finder` under the platform's app-data directory (for example `%APPDATA%\Jobs Finder` on Windows). Pass `--user-data-dir=<path>` to use another one.

| Path under user data | Content |
|---|---|
| `database/cluster/` | PostgreSQL 18 data directory. |
| `database/credentials.json` | Generated database role and password, plain text, readable only by your OS account. |
| `cv-library/` | Uploaded originals and their extracted text. Not encrypted. |
| `desktop-settings.json` | Shared AI provider, model and effort plus the optional CV override. |
| `Partitions/apply/` | Sessions of the sites you signed in to while applying. Cookies are encrypted by the operating system for your account; the rest of what sites store there is not. Passwords are never read or saved by the app. |
| `background.json` | Whether the app keeps running when the window closes. |

The database listens on a random loopback port with `scram-sha-256`; no `.env` file and no `DATABASE_URL` from your environment is read.

## Shutdown

Closing the window (or **Quit** next to the clock, when the app keeps running in the background), `SIGINT` or `SIGTERM` stops everything in order: the harness (up to 15 s to finish, then a forced kill), the dashboard server (5 s), then PostgreSQL with a fast stop. A failing step does not skip the next ones. If the app crashed, the next start stops the leftover PostgreSQL process. Only one instance runs per user data folder; a second launch shows the first window.

## Updates

The installed app looks for a newer GitHub release 15 seconds after it starts and then every hour. If there is one, the top bar shows **Update to x.y.z**. Nothing is downloaded until you click. **Settings > App updates** shows the installed version and has **Check for updates** to look right away; it says if you have the latest version or if the check failed.

| Step | What happens |
|---|---|
| Update to x.y.z | Downloads the installer into `%LOCALAPPDATA%\jobs-finder-updater` and checks its SHA-512 against the release's `latest.yml`. |
| Restart to update | Stops the harness, the server and PostgreSQL, then runs the installer, which opens the new version. It waits if an application is being sent. |

A failed automatic check stays silent until the next one. Dev and unpacked builds never look for updates, and Settings says so: the app only does it when its uninstaller is next to it.

Installing always points the Start menu shortcut at the installed app. Electron rewrites that shortcut to open the running copy when it sets up Windows notifications, so an unpacked build shows none.

## Native builds

Each platform builds on its own host: pnpm installs the `@embedded-postgres/*` package of that host, and `pnpm desktop:package` rejects `--platform` or `--arch` values other than the host's.

| Platform | Status |
|---|---|
| Windows x64 | Built, packaged, smoke-tested and covered by the first-run test. |
| macOS, Linux | Configured, never run. Linux needs a display for the smoke check and cannot run PostgreSQL as root. |

## Limitations

- Only the Windows x64 package has been exercised; macOS and Linux paths are untested.
- No code signing. Only the installed Windows app updates itself. The installer is for Windows x64 only.
- No sources that need a login or a browser session.
- Real CV reading and scoring were exercised with Claude Code only. Codex and OpenCode were checked for their model lists. Grok was checked against a loopback fake endpoint, not with a signed-in account.
- LinkedIn's guest pages answer HTTP 429 often; the app waits and retries, so a page of 10 takes about 45 seconds.
- Only LinkedIn, Somewhere and Strider jobs are checked again to see if they closed.
- `credentials.json` is not encrypted.

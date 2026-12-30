# Product

## Platform

Desktop (Electron).

## Users

One user: the person running the job search. There is no second role, no team, no
sharing, and no accounts. Every screen belongs to the same person, and that person is also
the operator of the system — they trigger runs, tune the profile, and read the results.

The job being done: decide which of several hundred scraped postings are worth applying
to, and keep track of which ones were acted on. The deciding is the hard part. The
tracking exists because a decision you cannot remember making is a decision you have to
make again.

## Product Purpose

A pipeline discovers job postings on LinkedIn, Somewhere, Get on Board, company boards
(Greenhouse, Lever, Ashby), Howdy and Strider, normalizes and deduplicates them, and scores each one 0-100 against the user's profile using an LLM. This dashboard is
the control plane over that pipeline: it shows what was found, why each posting scored
what it did, and lets the user move a posting through applied or dismissed.

It can also apply for the user on company sites and through LinkedIn Easy Apply, one Easy Apply at a
time: it fills in the form in a browser inside the app,
asks the user to check the first one of each kind, and remembers the approved answers and steps.

The Job Factory is the only screen: profile, settings and search history open as panels over
it. Setup is three steps (model, CV, search). Every posting is a package that visibly travels
through the real pipeline (search, detail fetch, queue, scoring, routing) as it happens,
so the user watches the work instead of waiting for a list to refresh.

The user chooses the positions they want, and the uploaded CV becomes one CV for each of them
that it supports, using only its own lines and the skills the user adds. A skill can be added from
any job that asks for it: into the CV, optionally with a line about where it was used, or only saved.
After a new CV is uploaded, the app asks about the saved skills that CV does not show. Each job is scored with the one that fits. CVs are never adapted to a single posting.

Everything about searching lives in one panel, Search settings: sources, what each looks for, excluded
companies and automatic searches. The control strip, the factory, Settings and the search history link
to the right part of it.

Searches can run by themselves on as many schedules as the user needs (up to 20). Each has its own
days, times, source and optional catch-up for when the app was closed. There are none until the user
adds one, and running in the background is off until the user turns it on.

Success is the user finding a small number of genuinely relevant openings in Good Jobs,
with enough context to decide without opening ten tabs.

## Positioning

The score is the product. Anyone can list scraped jobs; the reason this exists is that
each row carries a verdict and an explanation produced against a real candidate profile.
Measured effect: with an empty profile, 0 of 27 postings passed. With the profile filled
in, 14 of 48 passed. Same postings, same model.

## Constraints

- **The database is the contract between planes.** The dashboard never invokes the
  scoring CLI or spawns processes. To trigger work it inserts an `ExecutionRun` row with
  status `QUEUED`; a separate harness process claims it. A run only searches: cards go to
  `ScrapeQueue`, and always-on harness workers fetch details and score, independently of
  runs. Pausing scoring and choosing sources are `AppSettings` the harness reads. Each schedule
  is a `SearchSchedule` row: the harness queues the `ExecutionRun` when its time comes. When scoring
  stops by itself, the harness writes until when and why, and the dashboard shows it.
- **Scoring costs real subscription quota.** A verdict is expensive and cannot be
  cheaply reproduced, which is why nothing in the system silently discards one.
- **Deduplication flags, it never merges.** A false merge deletes an opportunity with no
  trace. Postings sharing a company and title across cities carry
  `potentialDuplicateOfId` and stay separate rows; presenting them as one is the UI's
  job, not the database's.
- **A field that could not be parsed is null, never a guess.** Salary, work mode and
  seniority are frequently unknown. The UI has to show absence honestly rather than
  implying a value.
- Single user, so Server Components reading Prisma directly are sufficient. No API layer
  between planes.

## Terminology

- **Job** — one real opportunity. The canonical row.
- **JobPosting** — one appearance of that job on one source. A job listed on two boards
  is one Job with two JobPostings.
- **JobScore** — an append-only verdict: score, decision, reason, category, and which
  model and prompt version produced it. Re-scoring inserts a new row.
- **New** — not a status. It is `viewedAt IS NULL`: postings not opened yet.
- **REJECTED vs DISMISSED** — REJECTED is the AI's call, DISMISSED is the user's. Keeping
  them distinct is what makes it possible to tell a miscalibrated scorer from a user who
  simply changed their mind. A DISMISSED job can be restored to Good Jobs and may carry an
  optional reason, which is only stored: it never changes a score.

## Usage context

Two active modes, plus searches that run by themselves. Watching: the user starts a search and follows packages through the factory,
pausing scoring when quota matters. Deciding: the user opens packages in Good Jobs (or
the List tab to compare), reads the description and the scorer's reasoning in the
drawer, and applies or discards. The scorer's reasoning must be reachable in place.

## Accessibility

The factory and its panels are dark only. Nothing may encode meaning in
colour alone — statuses and score bands need a text or shape carrier as well.

# Design

## The world

The Job Factory: a live 3D floor where every posting is a package travelling through the
pipeline, with the person's decisions made in panels laid over it.

The app opens on `/`, a full-viewport dark scene (Three.js) with glass panels on top. The
floor shows where work is right now; the drawer and the List tab are where a verdict is
read and acted on. Code lives in `apps/dashboard/components/factory/`.

## The floor

Left to right, one belt network:

1. **Incoming** — one building per source, each with an emissive
   strip in its own colour. A source switched off keeps its tunnel, labelled
   `LinkedIn · off`.
2. **Analysis** — the detail fetch. Cards waiting for details rest on the intake pad.
3. **Queue** bay.
4. **AI Scoring** — 1 to 8 machines, set in Settings. With one machine it sits on the main
   belt. From two up, the belt splits orthogonally into one lane per machine: a
   perpendicular distributor, 90° T junctions, straight lanes, and a collector into the
   router feed. Lane corners are built like the floor's loop corners. Machines alternate
   along their lanes so none hides another. Each machine is labelled `Loading…`,
   `Waiting`, or `Idle` (paused).
5. **Router** — sends a package to the **Good Jobs** bay (score at or above the
   threshold) or the **Rejected** bin.
6. **Applications** dock — applied jobs.

Packages move only on belts. A camera bar (Overview plus one entry per station) focuses
the view; drag rotates, scroll zooms, clicking a package opens its detail.

## Palette

| Role | Value |
| --- | --- |
| Ground | `#0B1020`, under `radial-gradient(120% 90% at 50% 45%, #111a2e, #0B1020 70%)`; scene fog in the same colour |
| Panel | `rgba(13,18,32,.78)` (HUD) to `.94–.96` (drawer, popovers), 1px `rgba(148,163,184,.13–.2)` border, `backdrop-blur` 8–14px. Labels on the floor: `.92`, no blur, because they sit over a canvas that redraws |
| Text | `#E6EAF2`; muted `#94A3B8`; dim `#8B93A7`; faint `#5B6478` |
| Good / passed | `#34D399` |
| Analysis, applications counter, live stages | `#38BDF8` |
| AI scoring | `#A78BFA` (light `#C4B5FD`) |
| Warning, paused, missing skills, retry | `#F5B84B` |
| Rejected, discard, errors | `#F87171` |
| Applied | `#7DD3FC` |
| Discarded | `#64748B` |
| Source tunnels | LinkedIn `#60A5FA`, Somewhere `#2DD4BF` |

Score colour is relative to the threshold: green at or above it, amber within 12 points
below, red further down.

Glow is the emphasis device, used sparingly: emissive belt edges and station lights,
glow sprites on the router and on packages entering Good Jobs, a halo dot on the live
indicator, and a green glow under the APPLY button. The renderer uses ACES filmic tone
mapping.

## Type

- **Geist** for the interface; **Geist Mono** for numbers, kickers, timestamps and
  salaries. Both via `next/font` (`fonts.ts`), exposed as `--font-geist-sans` and
  `--font-geist-mono`.
- Sizes go from 9.5 to 20px: 9.5px mono kickers and field labels
  (tracking .12–.14em, uppercase), 11–13.5px body, 14–15px headings, 20px drawer title.
  HUD figures use 22px, the scoring-machine score readout 34px.

## The score

The score is the product. It appears as `88% MATCH` on the drawer header chip, `Match 88%`
on the package tooltip, and as an animated count-up on the scoring machine (instant under
reduced motion). Unscored is `—`, never zero.

The drawer shows, for a settled job: the score; the CV used, why, and a way to score again
with another; a breakdown of Skills, Experience,
Remote and Salary as bars with mono percentages (absent axes are omitted; none present
reads "No breakdown for this score"); matching skills (green, ✓) and missing or weak
skills (amber, –, each with a + to add it to the user's CV); an AI SUMMARY panel in violet; and
the job description with its own paragraphs and lists. Actions follow status: DISCARD and
APPLY for good matches, APPLY ANYWAY for rejected ones, RESTORE for discarded ones, and a locked
line otherwise.

## Absence is content

Unknown fields say so: `Salary not stated`, `Company not stated`, `Not stated` for
seniority, work mode, and posted date. A job without a verdict says "This job has no AI
verdict yet."; one still in scoring says the summary will appear after AI Scoring.

## Colour never alone

Every state carries a word. Statuses read `Incoming`, `Analyzing`, `In line`, `Queued`,
`AI scoring`, `Routing`, `Queued · scoring retry`, `Good match`, `Rejected`, `Applied`,
`Discarded`. Pipeline segments, feed lines and camera entries pair their colour dot with a
label; a source that is off says so; the live indicator always
states `Searching`, `Stopping search`, `Search queued`, `Search stopped`,
`Processing queue`, `Scoring on hold`, or `Factory idle`, plus `connecting…` / `reconnecting…`.

## Shell

- **Mark**: a JF monogram, the J and F sharing one stroke, with the short arm of the F as a cyan
  square. Drawn on a 16-unit grid. Sources: `apps/dashboard/app/icon.svg` and `apps/desktop/assets/icon.ico`.
- **Top bar**: mark, Factory | List tabs, today's counters, **Search settings**, **Run search** /
  **Stop search**, and icon links (with tooltips) to the panels.
- **Control strip**: live indicator, Search and Scoring with their pause action, the AI model
  in use (opens the model picker) and the **Sources** popover: a switch per source (the last one on
  cannot be turned off) and a link to what it looks for. Without a profile, one notice replaces the
  Scoring control. With automatic searches on, **Next 08:00** follows Search and opens them. When
  scoring stops by itself, an amber notice says why, when it tries again, and links to Settings.
- **Model picker**: the same popover in the control strip, Settings and setup. A rail on the left
  has Favorites and one icon per provider, the middle lists the models with a search over all
  providers, and the right sets the effort when the model has one. Arrow keys move between the
  three. A choice saves at once, except in setup, where **Continue** confirms it.
- **Search settings** (`/searches`): the only place where searches are set up. One card per source,
  then excluded companies, then one card per automatic search. A closed card shows a checkbox and a
  one-line summary; opening it shows the fields. What a source looks for has a **Save** button;
  everything else saves at once. `?open=LINKEDIN` or `?open=automatic` opens the panel at that place.
- **Settings** (`/settings`): one section at a time, chosen in a rail on the left with an icon and
  a name: AI model, Scoring, Searches, App updates, Your data. Below 640px the rail wraps on
  top. The panel keeps its height when the section changes, and unsaved text stays.
- **Panels** (`FactoryPanel`): every other route (`/welcome`, `/profile`, `/runs`,
  `/searches`, `/settings`) is a dialog over the mounted factory, 640px or 960px wide, scrolling inside.
  Closing returns to `/`. There are no pages outside the factory.
- **HUD** (left): one Pipeline card with the bar, its legend and today's average. **Activity**
  feed (bottom left) with timestamped, toned lines. No counter appears twice.
- Station labels move up when they would overlap. Package titles show on hover, or zoomed in.
- **Job drawer** (right, 384px), closed with Esc.
- **List tab**: a filterable, sortable table (score, salary, date; filters for score,
  work mode, seniority, source, status, date) that opens the same drawer. **Discarded** jobs
  show only under their own filter, never in All, with a Restore button.
- Toasts confirm actions and surface errors; failed actions roll back. The discard toast stays
  10 seconds with **Undo** and optional reason chips; everything else needs no answer.

## Motion

Packages travel the belts continuously; a scoring machine dims while scoring is paused and
it is idle.
The factory draws only when someone can see it move: 30 frames per second with the window
focused, and the full rate of the screen while dragging, zooming or changing the view. Without
focus, under a panel or in the List tab it stops on its last frame. When it comes back, every
package is already where its job is now: nothing is replayed or sped up.
Without a graphics card the app opens in the List tab, and the factory draws 5 frames per second.
Endless animations use only `opacity` and `transform`.
Spinners turn once per second and stop under reduced motion.
Under `prefers-reduced-motion: reduce`, packages appear in place, travel and fades
complete instantly, dwells shorten, camera moves snap, and score count-ups show the final
value.

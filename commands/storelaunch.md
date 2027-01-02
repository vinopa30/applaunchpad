---
description: Prepare an app's App Store and Google Play listing from its finished build, have the owner approve it on one page, and send it to the stores as drafts.
argument-hint: "[store | init | ready | redo <stage> | push | browser | learnings | site | release | stats | care | content | ads | upkeep | test]"
---

# /storelaunch

The owner has a finished build and wants it on the App Store and Google Play. This routine makes everything
around the build (screenshots, feature graphic, icon options, videos, store text, a pricing summary, form
answers), shows it to the owner on one local page, and sends what was approved to the stores as drafts. It
never submits anything for review.

Scripts do the mechanical work and keep all state on disk. You do the judgment: which scenes to shoot, how the
video is cut, what the text says, what to ask the owner. Agents look at pictures, research and fill in forms.
The store forms are declarations in the owner's name, some steps cannot be undone, and a store page is seen by
buyers. So when you are unsure whether something is yours to decide, it is the owner's: ask.

## Where things are

The toolkit is the folder that holds the real copy of this file; what sits in the commands folder is a link.
Find it first:

```
node -e 'const fs=require("fs"),p=require("path"),c=process.env.CLAUDE_CONFIG_DIR||p.join(require("os").homedir(),".claude");console.log(p.dirname(p.dirname(fs.realpathSync(p.join(c,"commands","storelaunch.md")))))'
```

If that fails, ask the owner where the toolkit is. Below:

- `<toolkit>` is that folder. A command written `sl-run latest` means
  `node "<toolkit>/bin/sl-run.mjs" latest --dir "<app>"`. Shell variables do not last between calls, so write
  both paths out each time. `briefs/...` and `lib/...` are inside the toolkit.
- `<app>` is the app's top folder, normally the current one. `sl-profile where` prints it. Every script takes
  `--dir`, except `sl-sample`.
- `<R>` is the run id (`YYYY-MM-DD-a`) and `<D>` is `<app>/store/runs/<R>`, the run folder.
- Input files you write for a script (drafts, findings, reviewer replies) go in `<D>/inputs/`, so a resumed
  session finds them. Files a script reads from a fixed place are named where they come up.

Scripts print JSON. Exit 1 is a refusal or a failed check, and its message says what to do; exit 2 is wrong
usage. Read the exit code itself, not through a pipe. Never get round a refusal by editing a script's output or
the toolkit: report it. A missing package means `npm install` in the toolkit, which is the owner's to allow.

## Commands

| Command | What to do |
|---|---|
| `/storelaunch` | Status: `sl-profile where`, `sl-run latest`, `sl-learnings report store`. Say where the run stands and what is next. For each other part with a folder under `store/`, run its `status` if it has one. Then ask what to run. With no profile, offer `init` |
| `/storelaunch store` | Resume the unfinished run, or start one ("Starting a run") and go through the phases |
| `/storelaunch init` | Set up a new app (next section) |
| `/storelaunch ready` | Phase `ready` only, then report. It needs a run: use the unfinished one or start one |
| `/storelaunch redo <stage>` | "Redoing a stage", then back to the review page |
| `/storelaunch push` | Phase `push` for an approved run |
| `/storelaunch browser` | Phase `browser` for an approved run |
| `/storelaunch learnings` | `sl-learnings report`, and print its text |

The other parts each have their own instructions. Read the part's file, whole, before running anything of it;
what holds throughout (below) applies to all of them.

| Command | Part | Instructions |
|---|---|---|
| `/storelaunch site` | Marketing site and domain | `commands/parts/site.md` |
| `/storelaunch release` | Build, testers, review watch, rollout | `commands/parts/release.md` |
| `/storelaunch stats` | Dashboard of app, ad and post numbers | `commands/parts/stats.md` |
| `/storelaunch care` | Reviews, support, crashes, alerts, feedback | `commands/parts/care.md` |
| `/storelaunch content` | Social channels and posts | `commands/parts/content.md` |
| `/storelaunch ads` | Ad research and ad kit | `commands/parts/ads.md` |
| `/storelaunch upkeep` | Renewals, key backups, money report | `commands/parts/upkeep.md` |
| `/storelaunch test` | Testing area (split tests, analytics) | `commands/parts/tests.md` |

Each asks the owner on one page, the desk: `commands/parts/desk.md`. Order for a new app: store, site, release, stats and
care from launch day; content may start before launch; ads once a store page is live; upkeep monthly; tests when there
is traffic.

## What holds throughout

**Every write is a rehearsal** unless the app's profile says `live.<what>: true` for that kind of write (`push` and `browser`
for a Store run; each part's file names its own). Never set
these yourself, and do not offer to: going live is the owner's own edit of `store/profile.json`, after a
rehearsal they have read. A profile marked `sample` can never be live. A rehearsed push reads no key and starts
no upload tool; it writes what would be sent. Rehearsed browser work reaches stand-in pages on this machine
only. Say "rehearsal" in every report of one.

**Never, in a Store run:** publish, release or roll out, upload a build or change a track. The release part may do
the named ones of these, after the owner's OK on the desk.

**Never, in any part or mode:** submit or send for review, accept an agreement, enter banking or tax details, spend money (one exception: the exact domain at the exact price the owner approved on the desk), start an ad campaign, make a video public,
delete anything in an account, sign up an account, sign in or type a code for the owner, solve a puzzle check,
create or move a signing key, or put a store key in a file, a log or another machine. The browser driver
refuses such buttons itself. That is a safety net, not a licence to try: do not reach a console by any other
route.

**Pictures and footage come from the app rendering itself**, never from an image generator. Nothing of another
product (name, look, wording, footage) is used. Nothing paid (voice, music) is made unless the profile's
`spendCap` covers it; with no cap, the cap is 0.

**The owner's words are recorded only after the owner has said them** in this conversation. Never infer one from
a file or an earlier app. These take `--on` with the day it was said:

```
sl-profile decide audience --apple-kids yes|no --play-ages "<band,band>" --on <date>
sl-profile decide devices --apple <list> --play <list> --main phone|tablet --on <date>
sl-profile decide paid-apps-agreement --on <date>
sl-profile decide play-account-created <date created> --on <date>
sl-profile decide link privacy|support|marketing <url> --on <date>
sl-profile decide licence-note <number> "<text>" --on <date>
sl-profile decide music <file> --licence "<text>" --source "<text>" --allows-selling yes|no --on <date>
sl-profile decide design-notes <file> --on <date>
```

`banking`, `tax`, `eu-trader`, `play-closed-test`, `renewals`, `reduced-fee` and `engine-licence` are written like
`paid-apps-agreement`. Play's age bands are `5 and under`, `6-8`, `9-12`, `13-15`, `16-17`, `18+`. The price has
its own command (phase `price`), and so has the PC (phase `shoot`). For a profile fact with no command (banned
words, what the app collects, a Keychain entry's name), edit the profile after the owner has said it, then run
`sl-profile check`. Ask for the name of a Keychain entry, never for the key.

**Devices first.** Before planning, know which devices the app supports on each store and which one is the main
target; `sl-profile slots` lists the slots in that order. Plan, shoot, cut and show the main target first, and
lead every report with it. A tablet-first app is not a phone app with extra sizes. An unsupported device is not
a fault: its slots are left out.

**Agents.** At most two at once; more needs the owner's yes. Give each absolute paths, its brief, and only what
the brief asks for. Give each a file of its own in `<D>/inputs/` to write its reply to, in the form its brief
sets, and have it answer with no more than "written" and a count: a long reply retyped by you is a reply with
mistakes in it. That file is the one thing a reviewer may write; its brief's "change nothing" covers the rest. You do not look at the run's pictures yourself: reviewer agents do, and they return short
lines. The one exception is the review round, when the owner's note is about a particular picture: open that
one. You cannot watch video; agents judge it from contact sheets and scripts measure it.

**The app's repo is the owner's.** Do not commit or push there unless asked. Name no person, key or account
outside the files that need them.

## `/storelaunch init`

1. `sl-init detect --adapter unity`, with `--project <folder>` if the Unity project is not the app folder. For an
   Expo or React Native app: `sl-init detect --adapter expo`. For another engine:
   `sl-init detect --adapter-detect '<command>'`. It reads the build and writes `store/init-proposal.json`.
2. Show the owner what was found and why. First ask the two that shape everything: which devices on each store,
   and which is the main target. Then the proposal's other questions. Ask too for what the proposal leaves out:
   what data the app collects, a public support email, licences of fonts, sounds and models, music and
   voice files, banned words (other products' names), design notes, links, and Keychain entry names.
3. Write the answers to a file and run `sl-init write --confirm <file>`. Besides what its usage lists, any profile
   key may be given: `collects`, `licences`, `bannedWords`, `audio`, `links`, `designNotes`, `keychain`, and
   `contactEmail` for the support address. `genre` and the one-line `description` are required: agents are
   handed them. It refuses to overwrite a profile. Pass on its warnings.
4. Shooting needs two things `init` cannot make: an adapter in the app (see
   `<toolkit>/adapters/unity/README.md` or `<toolkit>/adapters/expo/README.md`) and the scenes it can stage, in `store/scenes.json`. `init` leaves that
   list empty. Say so if they are missing: they are work in the app, not part of a run.

To try the routine without an app, make a sample: `sl-sample new <empty folder> --profile phone|tablet`.

## Starting a run, and resuming one

`sl-run latest` prints the newest run that is not `done`, or `null`. If there is one, resume it: tell the owner
which run and phase, and carry on from that phase. The phase is set before a stage starts, so that stage may be
half done; look at what is in `<D>` and rerun its script when in doubt. `sl-run show <R>` shows any run. If the
owner wants a fresh start, set the old run to `done` first, or it comes back later as the unfinished one.

Before a new run, read `sl-learnings report store` and `sl-learnings chase`, and let them shape the plan. If the
devices have never been confirmed, or the build now differs, settle that. Then ask three things, together, and
after that nothing until something below says to ask:

1. Which stores does this run cover? Both, unless the app has no devices on one.
2. May the shoot use the PC? Only if the profile has `adapter.pc`. Name the job and the folder: "build and shoot
   <app name> from <folder> on the PC".
3. Is there anything new to feature since the last run?

```
sl-run new --app "<name>" --stores apple,play --feature "<text>"
```

Add `--pc-ok` only after a yes to the second. Always give `--app`, or the folder's name is used. Leave `--feature`
out when there is nothing new. A new run is already in phase `ready`.

Before each stage: `sl-run phase <R> <phase>`. When something happens that the hand-off must mention and no
script records it, add one line to `<D>/notes.txt` at once; the summary prints them.

## The phases of a Store run

### 1. `ready`

`sl-ready` checks the build, records, accounts, links, licences, audience and price, and writes `readiness.json`
and `readiness.md`. Dead or missing links get a draft page in `store/legal/` for the owner to correct and
publish.

Tell the owner the blockers in plain words. Do not stop for them: make the pictures, text and answers for a
blocked store too, so they are ready when the blocker is gone. A blocked store is skipped by the push and by
every browser form, and its items cannot be approved until then. Keep the other open lines for the pricing
pause, so the owner is asked once. Two are worth raising now, because they decide later work: no music (every
video would fail its sound check) and an undecided audience (no text may say the app is for kids).

For an app that is not a sample, store records, keys and links come back "not checked yet": this version does
not ask the stores. Ask the owner whether the records exist.

### 2. `research`

Everything made later should rest on what similar apps and their buyers show, and each asset carries a short
"why" on the review page.

- `sl-research index` shows what there is; `sl-research stale` shows what is older than 60 days and must be read
  again before use. Fill what is empty or stale. Area 10 (rules and sizes) is read again every run. If the
  owner limits the research, do what they named and say in the hand-off which areas were left out.
- Launch a researcher with `briefs/RESEARCHER.md`, the profile's `genre` and `description`, today's date and its
  areas. The Store areas are 1 to 12 and 28. Do area 1 (similar games) alone first; the others lean on it. On
  an app's first run, show the owner that list and wait for a yes or changes. Then split the rest between at
  most two agents.
- Research reads public pages only, and sends nothing about the owner or their projects to any outside
  service. Searches use words of the genre, not the app's name, text or files. Area 3 (name check) cannot be done
  without searching for the name, so leave it out unless the owner says yes to that; ask with the area 1 list.
- Record each reply file: `sl-research add --from <file>`. Refused entries come back with the reason. Have
  the agent correct them from the page, or drop them; never add a signal marker just to pass.
- Read `sl-research area <n>` when you write: 5 for shots and video, 6 for the icon, 4 and 7 for text, 8 for price,
  9 for category, 10 for readiness, 11 for the hand-off (as a note).
- Once an item exists, tie it to its finding: `sl-research why <findingId> --item <itemId> --reason "<text>"`.
  Item ids are `icon`, `price`, `shots/<slot>/<n>`, `video/<cutId>`, `copy/<store>/<field>`,
  `form/<store>/<form>`. Do it for the leading items at least, where a finding really shaped them.

### 3. `plan`

First read the style rules, which are the owner's earlier notes: `sl-decide rules shots`, `sl-decide rules video`
and `sl-decide rules icon`. Then read `store/scenes.json`, the design notes, the findings and the run's feature
text, and write a draft:

```
{"mainTarget": "tablet", "scenes": [
  {"id": "opening", "scene": "<name in scenes.json>", "use": "screenshot", "interface": "on", "order": 1, "caption": "..."},
  {"id": "clip-a", "scene": "...", "use": "video", "interface": "on", "order": 7, "seconds": 15,
   "settings": {"presets": ["preview-tablet", "promo-wide"]}},
  {"id": "icon-a", "scene": "...", "use": "icon", "interface": "off", "order": 9}]}
```

- Screenshots: 4 to 8 (Play takes 8 at most and its tablet slots need 4; Apple would take 10), the first three
  selling the app alone. Interface on for screenshots and video, because
  they must show the app in use; off for icons and masters.
- Captions: short, and never a price or a date.
- Video: all video entries together total at least 30 seconds (not each preset). `settings.presets` limits an entry to the videos it is for
  (`preview-phone`, `preview-tablet`, `promo-wide`), which saves much shooting. `--no-video` is only for a run
  that is meant to have none.
- Icon: three entries with one clear subject each; when `scenes.json` has fewer than three icon scenes, use one
  twice with different `settings`, or another scene that can be shot as a still with the interface off. Only the first three by order become options. Play's
  feature graphic is made from the first icon entry's still, so put first the one that reads well wide.
- `master` entries (interface off) keep clean footage in other shapes for the later parts. Optional, and long to
  shoot; leave them out unless the owner wants them.

`sl-shotlist expand --draft <file>` fills in the sizes and writes `<D>/shotlist.json`; `sl-shotlist check` checks it.
`sl-library check` says whether kept footage is still there. A cut can only use this run's own shoot.

### 4. `shoot`

`sl-shoot` has the app's adapter render everything, then checks every file. It wipes the run's earlier shoot, and
there is no partial reshoot, so get the plan right first. It can take long: run it in the background.

If the app is shot on the PC and there is no yes yet, it refuses. Ask the owner, naming the job, the folder and
now the amount (pictures, and seconds of video), and wait. After a yes: `sl-run pc-ok <R>`. If the PC cannot
be reached, it is probably off: say so and ask for it to be turned on, rather than retrying. When the shoot is
checked, ask whether to shut the PC down. A yes to using it is not a yes to shutting it down; without one,
leave it on. No store key ever goes there.

Anything under `failed` is missing from the listing. Fix the scene or setting and shoot again, or tell the owner
what is missing. Do not pass over it.

### 5. `shots`

`sl-shots` lays out the screenshots and Play's feature graphic into `store/listing/`. `sl-shots --template caption-bottom`
puts the caption below. To change a caption, edit the draft, `sl-shotlist expand` again, then `sl-shots`; no new
shoot is needed.

### 6. `icon`

`sl-icon check` checks the current icon. `sl-icon options` makes up to three options, a sheet at 60 pixels and a
provisional Play icon. Run it before any `sl-validate`, which expects that icon.

Launch one agent with `briefs/ICON-REVIEWER.md`, the sheet `<D>/icon/sheet-60.png` and the one-line description. No
script records its reply: write its reason for each option into that option's `why` in `<D>/icon/options.json`,
including for a weak or rejected one. The pick is the owner's, on the review page, and keeping the current
icon is one of the choices there. If the reviewer rejects every option, carry on and say so in your report; plan
new icon scenes only if the owner asks.

### 7. `video`

Write `<D>/edit.json`:

```
{"cuts": [{"id": "preview", "preset": "preview-tablet", "size": "<w>x<h>",
  "clips": [{"source": "frames/clip-a@<w>x<h>", "in": 0, "out": 7.5}],
  "captions": [{"text": "...", "from": 1, "to": 4, "place": "top"}],
  "music": {"file": "<path in the app folder>", "gainDb": -6, "fadeOut": 1}}]}
```

- Sizes are the ones `shotlist.json` gives for that preset. A caption's `from` and `to` are seconds from the
  start of the cut, and `place` is `top` or `bottom`. Every cut with sound is brought to one loudness, so `gainDb`
  only sets music against voice; -6 is a fair start.
- One preview for each supported Apple device, main
  target first, and exactly one `promo-wide` for Play. Each is 15 to 30 seconds.
- Show gameplay from the first moment. Nothing that is not the app; no price, no date. Name `music` in every cut:
  a silent one fails its check. `voice` is `[{"file", "at"}]`, existing recordings only.

`sl-cut` renders and measures; `--only <ids>` redoes some. Then `sl-contact` makes the contact sheets, again after
every recut, because the reviewers refuse an old sheet.

### 8. `copy`

Read `sl-decide rules copy`. Write one file and file it with `sl-copy write --from <file>`:

- `apple`: `name`, `subtitle`, `keywords`, `promotionalText`, `description`, `whatsNew`, `reviewNotes`.
- `play`: `title`, `shortDescription`, `fullDescription`.

`name` and `title` must be the profile's store names. `whatsNew` is for an update; leave it out for a first
version. Say nothing about the price or in-app purchases while the price is undecided: if the research shows
buyers care, add that line after the pricing pause and file the text again. Say only what the app does, in the buyers' own words as the
research found them; answer their main worry early; name no other product. `sl-copy check` checks limits, banned
words and "for kids" wording. Rewrite what fails; do not file it with `--force`.

### 9. `price` (pause)

The price is always the owner's decision. Never pick, round, suggest as settled or carry over one.

`sl-price` writes the summary: the profile's price, what a sale nets at each store cut, and prices of similar games
(from research area 8; if that area was left out, say the comparison is missing rather than showing none).
If `needsDecision` is false, show it and move on. Otherwise show the summary, and stop until the owner names an
amount and a currency. The summary works out what a sale nets only for a decided price; if the owner asks what a
candidate price would net, compute it from the summary's store cuts and show the working. If they lean towards free, tell them first that Google Play never
lets an app that was free become paid. If an Apple app is already on sale, a live push changes its price at
once. Then:

```
sl-price decide --amount <number> --currency <code> --on <date>
```

In-app products go in with `--products <file>`, a list of `{"id", "name", "amount"}`.

In the same pause go through the open readiness lines the owner can settle in words (audience, agreements,
banking, tax, trader status, Play's closed test, renewals, reduced fee, licences, links) and record each
answer. What they do not answer stays open and lands in the hand-off. Explain the two audience choices: Apple's
Kids Category is permanent once approved, and Play ages under 13 bring in the Families policy.

### 10. `review` (pause)

**Form answers.** Every answer typed into a console must be approved on the page first, so write them all now.
Read `sl-decide rules ready`, then run `sl-ready forms --draft`. It runs once, and after the price decision, or
Play's price form is missing. It drafts only what follows directly from the profile. Add the rest to
`<D>/forms/answers.json` as `{"field", "answer", "from"}` rows under `<store>` and `<form>`, where `from` is the path
of the profile fact it rests on, such as `price.products`. Use the nearest true one: `genre` for categories and
content rating, `storeNames.play` for the create-app and promo-video rows, `audience.playTargetAges` or
`audience.appleKids` for anything about children. Field names and the values each takes are in the json block at
the top of each form's brief (table under phase `browser`): write an answer as the brief's own key or option
text, not as a label you expect on the page. Where a brief lists no options (the categories), the answer is the
store's own name for it; ask the owner if the genre does not settle it. Not drafted:

- `play/create-app`: all of it. `play/promo-video`: all of it; `video` is `promo-wide`, `visibility` is `unlisted`,
  `videoLink` is exactly `the link of the uploaded promo` (the driver puts the real one in), and `madeForKids` follows the
  audience decision.
- `play/content-rating`: all of it. `play/category-contact`: type, category and email. `apple/category`: all of it.
- `apple/age-rating`: everything but Made for Kids. The names the push can send are the `RATED` and `YES_NO` lists in
  `lib/push.mjs`, with the values in `RATINGS`.
- Both privacy forms, when the app collects anything.

Answer from what the app really does. A profile fact settles only what it states: no products settles the
purchase questions, what the app collects settles the data and location questions, the audience decision
settles the children questions. The genre alone settles nothing about chat, ads, web access or user content.
Where you do not know, leave the answer out and tell the owner; a guess here is a false declaration in their
name. The draft copies the profile's links as they are: if readiness says a link does not answer, tell the owner
that the row holds a dead address, and do not approve of it in your report. Then `sl-ready forms` checks the answers and writes Play's import
file (again after any edit), `sl-ready` refreshes readiness, and `sl-validate` checks every picture and video. Fix
failures before anyone looks.

**Reviewer agents.** `sl-review-batches` lists batches with their brief (`briefs/SHOTS-REVIEWER.md` or
`briefs/VIDEO-REVIEWER.md`), files, item ids and captions. Launch one agent for each, two at a time, with that
and the one-line description. A mid-size model is enough. Save each reply as it came and run
`sl-review-batches record --from <file>`. Record every reply of the round before redoing anything. Then, for what
is under `sendBack`, set that phase with `sl-run phase`, fix it, rerun what follows from it, and review once more
only the batches whose files you remade (`sl-review-batches` lists all of them again). What still fails is carried
to the review page with its note: one redo, not a loop. A fix is yours when it is a caption, a crop, a scene
choice, a setting or a cut. When the cause is in the app itself (the scene looks like that in the build), do not
reshoot: record the finding, carry it, and tell the owner. A sample app draws placeholders, and reviewers will
say so of every picture. Caption size belongs to the layout: a caption is drawn at the layout's largest size
whenever it fits on two lines, so shortening one that already fits does not make it bigger. Carry a "too small"
finding unless the caption ran to three lines or more.

**The page.** Set the phase back to `review` if it moved, and start `sl-review` in the background. It prints an address (port 5230
unless `--port`) and runs until stopped; note its process id and stop only that one. Give the owner the address
and say what to do: pick an icon, mark each item ok or change with a note, edit text in place, and approve. Say
plainly whether a push will be real. The page's badge and its approve button say the same: they read the
profile each time the page is shown.

Marking, picking and approving are the owner's alone. Never do them for the owner, whether through the page, its
addresses or `decisions.json`. Wait until they say they are done, then ask `sl-decide approved`. The server
decides what an approval covers, not the owner's message or yours: any later change to an item withdraws it. If
`ok` is false, tell the owner the `reason`.

If items are marked change, go to "Redoing a stage". Once approved, run `sl-icon apply`. It puts the picked icon
into the app, keeps the old one beside it and makes Play's icon from the pick. Apple takes its icon from the
build, so a new icon means a new build; the hand-off says so.

### 11. `push`

`sl-push` sends the approved items, or rehearses it; `--check-only` stops after the checks. It reads the approval
again and refuses anything that changed. The result is in `<D>/push/result.json`, one state for each store: `sent`,
`checked`, `rehearsed`, `skipped` (blocked) or `failed`. In a rehearsal, `push/would-send.json` holds exactly what would
go; report from it, including problems a real push would stop on.

The first real push of an app happens with the owner watching: say what will be sent and replaced, and wait
for a go. Later ones need no more than the approval. What was in the listing is saved in `<D>/push/before/`.

Order matters the first time. The Apple record is made by the owner. Google Play needs the app to exist and a
release in internal testing, so for a new Play app do the create-app form (phase `browser`) first, have the
owner upload the build, then push. If Play would send the changes for review at once, the push fails on
purpose; that listing is then filled in by hand. Do not work round it.

### 12. `browser`

What the push cannot send is filled in through the routine's own Chrome window. One agent for each form, and one
form at a time, because there is one window. Give the agent the brief, its rows from `answers.json`, the toolkit
and app paths, the run id and the starting address. Run only forms with approved answers, and tell the owner
which had none.

| Form (`--store`, `--form`) | Brief |
|---|---|
| play, create-app | `briefs/forms/play-create-app.md` |
| play, category-contact | `briefs/forms/play-category-contact.md` |
| play, price | `briefs/forms/play-price.md` |
| play, content-rating | `briefs/forms/play-content-rating.md` |
| play, data-safety | `briefs/forms/play-data-safety.md` |
| play, audience | `briefs/forms/play-audience.md` |
| play, promo-video | `briefs/forms/play-promo-video.md` |
| apple, privacy | `briefs/forms/apple-privacy.md` |
| apple, age-rating (after the push) | `briefs/forms/apple-age-rating.md` |
| apple, category | `briefs/forms/apple-category.md` |

Every step is one command, with `--store` and `--form`: `sl-browser open`, then `sl-browser goto --url <address>` and
`sl-browser snapshot` to read the page, then one of

```
sl-browser fill --field <name> --value "<approved answer>"
sl-browser select --field <name> --value "<approved answer>"
sl-browser check --field <name> --value "<approved answer>"
sl-browser attach --field <name>
sl-browser click --on "<button>"
```

- **Rehearsal:** start `node "<toolkit>/test/fixtures/pages/serve.mjs"` in the background. It prints an address; give
  it to `sl-browser open --at <address>`. A form's page is `<address>/<store>-<form>.html`. Second pages are
  `apple-privacy-policy.html`, `play-category-contact-privacy.html` and `play-promo-video-listing.html`. Stop the
  server by its process id afterwards.
- **Live:** start at the first address under `origins` in the brief and go on by the menu names it lists. Have the
  owner present for an app's first live form.

The driver holds the guards: only approved answers, only named buttons, a picture before each save. A step
returns `ok`, or one of these:

- `refused`: nothing was done, and the form goes on. Read why. Correct a wrong command, field or page; otherwise
  the refusal is the answer. Do not look for another way to do the same thing.
- `stopped`: the page differs from the brief, and the form is now a hand step with its picture and answers in
  `<D>/browser/stops.jsonl`. Go on to the next form. It cannot be reopened in this run. An agent that sees a
  difference the driver missed ends the form itself: `sl-browser stop --reason "<what differs>"`.
- `waiting`: the owner is needed in the window, to sign in, pass a check or tick the boxes that are agreements.
  The agent hands this back to you; say exactly what is needed, wait for the owner, then repeat the same step.

A result may carry `ownerNext`: a last press only the owner may make, such as Apple's privacy "Publish" or Play's
"Submit" on content rating and data safety. Pass it on. `sl-browser picture --name <name>` saves an extra picture.
At the end, `sl-browser close`. On a resumed run, `<D>/browser/log.jsonl` shows which pages were already saved.

Expect stops on the first live run. The briefs were written from public help pages, not from the real consoles,
and the content rating questions are stand-ins. A stop there is the system working.

### 13. `summary`, then `done`

`sl-summary` writes and prints `<D>/summary.md`. Give the owner that, in its own form, with anything from this session
it lacks. Stop the review page, then `sl-run phase <R> done`. From then on scripts need `--run <R>`.

## Redoing a stage

Stages: `ready` (form answers), `plan`, `shoot`, `shots`, `icon`, `video`, `copy`, `price`. If the last run is done, find
its id in `store/runs/` and pass `--run <R>`; redoing makes it unfinished again.

1. `sl-decide changes` lists what the owner marked, by stage, with the notes. Read them all before the next step,
   which clears them. If a note is about one picture, open that picture.
2. `sl-decide redo <stage>` saves the notes as candidate style rules, clears the marks of what will be remade and
   sets the phase. It renders nothing. With several stages marked, take them in the order of the run.
3. `sl-decide rules <stage>` lists the rules. Word each candidate as a standing rule the next run can follow:
   `sl-decide word-rule <id> "<rule>"`. Keep to what the note says; if its reach is unclear, ask.
4. Make the change and rerun:

| Stage | Rerun |
|---|---|
| `ready` | edit `answers.json`, then `sl-ready forms` and `sl-ready` |
| `plan` | `sl-shotlist expand`, then all of `shoot` |
| `shoot` | `sl-shoot`, `sl-shots`, `sl-icon options` (and its `why` lines), `sl-cut`, `sl-contact` |
| `shots` | `sl-shotlist expand` for new captions, then `sl-shots` |
| `icon` | `sl-icon options`; a new subject or angle needs new stills, so redo `plan` |
| `video` | edit `edit.json`, then `sl-cut` and `sl-contact` |
| `copy` | `sl-copy write` |
| `price` | ask the owner, then `sl-price decide`, and correct the price rows in `answers.json` |

   `answers.json` does not follow the profile by itself, and no check compares the two. When a price, link or audience
   decision changes after the draft, correct its rows by hand and run `sl-ready forms` again.
5. `sl-validate`, have reviewers look at remade pictures and videos, set phase `review`, and ask the owner to mark the
   cleared items and approve again. After that, `sl-icon apply` again.

Rerunning a stage's script without `redo` also withdraws the approval of whatever came out different. That is
intended: what is sent is what was seen.

## Learnings

Results teach the next run only if they are written down with numbers. Before a run, read them. After one, and
whenever the owner brings real figures from a store:

- `sl-learnings start store --from <file>` once, with `{"date", "numbers", "note"}`: where the listing started.
- `sl-learnings add --from <file>` with `section`, `date`, `seen`, `numbers`, `source`, `concluded`, `sureness`
  (`split-test`, `before-after` or `pattern`) and `changed`.
- `sl-learnings after <id> --from <file>` once the effect of a change is known. `sl-learnings chase` lists those still
  waiting, and `sl-learnings list` lists all.

A first run has no results, so usually there is nothing to add. Do not make an entry out of an impression. The
owner's review notes are kept as style rules, not here.

## Talking to the owner

- Report in two tiers: one sentence that says where things stand, then "Needs you" (only what needs the owner,
  each with its link or address), then "Status".
- When there is a choice, give lettered options with what each leads to, and your pick, except for the price.
- Compute every number and show the working: $2.99 × 0.85 = $2.5415, so $2.54. Recompute when an input changes.
- Say what was rehearsed and what was real, what failed and what was left out.

## What this version does not do

Tell the owner when one of these matters to their app:

- Only the first language in the profile is handled; the others are done by hand in the consoles.
- An app with no music: every video fails its sound check until a licensed track is recorded.
- Whether store records, keys and links are in order is not checked with the stores.
- Play's preview video goes through YouTube, in the browser step or by hand. Apple previews are added beside
  earlier ones, which the owner removes by hand.
- Apple's privacy form is filled in only for an app that collects no data.
- Real pushes and real console pages are unproven until an app's first live run. Play may refuse a listing push.
- No part has run against a real store, channel, registrar, scheduler or ad platform yet. Treat the first live run of
  each as a trial: one part at a time, the owner watching, and the result checked on the real page.
- No command switches anything to live. The owner sets `live.<what>` in the profile, one kind at a time.
- App Store page views and crash counts need an analytics report request, made once with an Admin key. The owner makes it.
- An act whose result is unknown stays blocked until somebody looks. No command settles it; say what has to be checked.
- When readiness marks Google Play blocked because the app record is missing, the create-app form is refused
  with the rest of Play's forms: the owner creates the app by hand, then readiness is run again.

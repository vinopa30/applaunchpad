# applaunchpad

A toolkit for the `/storelaunch` routine. After an app or game has its gold build, the routine prepares the
store listing for the App Store and Google Play (screenshots for every device size, preview video, icon,
text, a pricing summary, the stores' forms), shows all of it to the owner on a local review page, and sends
what the owner approved to the stores as drafts. It never submits for review.

Nothing here is tied to one app. Everything about an app lives in that app's own repo, under `store/`.

**The parts:** store listing, marketing site, release, dashboard, care, content, ads, upkeep and a testing
area, on one shared core. Each has its instructions in `commands/parts/`. All of them have been rehearsed on
made-up sample apps only; none has run against a real store, channel or registrar yet.

## What it will not do

- **Writes are rehearsals** unless the app's profile says `live.<what>: true`. A rehearsal of the push writes
  down what would be sent and starts nothing; a rehearsal of the browser work can only reach `localhost`. A
  profile marked `sample` can never be live.
- **Only what the owner approved is sent or typed.** The review page records what each approved item looked
  like; an item that changed afterwards is no longer approved.
- **The price is the owner's decision.** The routine writes a summary and stops; it never picks a price.
- **Never:** submit for review, publish, release, accept an agreement, enter banking or tax details, spend
  money, delete anything in an account, solve a puzzle check or sign in for the owner.
- **Keys stay in the Keychain.** The profile holds the names of the entries, never the keys.

## Needs

- macOS, Node 22, `npm install`
- `ffmpeg` and `ffprobe` (Homebrew), for the videos
- Google Chrome, for the browser work
- fastlane, only for a real push (see Push)

## Run the tests

```
npm install
npm test
```

About two minutes. `test/rehearsal.test.mjs` is a whole Store run on each of the two sample apps, and the
best place to read the order things happen in.

## Use it

The routine is `commands/storelaunch.md`, a command file for Claude Code. Link it once:

```
ln -s "$(pwd)/commands/storelaunch.md" ~/.claude/commands/storelaunch.md
```

Then, in the app's folder, `/storelaunch`. A new app starts with `/storelaunch init`, which asks which
devices the app supports and which is the main target: a tablet-first app is planned, shot and shown tablet
first.

To try it without an app, make a copy of the sample, a stand-in game with a few faults planted for
the readiness check to find:

```
node bin/sl-sample.mjs new <empty folder> --profile phone     # or: tablet
```

## A Store run, stage by stage

| Phase | What happens | Script |
|---|---|---|
| ready | accounts, build, links, licences and store records are checked; blockers and what needs the owner are listed | `sl-ready` |
| research | what similar apps show in their listings, recorded with its source | `sl-research` |
| plan | the shot list: which scenes, at which sizes, main target first | `sl-shotlist` |
| shoot | the app's adapter renders stills and frames from the build | `sl-shoot`, `sl-library` |
| shots | screenshots and the feature graphic | `sl-shots` |
| icon | the current icon is checked; three options are made | `sl-icon` |
| video | preview and promo are cut from an edit; contact sheets for review | `sl-cut`, `sl-contact` |
| copy | store text, checked against each store's limits | `sl-copy` |
| price | a pricing summary, then a pause for the owner's decision | `sl-price` |
| review | form answers are drafted, every file is validated, reviewer agents look first, then the owner marks and approves on the review page | `sl-ready forms`, `sl-validate`, `sl-review-batches`, `sl-review`, `sl-decide` |
| push | approved text, pictures and videos go to the stores as drafts | `sl-push` |
| browser | the forms fastlane cannot fill are filled in the routine's own Chrome window | `sl-browser` |
| summary | what was done, and a short list of what is left for the owner | `sl-summary` |

`sl-run` starts, moves and shows runs; `sl-init` and `sl-profile` write and change the profile;
`sl-learnings` keeps what each run taught. Each script's first lines say what it does and how it is called.

## Layout

| Folder | What is in it |
|---|---|
| `commands/` | the routine a session follows |
| `bin/` | command-line scripts (`sl-*.mjs`) |
| `lib/` | the code behind the scripts |
| `review/` | the local review page and its server |
| `briefs/` | what reviewer, research and form-filling agents are handed |
| `schemas/` | the shape of every file the scripts read and write (see `schemas/README.md`) |
| `specs.json` | every store value (sizes, limits, encodings, fees), each with its source and the date it was checked |
| `adapters/` | one per engine: `adapters/unity/` and `adapters/expo/` (each has a README); `adapters/analytics/` is the counting kit of the testing area |
| `sample/` | the stand-in app |
| `fastlane/` | the pinned fastlane and its two lanes |
| `test/` | tests and fixtures |

`projects.json` (the list of the owner's apps), `chrome-profile/`, `stats/`, `fastlane/vendor/` and
`node_modules/` stay out of git.

## In an app's repo

| Path | What it is |
|---|---|
| `store/profile.json` | the app: devices and main target, ids, price, audience, links, licences, style rules, which writes are live |
| `store/scenes.json` | the scenes the adapter can shoot |
| `store/listing/` | what goes to the stores: screenshots, previews, text, icon |
| `store/library/` | renders and cuts kept for later runs and other parts of the routine |
| `store/research/`, `store/learnings/` | findings and what earlier runs taught |
| `store/runs/<date>-<letter>/` | one run: `run.json` holds the phase, so a stopped run resumes where it was |

An adapter is two commands named in the profile: `detect` says which devices and orientation the build
supports, `shoot` renders a shot list into stills and frames. The contract is at the top of `lib/adapter.mjs`.

## Push

`sl-push` sends an approved run's listing to the stores as drafts. It never submits for review, releases,
uploads a build or changes a track.

```
node bin/sl-push.mjs --dir <app folder> [--run <run id>] [--check-only]
```

It is a rehearsal unless the app's profile says `live.push: true`, and always for a profile marked `sample`.
A rehearsal starts no fastlane and reads no key: it writes `push/would-send.json` in the run folder. For
real, it first saves what is in the listing now (`push/before/<store>/`), then checks, then sends. What
happened is in `push/result.json` and `push/<store>.log`. Only files shown and approved on the review page
are sent: they are copied to `push/send/<store>/`, and fastlane is given that folder.

### fastlane

Version 2.243.1, pinned in `fastlane/Gemfile` and `fastlane/Gemfile.lock`. It needs Ruby 3.3 or newer and the
Mac's own is 2.6, so it runs with Homebrew's Ruby (`brew install ruby`). The gems stay in
`fastlane/vendor/bundle` (about 140 MB), out of git.

```
cd fastlane
export PATH="/opt/homebrew/opt/ruby/bin:$PATH"
bundle config set --local path vendor/bundle
bundle install
bundle exec fastlane --version
```

### Keys

The profile's `keychain.appleKey` and `keychain.playServiceAccount` are the names of Keychain entries, never
the keys. Each entry holds the whole JSON file: for Apple, `key_id`, `issuer_id` and `key`
(https://docs.fastlane.tools/app-store-connect-api/); for Google Play, the service account's JSON. A key is
on disk only while one fastlane call runs, in a private temporary folder.

### What fastlane 2.243.1 does with each item

| Item | Apple | Google Play |
|---|---|---|
| Text, screenshots | sent | sent |
| Preview videos | added; earlier ones are left, because fastlane cannot save a copy of them | by hand (YouTube link) |
| Icon | comes from the build | sent |
| Feature graphic | none | sent |
| Price | sent when it is in USD. It takes effect at once, also for an app that is already on sale | by hand |
| Age rating | answers named as in Apple's API (such as `violenceCartoonOrFantasy`) are sent; the rest by hand | by hand |
| Other forms | by hand | by hand |
| Check-only | none for a listing, so a sign-in check and `sl-validate` | `validate_only` |

Google Play needs a release in the internal testing track: fastlane looks one up before it sends a listing.
For some apps Google reviews every change as soon as it is saved. The push then fails on purpose, and the
Play listing is filled in by hand or in the browser.

## Browser work

`sl-browser` fills the store forms fastlane cannot (privacy, age and content rating, data safety, audience,
category, price on Google Play, creating the Play app, the promo video's link), one form at a time and one
step per command. An agent reads the page and decides the next step from the form's brief in
`briefs/forms/`; the guards are in the driver:

- it presses only the buttons the brief names, and never one that submits, publishes, releases, agrees,
  deletes or pays;
- it types only the answers the owner approved on the review page;
- a page that is not as its brief describes (a new question, a renamed field, a warning) ends that form: it
  becomes a step for the owner, with a picture;
- a sign-in, code or puzzle page is the owner's, in the window; the routine types nothing there.

It uses a Chrome window and profile folder of its own (`chrome-profile/`), never the owner's browser. In a
rehearsal it can reach one `localhost` address only; `test/fixtures/pages/` holds stand-in pages for that.
The briefs were written from the stores' help pages, so expect stops the first time a form is met for real.

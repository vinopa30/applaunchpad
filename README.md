# applaunchpad

A toolkit for the `/storelaunch` routine: after a game has its gold build, the routine prepares the app's
store listing (screenshots, preview video, icon, text, price, forms) for the owner to review, then sends it
to the stores as drafts. It never submits for review. Nothing here is tied to one app: everything about an
app lives in that app's own repo, under `store/`.

It is being built step by step. So far it has the run record and the shared file paths.

## Run the tests

Needs Node 22.

```
npm install
npm test
```

## Layout

| Folder | What is in it |
|---|---|
| `bin/` | command-line scripts (`sl-*.mjs`) |
| `lib/` | the code behind the scripts |
| `schemas/` | the shape of every file the scripts read and write (see `schemas/README.md`) |
| `test/` | tests and test helpers |

Later steps add `commands/` (the routine), `review/` (the local review page), `briefs/` (for
reviewer agents), `sample/` (a stand-in game, "Sample App") and `adapters/` (one per game engine).

`stats/`, `chrome-profile/` and `node_modules/` stay out of git.

## In an app's repo

The app's profile and scene list are `store/profile.json` and `store/scenes.json`. Each run has a folder,
`store/runs/<date>-<letter>/`, whose `run.json` records the current phase so a stopped run can resume.

```
node bin/sl-run.mjs new --dir <app folder> --app "Sample App"
node bin/sl-run.mjs latest --dir <app folder>
```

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

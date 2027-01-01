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

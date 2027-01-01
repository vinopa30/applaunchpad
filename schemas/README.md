# Shared shapes

One JSON Schema (draft 2020-12) per shape, named `<kind>.schema.json`. Check a value with
`validate(kind, value)` or `assertValid(kind, value)` from `lib/schema.mjs`, not with the schema file alone:
the formats `size` (`<w>x<h>`), `date` (a real `YYYY-MM-DD`) and `timestamp` (a date or ISO date and time),
and the rule that the main target must be a supported device, live there. Good and bad examples are in
`test/fixtures/shapes/`. Times are seconds. Except in the profile, a field that is not listed is an error.
These shapes are frozen: a step that finds one does not fit stops and reports it.

## profile

`store/profile.json`: everything about one app (names, ids, devices and main target, adapter commands,
price, audience, brand, links, licences, Keychain entry names, the `live` switches). Written by `init`, then
by the price, audience, icon and style-rule steps; read by every stage. Unknown keys are allowed at every
level, so a later phase can add its own. A value not decided yet is `null` (price amount and date, audience,
links, account confirmations).

## scenes

`store/scenes.json`: a list of the scenes the game can stage, and for each whether the interface can be on
or off and whether it gives stills, frames or both. Written with the game's adapter code; read by the plan
stage and the shot list check.

## shotlist

`shotlist.json` in the run folder: what to shoot and why (`use`), each scene's sizes and slots. Written by
the plan stage (`sizes` may be an empty list until `expand` fills it); read by the shoot, screenshot, video
and icon stages.

## shoot

`shoot/shoot.json`: what the adapter made and what failed, at 30 frames a second. Written by the shoot
stage; read by the adapter check, the screenshot, video and icon stages and the library.

## edit

`edit.json`: the cuts to render, each with its preset, clips, captions, music and voice. Written by the
video stage; read by the cut renderer, which also checks timing against the preset.

## library

`store/library/library.json`: the kept renders and cuts. Written by the library script after shooting and
cutting; read by any later stage or section that wants footage without a new shoot.

## decisions

`decisions.json`: the owner's choice per review item (`ok`, `change` or `blocked`), the icon choice and
`approvedAt` (`null` until approved). Item ids are `icon`, `price`, `shots/<slot>/<n>`, `video/<cutId>`,
`copy/<store>/<field>` and `form/<store>/<form>`. An entry's optional `seen` is the SHA-256 of what the item
held when it was marked (the file's bytes, the text, or canonical JSON); a mark whose `seen` no longer
matches counts as unmarked. Written by the review page; read by redo, push and the browser work.

## forms

`forms/answers.json`: drafted store form answers by store and form, each with the profile fact it rests on
(`from`). Written by the `ready` stage; read by the review page and the browser work.

## stop

One line of `browser/stops.jsonl`: a form the browser work did not fill, with the reason, a picture and the
drafted answers. Written by the browser stage; read by the summary.

## readiness

One readiness line: a check's result at level `BLOCKER`, `NEEDS_OWNER` or `OK`. `store` is `null` when the
line is not about one store. Written by the `ready` stage; read by the review page, push and the summary.

## finding

One research finding: area, date, source, how sure (`seen`, `published`, `estimate`) and the text. Written
by the research stage; read by the planning, copy and price stages and the review page's "why" lines.

## learning

One learning entry: what was seen with its numbers and source, what was concluded and how sure, what was
changed, and later what happened (`after`). Written by the learnings script; read by `/storelaunch
learnings`, the writing stages and the review page.

## run

`run.json`: the run record (phase, opening answers, what each stage produced, blockers, rehearsal flag,
phase history). Written by `lib/run-record.mjs` at the start of a run and at each stage; read by every stage
and by a resumed run.

# Tests: the store page and the game's economy

`sl-tests` plans a test, asks the owner, runs it, reads it, and sends everyone back when it does harm. Every command
takes `--dir <app>`. Answers are JSON. Its files are in `store/tests/`; each test has a round there and an id.

Three ways to find something out, from strong to weak. Never use the word of a stronger one for a weaker one:

| Way | For | It may be called |
|---|---|---|
| Split test on the store page | screenshots and icon on both stores; on Google Play also the feature graphic and both descriptions | proven by a split test |
| Split test in the game | what a pack holds, costs in game money, rewards, pacing | proven by a split test |
| Before and after | everything else, a real price included | seen before and after |

## Rules

- **Nothing starts without the owner's OK on the desk** (`sl-desk open`). An OK in the conversation is not enough. An
  OK covers exactly what was shown, and a changed plan is asked again.
- **Every test is a rehearsal** unless the profile says `live.tests: true`. Only the owner sets that, after a
  rehearsal they have read. A rehearsal writes `would-send.json` files and nobody sees anything. Say that it is one.
  A test approved as a rehearsal never becomes a real one: plan it again.
- **Never name a winner early.** While a test runs, say how far it is and when it is due. Do not say who is ahead.
- **Never make up a baseline, a number of players or a result.** What the owner estimates goes in as stated, and it
  is shown as assumed.
- One test at a time on any one thing, at least 7 days and at most 6 weeks (`tests.minDays`, `tests.maxWeeks`).

## Where things stand

`sl-tests status` lists every test and what waits for the owner. Start there, also after a break: every step is
remembered, so the same command goes on where it stopped.

`sl-tests check` is the daily look, and it may run from a plain daily job. It reads new numbers, ends a harmful test,
moves an accepted Apple test on, says what is late, and writes the page and the dashboard's `panel.json`.
`sl-tests report` only writes the page, `store/tests/report.html`.

Anything that says "its result is not known" was begun and the answer was lost. Look at the account with the
owner. Never try it again and never remove its record.

## What to test

1. `sl-tests learnings show` first: do not test again what is known. Before the very first test,
   `sl-tests learnings start` keeps today's numbers.
2. `sl-tests propose` ranks what the collected numbers point at. What it lists under `missing` is not known; say so.
   `sl-tests propose --ask` puts the choice on the desk.
3. For a game with things to buy, `sl-tests model --from model.json` works out what changes could earn, and
   `sl-tests model --from model.json --ask` keeps it, draws it and asks which to prepare. Picking one starts nothing.

```json
{"currency": "USD", "playersPerMonth": {"value": 20000, "source": "the owner's estimate"},
 "payShare": {"value": 0.05}, "centsPerPayer": {"value": 400},
 "proposals": [{"title": "Bigger starter pack", "evidence": "research", "source": "packs of five similar games",
   "low": {"pay": -0.1}, "mid": {"pay": 0.2}, "high": {"pay": 0.4}}]}
```

`pay` is the change in how many pay, `spend` in how much a payer spends; 0.1 is a tenth more. `evidence` is `own`,
`research` or `guess`, and the first two need a `source`. Be honest in `low`: most changes can also do harm. A value
without a source is listed as assumed.

Your judgment: one clear change per test, big enough to be found, and a reason from a player's point of view. A test
of two shades of one colour is a waste of weeks.

To see how long a test would take, without asking anybody: `sl-tests plan --from plan.json` with
`{"baseline": {"value": 0.02}, "lift": {"to": 0.025}, "perWeek": 400}`. `lift` is the smallest gain worth finding:
`to`, `relative` or `absolute`. When it is refused, read out the alternatives it worked out. Do not make the lift
larger just to get a date: a real gain smaller than that will then probably be missed.

## A store page test

`sl-tests store ask --from idea.json`

```json
{"store": "apple", "element": "screenshots", "title": "Harvest first", "why": "players praise the harvest",
 "risk": "fewer people may download it", "lift": {"relative": 0.2}, "baseline": {"value": 0.05}, "visitorsPerWeek": 9000,
 "variants": [{"name": "harvest", "pictures": ["<library id or path under store/>"]}]}
```

- `element`: `screenshots`, `icon`; on `play` also `feature-graphic`, `short-description`, `full-description` (with `text`
  in place of `pictures`). An icon test on Apple takes `iconName`, an icon that is already inside the version on
  sale. At most 3 variants on Apple, 2 on Google Play.
- Leave out `baseline` and `visitorsPerWeek` when the store's numbers were collected. Apple counts everybody who saw the
  app, in search too; ask the owner for unique impressions and downloads from App Analytics.
- Optional: `locales`, and `valueCents` with `currency`: what one download brings after the store's cut. Without it the
  result says how many more, not how much money.
- Judge the pictures as you would for the listing. They must show the real game.

After the OK, `sl-tests store start <id>`.

- **Apple:** it prepares the whole test in App Store Connect and stops there. The owner sends it for review with Apple's own
  button. The daily check starts the test once Apple has accepted the pictures. `sl-tests store status <id>` asks Apple. A refusal names its reason.
- **Google Play:** no script can do it. Follow `briefs/tests/play-experiment.md` with the owner,
  then record what they did: `sl-tests store hand <id> started --on <date>`, later `stopped` or `applied`.

Neither store gives the results to a script. When the check asks for them, the owner opens the results page and you
type over the **totals since the start**:

```json
{"through": "2027-01-20", "groups": {"original": {"visitors": 5210, "conversions": 260}, "harvest": {"visitors": 5190, "conversions": 311}},
 "storeSays": "performing better, 92%"}
```

`sl-tests store results <id> --from results.json`. Read the numbers back to the owner first: a result that was given is
not read again. The store's own verdict may differ, because it uses another method and, at Apple, 90% confidence.
Say both, and go by ours.

A winner is applied by the owner in the console, then `sl-tests store hand <id> applied --on <date>`. To end a test early:
`sl-tests store stop <id> --why "<text>"`. A stopped test cannot be started again.

## A test in the game

It needs three things first. Say which one is missing.

1. **Counting play.** Write `store/tests/counting-plan.json` (below), run `sl-tests analytics check`, then show the owner
   `sl-tests analytics privacy`: what the privacy answers would become. Ask whether play may be counted, and record the
   answer: `sl-tests analytics decide yes --on <date>`, or `no`. A game for children is refused. Do not look for a way round.
2. **The kit in the game:** `sl-tests analytics kit --to <folder> --engine js --endpoint <https address> --settings-url <https address>`,
   or `--engine unity`. Before the decision it goes in switched off. `adapters/analytics/README.md` says how to connect it
   and how to receive the events. The privacy policy and both stores' answers change before that build goes out.
3. **A way to put the settings file online:** in the profile, `tests.publish: {command, url}`. The command puts the file named
   in `$SL_SETTINGS_FILE` at that address. The owner decides where. Only a live test needs it.

```json
{"idKind": "session", "existing": [], "events": [
  {"name": "first_run", "kind": "session", "when": "the first start", "question": "how many new players come in"},
  {"name": "session", "kind": "session", "when": "every start", "question": "how often people play"},
  {"name": "tutorial", "kind": "step", "when": "a step is done", "question": "where new players stop",
   "props": [{"name": "step", "type": "choice", "values": ["welcome", "plant", "sell"]}]},
  {"name": "purchase", "kind": "purchase", "when": "the store confirmed it", "question": "what sells",
   "props": [{"name": "cents", "type": "whole"}]}]}
```

`kind` is `session`, `step`, `feature`, `stop`, `earn`, `spend` or `purchase`. `idKind` is the owner's choice: `session` tells
the least about a player; `install` is needed for money per player and counts as an identifier in both stores. If the
app has analytics already, name its events in `existing`; they stay as they are.

Then `sl-tests economy ask --from idea.json`:

```json
{"title": "More coins in the starter pack", "why": "few new players buy it", "risk": "big packs may sell less",
 "goal": "purchase", "variants": ["more"], "windowDays": 7, "lift": {"to": 0.05}, "baseline": {"value": 0.03}, "playersPerWeek": 3000,
 "changes": [{"key": "pack.starter.coins", "kind": "contents", "from": 1000, "to": {"more": 1500}}]}
```

- `kind` is `contents`, `cost`, `reward` or `pacing`. `from` is what players have now. Every `key` must be in the game's
  built-in values, or nothing changes for anybody: check the game's code.
- `goal` is an event of the counting plan. `metric` is `conversion` (the share of players who do it, the default) or
  `revenue` (cents per player; needs `install`, groups of one size, and `sd` in the baseline).
- Only new players take part, and each stays in their group.
- **Real prices:** different prices for one item to different players are refused. The refusal says what each store's
  pages say. Offer before and after, or a test of what the pack holds.

After the OK: `sl-tests economy start <id>`. It begins with the next whole day. Numbers come from the collected events
when the profile names their folder as `tests.analytics.events`; otherwise
`sl-tests economy results <id> --events <folder>` or `sl-tests economy results <id> --from numbers.json`:

```json
{"through": "2027-01-12", "days": [{"date": "2027-01-05", "groups": {"original": {"players": 100, "converted": 10}, "more": {"players": 101, "converted": 21}}}]}
```

`date` is the day those players joined. `sl-tests analytics import --events <folder>` puts the daily counts into the
statistics, for planning.

How it ends:

- **Harm** (a line fixed before the start), **no winner**, **an uneven split** or **time over**: everyone goes back to the
  original by itself. Tell the owner the same day.
- **A winner:** the roll-out is a new question on the desk. After the OK, `sl-tests economy rollout <id>`. A "no" sends
  everyone back at the next check. Until then the groups stay, and harm is no longer watched, so do not let it wait.
- By hand, at any time and without an OK: `sl-tests economy stop <id> --why "<text>"`.

If it says that players are NOT back yet, that comes before everything else: run `sl-tests check` again, then look at the
host with the owner.

`sl-tests settings show` prints what players get. `sl-tests settings off` is the kill switch: built-in values for everyone
at their next start, no OK needed. `sl-tests settings on` asks the owner first; run it again after the OK. The kit keeps
a file for up to three days without a network, so "back" is not instant for everyone.

## Before and after

For what cannot be split: `sl-tests before-after ask --from idea.json`

```json
{"title": "A new subtitle", "thing": "store.apple", "from": "Calm garden", "to": "Plant and relax", "why": "it says nothing",
 "risk": "fewer downloads", "hits": "page.buyers", "of": "page.views", "dims": {"store": "apple"}, "weeks": 2}
```

The numbers must have been collected for the weeks before. This only measures: the change itself is made by the part
it belongs to, with that part's own approval. On that day, `sl-tests before-after changed <id> --on <date>`. When it is
due, ask the owner what else happened in those weeks (a feature, an update, ads, a holiday), then
`sl-tests before-after read <id> --also "<what>"`. Always say that it is the weaker evidence, and why.

## Saying what came out

Give the difference with its range, what that is worth in a month with its range, and how sure it is. "No difference
found" is not "they are the same": say what size was ruled out. Results go into the learnings by themselves, and a
rehearsal's do not, except for the sample app.

## When something is refused

Say what was refused and why, in the words of the message, and the way forward it names. Do not change a number, a
date or the profile to get past it.

## Trying it out

`sl-tests simulate` sends made-up players through the real code: a planted winner must be found, no effect must give no
winner, and harm must be stopped. `--runs 2000` also counts how often it is wrong. A failure means no result of this part may be
trusted. For a rehearsal with a day or numbers of its own, `--today <date>` and `--stats <folder>`.

## What it does not do

It sets no price, writes nothing into the privacy answers or the policy, and presses nothing in a console. It does not
test preview videos or Apple's texts. It does not read results from the stores. Ads and posts are not its business.

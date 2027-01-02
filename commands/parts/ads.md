# Ads: a test plan and the files for it

An ads round finds out where the app could be advertised, lets the owner choose, makes the ads and hands over a
folder per platform with a plan. It **creates no campaign, signs in to no ad account and spends nothing**. The owner
does that. The app should have a live store page, or a date for one.

Nothing here writes to an outside service, so there is no live switch and no separate rehearsal: every run makes
files only, and the sample app runs the same commands.

Work through it in order. `sl-ads start` begins a round or picks up the open one; `sl-ads status` says where it is,
what comes next and what the owner marked. To resume after a break, run `sl-ads status` and go on from there. Any step
can be done again; the steps after it then have to follow again.

## 1. Research

1. The price must be decided (`sl-price decide`), because everything is measured against what a sale leaves. The
   similar games (area 1 of `sl-research index`) must be there too.
2. `sl-ads facts` lists platform rules older than 60 days. The round refuses to go on with those.
   `sl-ads facts --platform meta` shows one platform's rules with their sources.
3. `sl-ads research` writes the work file. Give its content and the brief `RESEARCH.md` in the folder `briefs/ads` to
   one research agent that can read the web. Save its JSON answer to a file.
4. If it returned re-read facts, record them first: `sl-ads facts --from <file>`.
5. `sl-ads research --from <file>` takes the answer or refuses all of it with reasons. Have the agent correct its
   answer. Never fill a gap yourself.
6. Read `research.md` in the round folder and the ideas in `store/research/ads.md`. Tell the owner the verdict for
   each market and the main warning. A cost figure is somebody's estimate, usually for free apps: say so each time.
   `outreach.md` holds drafted messages for communities; the owner sends them or not.

## 2. The owner picks

`sl-ads pick` puts the question on the desk. The owner edits the two lines there (markets, budget) and presses OK, or
says it in the conversation. Ask for both and suggest no budget; what each market needs before it can tell
anything is in the question. Then record exactly what was said:

`sl-ads decide --markets meta/US/apple,apple-ads/US/apple --budget "300 USD total" --on <date>`

A budget is `total` (markets tested one after another) or `day` (side by side for 14 days). Read `whatItCanShow` and
`notes` back to the owner in plain words. When it says the budget is too small to tell anything, say just that; do not
soften it. It refuses when the share of a market is under the platform's minimum, or when the owner approved
something else on the desk.

For App Store links outside Apple Ads, ask once for the app's Apple ID and the provider token (App Store Connect,
Analytics, campaign links): `sl-ads apple-link --app-id <number> --provider-token <number> --on <date>`.

## 3. The kit

You write `kit.json` in the round folder (`sl-ads kit --from <file>` takes it from elsewhere):

```
{
  "ideas": [{
    "id": "grow", "title": "It grows", "finding": "a13-0a1b2c3d", "why": "Two similar games keep this idea for months.",
    "cuts": [{"shape": "9:16", "clips": [{"item": "<library id>", "in": 0, "out": 7, "action": [0.3, 0.35, 0.3, 0.2]}],
              "captions": [{"text": "It grows while you rest", "from": 1, "to": 4, "place": "top"}],
              "music": {"file": "audio/theme.wav", "gainDb": -6, "fadeOut": 1}}],
    "stills": [{"shape": "4:5", "item": "<library id>", "at": 2, "action": [0.3, 0.4, 0.3, 0.3], "caption": "A slow garden"}],
    "texts": {"meta/US/apple": [{"primary": "...", "headline": "..."}]}
  }],
  "keywords": {"apple-ads/US/apple": {"finding": "a16-...", "why": "...", "terms": [{"term": "...", "match": "exact"}]}}
}
```

- 3 to 5 ideas, each resting on a finding of areas 13 to 20 (`ideas` in the research answer lists their ids). Take the
  pattern, never another game's words, footage or look.
- 3 to 5 text variants for each idea in each picked market. The fields and limits are in `sl-ads facts --platform <id>`,
  under `text`. The ids of ideas are up to 10 small letters and digits.
- An ad is written for adults. Each variant names the device the app is for, the main target first. No price unless it is
  the decided one, no "free", no offers, dates, ratings, rankings, popularity, sound, emoji or other product's name.
- Footage comes from `sl-library find --interface off`. It is used only in the shape it was shot in: 1080x1920, 1080x1350,
  1080x1080 and 1920x1080, and 1200x628 for Google's wide picture. Look at every clip before you use it, also for captions
  that are already in it.
- `action` is the box that has to stay visible, as fractions: left, top, width, height. Look at the clip and measure it;
  do not write a box because it passes. `platforms` in a cut or still limits it to some platforms, when one length or free area does not suit all.
- No footage for something: write `{"shape": "9:16", "wanted": {"scene": "pond", "seconds": 8}}` in its place.
- Apple Ads takes no files. It shows the store page for the search words in `keywords`.

`sl-ads kit` checks everything first and renders nothing while there is a problem. Then it makes the videos and
pictures. What it lists as missing (`missing-footage.json`) goes into a shot list for a fresh shoot; an idea with no
video in a market's platform makes no ad there. Running it again leaves unchanged files as they are.

## 4. Made for adults

`sl-ads adults` gives the batch: one line on the game, and each ad with its `print`, contact sheets and texts (paths are under `store/`). Give it and
the brief `ADULT-REVIEWER.md` in `briefs/ads` to an agent that has not seen your reasons. Save its answer and record
it unchanged: `sl-ads adults --from <file>`. Never write a verdict yourself. An ad that failed needs another
text or cut and a new look; a changed ad has to be looked at again.

Open the contact sheets yourself as well. The reviewer does not judge whether the ad is any good.

## 5. Review

`sl-ads review` puts each passed ad on the desk, with its texts, files, link and the reason for it, and says why others
were held back. Give the owner the desk (`sl-desk open`). On "change", redo that ad in `kit.json`, then kit, adults and
review again. The other ads keep their marks.

## 6. Hand-off

`sl-ads handoff` writes the folder `handoff`: for each platform and market the approved files, `TEXTS.txt`, `LINKS.txt` with a
tagged store link for each idea, `SETUP.md` with the steps, and `plan.md` with the test order, a split that adds up to
exactly the owner's budget, and what result stops a test or justifies more. An ad that was not approved, or changed after
it was approved, is left out and named. It refuses when nothing was approved.

Go through `plan.md` with the owner. Say plainly:
- No platform says in writing whether a paid app may run install ads. The first test settles it.
- Whether the tag in a store link survives inside an app install ad is not confirmed either. After two days, look whether
  the tag shows in the store's analytics. Apple shows one only from 5 buyers, and its own count misses later buyers.
- A platform may spend more than the daily budget on one day.

Do not create, change or switch on a campaign for the owner, even when asked in passing. When the owner has switched them
on: `sl-ads started --on <date>`. That closes the round.

## 7. Results

`sl-ads results` works out the cost per buyer for each idea and market from the numbers the dashboard part collected, with
a 90% interval, and applies the rule the plan fixed before the start: stop, more, undecided, or too few to tell (under 10
buyers). Before a test has ended it concludes nothing, except when money was spent and the count says no buyer at all. The campaigns, ad sets or ads must carry the tags of `LINKS.txt` as their names, or nothing is matched.
"No data yet" is not zero. Do not read a trend into it, and do not call an idea the better one when the intervals overlap.

`sl-ads learnings start` saves the first results as the starting point, once. When `sl-ads results` proposes a learning
(`learning.json`), read it, write into `changed` what will be done differently, and file it with
`sl-learnings add --from <file>`. The next round's work file carries the last results.

## What it does not do

No campaigns, bids or payments. No free apps: without a price there is no break-even. No other currency than
that of the price. No ratings or reviews in ads, even real ones. Videos are not put on YouTube, which Google needs. In-app
purchases are not counted in what a buyer is worth.

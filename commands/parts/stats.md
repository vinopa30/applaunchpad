# Stats: the dashboard

One local page with every app's numbers: sold or downloads, proceeds, in-app income, page views, ratings, reviews,
ad spend and cost per buyer, posts, site, learnings. It only reads. It changes nothing in any account.

The numbers live in the toolkit's `stats/` folder, which git ignores. Every command takes `--root <folder>` for another
one; this part has no `--dir`, because it is about all apps.

## Look at it

- `sl-stats open` serves the page at http://127.0.0.1:5250/ until stopped. Run it in the background and give the
  owner the address. It is made afresh at each look.
- `sl-stats page` writes the same page to `stats/dashboard.html`.
- `sl-stats demo` makes a temporary folder with made-up numbers and its page, to show the owner before anything is
  connected. Say that the numbers are made up; the page says it too.
- `sl-stats check` compares the sums on the page with the sums of their parts. Run it after the first real run and
  whenever a number looks odd. Exit 1 lists what does not add up: report it, do not explain it away.

How to read it out: "no data yet" means nobody has read it, and is not 0. "est." means the store has not closed the
month. "3 days missing" means those days were never read. Each card says its source, its newest day and when it was read.
Amounts of two currencies are never added. "By tag" means the stores counted the buyers by the tag in the ad's link.

## Connect it (once, with the owner)

Nothing is read from an account until the owner switches its source on. Ask which ones they want. You may write
`stats/config.json` from their answers; `"on": true` for a source needs their yes for that source.

```json
{"sources": {
  "appstore": {"on": true, "key": "<Keychain entry name>", "vendor": "<vendor number>", "countries": ["us"]},
  "play": {"on": true, "key": "<Keychain entry name>", "bucket": "pubsite_prod_rev_<number>", "cutPercent": 15},
  "appleads": {"on": true, "key": "<Keychain entry name>", "accounts": ["<ad account id>"]},
  "meta": {"on": true, "key": "<Keychain entry name>", "accounts": ["<ad account id>"], "campaigns": {"<campaign name>": "<app key>"}}
}}
```

The file holds the NAMES of Keychain entries. Never ask for a key, read one, or write one anywhere. The owner does this:

| Source | What the owner needs |
|---|---|
| App Store | The store key may have the Sales and Reports role. Closed months also need Finance; without it proceeds stay "est.". The vendor number is under Payments and Financial Reports |
| Google Play | The service account gets "View app information" and "View financial data", both for all apps. The bucket's name is under Download reports. `cutPercent` is the share Google keeps; ask, do not assume. Without it there are no proceeds until the month closes |
| Apple Ads | An API key made in the account's settings, kept as JSON with `client_id`, `team_id`, `key_id`, `private_key` |
| Meta | An access token with `ads_read` for their own ad account |

Then `sl-stats apps` lists every app on the accounts that are on. It puts an app's two stores together when the ids or
the names match, and lists each such merge under `merges`: read them to the owner. To correct one, edit `stats/apps.json`: move
the `play` or `apple` block to an entry of its own with its own `key` and give both `"separate": true`. Or move a block into
the entry it belongs to. The next run moves the numbers along. `sl-stats apps --known` prints the list without asking
any store.

**App Store page views** need one more step per app: Apple only makes those reports after they were asked for once, and that
request needs a key with the Admin role. This part does not send it, because it is a write. The run's notes name the apps
without it. The request is a POST to `https://api.appstoreconnect.apple.com/v1/analyticsReportRequests` with an `ONGOING`
`accessType` and the app's id. Tell the owner it is open, and leave it to them.

## Collect

- `sl-stats collect` reads what is missing and the newest days again, because stores correct themselves. `--page` writes the page
  after it. The first run goes back a year and can take many minutes: run it in the background.
- `--since <date>` reads everything from that day again. `--only <source>` runs one of `appstore`, `play`, `appleads`, `meta`.

Exit 1 means at least one step failed; the others were still collected. Tell the owner which, with the `error` and the
`notes`. "The key has no right to read this" is a missing role, which the owner gives. "Another run is collecting now" means wait.
Running it again is always safe: a day that is read again replaces itself. That is also how to resume.

A source silent for three days stands at the top of the page under "Not up to date".

**Every day without a session:** `sl-stats schedule --write` writes a launchd file (`--at <hh:mm>`, default 18:30) and prints `install`,
`tryNow` and `remove`. It loads nothing. Give the owner the `install` line to run themselves, and never run it for them. The
first time, macOS may ask whether the keys may be read; the owner answers that.

## Ad platforms read from a file

Google Ads, TikTok, Snapchat and Reddit are read from the owner's own export, not through an API:

```
sl-stats import google-ads <file.csv>
sl-stats import tiktok <file.csv> --currency USD
```

The names are `google-ads`, `tiktok`, `snapchat`, `reddit`. The export needs one row per day per campaign or ad, with the day,
campaign name and cost; impressions, clicks, installs and ad name are read when they are there. Dates as `2026-05-01`, a
point for decimals. `--currency <code>` is for a file that names none. Importing a file again changes nothing, and a newer export replaces
the same days of the same campaigns. Always export full days, and either per campaign or per ad.

A refusal names the column or the row. Do not edit the numbers in the file to get past it: export again with the named column.
The platforms do not publish their exact column names, so if one was renamed, report it. What counts as a conversion is the
owner's setting on the platform: ask, and import only installs or purchases as buyers.

`unmatched` lists campaigns no app is known for. They stand in their own section and in no app's numbers. Ask the owner which
app each is for, then import again with `--app <app key>`, or name it under `campaigns` of that source in `stats/config.json`.

**Cost per buyer** is set against what one sale brings, from the app's own profile: *under* earns at every store cut, *near*
only at the smaller cut, *over* loses money. No price on record, or another currency, gives no marker. For Meta, TikTok,
Snapchat and Reddit the stores can count buyers when the tag in the ad's store link is the ad's own name, and no other ad
uses that name. The stores leave out very small counts, so such a cost reads too high when numbers are low.

## Learnings

- `sl-stats learnings start <app key>` saves the store page's first 30 days as its starting snapshot, once.
- `sl-stats learnings compare <app key> --changed <date>` gives the 14 days before and after a change and a proposed entry. Nothing is written.

You judge it: fill in `seen`, `concluded` and `changed`, keep `sureness` as given (never `split-test`; this is not one), and say when
`tooFew` or `complete: false` makes it weak. Then `sl-learnings add --from <file.json>`.

## A copy on a private page

Only when the owner asks. `sl-stats page --publishable` writes `stats/dashboard-publishable.html`: no scripts, no paths of
this machine, no error texts. It still holds their sales and ad spend, so publish it only as a private page, and never change who can see it.

## Rehearsal

`sl-stats collect --recorded <answers.json> --today <date> --root <folder>` runs on recorded answers: no network, no key. It refuses the
toolkit's own folder, so made-up numbers never mix with real ones. `test/fixtures/stats/` has answers and settings to copy.

## What it does not do

It never writes to an account, creates a campaign, answers a review, or loads the schedule. It does not ask Apple for the
page view reports. It does not give Google Play's number of ratings, which Google's files leave out.

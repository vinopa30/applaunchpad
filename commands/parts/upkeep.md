# Upkeep: what can lapse, the signing keys, the lower fees, the month's money

This part reads. Renewing, accepting an agreement, enrolling, paying, and making or moving a key are the owner's:
open the page, say what to look for, and stop there. The commands with `--on` write down what the owner said;
`--on` is the day it was said. Never fill one in from a guess, an email or an older file.

Every command takes `--dir <app folder>`. Every one prints JSON; exit 1 comes with a reason, exit 2 is a wrong call.

## The calendar

1. Run `sl-upkeep calendar`. It reads the signing certificates and provisioning profiles on the Apple account and on
   this Mac, the domains (the registry, and Vercel where the profile's `keychain.vercelToken` names a Keychain entry), and the
   stores' own deadlines. It writes `store/upkeep/calendar.json`, which the dashboard and the alerts read.
2. Tell the owner what is `late`, then what ends within 7 days, then within 30, each with what breaks.
3. Rows that say "not known" are open questions, not good news. No account tells the membership, the Paid Apps
   agreement, the keys' end dates or the scheduler: ask for each once, with the page the row names, then record it:

```
sl-upkeep date apple-membership 2027-06-01 --on 2027-01-15
sl-upkeep date "Music licence" 2027-09-30 --breaks "The trailer has to come down." --on 2027-01-15
sl-upkeep date play-key none --on 2027-01-15
sl-upkeep date play-target-2026 done --on 2027-01-15
```

- The first word is the row's `id`, or a new name; a new name needs `--breaks`. `--source` says where the owner looked.
- Renewed: give the same name its new date. The calendar never moves a typed date by itself.
- `none`: it has no end date, or it lapsed and is not needed any more.
- `done`: only for a store deadline, once the app meets it. Check the build first (SDK or target level), do not take
  it from memory. Until then a passed deadline stays `late`.
- A store deadline marked "expected" is a guess from earlier years. When the row "since the list was last read"
  shows up, read the pages it names again and correct `lib/upkeep/deadlines.json` in the toolkit, with the new day in `checkedOn`.
- A reading that failed keeps the date read in the last 7 days and says so; after that it is "not known". A 403 from Apple
  means the key may not see certificates: the owner decides whether to give it that right.

Other domains that matter to the app go into the lists below.

## The signing keys

`sl-upkeep keys` looks at each Android key store the profile names: it is there, a second copy is there, both are the same
bytes, they are in different folders and outside git, and the password in the Keychain opens it. The password is
never shown; do not read it out of the Keychain yourself. macOS may ask the owner to allow the reading: say so first.

Ask once whether Play holds the app signing key (Play Console, the app, App integrity), then
`sl-upkeep play-signing yes --on 2027-01-15`. With "no", a lost key means the app can never be updated again.

If something is wrong, say what and let the owner copy or move the file. Never do it for them, never make a new key.

## What the owner lists once

Key stores, fixed costs and extra domains come from a file, checked before anything is kept:

```
sl-upkeep lists --from lists.json --on 2027-01-15
```

```json
{
  "keystores": [{ "what": "Upload key", "file": "~/keys/upload.jks", "backup": "/Volumes/Safe/upload.jks", "alias": "upload", "keychain": "upload-key-password" }],
  "fixedCosts": [
    { "what": "Apple membership", "cents": 9900, "currency": "USD", "per": "year", "split": { "sample-app": 1, "other-app": 1 } },
    { "what": "Scheduler", "cents": 2900, "currency": "USD", "per": "month", "from": "2027-01" }
  ],
  "domains": ["example.com"]
}
```

`keychain` is the name of the entry, never the password. `split` is how the owner shares a cost over apps, in parts, by app key;
put the same line in each app's list. `from` and `to` are months. A list replaces the one before it, so start from what
the profile has. An empty `fixedCosts` means "there are none"; leaving it out means "not said".

## The lower-fee programmes

`sl-upkeep fees` says for each store whether the owner is enrolled, what it is worth on one sale and on the sales collected, the
limit, the conditions and the page to open. Ask once, then `sl-upkeep enrolled apple yes --on 2027-01-15` (or `play`, or `no`).

Not enrolled: show the working for one sale and the conditions, open the page named under `open`, and stop. Enrolling is a legal
declaration about every account the owner controls. Once both stores are settled, the readiness check is told with
`sl-profile decide reduced-fee --on 2027-01-15`, and with `sl-profile decide renewals --on 2027-01-15` when no calendar row is
"not known". If the report warns that its facts are old, read the pages under `sources` and correct `lib/upkeep/fees.json` first.

## The month's money

`sl-upkeep money --month 2027-01` after the stores' monthly reports are collected. It writes `money.md` and `money.json` in
`store/upkeep/rounds/<id>/`; the same folder is used again until the month is closed.

- "Not closed yet" means a store's payout report is not in. Say that; never read it as 0 and never work out a profit yourself.
- A store that truly paid nothing: the owner looks at its payout page, then add `--no-payout play`.
- `--all` adds every app the dashboard knows a folder for, and names the ones left out.
- Currencies are never added together. The difference between estimate and payout is explained only as far as the
  numbers go; do not invent the rest.
- It is not tax advice. Say so when you hand it over.

## Learnings

`sl-upkeep learnings start` once, after the first calendar. Later `sl-upkeep learnings` lists what lapsed and what was
renewed with 7 days or less to go. It records nothing: agree with the owner what to change, fill in `changed`, and add
the entry with `sl-learnings add --from entry.json`. "Unclear" means nobody looked in between: leave it out.

## Rehearsal, and starting again

A sample app never reaches the network or the Keychain: it reads `store/fixture-upkeep.json` (`{"answers": [...], "mac": {...}}`) when there is one, and
says "not known" for the rest. Every command can be run again at any time; there is nothing to resume.

If a command refuses, pass on its reason. Do not edit the calendar or the profile by hand to get past it.

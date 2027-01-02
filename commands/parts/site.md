# Part: site

The app's own website: home, privacy, support and press kit, made from the profile, the store text and the
library; then its address, its domain and its numbers. Everything is done with `sl-site`; every command takes
`--dir <app folder>` and prints JSON. Exit 0 is done, 1 is refused or failed with the reason, 2 is a wrong call.

`sl-site show` says at any time which round is open, how far it got, what the owner marked and what comes next.
Start there when you come back to a site that was begun: nothing has to be repeated.

## Rehearsal and live

The profile's `live.site` and `live.domain` decide, each for itself. While one is off, its commands are a
rehearsal: every step is walked through, nothing leaves this machine, no link in the profile changes, and the
file named in the result (`wouldSend`) says exactly what a live run would send. Say "rehearsal" when you report
one; never say the site is up. Turning a gate on is the owner's own edit of the profile. Do not offer to do it.
Reading domain prices is allowed in a rehearsal too, except in a sample app.

## 1. Settle the facts

`sl-site build` refuses and lists every fact that is missing. Ask the owner for those, in one go, and write only
what they said. Never fill one in yourself: these words are published as the owner's legal statements.

| In the profile | What to ask |
| --- | --- |
| `site.contact` | The address readers write to. It is public |
| `site.dataUse` | For each thing under `collects`: why, and who receives it, in the owner's words |
| `site.childrenText` | Only for an app for under 13s that collects data: the owner's wording, best from a lawyer |
| audience | Whether it is for children, and the age bands; recorded with the command below |
| `site.home` | Only when the app lives under the studio's address: `studio`, with that address in `site.domain` |
| `site.project` | Only when the name made from the app's name is not wanted |

`sl-profile decide audience --apple-kids yes|no --play-ages <band,band> --on <date>` records the audience.

Optional: `site.tagline` (first line of the page), `site.webFont` (a font file in the app's folder whose licence
covers websites; ask, since an app licence often does not), `links.apple` and `links.play` (the store pages once
the app is on sale; until then the page says "Coming to"), `site.appleProviderToken` (Apple shows it in the first
campaign link made in App Store Connect; without it presses are counted but Apple cannot name buyers).

If the profile lists nothing under `collects`, the privacy page says the app collects nothing. Ask the owner
whether that is true, counting every library in the app, before you go on.

Support questions are in `store/site/faq.json`, a list of `{id, question, answer, addedOn}`.

## 2. Build and check

1. `sl-site build` builds into the open round, or a new one after a version went live. `sl-site build --new` starts
   a new round anyway. Tell the owner the notes in the result, above all that no lawyer reviewed the text.
2. `sl-site check` checks links, files, sizes, wording and prices, and takes a picture of each page at
   phone and desktop width. Exit 1 lists the problems. Mend the source (profile, store text, FAQ, library), never
   the built files, then build and check again.
3. Look at every picture yourself. Judge: is the first screen clear about what the app is; is any text cut,
   crowded or hard to read; do the screenshots show the best of the app and belong to this version; is every
   sentence true. The check cannot see these. Fix what is wrong before the owner sees it.
4. `sl-site open` serves the build on this machine until stopped, for the owner to click through. Run it in the
   background and give them the address it prints.

## 3. Ask, then put it up

1. Optional: `sl-site preview` puts the version on a private address that only people signed in to the Vercel team
   can open. Needs `live.site`.
2. `sl-site ask` puts exactly these files on the desk with their pictures. From the second version on it needs
   `sl-site ask --what "<what changed>"`: one plain sentence, because the learnings are written from it.
3. The owner marks it on the page of `sl-desk open`. Any later build needs a new check and a new OK.
4. `sl-site live` puts the approved files on the site's address. Only when they are live and the address answers
   does it write the privacy, support and marketing links into the profile.

Before the first live run the owner needs: a Vercel account on a plan that allows a commercial site (they check
the terms), the team's id in `site.team`, and an access token in the Keychain with the entry's name in
`keychain.vercel`. Never ask for the token in the conversation.

If the result says `not reachable yet`, pass on its `toDo` list (usually DNS records) and run the same command
again later. If it says `waiting`, run it again: it only looks, and sends nothing twice.

## 4. A domain

1. `sl-site domains` lists names made from the app's name and handle, with the first price, the renewal price, the
   source and the day. `sl-site domains <name> <name>` looks up others. Recommend one: short, easy to say, and
   with a renewal price the owner would pay every year. A cheap first year with a dear renewal is not cheap.
   You cannot judge trademarks; tell the owner to check the name.
2. The owner sets the most a domain may cost in `site.domainLimitCents` (US cents). Without it nothing is bought.
3. `sl-site domain-ask <name>` puts the name, price and renewal on the desk. The owner also chooses there whether
   it renews by itself.
4. `sl-site domain-buy <name>` reads the price again and buys once. Needs `live.domain`, `keychain.vercel`,
   `site.team`, and `keychain.domainContact`: a Keychain entry holding JSON with firstName, lastName, email, phone,
   address1, city, state, zip and country of the registrant. The owner makes that entry; do not ask for its content.
5. After a completed order the address on every page changes: build, check, ask and go live again.

One app gets one domain. A domain bought elsewhere goes into `site.domain` by hand, and `sl-site live` then says
which DNS records it needs.

## 5. Numbers and learnings

The site counts visits and store presses per day, without cookies or anything about the reader. The counts need
a store: the owner connects an Upstash Redis database to the project in Vercel's Marketplace, which is free for
small sites (read the current price with them), then puts up a new version. `site.counts` in the profile holds
`host` (the database's address, without https) and `keychain` (the name of the entry with its read-only token).

- `sl-site stats` reads the last days into the collected numbers; `sl-site stats --since <YYYY-MM-DD>` reads further
  back. `null` means no data. Never report it as 0. Today's number is not final.
- `sl-site learnings start` saves where the site began, once there are numbers, before the first change.
- `sl-site learnings propose` compares the same number of whole days before and after the last version. Show it to
  the owner; `sl-site learnings propose --add` keeps it. Do not claim more than its `concluded` says.

## When it refuses

Say the reason in plain words and what would settle it. Do not work round it.

- "has not approved", "not the ones the owner approved": check, ask again, and wait for the owner.
- "already has a project": another site may live there. The owner says whether it is theirs (`site.projectId`) or
  picks another name (`site.project`). Never guess.
- "now costs", "above the limit", "not free": ask again with the new price, or look for another name.
- "check by hand", "the answer was lost": something was sent and nobody knows what came of it. Look at the Vercel
  account with the owner. Never remove the record, and never buy or send again to find out.

## What this part does not do

It gives no legal advice, moves no existing domain or site, sets no DNS records at other companies, writes no
blog, sends no mail, and does not go back to an older version by itself: build the older content as a new one.

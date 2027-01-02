# The kit for the game: counting play, and remote settings

| File | For |
|---|---|
| `kit.js` | Expo, React Native, the web. One plain module, no packages |
| `SlKit.cs` | Unity. One file, no packages |
| `receiver.mjs` | the receiving end: an interface, and a simple server that writes files |

`sl-tests analytics kit` copies the right file into the game, with `sl-kit-config.json` beside it, made from the
app's counting plan. Do not write that file by hand: `enabled` in it follows the owner's decision.

## Putting it in

```js
import AsyncStorage from '@react-native-async-storage/async-storage'; // on the web: localStorage
import { createKit } from './kit.js';
import config from './sl-kit-config.json';

const kit = createKit({
  config,
  defaults: { 'pack.starter.coins': 1000 }, // every value that may ever be set from outside
  storage: AsyncStorage,
  existingPlayer: hasOldSave,
});
const { values } = await kit.start();       // before the game uses a value
kit.track('tutorial', { step: 'welcome' });
kit.flush();                                // at the start, and when the game goes to the background
```

```csharp
SlKit.Begin(configText, new Dictionary<string, object> { { "pack.starter.coins", 1000.0 } },
    existingPlayer: hasOldSave, ready: () => StartGame(SlKit.Number("pack.starter.coins")));
SlKit.Track("tutorial", new Dictionary<string, object> { { "step", "welcome" } });
SlKit.Flush();
```

- **`first_run` and `session` are counted by the kit.** Send every other event of the plan yourself. An event or a
  value that is not in the plan is dropped.
- **`existingPlayer` must be right.** Somebody who played before the kit was there joins no test. If old players
  come in as new ones, the result is about the wrong people.
- **Purchases:** send `purchase` after the store confirmed it, once, not when purchases are restored. `cents` is the
  list price in the owner's own currency, from a table in the game, not what the player's store showed: amounts
  in different currencies would be added up.
- **`defaults` are the game's own values.** They are used when the file cannot be read, when a value has the wrong
  sort, and when the kill switch is on. A key that is not in `defaults` can never be set from outside.
- **Show the player a switch** and connect it to `setEnabled`. Off throws away what was waiting and makes a new
  install number. The player stays in their test group, so the game does not change under them, but their
  later purchases are not seen: they count as players who did not buy.

An app that has analytics already keeps them. List the events it sends under `existing` in the counting plan: the
checker then refuses to take one over. The kit runs beside the other and sends nothing through it.

## What leaves the device

Nothing while `enabled` is false. Then only the events of the plan, each with its day (UTC), a random number, and
the test and group. No advertising id, no device model, no typed text, no time of day.

| `idKind` | What it is | What it costs |
|---|---|---|
| `session` | a new number at every start | Money per player and how many come back cannot be counted |
| `install` | one number per installed copy, sent with every event | Both stores count it as an identifier, so the privacy answers must name it |

With both kinds the kit keeps one random number **on the device**, also while counting is off, because a player has
to stay in the same test group. With `session` it is never sent. In some countries storing it may already need the
player's yes; that is a question for the owner's legal advice.

Reading the settings file is a plain download: its host sees the network address, as with any download.

`sl-tests analytics privacy` says how the privacy answers change. They change **before** the build goes out.

## Settings

The game reads one JSON file at its start, from `settingsUrl`. It is waited for three seconds at most. Without a
network the last file is used for three days, then the built-in values. So a stopped test reaches a player at
their next start with a network, and after three days everybody else.

- Values never change in the middle of a session.
- A player's group comes from a hash of the test's id and the number on the device, so it stays the same and two
  tests split the players independently. Both kits work it out the same way.
- `off: true` is the kill switch: built-in values, no tests.
- The host must serve the file over https and must not hold on to old copies for long. For a web game it must
  allow requests from the game's address (`access-control-allow-origin`).

## Receiving

`createReceiver({ plan, store })` is the interface: `store.add(batchId, { received, events })` keeps a batch and
answers false when it was there already. The kit sends a batch again with the same id until it was confirmed,
so a store that forgets ids would count twice.

The simple option writes one file per batch:

```
node receiver.mjs <folder> <counting-plan.json> [port]
```

It listens on the local machine only. Put a host with https in front, and there:

- write no network addresses to a log, or the privacy answers are wrong;
- limit how many requests one address may send and how large the folder may grow. The server does neither.

Anybody who finds the address can send made-up events that fit the plan. It costs them a little work and nothing
stops it. Many of them in one group show up as an uneven split, which makes the result invalid; spread evenly
they do not show. So look at a surprising winner beside the store's own sales before it goes to everyone.

Copy the folder to where `sl-tests` runs, and name it in the profile as `tests.analytics.events`.

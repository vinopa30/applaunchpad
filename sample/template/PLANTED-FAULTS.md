# Planted faults

The sample app is wrong on purpose in these places, so that the readiness check has something to find.
Both profiles carry all of them. This file is not copied into a sample app.

| Fault | Where |
|---|---|
| No app bundle for Play (`bundle.play` is false) | `build-settings.phone.json`, `build-settings.tablet.json` |
| No Play store record (`playRecord` is false) | `store/fixture-state.json`, read by the readiness fixture |
| The privacy link is dead: `https://example.invalid/privacy` | `store/profile.*.json`, `links.privacy` |
| One licence entry has an empty `note` (the watering sound) | `store/profile.*.json`, `licences` |
| The design notes contain the banned word "Zorbling" (a made-up product name) | `design-notes.md` |

The other links (`support`, `marketing`) are meant to count as answering.

Not a planted fault, but open: the caption font is a system font on this Mac, not an openly licensed font
file kept with the sample, and it has no entry under `licences`.

# A store listing experiment in the Play Console

Google Play has no way in for a script, so the owner does this by hand and you guide them, one step at a
time. You press nothing in the console yourself and never ask for a password or a code.

You are given: the file `play-form.json` of the test, which holds every value, and the test's id.

## Before the first step

- `rehearsal` in the file is true: read the steps through with the owner and press nothing. Say that it is one.
- Otherwise the owner has approved this test on the desk. Use the file's values exactly. If one of them cannot
  be entered, stop: the test has to be planned and approved again with a value that can.

## The steps

Source: https://support.google.com/googleplay/android-developer/answer/12053285 (read 2027-01-01). The console
changes often. If a name differs, go by its meaning, and write down what it is called now for your report.

1. Open the app, then Grow users > Store presence > Store listings. In the "Experiment" column of the listing,
   click Set up.
2. Name: `experimentName`. Type: `type`. For a localized one, choose the `languages`.
3. Another experiment is running already: stop here. Only one may run on this store at a time.
4. Target metric: `targetMetric`. Variants: `numberOfVariants`. Audience: `audiencePercent`, which is the share
   for all variants together; the rest see the page as it is.
5. Minimum detectable effect: the choice nearest to `minimumDetectableEffect`. Confidence level: `confidenceLevel`.
   The console works out its own duration. Ours decides when the result is read.
6. For each of `variants`, in this order: its name, then its text or its files, in the order they are listed.
7. Before the start, read the whole page back against the file: names, files, percentages. Then the owner
   presses start.

Record it with the day it was started: `sl-tests store hand <id> started --on <date>`.

## Reading the numbers

Type over the totals of each group since the start: how many visitors, and how many installed. They must be people
who were counted. If the page shows a number worked up to the size of the whole audience (it may be called
"scaled"), do not use it: the sums would be wrong. If it shows no other, give no results, and say so.

`through` is the last whole day in those numbers, which is often two or three days back. Put what the console
itself concludes into `storeSays`. Read every number back to the owner before you hand the file in: a result
that was given once is not read again.

## The end

- Stop: the owner ends the experiment and keeps the current listing. Record `stopped`.
- Winner: the owner applies the variant in the console. Record `applied`. Keep the new pictures or text in the
  listing files too, or the next push puts the old ones back.

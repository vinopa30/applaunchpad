// The one place that decides whether a write to a store or a browser page is real.
// Everything that can write asks here first; any doubt means rehearsal.

export const WHATS = Object.freeze([
  'push', 'browser', // the Store part
  'site', 'domain', // put a site version live; buy a domain
  'release', 'rollout', // upload a build to testers; move a staged release
  'channels', 'schedule', 'replies', // fill in social channels; schedule posts; answer reviews, mail, comments
  'tests', // start, stop or roll out a split test
  'tasks', // file work in the owner's task list
]);

// Why this is a rehearsal, or null when it is live.
function rehearsalReason(profile, what) {
  if (!WHATS.includes(what)) throw new Error(`unknown kind of write "${what}" (use one of ${WHATS.join(', ')})`);
  // anything but a plain false counts as the sample mark, so a badly typed one cannot go live
  if (profile?.sample !== undefined && profile.sample !== false) {
    return 'the profile is marked as a sample, and a sample can never be live';
  }
  if (profile?.live?.[what] !== true) return `the profile does not say live.${what}: true`;
  return null;
}

export function modeFor(profile, what) {
  return rehearsalReason(profile, what) === null ? 'live' : 'rehearsal';
}

export function assertLive(profile, what) {
  const reason = rehearsalReason(profile, what);
  if (reason !== null) throw new Error(`${what} is a rehearsal: ${reason}`);
}

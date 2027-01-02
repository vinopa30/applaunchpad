// Which app an ad campaign is for. What no app is known for is kept apart and shown, never dropped and
// never guessed.
import { UNMATCHED } from './days.mjs';

const plain = (text) => String(text ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// campaign: {id?, name?, appleId?, storeUrl?}; campaigns: the owner's own list from stats/config.json.
export function appOfCampaign(apps, campaign, campaigns = {}) {
  const said = campaigns[campaign.id] ?? campaigns[campaign.name];
  if (said !== undefined) {
    if (!apps.some((a) => a.key === said)) throw new Error(`stats/config.json gives a campaign to "${said}", which is not an app key`);
    return said;
  }
  const url = campaign.storeUrl ?? '';
  const appleId = campaign.appleId ?? /\/id(\d+)/.exec(url)?.[1];
  const packageName = /[?&]id=([\w.]+)/.exec(url)?.[1];
  const byId = apps.find((a) => (appleId && a.apple?.id === String(appleId)) || (packageName && a.play?.packageName === packageName));
  if (byId) return byId.key;
  // the app's whole name inside the campaign's name, and no other app's
  const name = ` ${plain(campaign.name)} `;
  const named = apps.filter((a) => plain(a.name).length >= 4 && name.includes(` ${plain(a.name)} `));
  return named.length === 1 ? named[0].key : UNMATCHED;
}

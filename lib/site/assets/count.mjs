// The only code this site runs on a server. It adds one to a number per day and keeps nothing else: no
// address, no browser, no time of day. Without a connected store it does nothing, and a page never waits for it.
const SITE = '__SITE__';
const STORES = ['apple', 'play'];

export async function POST(request) {
  const done = new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  try {
    const { KV_REST_API_URL: url, KV_REST_API_TOKEN: token, VERCEL_ENV: env } = process.env;
    // previews are our own visits; other sites' pages do not count here
    if (env !== 'production' || !url || !token || request.headers.get('sec-fetch-site') !== 'same-origin') return done;
    const text = await request.text();
    if (text.length > 200) return done;
    const { what, stores } = JSON.parse(text);
    const day = new Date().toISOString().slice(0, 10);
    const named = STORES.filter((s) => Array.isArray(stores) && stores.includes(s));
    const commands = [];
    if (what === 'visit') {
      // adding 0 marks that the button was there to press, so that "no presses" is not "no data"
      commands.push(['INCR', `${SITE}:visits:${day}`], ...named.map((s) => ['INCRBY', `${SITE}:clicks-${s}:${day}`, 0]));
    } else if (what === 'store' && named.length === 1) commands.push(['INCR', `${SITE}:clicks-${named[0]}:${day}`]);
    if (commands.length > 0) {
      await fetch(`${url}/pipeline`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(commands), signal: AbortSignal.timeout(3000) });
    }
  } catch { /* a number that is not counted must never be a reader's problem */ }
  return done;
}

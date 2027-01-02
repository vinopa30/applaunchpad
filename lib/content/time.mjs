// Dates and times of posts. A time is what the clock on the wall says in the owner's zone; what goes out
// is the moment in UTC, worked out for that very day, so a clock change in between moves nothing.
import { addDays } from '../stats.mjs';

export function checkZone(zone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    throw new Error(`"${zone}" is not a time zone (write it like Europe/Paris)`);
  }
  if (typeof zone !== 'string' || zone === '') throw new Error('the time zone is missing');
  return zone;
}

const formats = new Map();
function partsIn(zone, ms) {
  if (!formats.has(zone)) {
    formats.set(zone, new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return Object.fromEntries(formats.get(zone).formatToParts(ms).map((p) => [p.type, p.value]));
}

// {date, time} of a moment in the zone.
export function localOf(at, zone) {
  const p = partsIn(zone, new Date(at).getTime());
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

// The moment as an ISO string, or null where the clocks jump over that time. Of a time that comes twice,
// the first.
export function momentOf(date, time, zone) {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const offset = (ms) => {
    const p = partsIn(zone, ms);
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) - ms;
  };
  // the offsets a day either side are the only two this day can have
  const fits = [...new Set([offset(wall - 86400000), offset(wall + 86400000)])].map((o) => wall - o).sort((a, b) => a - b)
    .find((ms) => localOf(ms, zone).date === date && localOf(ms, zone).time === time);
  return fits === undefined ? null : new Date(fits).toISOString();
}

// The Monday of the date's week.
export function weekOf(date) {
  return addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
}

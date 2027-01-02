// Money as whole numbers of a currency's smallest unit ("cents"), so every sum is exact.
const decimals = (currency) => new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;

// The stats files hold amounts in the currency itself (2.54), not in cents.
export const toCents = (amount, currency) => Math.round(Number((amount * 10 ** decimals(currency)).toFixed(4)));

export function show(cents, currency) {
  const places = decimals(currency);
  const digits = String(Math.abs(cents)).padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  const text = places === 0 ? whole : `${whole}.${digits.slice(-places)}`;
  return `${cents < 0 ? '-' : ''}${currency === 'USD' ? '$' : `${currency} `}${text}`;
}

// What is left of a price after the store's cut, half a cent rounding up, as lib/price.mjs does.
export const net = (cents, percent) => Math.floor((cents * (100 - percent) + 50) / 100);

export const sum = (list) => list.reduce((a, b) => a + b, 0);

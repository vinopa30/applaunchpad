// The few pieces of statistics the testing area needs, without a package. test/tests-math.test.mjs holds
// each one against a published table.

// The error function's tail by its continued fraction or series: good to about 1e-14.
function erfc(x) {
  const a = Math.abs(x);
  let value;
  if (a < 2.5) {
    let term = a;
    let sum = a;
    for (let n = 1; n < 200 && Math.abs(term) > 1e-17 * sum; n += 1) {
      term *= (-a * a) / n;
      sum += term / (2 * n + 1);
    }
    value = 1 - (2 / Math.sqrt(Math.PI)) * sum;
  } else {
    let f = 0;
    for (let n = 80; n > 0; n -= 1) f = (n / 2) / (a + f);
    value = Math.exp(-a * a) / (Math.sqrt(Math.PI) * (a + f));
  }
  return x >= 0 ? value : 2 - value;
}

export const normCdf = (z) => erfc(-z / Math.SQRT2) / 2;
const normPdf = (z) => Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);

// The place where a rising function passes a value.
function solve(f, want, low, high) {
  let [a, b] = [low, high];
  for (let i = 0; i < 80 && b - a > 1e-10; i += 1) {
    const mid = (a + b) / 2;
    if (f(mid) < want) a = mid; else b = mid;
  }
  return (a + b) / 2;
}

function checkShare(p) {
  if (!(p > 0 && p < 1)) throw new Error(`a share between 0 and 1 is needed, not ${p}`);
}

export function normInv(p) {
  checkShare(p);
  return solve(normCdf, p, -10, 10);
}

function logGamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  const t = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  const sum = c.reduce((s, v, i) => s + v / (x + 1 + i), 1.000000000190015);
  return -t + Math.log((2.5066282746310005 * sum) / x);
}

// The incomplete beta function (continued fraction, Lentz).
function betaShare(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - betaShare(1 - x, b, a);
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)) / a;
  let c = 1;
  let d = 1 / (1 - ((a + b) * x) / (a + 1));
  let h = d;
  for (let m = 1; m < 300; m += 1) {
    const even = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m));
    d = 1 / (1 + even * d);
    c = 1 + even / c;
    h *= d * c;
    const odd = (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 / (1 + odd * d);
    c = 1 + odd / c;
    h *= d * c;
    if (Math.abs(d * c - 1) < 1e-14) break;
  }
  return front * h;
}

export function tCdf(t, df) {
  const tail = betaShare(df / (df + t * t), df / 2, 0.5) / 2;
  return t > 0 ? 1 - tail : tail;
}

export function tInv(p, df) {
  checkShare(p);
  return solve((t) => tCdf(t, df), p, -1000, 1000);
}

// The chance of a chi-square value this large or larger.
export function chiTail(x, df) {
  if (x <= 0) return 1;
  const a = df / 2;
  const y = x / 2;
  let term = 1 / a;
  let sum = term;
  for (let n = 1; n < 2000 && term > sum * 1e-16; n += 1) {
    term *= y / (a + n);
    sum += term;
  }
  return Math.max(0, 1 - Math.exp(-y + a * Math.log(y) - logGamma(a)) * sum);
}

// A repeatable source of numbers from 0 up to 1 (mulberry32).
export function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

// How many of n happen, each with chance p. Above 200 expected on both sides the normal curve is close enough.
export function binomial(r, n, p) {
  if (p <= 0 || n <= 0) return 0;
  if (p >= 1) return n;
  if (p > 0.5) return n - binomial(r, n, 1 - p);
  if (n * p > 200) return Math.min(n, Math.max(0, Math.round(n * p + gauss(r) * Math.sqrt(n * p * (1 - p)))));
  // jump from one that happens to the next
  const step = Math.log(1 - p);
  let count = 0;
  for (let at = Math.floor(Math.log(1 - r()) / step); at < n; at += 1 + Math.floor(Math.log(1 - r()) / step)) count += 1;
  return count;
}

// The chance that a process with no real difference ever falls below -line in so many evenly spaced looks
// (Armitage, McPherson and Rowe's repeated integration).
function crossing(line, looks) {
  const step = 0.1; // in units of one look's spread
  let crossed = normCdf(-line);
  let density = null;
  for (let k = 1; k < looks; k += 1) {
    const from = -line * Math.sqrt(k);
    const size = Math.ceil((6 * Math.sqrt(k) - from) / step);
    const at = (i) => from + (i + 0.5) * step;
    const next = new Float64Array(size);
    for (let i = 0; i < size; i += 1) {
      if (k === 1) {
        next[i] = normPdf(at(i));
        continue;
      }
      const s = at(i);
      const first = Math.max(0, Math.floor((s - 6 - density.from) / step));
      const last = Math.min(density.values.length - 1, Math.ceil((s + 6 - density.from) / step));
      let sum = 0;
      for (let j = first; j <= last; j += 1) sum += density.values[j] * normPdf(s - (density.from + (j + 0.5) * step));
      next[i] = sum * step;
    }
    density = { from, values: next };
    const limit = -line * Math.sqrt(k + 1);
    for (let i = 0; i < size; i += 1) crossed += next[i] * step * normCdf(limit - at(i));
  }
  return crossed;
}

const known = new Map();

// How many standard errors below the original a group must be, at any one of so many looks, for the chance
// of ever stopping a harmless test to be `rate`.
export function harmLine(looks, rate) {
  if (!Number.isInteger(looks) || looks < 1) throw new Error('the number of looks must be 1 or more');
  checkShare(rate);
  const key = `${looks}/${rate}`;
  if (!known.has(key)) {
    let [a, b] = [0, 6];
    while (b - a > 0.0005) {
      const mid = (a + b) / 2;
      if (crossing(mid, looks) > rate) a = mid; else b = mid;
    }
    known.set(key, Number(((a + b) / 2).toFixed(3)));
  }
  return known.get(key);
}

// Checks a value against one of the shared shapes in schemas/, and says what is wrong in plain words.
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

export const KINDS = Object.freeze([
  'profile', 'scenes', 'shotlist', 'shoot', 'edit', 'library', 'decisions',
  'forms', 'stop', 'readiness', 'finding', 'learning', 'run',
]);

// A date that is on the calendar: Date rolls 02-30 over into March, so compare it back.
export function isDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

const FORMATS = {
  size: { test: (t) => /^[1-9]\d*x[1-9]\d*$/.test(t), say: 'a size written <width>x<height>' },
  date: { test: isDate, say: 'a real date written YYYY-MM-DD' },
  // a plain date, or an ISO date and time such as new Date().toISOString()
  timestamp: {
    test: (t) => isDate(t.slice(0, 10))
      && /^(T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(t.slice(10)),
    say: 'a date or time in ISO form',
  },
};

const ajv = new Ajv2020({ allErrors: true, verbose: true, strict: true, allowUnionTypes: true });
for (const [name, { test }] of Object.entries(FORMATS)) ajv.addFormat(name, test);

const compiled = new Map();
function checker(kind) {
  if (!KINDS.includes(kind)) throw new Error(`unknown shape "${kind}" (use one of ${KINDS.join(', ')})`);
  if (!compiled.has(kind)) {
    const file = new URL(`../schemas/${kind}.schema.json`, import.meta.url);
    compiled.set(kind, ajv.compile(JSON.parse(readFileSync(file, 'utf8'))));
  }
  return compiled.get(kind);
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// "/items/0/size" plus an optional last key becomes "items[0].size".
function fieldName(pointer, key) {
  const parts = pointer.split('/').slice(1).map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (key !== undefined) parts.push(key);
  return parts.reduce((name, part) => {
    if (/^\d+$/.test(part)) return `${name}[${part}]`;
    return name ? `${name}.${part}` : part;
  }, '');
}

const TYPE_WORDS = {
  string: 'text', number: 'a number', integer: 'a whole number', boolean: 'true or false',
  object: 'an object', array: 'a list', null: 'empty (null)',
};

function describe({ keyword, params, data, parentSchema }) {
  const got = JSON.stringify(data) ?? 'nothing';
  switch (keyword) {
    case 'type': return `must be ${[params.type].flat().map((t) => TYPE_WORDS[t]).join(' or ')}, got ${got}`;
    case 'enum': return `${got} is not one of ${params.allowedValues.map((v) => v ?? 'null').join(', ')}`;
    case 'const': return `must be ${params.allowedValue}, got ${got}`;
    case 'format': return `${got} is not ${FORMATS[params.format].say}`;
    case 'pattern': return `${got} does not match the pattern ${parentSchema.pattern}`;
    case 'minLength': return 'must not be empty';
    case 'minItems': return `needs at least ${params.limit} entry`;
    case 'uniqueItems': return 'lists the same entry twice';
    case 'minimum': return `must be ${params.limit} or more, got ${got}`;
    case 'exclusiveMinimum': return `must be more than ${params.limit}, got ${got}`;
    default: return `is not allowed (${keyword})`;
  }
}

function problemFrom(error) {
  const { keyword, instancePath, params } = error;
  if (keyword === 'required') return `${fieldName(instancePath, params.missingProperty)}: is missing`;
  if (keyword === 'additionalProperties') {
    return `${fieldName(instancePath, params.additionalProperty)}: is not a known field`;
  }
  const name = fieldName(instancePath) || '(the whole value)';
  if (keyword === 'propertyNames') return `${name}: "${params.propertyName}" is not a valid item id`;
  return `${name}: ${describe(error)}`;
}

// Rules plain JSON Schema cannot say. The value may be badly formed, so look before reading.
const EXTRA = {
  profile(value) {
    const devices = value?.devices;
    if (!isObject(devices) || !['phone', 'tablet'].includes(devices.mainTarget)) return [];
    const supported = [devices.apple, devices.play].filter(Array.isArray).flat();
    if (supported.includes(devices.mainTarget)) return [];
    return [`devices.mainTarget: "${devices.mainTarget}" is not one of the supported devices`];
  },
};

// Returns { ok, problems }: every problem at once, each naming its field.
export function validate(kind, value) {
  const check = checker(kind);
  check(value);
  const problems = (check.errors ?? [])
    .filter((e) => e.propertyName === undefined) // the "propertyNames" error already says it
    .map(problemFrom)
    .concat(EXTRA[kind]?.(value) ?? []);
  return { ok: problems.length === 0, problems };
}

// Returns the value, or throws one Error that lists every problem.
export function assertValid(kind, value) {
  const { ok, problems } = validate(kind, value);
  if (!ok) throw new Error(`the ${kind} is not valid:\n- ${problems.join('\n- ')}`);
  return value;
}

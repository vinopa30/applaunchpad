// Takes key-like text out of a build's output, line by line, before any of it reaches a file or a message.
const HIDDEN = '[hidden]';
const SECRET_NAME = /(pass(word|wd|phrase)?|secret|token|api_?key|private_?key|credential|signing_?key|auth)/i;
const SHORTEST = 8;

const RULES = [
  [/-----BEGIN [A-Z ]+-----.*?-----END [A-Z ]+-----/g, HIDDEN],
  // name=value, name: value and "name": "value"
  [/((?:[\w.-]*(?:password|passwd|passphrase|secret|token|api[_-]?key|private[_-]?key|credentials?)[\w.-]*)["']?\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, `$1${HIDDEN}`],
  // the signing tools take a password as the next word
  [/(--?(?:storepass|keypass|ks-pass|key-pass|pass|password|token|api-?key)[\s=]+)("[^"]*"|'[^']*'|\S+)/gi, `$1${HIDDEN}`],
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, `$1 ${HIDDEN}`],
  [/(:\/\/[^\s/:@]*:)[^\s/@]+@/g, `$1${HIDDEN}@`],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, HIDDEN],
  [/\b(?:AIza[\w-]{30,}|AKIA[A-Z0-9]{16}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|sk[-_](?:live|test|ant|proj)[-_][\w-]{10,})/g, HIDDEN],
];

// A function for one line at a time: a key block can run over many lines. env: values of variables whose
// names say they are secret are taken out wherever they turn up.
export function makeScrubber(env = process.env) {
  const values = Object.entries(env)
    .filter(([name, v]) => SECRET_NAME.test(name) && typeof v === 'string' && v.length >= SHORTEST && !v.startsWith('/'))
    .map(([, v]) => v).sort((a, b) => b.length - a.length);
  let inKey = false;
  return (line) => {
    let out = line;
    if (inKey) {
      const end = /-----END [A-Z ]+-----/.exec(out);
      if (!end) return HIDDEN;
      inKey = false;
      out = `${HIDDEN}${out.slice(end.index + end[0].length)}`;
    }
    for (const value of values) out = out.replaceAll(value, HIDDEN);
    for (const [pattern, by] of RULES) out = out.replace(pattern, by);
    const open = /-----BEGIN [A-Z ]+-----/.exec(out);
    if (open) {
      inKey = true;
      out = `${out.slice(0, open.index)}${HIDDEN}`;
    }
    return out;
  };
}

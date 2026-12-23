// Python's string semantics, where the librarian must match the Python prototype its model was tuned with, byte for byte:
// whitespace, lines, Unicode classes, slicing by code point, truthiness, str() of a JSON value, json.dumps, and the float
// sum of Python 3.12 and later. Checked against Python 3.13: the classes match on every character of Unicode 15.1.

/** What Python's str.isspace() and its patterns' \s take for whitespace, as the inside of a character class. */
const SPACE = "\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";

/** Python's \s, \w, \d and [^\W\d_] (a letter), for patterns with the `u` flag. */
export const S = `[${SPACE}]`;
export const W = "[\\p{L}\\p{N}_]";
export const D = "\\p{Nd}";
export const LETTER = "[\\p{L}\\p{Nl}\\p{No}]";

const SPACES = new RegExp(`${S}+`, "u");
const EDGE_SPACE = new RegExp(`^${S}+|${S}+$`, "gu");
const LINE_ENDS = /\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/;

/** str.split() with no separator: the words between runs of whitespace. */
export function split(text: string): string[] {
  return text.split(SPACES).filter(Boolean);
}

/** str.splitlines(). */
export function splitlines(text: string): string[] {
  const lines = text.split(LINE_ENDS);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function edges(chars: string): { start: RegExp; end: RegExp } {
  const set = `[${chars.replace(/[\\\]^-]/g, "\\$&")}]+`;
  return { start: new RegExp(`^${set}`, "u"), end: new RegExp(`${set}$`, "u") };
}

/** str.strip(), of whitespace or of `chars`. */
export function strip(text: string, chars?: string): string {
  if (chars === undefined) return text.replace(EDGE_SPACE, "");
  const { start, end } = edges(chars);
  return text.replace(start, "").replace(end, "");
}

/** str.lstrip(chars). */
export function lstrip(text: string, chars: string): string {
  return text.replace(edges(chars).start, "");
}

/** str.rstrip(chars). */
export function rstrip(text: string, chars: string): string {
  return text.replace(edges(chars).end, "");
}

/** text[start:end], counted in code points as Python counts. */
export function slice(text: string, start: number, end?: number): string {
  return Array.from(text).slice(start, end).join("");
}

/** len(text). */
export function length(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/** Python's order of strings: by code point. */
export function compare(a: string, b: string): number {
  const left = a[Symbol.iterator]();
  const right = b[Symbol.iterator]();
  for (;;) {
    const x = left.next();
    const y = right.next();
    if (x.done || y.done) return x.done ? (y.done ? 0 : -1) : 1;
    const step = x.value.codePointAt(0)! - y.value.codePointAt(0)!;
    if (step !== 0) return step;
  }
}

/** sorted(items), of strings. */
export function sorted(items: Iterable<string>): string[] {
  return [...items].sort(compare);
}

/** Whether Python takes a value parsed from JSON for true: an empty list or object is false there. */
export function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === "object") return Object.keys(value).length > 0;
  return Boolean(value);
}

/** `value or fallback`. */
export function or<T>(value: unknown, fallback: T): unknown {
  return truthy(value) ? value : fallback;
}

/** Whether a parsed JSON value is a dict. */
export function isDict(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** What a `for` loop goes through in a parsed JSON value: a list's items, a string's characters, a dict's keys. */
export function iterate(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") return Array.from(value);
  if (isDict(value)) return Object.keys(value);
  throw new TypeError(`'${pyType(value)}' object is not iterable`);
}

function pyType(value: unknown): string {
  if (value === null || value === undefined) return "NoneType";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
  return typeof value;
}

/** str(value), of a value parsed from JSON. A float that JSON wrote as 2.0 reads as 2 here, where Python says 2.0. */
export function str(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (Array.isArray(value)) return `[${value.map(repr).join(", ")}]`;
  if (isDict(value)) return `{${Object.entries(value).map(([key, item]) => `${repr(key)}: ${repr(item)}`).join(", ")}}`;
  return String(value);
}

const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;

/** repr(value): strings quoted as Python quotes them. */
function repr(value: unknown): string {
  if (typeof value !== "string") return str(value);
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = quote;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (char === "\\" || char === quote) out += `\\${char}`;
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (char === "\t") out += "\\t";
    else if (char !== " " && UNPRINTABLE.test(char)) {
      out += code < 0x100 ? `\\x${hex(code, 2)}` : code < 0x10000 ? `\\u${hex(code, 4)}` : `\\U${hex(code, 8)}`;
    } else out += char;
  }
  return out + quote;
}

function hex(code: number, width: number): string {
  return code.toString(16).padStart(width, "0");
}

/** json.dumps(value, ensure_ascii=False): ", " between items and ": " after keys. */
export function dumps(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(dumps).join(", ")}]`;
  if (isDict(value)) return `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${dumps(item)}`).join(", ")}}`;
  return JSON.stringify(value) ?? "null";
}

/** sum(values) of floats, as Python 3.12 and later add them: with Neumaier's compensation, so 0.1 + 0.2 + 0.3 is 0.6. */
export function sum(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let total = values[0]!;
  let compensation = 0;
  for (const value of values.slice(1)) {
    const next = total + value;
    compensation += Math.abs(total) >= Math.abs(value) ? total - next + value : value - next + total;
    total = next;
  }
  return compensation !== 0 && Number.isFinite(compensation) ? total + compensation : total;
}

/** PurePath.stem of a file name. */
export function stem(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(0, dot) : name;
}

/** str.removesuffix(suffix). */
export function removesuffix(text: string, suffix: string): string {
  return suffix && text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}

/** str.replace(old, new): every occurrence, with no `$` patterns. */
export function replaceAll(text: string, old: string, replacement: string): string {
  return text.split(old).join(replacement);
}

/** re.escape(text) for a pattern with the `u` flag, which refuses escapes of characters that need none. */
export function escape(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, (char) => (char === "-" ? "\\x2d" : `\\${char}`));
}

// Marked regions: the published numbers live in exactly one place (stats.json,
// measured by bin/stats.js) and every README / site page carries them inside a
// marker, so a rewrite touches only the marked text and a check can tell when
// it drifts. Two syntaxes, one per host language:
//
//   Markdown / HTML   <!-- stats:core-size -->~6.2 KB<!-- /stats -->
//   JavaScript        /*stats:core-size*/"~6.2 KB"/*/stats*/
//
// A JS region holds a LITERAL (the value is JSON-encoded: a string or a number),
// so it can sit in any expression — `"core " + /*stats:core-size*/"~6.2 KB"/*/stats*/` or
// `${/*stats:core-size*/"~6.2 KB"/*/stats*/}` inside a template literal.

const SYNTAXES = [
	{
		pattern: /(<!-- stats:([\w-]+) -->)([\s\S]*?)(<!-- \/stats -->)/g,
		encode: (value) => String(value)
	},
	{
		pattern: /(\/\*stats:([\w-]+)\*\/)([\s\S]*?)(\/\*\/stats\*\/)/g,
		encode: (value) => JSON.stringify(value)
	}
];

/**
 * Rewrite every marked region in `text` from `values`.
 *
 * @param {string} text
 * @param {Record<string, string|number>} values  region key → rendered value
 * @returns {{ text: string, regions: number, unknown: string[] }}
 *   the rewritten text, how many regions it holds, and keys with no value
 */
export const render = (text, values) => {
	const unknown = [];
	let regions = 0;

	const out = SYNTAXES.reduce((acc, syntax) => {
		return acc.replace(syntax.pattern, (whole, open, key, _body, close) => {
			regions += 1;

			if(!Object.prototype.hasOwnProperty.call(values, key)) {
				unknown.push(key);

				return whole;
			}

			return open + syntax.encode(values[key]) + close;
		});
	}, text);

	return { text: out, regions, unknown };
};

/**
 * Bytes → KB rounded the way we publish it (base 1024, like bin/build.js).
 *
 * @param {number} bytes
 * @param {number} [digits=1]  decimal places
 * @returns {number}
 */
export const toKB = (bytes, digits = 1) => Number((bytes / 1024).toFixed(digits));

/**
 * Escape text for a shields.io static badge path segment
 * (`-` → `--`, `_` → `__`, space → `_`, then URI-encode).
 *
 * @param {string} text
 * @returns {string}
 */
export const shieldsText = (text) => encodeURIComponent(
	text.replace(/-/g, "--").replace(/_/g, "__").replace(/ /g, "_")
);

/**
 * Line-level diff summary: the first differing line of two texts, for a
 * readable `stats:check` failure.
 *
 * @param {string} before
 * @param {string} after
 * @returns {string}
 */
export const firstDiff = (before, after) => {
	const a = before.split("\n");
	const b = after.split("\n");
	const index = a.findIndex((line, i) => line !== b[i]);
	const at = index === -1 ? a.length : index;

	return `line ${at + 1}:\n    - ${(a[at] || "").trim()}\n    + ${(b[at] || "").trim()}`;
};

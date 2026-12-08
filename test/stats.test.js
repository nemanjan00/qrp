import test from "node:test";
import assert from "node:assert/strict";
import { render, toKB, shieldsText, firstDiff } from "../bin/regions/index.js";

// bin/stats.js rewrites the published numbers through these marked regions.

test("stats regions: markdown/html markers are rewritten in place, text around them kept", () => {
	const out = render("core is **<!-- stats:core -->~5.9 KB<!-- /stats --> min+gzip**", { core: "~6.2 KB" });

	assert.equal(out.text, "core is **<!-- stats:core -->~6.2 KB<!-- /stats --> min+gzip**");
	assert.equal(out.regions, 1);
	assert.deepEqual(out.unknown, []);
});

test("stats regions: JS markers hold a JSON-encoded string literal", () => {
	const src = "const s = \"core \" + /*stats:core*/\"old\"/*/stats*/ + \".\";";
	const out = render(src, { core: "~6.2 KB \"min\"" });

	assert.equal(out.text, "const s = \"core \" + /*stats:core*/\"~6.2 KB \\\"min\\\"\"/*/stats*/ + \".\";");
});

test("stats regions: several regions, unknown keys left untouched and reported", () => {
	const src = "<!-- stats:a -->1<!-- /stats --> <!-- stats:b -->2<!-- /stats --> <!-- stats:a -->3<!-- /stats -->";
	const out = render(src, { a: "x" });

	assert.equal(out.text, "<!-- stats:a -->x<!-- /stats --> <!-- stats:b -->2<!-- /stats --> <!-- stats:a -->x<!-- /stats -->");
	assert.equal(out.regions, 3);
	assert.deepEqual(out.unknown, ["b"]);
});

test("stats regions: rendering is idempotent", () => {
	const once = render("<!-- stats:n -->0<!-- /stats -->", { n: "540" }).text;

	assert.equal(render(once, { n: "540" }).text, once);
});

test("stats helpers: KB rounding and shields.io escaping", () => {
	assert.equal(toKB(6349), 6.2);
	assert.equal(toKB(22863, 0), 22);
	assert.equal(shieldsText("~6.2 KB min+gzip"), "~6.2_KB_min%2Bgzip");
	assert.equal(shieldsText("build-step a_b"), "build--step_a__b");
});

test("stats helpers: firstDiff names the first differing line", () => {
	assert.match(firstDiff("a\nb\nc", "a\nB\nc"), /^line 2:\n {4}- b\n {4}\+ B$/);
});

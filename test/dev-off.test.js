import "./setup.js";

import test from "node:test";
import assert from "node:assert/strict";
import esbuild from "esbuild";

import { state, el, mount } from "../qrp/index.js";

test("without dev mode a stale snapshot is silent", { skip: globalThis.__QRP_DEV__ === true && "dev mode forced on" }, async () => {
	const warnings = [];
	const original = console.warn;
	const s = state({ count: 1 });

	console.warn = (...args) => warnings.push(args.join(" "));

	try {
		mount(document.createElement("div"), () => el("p", {}, s.count));
		s.count = 2;
		await new Promise((resolve) => setTimeout(resolve, 0));
	} finally {
		console.warn = original;
	}

	assert.deepEqual(warnings, []);
});

// The production build (bin/build.js defines __QRP_DEV__ false) must carry no
// dev code: same esbuild settings, then look for anything dev-only.
const prodBuild = (entry) => esbuild.build({
	entryPoints: [entry],
	bundle: true,
	write: false,
	format: "esm",
	minify: true,
	target: "es2022",
	external: ["../qrp/index.js"],
	define: { __QRP_DEV__: "false" }
}).then((result) => result.outputFiles[0].text);

test("the production core and html carry no dev-mode code", async () => {
	const core = await prodBuild("qrp/index.js");
	const htmlOut = await prodBuild("html/index.js");

	[core, htmlOut].forEach((out) => {
		assert.doesNotMatch(out, /stackTraceLimit|one-time read|qrp\.dev|__QRP_DEV__|isn't reactive state/);
	});
});

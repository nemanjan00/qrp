import "./dev-mode.js";
import "./setup.js";

import test from "node:test";
import assert from "node:assert/strict";

import { state, el, mount, when, list, untracked, effect, scoped, batch } from "../qrp/index.js";
import { html } from "../html/index.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// Run fn with console.warn captured; returns the warnings after effects and
// the dev microtasks have settled.
const warningsOf = async (fn) => {
	const warnings = [];
	const original = console.warn;

	console.warn = (...args) => {
		warnings.push(args.join(" "));
	};

	try {
		await fn();
		await tick();
	} finally {
		console.warn = original;
	}

	return warnings;
};

const root = () => document.createElement("div");

test("a snapshot child warns when its key changes, naming key, tag and read site", async () => {
	const s = state({ count: 3 });

	const warnings = await warningsOf(async () => {
		mount(root(), () => el("p", {}, s.count));
		await tick();
		s.count = 4;
	});

	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /^qrp: \.count changed \(3 → 4\), but <p> still shows a one-time read of it/);
	assert.match(warnings[0], /dev-warnings\.test\.js:\d+:\d+/);
	assert.match(warnings[0], /\(\) => …/);
	assert.match(warnings[0], /SHARP-EDGES/);
});

test("nothing warns until the key is written (static data in state is fine)", async () => {
	const s = state({ label: "Revenue" });

	const warnings = await warningsOf(() => {
		mount(root(), () => el("p", {}, s.label));
	});

	assert.deepEqual(warnings, []);
});

test("a derived prop value (ternary) warns on change", async () => {
	const s = state({ active: true });

	const warnings = await warningsOf(() => {
		mount(root(), () => el("p", { class: s.active ? "a" : "b" }));
		s.active = false;
	});

	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /\.active changed \(true → false\), but <p>/);
});

test("a value read earlier and passed through unchanged is caught by value", async () => {
	const s = state({ name: "Ann" });

	const warnings = await warningsOf(() => {
		mount(root(), () => {
			const name = s.name;

			return el("span", {}, "Hi ", name);
		});
		s.name = "Bo";
	});

	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /\.name changed .* <span> .*passed as a child/);
});

test("an array spread (...arr.map) warns when the array grows", async () => {
	const s = state({ items: ["a"] });

	const warnings = await warningsOf(() => {
		mount(root(), () => el("ul", {}, ...s.items.map((x) => el("li", {}, x))));
		s.items.push("b");
	});

	assert.ok(warnings.some((w) => /\.length changed \(1 → 2\), but <ul>/.test(w)), warnings.join("\n"));
});

test("thunks, effects, untracked, handlers and state() initial values never warn", async () => {
	const s = state({ count: 1, name: "Ann" });
	let button;

	const warnings = await warningsOf(() => {
		mount(root(), () => {
			const local = state({ draft: s.name });
			let seen;

			effect(() => {
				seen = s.count;
			});

			button = el("button", { onclick: () => { s.count = s.count + 1; } }, "+");

			return el("div", {},
				el("p", {}, () => s.count),
				el("p", { title: () => s.name }),
				el("p", {}, untracked(() => s.name)),
				el("p", {}, () => local.draft + seen),
				button);
		});
		button.click();
		s.name = "Bo";
	});

	assert.deepEqual(warnings, []);
});

test("a read-modify-write during a build is not a snapshot", async () => {
	const tickState = state({ version: 0 });

	const warnings = await warningsOf(() => {
		mount(root(), () => {
			tickState.version += 1;

			return el("p", {}, "x");
		});
		tickState.version += 1;
	});

	assert.deepEqual(warnings, []);
});

test("a when() branch rebuilt by the write doesn't warn", async () => {
	const s = state({ tab: "a" });

	const warnings = await warningsOf(() => {
		mount(root(), () => el("div", {}, when(() => s.tab, () => el("p", {}, s.tab))));
		s.tab = "b";
	});

	assert.deepEqual(warnings, []);
});

test("a disposed component doesn't warn", async () => {
	const s = state({ count: 1 });

	const warnings = await warningsOf(() => {
		const handle = mount(root(), () => el("p", {}, s.count));

		handle.dispose();
		s.count = 2;
	});

	assert.deepEqual(warnings, []);
});

test("list() rows over constant data never warn", async () => {
	const TASKS = [{ id: 1, title: "Invite", hint: "Add people" }];
	const s = state({ range: "7d" });
	const DATA = { "7d": [{ id: 1, label: "Users" }], "30d": [{ id: 1, label: "Users" }] };

	const warnings = await warningsOf(() => {
		mount(root(), () => el("div", {},
			el("ul", {}, list(() => TASKS, (t) => t.id, (t) => el("li", {}, t.title, el("small", {}, t.hint)))),
			el("ul", {}, list(() => DATA[s.range], (m) => `${s.range}-${m.id}`, (m) => el("li", {}, m.label)))));
		s.range = "30d";
	});

	assert.deepEqual(warnings, []);
});

test("a list() row's snapshot field warns when the item is replaced, explaining rows", async () => {
	const s = state({ rows: [{ id: 1, title: "old" }] });

	const warnings = await warningsOf(() => {
		mount(root(), () => el("ul", {}, list(() => s.rows, (r) => r.id, (r) => el("li", {}, r.title))));
		s.rows = [{ id: 1, title: "new" }];
	});

	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /\.title changed \("old" → "new"\), but <li>/);
	assert.match(warnings[0], /list\(\) row's item/);
});

test("each read site warns once", async () => {
	const s = state({ count: 1 });

	const warnings = await warningsOf(async () => {
		const build = () => mount(root(), () => el("p", {}, s.count));

		build();
		build();
		s.count = 2;
		await tick();
		s.count = 3;
	});

	assert.equal(warnings.length, 1);
});

test("batched writes are checked after the batch", async () => {
	const s = state({ a: 1, b: 2 });

	const warnings = await warningsOf(() => {
		mount(root(), () => el("p", {}, s.a));
		batch(() => {
			s.a = 5;
			s.b = 6;
		});
	});

	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /\.a changed/);
});

test("an html`` hole snapshot warns", async () => {
	const s = state({ n: 1 });

	const warnings = await warningsOf(() => {
		mount(root(), () => html`<p>${s.n} items</p>`);
		s.n = 2;
	});

	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /\.n changed \(1 → 2\), but html`` .*/);
});

test("reads in a scoped() build count, reads at module level don't", async () => {
	const s = state({ x: 1, y: 1 });

	const warnings = await warningsOf(() => {
		el("p", {}, s.y);   // no scope: a one-off outside any component
		scoped(() => el("p", {}, s.x));
		s.x = 2;
		s.y = 2;
	});

	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /\.x changed/);
});

test("when() warns once when its condition returns a fresh equal object", async () => {
	const s = state({ id: 1, other: 0 });

	const warnings = await warningsOf(() => {
		mount(root(), () => el("div", {}, when(() => ({ id: s.id, n: s.other >= 0 }), () => el("p", {}, "x"))));
		s.other = 1;
		s.other = 2;
	});

	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /when\(\) condition returned a new object equal/);
});

test("bind to a plain object warns", async () => {
	const warnings = await warningsOf(() => {
		el("input", { bind: [{ name: "" }, "name"] });
		el("input", { bind: [state({ name: "" }), "name"] });
	});

	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /bind: \[obj, "name"\] got an object that isn't reactive state/);
});

test("an on* prop that isn't a function warns", async () => {
	const warnings = await warningsOf(() => {
		el("button", { onclick: "save()" });
		el("button", { onclick: undefined, onClick: () => {} });
	});

	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /<button> got onclick: "save\(\)", which isn't a function/);
});

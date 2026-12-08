import "./setup.js";

import test from "node:test";
import assert from "node:assert/strict";

import { state, el, when, list, mount, effect, scope, onDispose, clear } from "../qrp/index.js";

test("when renders the then branch and swaps to else on flip", () => {
	const s = state({ on: true });
	const view = el("div", {}, when(
		() => s.on,
		() => el("span", { class: "then" }, "THEN"),
		() => el("span", { class: "else" }, "ELSE")
	));

	assert.equal(view.querySelector(".then").textContent, "THEN");
	assert.equal(view.querySelector(".else"), null);

	s.on = false;
	assert.equal(view.querySelector(".then"), null);
	assert.equal(view.querySelector(".else").textContent, "ELSE");

	s.on = true;
	assert.equal(view.querySelector(".then").textContent, "THEN");
});

test("when with no else renders nothing when falsy", () => {
	const s = state({ on: false });
	const view = el("div", {}, when(() => s.on, () => el("span", {}, "hi")));

	assert.equal(view.querySelector("span"), null);

	s.on = true;
	assert.equal(view.querySelector("span").textContent, "hi");
});

test("when passes the truthy value to the branch (presence guard)", () => {
	const s = state({ user: null });
	const view = el("div", {}, when(
		() => s.user,
		(user) => el("span", {}, `hi ${user.name}`),
		() => el("span", {}, "logged out")
	));

	assert.equal(view.querySelector("span").textContent, "logged out");

	s.user = { name: "R2" };
	assert.equal(view.querySelector("span").textContent, "hi R2");
});

test("when disposes the old branch's effects on flip (no leak)", () => {
	const s = state({ on: true, n: 0 });
	let thenRuns = 0;

	// building the tree installs the branch effect; we assert on thenRuns
	el("div", {}, when(
		() => s.on,
		() => el("span", {}, () => { thenRuns++; return String(s.n); })
	));

	assert.equal(thenRuns, 1);

	s.n = 1;
	assert.equal(thenRuns, 2); // then-branch effect is live

	s.on = false; // flip away — dispose the then branch
	const runsAtFlip = thenRuns;

	s.n = 2; // must NOT re-run the disposed then-branch effect
	assert.equal(thenRuns, runsAtFlip);
});

test("when does not rebuild the branch while truthiness is stable", () => {
	const s = state({ on: true, label: "a" });
	let builds = 0;

	const view = el("div", {}, when(
		() => s.on,
		() => { builds++; return el("span", {}, () => s.label); }
	));

	assert.equal(builds, 1);

	// a truthy → truthy change of an unrelated key must not rebuild the branch
	s.label = "b";
	assert.equal(builds, 1);
	assert.equal(view.querySelector("span").textContent, "b"); // updated in place
});

test("when branch effects dispose with their mount", () => {
	const s = state({ on: true, n: 0 });
	let runs = 0;

	const parent = document.createElement("div");
	const app = mount(parent, (v) => {
		v.appendChild(el("div", {}, when(() => s.on, () => el("span", {}, () => { runs++; return String(s.n); }))));
	});

	assert.equal(runs, 1);
	s.n = 1;
	assert.equal(runs, 2);

	app.dispose();
	s.n = 2;
	assert.equal(runs, 2); // no leak after unmount
});

test("when is value-keyed: re-renders when the truthy value changes (tabs)", () => {
	const s = state({ tab: "a" });
	const builds = [];

	const view = el("div", {}, when(
		() => s.tab,
		(tab) => { builds.push(tab); return el("p", {}, `tab ${tab}`); }
	));

	assert.equal(view.querySelector("p").textContent, "tab a");
	assert.deepEqual(builds, ["a"]);

	// switching between two TRUTHY values must re-render (the §2.1 fix)
	s.tab = "b";
	assert.equal(view.querySelector("p").textContent, "tab b");
	assert.deepEqual(builds, ["a", "b"]);

	// same value again → no rebuild
	s.tab = "b";
	assert.deepEqual(builds, ["a", "b"]);
});

test("when collapses falsy values: else-branch doesn't churn on false↔0↔''", () => {
	const s = state({ v: false });
	let elseBuilds = 0;

	el("div", {}, when(
		() => s.v,
		(v) => el("span", {}, `on ${v}`),
		() => { elseBuilds++; return el("em", {}, "off"); }
	));

	assert.equal(elseBuilds, 1);
	s.v = 0;   // still falsy, different value
	s.v = "";  // still falsy
	assert.equal(elseBuilds, 1, "no rebuild among falsy values");
});

test("markers work when RETURNED (nested when, when->list, mount->when)", () => {
	// nested when with no wrapper element
	const s = state({ a: true, b: true });
	const v1 = el("div", {}, when(() => s.a, () => when(() => s.b, () => el("p", {}, "AB"))));
	assert.equal(v1.querySelector("p").textContent, "AB");
	s.b = false;
	assert.equal(v1.querySelector("p"), null);
	s.b = true;
	assert.equal(v1.querySelector("p").textContent, "AB");

	// when -> list returned bare
	const s2 = state({ on: true, rows: [{ id: 1, n: "x" }, { id: 2, n: "y" }] });
	const v2 = el("div", {}, when(() => s2.on, () => list(() => s2.rows, (r) => r.id, (r) => el("li", {}, () => r.n))));
	assert.equal(v2.querySelectorAll("li").length, 2);
});

test("a list render returning a when marker works", () => {
	const s = state({ rows: [{ id: 1, on: true }, { id: 2, on: false }] });
	const v = el("ul", {}, list(() => s.rows, (r) => r.id, (r) => when(() => r.on, () => el("li", {}, "yes"))));
	assert.equal(v.querySelectorAll("li").length, 1);
});

test("nested markers don't strand DOM when the parent switches (nested-when teardown leak)", () => {
	const s = state({ showA: true, rev: 1 });
	const view = el("div", {}, when(() => s.showA,
		() => when(() => s.rev, (r) => el("p", { class: "c" }, "A" + r)),
		() => el("p", { class: "c" }, "B")));

	assert.deepEqual([...view.querySelectorAll(".c")].map((p) => p.textContent), ["A1"]);
	s.rev = 2;   // nested when re-renders AFTER mount (node the parent never tracked)
	assert.deepEqual([...view.querySelectorAll(".c")].map((p) => p.textContent), ["A2"]);
	s.showA = false;   // parent switches — must remove the nested when's current node
	assert.deepEqual([...view.querySelectorAll(".c")].map((p) => p.textContent), ["B"], "A2 not stranded");
});

test("a list nested in a when is fully removed when the parent switches, and rebuilds on return", () => {
	const s = state({ open: true, rows: [{ id: 1 }] });
	const view = el("div", {}, when(() => s.open,
		() => el("ul", { class: "q" }, list(() => s.rows, (r) => r.id, (r) => el("li", {}, String(r.id)))),
		() => el("p", {}, "closed")));

	s.rows = [{ id: 1 }, { id: 2 }];              // grow after mount
	assert.equal(view.querySelectorAll(".q li").length, 2);
	s.open = false;
	assert.equal(view.querySelectorAll(".q").length, 0, "list + rows fully removed");
	s.open = true;
	assert.equal(view.querySelectorAll(".q li").length, 2, "rebuilds cleanly on return");
});

test("userland renderable protocol: a custom switchOn composes at first-party parity", () => {
	const renderable = Symbol.for("qrp.renderable");

	// a peer of when(), defined entirely in userland — no private imports
	const switchOn = (keyFn, cases) => ({
		[renderable]: (parent) => {
			const anchor = document.createComment("switchOn");
			parent.appendChild(anchor);
			let branch = null;
			let nodes = [];
			let last;
			onDispose(() => { if(branch) { branch.dispose(); } nodes.forEach((n) => n.remove()); anchor.remove(); });
			effect(() => {
				const k = keyFn();
				if(k === last) { return; }
				last = k;
				if(branch) { branch.dispose(); branch = null; }
				nodes.forEach((n) => n.remove());
				nodes = [];
				const make = cases[k];
				if(!make) { return; }
				let built;
				branch = scope(() => { built = [make()]; });
				built.forEach((n) => anchor.parentNode.insertBefore(n, anchor));
				nodes = built;
			});
		}
	});

	const s = state({ tab: "a" });
	// userland renderable in child position AND nested inside a first-party when
	const view = el("div", {}, when(() => true, () =>
		switchOn(() => s.tab, { a: () => el("p", { class: "c" }, "A"), b: () => el("p", { class: "c" }, "B") })));

	assert.equal(view.querySelector(".c").textContent, "A");
	s.tab = "b";
	assert.equal(view.querySelector(".c").textContent, "B");
	assert.equal(view.querySelectorAll(".c").length, 1, "no stranded node — nested userland renderable tears down cleanly");
});

test("a marker coerced to a string (bare DOM append) self-diagnoses instead of [object Object]", () => {
	const errored = [];
	const orig = console.error;
	console.error = (msg) => errored.push(msg);
	try {
		const parent = document.createElement("div");
		parent.append(when(() => true, () => el("p", {}, "x")));   // the one unsupported position
		assert.match(parent.textContent, /qrp when\(\) — render via el\(\)\/mount\(\)/);
		assert.equal(parent.textContent.includes("[object Object]"), false);
		// logged at ERROR (not warn) so headless/CI catches it
		assert.equal(errored.length, 1);
		assert.match(errored[0], /bare DOM append/);
	} finally {
		console.error = orig;
	}
});

test("when does not crash after its container is cleared", () => {
	const s = state({ on: true });
	const host = el("div", {}, when(() => s.on, () => el("b"), () => el("i")));

	clear(host);

	assert.doesNotThrow(() => { s.on = false; });
	assert.doesNotThrow(() => { s.on = true; });
	assert.equal(host.childNodes.length, 0);
});

// --- DocumentFragment children ---------------------------------------------

const fragment = (...nodes) => {
	const frag = document.createDocumentFragment();

	frag.append(...nodes);

	return frag;
};

test("when(): a branch that returns a DocumentFragment swaps and disposes cleanly", () => {
	const s = state({ on: true });
	const view = el("div", {}, when(
		() => s.on,
		() => fragment(el("b", {}, "a"), el("i", {}, "b")),
		() => el("span", {}, "off")
	));

	assert.equal(view.querySelectorAll("b, i").length, 2);

	s.on = false;
	assert.equal(view.querySelectorAll("b, i").length, 0, "the fragment's nodes left with the branch");
	assert.equal(view.querySelector("span").textContent, "off");

	s.on = true;
	assert.equal(view.querySelectorAll("b, i").length, 2);
});

test("when(): fragment branch nodes are removed when the owner disposes", () => {
	const s = state({ on: true });
	const root = el("div");
	const handle = mount(root, () => el("section", {}, when(() => s.on, () => fragment(el("b"), el("i")))));
	const section = root.querySelector("section");

	handle.dispose();
	assert.equal(section.querySelectorAll("b, i").length, 0);
});

test("a thunk child returning a DocumentFragment re-renders in place", () => {
	const s = state({ n: 0 });
	const view = el("div", {}, () => fragment(el("b", {}, String(s.n)), el("i", {}, "x")));

	s.n = 1;
	s.n = 2;
	assert.deepEqual([...view.querySelectorAll("b")].map((node) => node.textContent), ["2"]);
	assert.equal(view.querySelectorAll("i").length, 1);
});

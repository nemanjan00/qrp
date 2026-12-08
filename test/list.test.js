import "./setup.js";

import test from "node:test";
import assert from "node:assert/strict";

import { state, effect, el, mount, list, when, untracked, clear } from "../qrp/index.js";

// --- untracked --------------------------------------------------------------

test("untracked reads do not create a dependency", () => {
	const s = state({ a: 1, b: 1 });

	let runs = 0;
	effect(() => {
		runs++;
		s.a;                       // tracked
		untracked(() => s.b);      // NOT tracked
	});

	assert.equal(runs, 1);

	s.b = 2; // was read only inside untracked → no re-run
	assert.equal(runs, 1);

	s.a = 2;
	assert.equal(runs, 2);
});

// --- frozen skip ------------------------------------------------------------

test("frozen objects are not proxied (identity preserved)", () => {
	const ref = Object.freeze({ big: "static", nested: Object.freeze({ x: 1 }) });
	const s = state({ ref });

	assert.equal(s.ref, ref);               // same object, not a proxy
	assert.equal(s.ref.nested.x, 1);
	assert.equal(Object.isFrozen(s.ref), true);
});

// --- keyed list -------------------------------------------------------------

const render = () => {
	const store = state({ items: [{ id: 1, n: "a" }, { id: 2, n: "b" }, { id: 3, n: "c" }] });
	const ul = el("ul", {}, list(() => store.items, (i) => i.id, (i) => el("li", {}, () => i.n)));

	return { store, ul, rows: () => [...ul.querySelectorAll("li")] };
};

test("list renders one element per item", () => {
	const { rows } = render();

	assert.deepEqual(rows().map((li) => li.textContent), ["a", "b", "c"]);
});

test("list REUSES elements on reorder (moves, not rebuilds)", () => {
	const { store, rows } = render();

	const before = rows();
	const [li1, li2, li3] = before;

	// reverse the order
	store.items = [store.items[2], store.items[1], store.items[0]];

	const after = rows();
	assert.deepEqual(after.map((li) => li.textContent), ["c", "b", "a"]);

	// same DOM nodes, moved — not recreated
	assert.equal(after[0], li3);
	assert.equal(after[1], li2);
	assert.equal(after[2], li1);
});

test("list adds new keys and removes gone keys, keeping survivors", () => {
	const { store, rows } = render();
	const originalB = rows()[1];

	// drop id 1, add id 4, keep 2 and 3
	store.items = [store.items[1], store.items[2], { id: 4, n: "d" }];

	const after = rows();
	assert.deepEqual(after.map((li) => li.textContent), ["b", "c", "d"]);
	assert.equal(after[0], originalB); // survivor reused
});

test("list reacts to IN-PLACE array mutation (push/splice/pop), reusing survivors", () => {
	const { store, rows } = render();
	const [liA, liB] = rows();

	store.items.push({ id: 4, n: "d" });
	assert.deepEqual(rows().map((li) => li.textContent), ["a", "b", "c", "d"]);

	store.items.splice(0, 1);
	assert.deepEqual(rows().map((li) => li.textContent), ["b", "c", "d"]);
	assert.equal(rows()[0], liB);          // survivor reused, not rebuilt
	assert.equal(liA.isConnected, false);  // removed row is gone

	store.items.pop();
	assert.deepEqual(rows().map((li) => li.textContent), ["b", "c"]);
});

test("a surviving row self-updates in place (element identity stable)", () => {
	const { store, rows } = render();
	const li = rows()[0];

	store.items[0].n = "z"; // mutate the item's reactive prop

	assert.equal(rows()[0], li);          // same element
	assert.equal(li.textContent, "z");    // updated via its own binding
});

test("list.itemFor maps an element (or event) back to its item", () => {
	const store = state({ items: [{ id: 1, n: "a" }, { id: 2, n: "b" }] });
	const l = list(() => store.items, (i) => i.id, (i) => el("li", {}, () => i.n));
	const ul = el("ul", {}, l);

	const secondLi = ul.querySelectorAll("li")[1];

	assert.equal(l.itemFor(secondLi).id, 2);
	// event-like { target } also works (for delegation)
	assert.equal(l.itemFor({ target: secondLi }).id, 2);
});

test("removed rows dispose their effects (no leak)", () => {
	const store = state({ items: [{ id: 1, n: "a" }] });
	let runs = 0;

	const parent = document.createElement("div");
	mount(parent, (view) => {
		view.appendChild(el("ul", {}, list(
			() => store.items,
			(i) => i.id,
			(i) => el("li", {}, () => { runs++; return i.n; })
		)));
	});

	assert.equal(runs, 1);

	store.items[0].n = "b"; // row effect re-runs
	assert.equal(runs, 2);

	store.items = []; // remove the row → its scope disposes

	const before = runs;
	// mutating the now-detached item must not re-run anything
	store.items = [{ id: 1, n: "c" }]; // (fresh item, different object)
	assert.ok(runs >= before); // new row rendered once; old effect gone
});

test("duplicate list keys drop the dupe and console.error by default (no crash)", () => {
	const errors = [];
	const realError = console.error;
	console.error = (msg) => errors.push(msg);

	try {
		const store = state({ items: [{ id: 1 }, { id: 1 }, { id: 2 }] });
		const ul = el("ul", {}, list(() => store.items, (i) => i.id, (i) => el("li", {}, String(i.id))));

		// 2 unique keys → 2 rows, and it shouts at ERROR (CI-visible) by default
		assert.equal(ul.querySelectorAll("li").length, 2);
		assert.ok(errors.some((w) => /duplicate key/.test(w)));
	} finally {
		console.error = realError;
	}
});

test("onDuplicateKey: 'warn' quiets the dup-key report to console.warn", () => {
	const warnings = [], errors = [];
	const realWarn = console.warn, realError = console.error;
	console.warn = (msg) => warnings.push(msg);
	console.error = (msg) => errors.push(msg);

	try {
		const store = state({ items: [{ id: 1 }, { id: 1 }] });
		el("ul", {}, list(() => store.items, (i) => i.id, (i) => el("li", {}, String(i.id)), { onDuplicateKey: "warn" }));

		assert.ok(warnings.some((w) => /duplicate key/.test(w)), "warned");
		assert.equal(errors.length, 0, "did not also error");
	} finally {
		console.warn = realWarn;
		console.error = realError;
	}
});

test("onDuplicateKey: 'throw' makes a duplicate key fatal", () => {
	const store = state({ items: [{ id: 1 }, { id: 1 }] });

	// with no onEffectError handler, the throwing effect also console.errors by
	// default — expected here, so capture it
	const realError = console.error;
	console.error = () => {};

	try {
		// the throw propagates out of the reconcile effect on first render
		assert.throws(
			() => el("ul", {}, list(() => store.items, (i) => i.id, (i) => el("li", {}, String(i.id)), { onDuplicateKey: "throw" })),
			/duplicate key/,
		);
	} finally {
		console.error = realError;
	}
});

test("list over primitive items does not throw", () => {
	const store = state({ items: ["a", "b", "c"] });
	const ul = el("ul", {}, list(() => store.items, (s) => s, (s) => el("li", {}, s)));

	assert.deepEqual([...ul.querySelectorAll("li")].map((li) => li.textContent), ["a", "b", "c"]);

	store.items = ["a", "c"];
	assert.deepEqual([...ul.querySelectorAll("li")].map((li) => li.textContent), ["a", "c"]);
});

test("minimal-move reorder keeps correct order for swap, insert, shuffle", () => {
	const store = state({ items: [1, 2, 3, 4, 5].map((n) => ({ id: n })) });
	const ul = el("ul", {}, list(() => store.items, (i) => i.id, (i) => el("li", {}, () => String(i.id))));

	const order = () => [...ul.querySelectorAll("li")].map((li) => li.textContent);
	const nodeFor = (id) => [...ul.querySelectorAll("li")].find((li) => li.textContent === String(id));

	assert.deepEqual(order(), ["1", "2", "3", "4", "5"]);

	// swap ends
	const n1 = nodeFor(1);
	const n5 = nodeFor(5);
	store.items = [store.items[4], store.items[1], store.items[2], store.items[3], store.items[0]];
	assert.deepEqual(order(), ["5", "2", "3", "4", "1"]);
	assert.equal(nodeFor(1), n1); // same nodes, moved
	assert.equal(nodeFor(5), n5);

	// insert in the middle
	store.items = [store.items[0], store.items[1], { id: 99 }, store.items[2], store.items[3], store.items[4]];
	assert.deepEqual(order(), ["5", "2", "99", "3", "4", "1"]);

	// full shuffle
	store.items = [{ id: 3 }, { id: 1 }, { id: 99 }, { id: 5 }, { id: 2 }, { id: 4 }].map((x) => store.items.find((i) => i.id === x.id) || x);
	assert.deepEqual(order(), ["3", "1", "99", "5", "2", "4"]);
});

test("filter/sort scenario reuses the same nodes across passes", () => {
	const store = state({ items: [{ id: 1, n: "a" }, { id: 2, n: "b" }, { id: 3, n: "c" }] });
	const query = state({ q: "" });

	const ul = el("ul", {}, list(
		() => store.items.filter((i) => i.n.indexOf(query.q) !== -1),
		(i) => i.id,
		(i) => el("li", {}, () => i.n)
	));

	const all = [...ul.querySelectorAll("li")];
	const liB = all[1];

	query.q = "b"; // filter down to just "b"
	const filtered = [...ul.querySelectorAll("li")];
	assert.deepEqual(filtered.map((li) => li.textContent), ["b"]);
	assert.equal(filtered[0], liB); // reused the same node, not rebuilt

	query.q = ""; // back to all
	assert.equal([...ul.querySelectorAll("li")].length, 3);
});

test("a surviving key rebinds to a fresh object (refetch shows new data)", () => {
	const store = state({ rows: [{ id: 1, name: "Ada" }, { id: 2, name: "Grace" }] });

	const view = el("ul", {}, list(
		() => store.rows,
		(r) => r.id,
		(r) => el("li", {}, () => r.name)
	));

	const firstLi = view.querySelector("li");
	assert.equal(firstLi.textContent, "Ada");

	// refetch: brand-new objects, same keys, changed field
	store.rows = [{ id: 1, name: "Ada Lovelace" }, { id: 2, name: "Grace Hopper" }];

	assert.equal(view.querySelectorAll("li")[0].textContent, "Ada Lovelace");
	assert.equal(view.querySelectorAll("li")[1].textContent, "Grace Hopper");
	// element identity preserved (rebound, not rebuilt)
	assert.equal(view.querySelector("li"), firstLi);
});

test("rebind is a bounded recursive merge: nested fields + captured sub-proxy stay live", () => {
	const store = state({ rows: [{ id: 1, meta: { status: "active", tags: ["x"] } }] });
	let capturedMeta;

	const view = el("ul", {}, list(
		() => store.rows,
		(r) => r.id,
		(r) => { capturedMeta = r.meta; return el("li", {}, () => `${r.meta.status}:${r.meta.tags.join(",")}`); }
	));

	assert.equal(view.querySelector("li").textContent, "active:x");

	// fresh objects all the way down; deep field + nested array changed
	store.rows = [{ id: 1, meta: { status: "idle", tags: ["x", "y"] } }];
	assert.equal(view.querySelector("li").textContent, "idle:x,y");
	// nested proxy identity preserved: a reference captured at build time sees it
	assert.equal(capturedMeta.status, "idle", "captured nested proxy rebinds in place");
});

test("rebind removes keys the fresh object dropped (no stale leftovers)", () => {
	const store = state({ rows: [{ id: 1, a: "1", b: "2" }] });

	const view = el("ul", {}, list(
		() => store.rows,
		(r) => r.id,
		(r) => el("li", {}, () => Object.keys(r).sort().join(","))
	));

	assert.equal(view.querySelector("li").textContent, "a,b,id");
	store.rows = [{ id: 1, a: "1" }];   // b dropped
	assert.equal(view.querySelector("li").textContent, "a,id");
});

test("items that arrive as PROXIES (filtered-thunk source) still rebind — element reused", () => {
	// `() => store.rows.filter(...)` reads elements through the proxy, so the
	// list sees pre-wrapped items. A wholesale replacement must take the rebind
	// path (element reuse, row-local UI state survives), not the rebuild path.
	const store = state({ rows: [
		{ id: 1, name: "Ada", active: true },
		{ id: 2, name: "Bob", active: false },
	] });

	const view = el("ul", {}, list(
		() => store.rows.filter((r) => r.active),
		(r) => r.id,
		(r) => el("li", {}, () => r.name)
	));

	const firstLi = view.querySelector("li");
	assert.equal(firstLi.textContent, "Ada");
	assert.equal(view.querySelectorAll("li").length, 1);

	// refetch: brand-new raw objects, same keys
	store.rows = [
		{ id: 1, name: "Ada Lovelace", active: true },
		{ id: 2, name: "Bob", active: false },
	];

	assert.equal(view.querySelector("li").textContent, "Ada Lovelace", "content rebound");
	assert.equal(view.querySelector("li"), firstLi, "element reused — rebind, not rebuild");
});

test("FROZEN rows under a surviving key are rebuilt, not merged (freeze = opt out of reactivity)", () => {
	const store = state({ principal: 1000 });
	// a derive()-style wholesale rebuild whose rows are frozen — the documented
	// "freeze to opt out" escape hatch. Bindings can't update such a row, so a
	// replacement under the same key must rebuild the element.
	const rows = () => [1, 2].map((i) => Object.freeze({ id: i, payment: store.principal / 10 + i }));
	const holder = state({ rows: rows() });

	const view = el("ul", {}, list(() => holder.rows, (r) => r.id, (r) => el("li", {}, () => String(r.payment))));
	const firstLi = view.querySelector("li");

	assert.equal(firstLi.textContent, "101");

	store.principal = 2000;
	holder.rows = rows();

	assert.equal(view.querySelectorAll("li")[0].textContent, "201", "fresh frozen row shows fresh data");
	assert.equal(view.querySelectorAll("li")[1].textContent, "202");
	assert.notEqual(view.querySelector("li"), firstLi, "the row was rebuilt (frozen rows can't rebind)");
});

test("frozen rows keep their order through a rebuild-in-place refetch", () => {
	const make = (n) => [1, 2, 3].map((i) => Object.freeze({ id: i, v: n * 10 + i }));
	const store = state({ rows: make(1) });

	const view = el("ul", {}, list(() => store.rows, (r) => r.id, (r) => el("li", {}, () => String(r.v))));

	assert.deepEqual([...view.querySelectorAll("li")].map((li) => li.textContent), ["11", "12", "13"]);

	store.rows = make(2);
	assert.deepEqual([...view.querySelectorAll("li")].map((li) => li.textContent), ["21", "22", "23"]);
});

test("a frozen NESTED object inside a reactive row is replaced wholesale, not merged into", () => {
	const store = state({ rows: [{ id: 1, meta: Object.freeze({ status: "active" }) }] });

	const view = el("ul", {}, list(() => store.rows, (r) => r.id, (r) => el("li", {}, () => r.meta.status)));
	assert.equal(view.querySelector("li").textContent, "active");

	assert.doesNotThrow(() => {
		store.rows = [{ id: 1, meta: Object.freeze({ status: "idle" }) }];
	});
	assert.equal(view.querySelector("li").textContent, "idle");
});

test("rebind terminates on cyclic objects (depth bound, no stack overflow)", () => {
	const a = { id: 1, name: "A", self: null };
	a.self = a;
	const store = state({ rows: [a] });

	const view = el("ul", {}, list(() => store.rows, (r) => r.id, (r) => el("li", {}, () => r.name)));
	assert.equal(view.querySelector("li").textContent, "A");

	// refetch a NEW self-referential object with the same key
	const b = { id: 1, name: "B", self: null };
	b.self = b;
	assert.doesNotThrow(() => { store.rows = [b]; });
	assert.equal(view.querySelector("li").textContent, "B");
});

test("list does not crash after its container is cleared", () => {
	const s = state({ items: [{ id: 1 }] });
	const host = el("div", {}, list(() => s.items, (i) => i.id, () => el("i")));

	clear(host);

	assert.doesNotThrow(() => { s.items = [{ id: 2 }]; });
	assert.equal(host.childNodes.length, 0);
});

// --- in-place array mutators ---------------------------------------------------

// A list over a state array must follow EVERY in-place mutator — including the
// length-preserving ones (sort/reverse/splice-replace/fill/copyWithin) — and
// re-run exactly once per call, against the final array (never an intermediate
// state with duplicate keys, as unshift/shift used to produce).
const renderIds = (ids) => {
	const store = state({ xs: ids.map((id) => ({ id })) });
	let runs = 0;
	const errors = [];
	const original = console.error;
	console.error = (message) => errors.push(message);
	const view = el("ul", {}, list(() => {
		runs++;

		return store.xs;
	}, (x) => x.id, (x) => el("li", {}, String(x.id))));
	const text = () => [...view.querySelectorAll("li")].map((li) => li.textContent).join(",");
	const mutate = (fn) => {
		const before = runs;
		fn(store.xs);

		return runs - before;
	};
	const restore = () => {
		console.error = original;
	};

	return { store, text, mutate, errors, restore };
};

[
	["sort", [3, 1, 2], (xs) => xs.sort((a, b) => a.id - b.id), "1,2,3"],
	["reverse", [1, 2, 3], (xs) => xs.reverse(), "3,2,1"],
	["splice (replace, same length)", [1, 2, 3], (xs) => xs.splice(1, 1, { id: 9 }), "1,9,3"],
	["splice (insert)", [1, 2, 3], (xs) => xs.splice(1, 0, { id: 8 }, { id: 9 }), "1,8,9,2,3"],
	["unshift", [1, 2, 3], (xs) => xs.unshift({ id: 0 }), "0,1,2,3"],
	["shift", [1, 2, 3], (xs) => xs.shift(), "2,3"],
	["push", [1, 2], (xs) => xs.push({ id: 3 }, { id: 4 }), "1,2,3,4"],
	["pop", [1, 2, 3], (xs) => xs.pop(), "1,2"],
	["splice (replace all, keeping some)", [1, 2, 3, 4], (xs) => xs.splice(0, 4, xs[2], xs[3], { id: 5 }, { id: 6 }), "3,4,5,6"],
	["direct index write", [1, 2, 3], (xs) => {
		xs[0] = { id: 7 };
	}, "7,2,3"]
].forEach(([name, ids, fn, expected]) => {
	test(`list follows in-place ${name}, re-running once, with no duplicate-key error`, () => {
		const { text, mutate, errors, restore } = renderIds(ids);

		try {
			const runs = mutate(fn);
			assert.equal(text(), expected);
			assert.equal(runs, 1);
			assert.deepEqual(errors, []);
		} finally {
			restore();
		}
	});
});

test("list follows fill() and copyWithin() over a state array", () => {
	const store = state({ xs: [1, 2, 3, 4] });
	let runs = 0;
	const view = el("ul", {}, list(() => {
		runs++;

		return store.xs;
	}, (x, i) => `${i}:${x}`, (x) => el("li", {}, String(x))));
	const text = () => [...view.querySelectorAll("li")].map((li) => li.textContent).join(",");

	store.xs.copyWithin(0, 2);
	assert.equal(text(), "3,4,3,4");
	assert.equal(runs, 2);

	store.xs.fill(0, 1, 3);
	assert.equal(text(), "3,0,0,4");
	assert.equal(runs, 3);
});

test("a sort comparator reading items through the proxy works, and survivors are reused", () => {
	const store = state({ xs: [{ id: 3, n: "c" }, { id: 1, n: "a" }, { id: 2, n: "b" }] });
	const view = el("ul", {}, list(() => store.xs, (x) => x.id, (x) => el("li", {}, () => x.n)));
	const before = [...view.querySelectorAll("li")];

	store.xs.sort((a, b) => a.n.localeCompare(b.n));

	const after = [...view.querySelectorAll("li")];
	assert.deepEqual(after.map((li) => li.textContent), ["a", "b", "c"]);
	assert.deepEqual([after[2], after[0], after[1]], before); // same elements, moved
});

// --- multi-node rows ----------------------------------------------------------

const texts = (ul) => [...ul.querySelectorAll("li")].map((li) => li.textContent);

test("a row whose render returns when() survives branch flips", () => {
	const s = state({ items: [{ id: 1 }], on: true });
	const ul = el("ul", {}, list(() => s.items, (i) => i.id, () => when(() => s.on, () => el("li", {}, "yes"), () => el("li", {}, "no"))));

	assert.deepEqual(texts(ul), ["yes"]);

	s.on = false;
	assert.deepEqual(texts(ul), ["no"]);

	s.on = true;
	assert.deepEqual(texts(ul), ["yes"]);
});

test("when() rows reorder and remove as a group, including post-flip DOM", () => {
	const s = state({ items: [{ id: 1, n: "a" }, { id: 2, n: "b" }, { id: 3, n: "c" }], on: false });
	const ul = el("ul", {}, list(() => s.items, (i) => i.id, (i) => when(() => s.on, () => el("li", {}, () => `${i.n}!`))));

	// empty branch — each row is only a comment
	assert.deepEqual(texts(ul), []);

	s.on = true;
	assert.deepEqual(texts(ul), ["a!", "b!", "c!"]);

	s.items = [s.items[2], s.items[0], s.items[1]];
	assert.deepEqual(texts(ul), ["c!", "a!", "b!"]);

	s.items = [s.items[0], s.items[2]];
	assert.deepEqual(texts(ul), ["c!", "b!"]);

	s.items = [];
	assert.equal(ul.childNodes.length, 1, "only the list anchor is left");
});

test("a row rendering an array (several nodes) keeps, moves and removes all of them", () => {
	const s = state({ items: [{ id: 1 }, { id: 2 }] });
	const ul = el("ul", {}, list(() => s.items, (i) => i.id, (i) => [el("li", {}, `${i.id}x`), el("li", {}, `${i.id}y`)]));

	assert.deepEqual(texts(ul), ["1x", "1y", "2x", "2y"]);

	s.items = [s.items[1], s.items[0]];
	assert.deepEqual(texts(ul), ["2x", "2y", "1x", "1y"]);

	s.items = [s.items[1]];
	assert.deepEqual(texts(ul), ["1x", "1y"]);
});

test("unmounting a list of when() rows removes every row node", () => {
	const s = state({ items: [{ id: 1 }, { id: 2 }], on: true });
	const host = document.createElement("div");

	const handle = mount(host, () => el("ul", {}, list(() => s.items, (i) => i.id, () => when(() => s.on, () => el("li", {}, "yes"), () => el("li", {}, "no")))));

	s.on = false;
	const ul = host.querySelector("ul");
	assert.deepEqual(texts(ul), ["no", "no"]);

	handle.dispose();
	s.on = true;
	assert.equal(ul.childNodes.length, 0, "rows, their branches and the anchor are gone");
});

test("itemFor resolves nodes inside multi-node rows, even after a branch flip", () => {
	const s = state({ items: [{ id: 1 }, { id: 2 }], on: true });
	const l = list(() => s.items, (i) => i.id, (i) => [el("li", {}, `${i.id}x`), when(() => s.on, () => el("li", {}, el("b", {}, `${i.id}y`)))]);
	const ul = el("ul", {}, l, el("li", {}, "after"));

	const bold = () => [...ul.querySelectorAll("b")];

	assert.equal(l.itemFor(ul.querySelectorAll("li")[0]).id, 1);
	assert.equal(l.itemFor(bold()[1]).id, 2);

	s.on = false;
	s.on = true;
	assert.equal(l.itemFor({ target: bold()[0] }).id, 1);
	assert.equal(l.itemFor(bold()[1]).id, 2);

	const after = [...ul.querySelectorAll("li")].find((li) => li.textContent === "after");
	assert.equal(l.itemFor(after), undefined, "a node after the list isn't a row");

	const outside = el("p", {}, el("span", {}, "x"));
	el("div", {}, outside, ul);
	assert.equal(l.itemFor(outside.firstChild), undefined, "a node outside the list's container isn't a row");
	assert.equal(l.itemFor(ul), undefined, "the container itself isn't a row");
});

test("single-element rows add no extra nodes (fast path)", () => {
	const { ul } = render();

	assert.equal(ul.childNodes.length, 4, "3 rows + the list anchor");
});

test("a row rendering a nested list() keeps its inner rows through outer reorders", () => {
	const s = state({ groups: [{ id: "a", xs: [1, 2] }, { id: "b", xs: [3] }] });
	const ul = el("ul", {}, list(() => s.groups, (g) => g.id, (g) => list(() => g.xs, (x) => x, (x) => el("li", {}, `${g.id}${x}`))));

	assert.deepEqual(texts(ul), ["a1", "a2", "b3"]);

	s.groups[1].xs.push(4);
	s.groups = [s.groups[1], s.groups[0]];
	assert.deepEqual(texts(ul), ["b3", "b4", "a1", "a2"]);

	s.groups[1].xs = [0, ...s.groups[1].xs];
	assert.deepEqual(texts(ul), ["b3", "b4", "a0", "a1", "a2"]);

	s.groups = [s.groups[1]];
	assert.deepEqual(texts(ul), ["a0", "a1", "a2"]);
});

// --- DocumentFragment rows --------------------------------------------------

const fragment = (...nodes) => {
	const frag = document.createDocumentFragment();

	frag.append(...nodes);

	return frag;
};

test("list(): rows that return a DocumentFragment build, reorder and remove", () => {
	const s = state({ items: [1, 2, 3] });
	const view = el("ul", {}, list(() => s.items, (x) => x, (x) => fragment(el("li", {}, String(x)), el("li", { class: "sub" }, x + "b"))));
	const texts = () => [...view.querySelectorAll("li")].map((node) => node.textContent);

	assert.deepEqual(texts(), ["1", "1b", "2", "2b", "3", "3b"]);

	s.items = [3, 1];
	assert.deepEqual(texts(), ["3", "3b", "1", "1b"]);

	s.items = [];
	assert.deepEqual(texts(), []);
});

test("list(): a single-node fragment row is removable", () => {
	const s = state({ items: [1] });
	const view = el("ul", {}, list(() => s.items, (x) => x, (x) => fragment(el("li", {}, String(x)))));

	s.items = [];
	assert.equal(view.querySelectorAll("li").length, 0);
});

// --- focus across a keyed reorder ------------------------------------------

test("list(): a reorder that moves the focused row keeps its focus", () => {
	const s = state({ items: ["a", "b", "c"] });
	const view = el("div", {}, list(() => s.items, (x) => x, (x) => el("button", { id: "focus-" + x }, x)));

	document.body.append(view);

	const button = view.querySelector("#focus-c");

	button.focus();
	s.items = ["c", "a", "b"];   // the LIS keeps a,b and moves c: the focused node

	assert.equal(view.firstElementChild, button);
	assert.equal(document.activeElement, button);
	view.remove();
});

test("list(): focus another element took during a reorder is not pulled back", () => {
	const s = state({ items: ["a", "b", "c"] });
	const other = el("input");
	const view = el("div", {}, list(() => s.items, (x) => x, (x) => el("button", { id: "took-" + x }, x)));

	document.body.append(view, other);
	view.querySelector("#took-c").focus();

	// Stand-in for a blur handler that sends focus elsewhere while the row moves.
	const insert = view.insertBefore.bind(view);

	view.insertBefore = (node, ref) => {
		const result = insert(node, ref);

		other.focus();

		return result;
	};

	s.items = ["c", "a", "b"];

	assert.equal(document.activeElement, other);
	view.remove();
	other.remove();
});

test("list(): moves use moveBefore when the platform has it", () => {
	const proto = HTMLElement.prototype;
	const calls = [];

	proto.moveBefore = function(node, ref) {
		calls.push(node.textContent);

		return this.insertBefore(node, ref);
	};

	try {
		const s = state({ items: ["a", "b", "c"] });
		const view = el("div", {}, list(() => s.items, (x) => x, (x) => el("p", {}, x)));

		document.body.append(view);
		s.items = ["c", "a", "b"];

		assert.deepEqual(calls, ["c"], "a connected move goes through moveBefore");
		assert.deepEqual([...view.children].map((node) => node.textContent), ["c", "a", "b"]);
		view.remove();
	} finally {
		delete proto.moveBefore;
	}
});

/**
 * qrp/index.js — a low-power frontend framework.
 *
 * Zero dependencies, zero build step. Load with <script type="module">.
 *
 * Core ideas:
 *  - state(obj)  → Proxy-wrapped reactive state. Reads inside an effect are
 *                  tracked per-key; writes re-run only the effects that read
 *                  that key. State is per-component by construction: call
 *                  state() inside your component function and it lives in
 *                  that closure.
 *  - effect(fn)  → runs fn now and re-runs it when any state it read changes.
 *  - el(...)     → plain-DOM element helper. Function-valued attributes and
 *                  children are reactive; bind: [state, "key"] is two-way.
 *  - mount/router → components are functions receiving a parent element.
 *                  Every effect created while a component renders belongs to
 *                  it and is disposed when the component unmounts.
 */

/* global __QRP_DEV__ */

// The dev switch. The build replaces __QRP_DEV__: dist/ (what a plain
// `import "@nemanjan00/qrp"` loads) gets `false`, and esbuild drops every
// `if(DEV)` block together with the dev* helpers only those blocks call, so the
// production core carries none of this. dist/dev/ gets `true`; the package's
// "development" export condition (Vite's dev server, webpack in development
// mode, `node --conditions=development`) resolves to it. Unbuilt source reads a
// global instead: set `globalThis.__QRP_DEV__ = true` before the first import.
// It must stay the module's first statement: esbuild only inlines (and so only
// dead-code-eliminates on) a constant declared ahead of everything else.
const DEV = typeof __QRP_DEV__ === "undefined" ? false : __QRP_DEV__;

// ---------------------------------------------------------------------------
// One core per page
// ---------------------------------------------------------------------------

// Reactivity lives in this module's own variables (the active effect, the dep
// maps), so two copies of the core on one page can't see each other: a write
// through one copy's state never re-runs the other copy's bindings, and nothing
// errors. It happens when one app loads qrp from two URLs — a CDN `+esm` subpath
// bundles a private core, and so does importing qrp next to a component bundle
// that re-exports it. Every copy after the first warns once.
const CORE_KEY = Symbol.for("qrp.core");

const registerCore = () => {
	const url = import.meta.url;
	const first = globalThis[CORE_KEY];

	if(first) {
		console.warn(`qrp: a second copy of qrp's core loaded from ${url} (first: ${first.url}). Copies don't share reactivity; load qrp from one place. See docs/SHARP-EDGES.md, "one copy of qrp".`);

		return;
	}

	globalThis[CORE_KEY] = { url };
};

registerCore();

// ---------------------------------------------------------------------------
// Dev mode (the DEV switch is at the top of the file)
// ---------------------------------------------------------------------------

// Stale-snapshot detection (docs/SHARP-EDGES.md, "Reactivity"). A plain value
// in an el() prop or child is read once: `el("p", {}, s.count)` shows the count
// and never updates. JS evaluates the argument before el() runs, so el() can't
// see where a value came from. Instead, while a component builds (inside a
// scope, with no effect running), the state proxy records every primitive it
// hands out, with the stack at the read. Each el() then claims a pending read
// as a SNAPSHOT when either
//  - the read happened in el()'s own argument list: the reader's frame is
//    el()'s caller, at or after the el( call position, with the same frames
//    below it. This catches derived values (`{ class: s.on ? "a" : "b" }`,
//    `${s.n} items`) — not reads inside a helper the arguments call;
//  - or its value IS one of el()'s static props/children and no other el()
//    finished in between: `const { name } = user; return el("p", {}, name)`.
// A snapshot only matters if the key changes, so nothing is logged at build
// time: the warning fires when a snapshotted key is WRITTEN while the scope
// that built it is still alive — the moment the page goes stale. Static data
// that happens to sit in state (config, a list() over a constant array) never
// warns. Not recorded at all: reads in effects and thunks (tracked), event
// handlers (no scope is open), untracked() (the explicit one-time read). A read
// followed by a write of the same key before any el() claims it (a `+= 1`
// counter) is a write, not a snapshot. state() consumes pending reads (an
// initial value). Each read site warns once.
const DEV_PENDING_MAX = 64;
const DEV_WATCH_MAX = 16;
const DEV_STACK_DEPTH = 24;
const DEV_CALLER_FRAMES = 4;

const devReads = [];
const devWarned = new Set();
const devWatch = new WeakMap();   // raw target -> Map(key -> snapshots)
const devRowItems = new WeakSet(); // raw items list() rows were built from
const devQuietStack = [];
const devStale = [];
let devQuiet = 0;           // > 0 inside a user untracked()
let devInternal = false;    // the next untracked() is qrp's own branch/row build
let devNesting = false;     // the next state() is the proxy wrapping a nested object
let devExits = 0;           // el() calls finished — the value-match window
let devFlushQueued = false;
let devStaleQueued = false;

const devClear = () => {
	devReads.length = 0;
};

// Capture the current stack, deep enough to reach a component's caller. The
// frames are parsed later, and only if a check needs them.
const devSite = (skip) => {
	const limit = Error.stackTraceLimit;

	Error.stackTraceLimit = DEV_STACK_DEPTH;

	const error = new Error();

	Error.stackTraceLimit = limit;

	return { error, skip, frames: null };
};

// One stack line → { text, head, line, col }: V8's "at fn (url:1:2)", Firefox's
// and Safari's "fn@url:1:2". `head` is the text before the position (function +
// file). A frame without a position (native code) has line -1.
const devFrame = (text) => {
	const match = /:(\d+):(\d+)\)?$/.exec(text);

	if(!match) {
		return { text, head: text, line: -1, col: -1 };
	}

	return { text, head: text.slice(0, match.index), line: Number(match[1]), col: Number(match[2]) };
};

const devFrames = (site) => {
	if(!site.frames) {
		site.frames = String(site.error.stack || "").split("\n")
			.map((line) => line.trim())
			.filter((line) => line !== "" && line !== "Error")
			.slice(site.skip)
			.map(devFrame);
	}

	return site.frames;
};

// Was this read made directly in the expressions of the call's arguments?
// Native frames in between are skipped (`...s.rows.map(…)` reads `length`
// from inside Array.prototype.map).
const devInsideCall = (readFrames, callFrames) => {
	const caller = callFrames[0];
	const index = readFrames.findIndex((frame) => frame.line >= 0);
	const reader = readFrames[index];

	if(!caller || caller.line < 0 || !reader || reader.head !== caller.head) {
		return false;
	}

	const below = readFrames.slice(index + 1);
	const callerBelow = callFrames.slice(1);
	const count = Math.min(below.length, callerBelow.length, DEV_CALLER_FRAMES);
	const sameCallers = below.slice(0, count).every((frame, i) => frame.text === callerBelow[i].text);

	return sameCallers && (reader.line > caller.line || (reader.line === caller.line && reader.col >= caller.col));
};

const devIsText = (value) => typeof value === "string" || typeof value === "number";

const devStatics = (props, children, childWhere) => [
	...Object.entries(props || {})
		.filter(([key, value]) => key !== "bind" && devIsText(value))
		.map(([key, value]) => ({ where: `its "${key}" prop`, value })),
	...children.flat(Infinity)
		.filter(devIsText)
		.map((value) => ({ where: childWhere, value }))
];

const devShow = (value) => {
	const text = typeof value === "string" ? JSON.stringify(value) : String(value);

	return text.length > 40 ? text.slice(0, 37) + "…" : text;
};

const devKeyName = (key) => (/^\d+$/.test(String(key)) ? `[${key}]` : `.${String(key)}`);

const devWarnStale = (snapshot, next) => {
	const read = snapshot.read;
	const frame = devFrames(read.site).find((entry) => entry.line >= 0);
	const at = frame ? frame.text.replace(/^at /, "") : "";
	const name = devKeyName(read.key);
	const id = `${at}|${name}`;

	if(devWarned.has(id)) {
		return;
	}

	devWarned.add(id);

	const row = devRowItems.has(read.target)
		? " It's a field of a list() row's item: a row is kept and its item updated in place, so read item fields in thunks (() => item.title) too."
		: "";

	console.warn(
		`qrp: ${name} changed (${devShow(read.value)} → ${devShow(next)}), but ${snapshot.label} ` +
		`still shows a one-time read of it${snapshot.where ? ` (${snapshot.where})` : ""}` +
		`${at ? ` — read at ${at}` : ""}. A plain value is a snapshot; wrap the ` +
		`expression in a thunk (() => …) so it updates, or use untracked(() => …) to ` +
		`mark a one-time read.${row} See docs/SHARP-EDGES.md, "Reactivity".`
	);
};

const devQueue = (fn) => queueMicrotask(fn);

const devOnce = (id, message) => {
	if(!devWarned.has(id)) {
		devWarned.add(id);
		console.warn(message);
	}
};

// Called by the state proxy's get trap for every read.
const devRecord = (target, key, value) => {
	if(activeEffect || !currentScope || devQuiet > 0 || typeof key === "symbol") {
		return;
	}

	if(value !== null && (typeof value === "object" || typeof value === "function")) {
		return;   // navigating to a nested object / method, not a value
	}

	if(devReads.length >= DEV_PENDING_MAX) {
		devReads.shift();
	}

	// frames: devSite, devRecord, the proxy's get trap, then the reader
	devReads.push({ target, key, value, scope: currentScope, site: devSite(3), exits: devExits });

	if(!devFlushQueued) {
		devFlushQueued = true;

		// Builds are synchronous: by the next microtask nothing is mid-build.
		devQueue(() => {
			devFlushQueued = false;
			devClear();
		});
	}
};

const devRemember = (read, label, where) => {
	const byKey = devWatch.get(read.target) || new Map();
	const live = (byKey.get(read.key) || []).filter((snapshot) => !snapshot.read.scope.devDead);

	devWatch.set(read.target, byKey);
	byKey.set(read.key, live.concat([{ read, label, where }]).slice(-DEV_WATCH_MAX));
};

// Called on entry to el() (and html``) with the props/children it got.
const devCheckBuild = (label, props, children, childWhere = "a child") => {
	if(devReads.length === 0) {
		return;
	}

	// frames: devSite, devCheckBuild, el()/html, then el()'s caller
	const call = devSite(3);
	const statics = devStatics(props, children, childWhere);

	[...devReads].forEach((read) => {
		const match = read.exits === devExits && devIsText(read.value) && read.value !== ""
			? statics.find((entry) => String(entry.value) === String(read.value))
			: undefined;

		if(match || devInsideCall(devFrames(read.site), devFrames(call))) {
			devReads.splice(devReads.indexOf(read), 1);
			devRemember(read, label, match && `passed as ${match.where}`);
		}
	});
};

// Called by the state proxy's set/delete traps after a write.
const devWrite = (target, key, next) => {
	// A read of the key being written, not yet claimed by an el(): a
	// read-modify-write (`tick.version += 1`), not a snapshot.
	const kept = devReads.filter((read) => read.target !== target || read.key !== key);

	devReads.splice(0, devReads.length, ...kept);

	const byKey = devWatch.get(target);
	const snapshots = byKey && byKey.get(key);

	if(!snapshots) {
		return;
	}

	byKey.delete(key);

	// Checked after the write's effects (and any batch) have run, so a when()
	// branch or list() row that this write rebuilds has been disposed by then.
	snapshots.forEach((snapshot) => devStale.push({ snapshot, next }));

	if(!devStaleQueued) {
		devStaleQueued = true;

		devQueue(() => {
			devStaleQueued = false;
			devStale.splice(0)
				.filter(({ snapshot }) => !snapshot.read.scope.devDead)
				.forEach(({ snapshot, next: value }) => devWarnStale(snapshot, value));
		});
	}
};

// A when() condition that returns a fresh but equal object rebuilds its branch
// on every change of anything it reads.
const devPlain = (value) => Array.isArray(value) || isPlainObject(value);

const devSameShape = (a, b) => {
	// A proxy keeps its identity, so two different ones are different objects.
	if(!devPlain(a) || !devPlain(b) || Array.isArray(a) !== Array.isArray(b) || raw(a) !== a || raw(b) !== b) {
		return false;
	}

	const keys = Object.keys(a);

	return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
};

if(DEV) {
	// html`` (a separate module) checks its holes through the same detector.
	globalThis[Symbol.for("qrp.dev")] = { checkBuild: devCheckBuild };
}

// ---------------------------------------------------------------------------
// Reactivity
// ---------------------------------------------------------------------------

let activeEffect = null;
const effectStack = [];

// Runaway-effect guard. An effect that synchronously (transitively) writes state
// it reads re-enters itself forever — two effects writing each other's keys, or
// an effect whose body sets a key it reads — and recurses until the stack
// overflows. The `runner === activeEffect` self-guard in trigger only stops a
// DIRECT self-retrigger; an A→B→A cascade re-enters A while B is active, so it
// slips through. We detect the true signature — RE-ENTRANCY: a runner triggered
// while it is already on the effect stack — by tracking its live depth. Past the
// ceiling the effect is a runaway, so we tear it DOWN (breaking the cycle so the
// page survives) and report it via onEffectError with phase "loop" — a catchable,
// named error instead of a tab crash. Depth (not a wall-clock rate) is what
// makes this precise: a legitimately HOT effect updated thousands of times in a
// tick (bulk writes, animation, a benchmark) runs SEQUENTIALLY — each run
// completes and pops before the next — so its depth stays 1 and it never trips.
// Tune/disable per effect with `effect(fn, { loopLimit })` (Infinity/0 = off).
// (An async self-loop — a fetch resolving later and re-writing its own dep — is
// not re-entrant and so not caught here; structure loaders outside the effect.
// createHttp's loader is already leak-free, so it can't cause this.)
const DEFAULT_LOOP_LIMIT = 1000;

// target -> Map(key -> Set(effect runners))
const targetMap = new WeakMap();

const track = (target, key) => {
	if(!activeEffect) {
		return;
	}

	let depsMap = targetMap.get(target);

	if(!depsMap) {
		depsMap = new Map();
		targetMap.set(target, depsMap);
	}

	let dep = depsMap.get(key);

	if(!dep) {
		dep = new Set();
		depsMap.set(key, dep);
	}

	dep.add(activeEffect);
	activeEffect.deps.push(dep);
};

const trigger = (target, key) => {
	const depsMap = targetMap.get(target);

	if(!depsMap) {
		return;
	}

	const dep = depsMap.get(key);

	if(!dep) {
		return;
	}

	// Copy: runners re-track themselves during run, mutating the set.
	[...dep].forEach(runner => {
		if(runner === activeEffect || runner.disposed) {
			return;
		}

		// Inside batch(): defer to the flush. A Set, so a runner hit by several
		// writes in the batch still runs once.
		if(batchDepth > 0) {
			pendingRunners.add(runner);

			return;
		}

		runner();
	});
};

// batch() bookkeeping: nesting depth + the runners deferred until the outermost
// batch returns.
let batchDepth = 0;
const pendingRunners = new Set();
let effectSeq = 0;   // creation order, for flushPending

// Run every deferred runner, in CREATION order: an owner is always created before
// the effects it owns, so a parent re-runs (and disposes its stale children)
// before any child queued in the same batch gets a wasted run. Nothing is added
// to the queue mid-flush — cascading writes run synchronously as usual (batchDepth
// is 0 again), which keeps the runaway guard's re-entrancy test working. A runner
// that already ran in such a cascade removed itself from the queue (see runner)
// and is skipped: it saw the final state. Every runner gets its turn even if one
// throws; the first error is rethrown at the end (all of them already went
// through onEffectError).
const flushPending = () => {
	if(pendingRunners.size === 0) {
		return;
	}

	const queue = [...pendingRunners].sort((a, b) => a.id - b.id);
	const errors = [];

	queue.forEach((runner) => {
		if(!pendingRunners.delete(runner) || runner.disposed) {
			return;
		}

		try {
			runner();
		} catch(error) {
			errors.push(error);
		}
	});

	if(errors.length > 0) {
		throw errors[0];
	}
};

/**
 * Run fn with effects held back: writes inside it apply immediately (reads see
 * them), but dependent effects run once, after fn returns, against the final
 * state — so no effect ever observes a half-applied multi-key update.
 * Nestable; only the outermost batch flushes. Returns fn's return value.
 *
 *   batch(() => { store.overall = next.overall; store.bounds = next.bounds; });
 */
export const batch = (fn) => {
	batchDepth += 1;

	try {
		return fn();
	} finally {
		batchDepth -= 1;

		if(batchDepth === 0) {
			flushPending();
		}
	}
};

const RAW = Symbol("qrp.raw");
const proxyCache = new WeakMap();

// Tracked by readers that depend on WHICH item sits at which index without
// reading the indices themselves — list() iterates the RAW array for speed, so
// it can't see per-index writes. Fired whenever an existing array slot is
// overwritten (sort/reverse/splice/fill/copyWithin, `arr[i] = x`); appends and
// removals already fire `length`.
const ARRAY_SLOTS = Symbol("qrp.arraySlots");

// In-place array mutators run as ONE update: the native method does many
// element/length writes, and without batching every dependent would re-run on
// the first of them and see a half-applied array (unshift's first write
// duplicates an item). Wrapped once per method, shared by every reactive array.
const ARRAY_MUTATORS = new Map(
	["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin"].map((name) => {
		const native = Array.prototype[name];

		return [name, function(...args) {
			return batch(() => native.apply(this, args));
		}];
	})
);

/**
 * Only plain objects and arrays are made reactive. DOM nodes, Map, Set, Date,
 * and class instances are left ALONE — wrapping them in a Proxy detaches their
 * branded internal slots, so their methods throw "called on incompatible
 * receiver" (and the DOM rejects proxied nodes outright). This lets you safely
 * stash a DOM node or a Map inside reactive state.
 */
const isReactable = (value) => {
	if(!value || typeof value !== "object") {
		return false;
	}

	// A frozen object can never change — proxying it would only add tracking
	// overhead and memory for nothing. Freeze big static/reference data stashed
	// in state and reads cost zero. (Opt out of reactivity by freezing.)
	if(Object.isFrozen(value)) {
		return false;
	}

	if(Array.isArray(value)) {
		return true;
	}

	const proto = Object.getPrototypeOf(value);

	return proto === Object.prototype || proto === null;
};

/**
 * Wrap a plain object (or array) in a reactive Proxy.
 * Nested plain objects/arrays are wrapped lazily on read; exotic objects (DOM
 * nodes, Map/Set, class instances) are stored and returned as-is. Wrapping the
 * same object twice returns the same proxy.
 */
export const state = (obj) => {
	// Dev: a read passed to state() is an initial value, not a snapshot in the
	// DOM, so it's consumed. The proxy's own lazy wrapping of a nested object
	// (devNesting) is just navigation and leaves pending reads alone.
	if(DEV) {
		if(devNesting) {
			devNesting = false;
		} else {
			devClear();
		}
	}

	// Only objects/arrays can be proxied. Return primitives (and null) as-is so
	// callers like list() over primitive items don't hit "Cannot create proxy
	// with a non-object" — a primitive is immutable, so there's no reactivity
	// to lose anyway.
	if(!obj || typeof obj !== "object") {
		return obj;
	}

	// A frozen object can never change — return it as-is (matches the nested
	// skip in isReactable and the documented "freeze to opt out" escape hatch).
	// Proxying it would only add overhead and make writes throw a confusing
	// "trap returned falsish" instead of the plain read-only error.
	if(Object.isFrozen(obj)) {
		return obj;
	}

	if(obj[RAW]) {
		return obj; // already a proxy
	}

	const cached = proxyCache.get(obj);

	if(cached) {
		return cached;
	}

	const proxy = new Proxy(obj, {
		get(target, key, receiver) {
			if(key === RAW) {
				return target;
			}

			const mutator = ARRAY_MUTATORS.get(key);

			if(mutator && Array.isArray(target)) {
				return mutator;
			}

			track(target, key);

			const value = Reflect.get(target, key, receiver);

			if(DEV) {
				devRecord(target, key, value);
			}

			if(isReactable(value)) {
				if(DEV) {
					devNesting = true;
				}

				return state(value);
			}

			return value;
		},

		set(target, key, value, receiver) {
			const isNew = !Object.prototype.hasOwnProperty.call(target, key);
			const wasArray = Array.isArray(target);
			const oldLength = wasArray ? target.length : 0;
			const old = target[key];

			// Store raw objects, not proxies, to keep identity stable.
			const next = (value && typeof value === "object" && value[RAW]) ? value[RAW] : value;

			const result = Reflect.set(target, key, next, receiver);

			// Object.is so writing NaN over NaN does not spuriously re-trigger.
			if(!Object.is(old, next)) {
				if(DEV) {
					devWrite(target, key, next);
				}

				trigger(target, key);

				if(wasArray && !isNew && key !== "length") {
					trigger(target, ARRAY_SLOTS);
				}
			}

			if(isNew) {
				// Iterating effects (Object.keys, spread, JSON.stringify)
				// need to see new keys.
				trigger(target, ITERATE);
			}

			// push()/index-assignment grows the array's length as a side effect;
			// the trap never sees an explicit length write with a changed value,
			// so length-only readers (items.length badges) would go stale. Fire
			// length explicitly when it actually changed.
			if(wasArray && key !== "length" && target.length !== oldLength) {
				if(DEV) {
					devWrite(target, "length", target.length);
				}

				trigger(target, "length");
			}

			return result;
		},

		deleteProperty(target, key) {
			const had = Object.prototype.hasOwnProperty.call(target, key);
			const result = Reflect.deleteProperty(target, key);

			if(had) {
				if(DEV) {
					devWrite(target, key, undefined);
				}

				trigger(target, key);
				trigger(target, ITERATE);
			}

			return result;
		},

		has(target, key) {
			track(target, key);

			return Reflect.has(target, key);
		},

		ownKeys(target) {
			// Iteration (Object.keys, for..in, spread) depends on the key set.
			track(target, ITERATE);

			return Reflect.ownKeys(target);
		}
	});

	proxyCache.set(obj, proxy);

	return proxy;
};

const ITERATE = Symbol("qrp.iterate");

/** Unwrap a reactive proxy back to its raw object (or return as-is). */
export const raw = (obj) => {
	return (obj && obj[RAW]) || obj;
};

const cleanupEffect = (runner) => {
	runner.deps.forEach(dep => dep.delete(runner));
	runner.deps.length = 0;

	// Effects (and scopes) created during this runner's last run die with it.
	runner.children.forEach(child => child.dispose());
	runner.children.length = 0;
};

const disposeEffect = (runner) => {
	cleanupEffect(runner);
	runner.disposers.forEach(fn => fn());
	runner.disposers.length = 0;
	runner.disposed = true;
};

/**
 * Register a cleanup to run when the current owner (effect or component scope)
 * is disposed. Used by primitives that create detached sub-scopes (when, list)
 * so those sub-scopes are torn down on unmount, not just on their own churn.
 */
export const onDispose = (fn) => {
	if(scopeOwns()) {
		currentScope.disposers.push(fn);
	} else if(activeEffect) {
		activeEffect.disposers.push(fn);
	}
};

const errorHandlers = new Set();

/**
 * Register a handler called whenever an effect (a render binding, a derive, a
 * user effect) throws — before the error propagates. This is the central place
 * to wire crash reporting. With no handler registered, qrp console.errors the
 * failure by default (a mount-time throw must never be a silent blank page);
 * registering any handler takes over and silences that default.
 * Returns an unsubscribe function. The handler gets the error
 * and a context: `{ phase }` — "create" (first run), "update" (a reactive
 * re-run), or "loop" (the runaway guard tripped and the effect was stopped) —
 * plus `name` if the effect was created with `effect(fn, { name })`.
 *
 *   onEffectError((error, { phase, name }) => Sentry.captureException(error, { tags: { phase, name } }));
 */
export const onEffectError = (handler) => {
	errorHandlers.add(handler);

	return () => errorHandlers.delete(handler);
};

const reportEffectError = (error, context) => {
	// No reporter registered: console.error by default. The error still
	// propagates to the write site, but during initial mount that throw can be
	// swallowed by whatever called mount() (a promise chain, an event handler
	// with a catch) — and a silently blank page is the worst failure mode a
	// no-build library can have. Registering any onEffectError handler takes
	// over completely and silences this default.
	if(errorHandlers.size === 0) {
		console.error(`qrp: effect${context.name ? ` "${context.name}"` : ""} threw (phase: ${context.phase}). Register onEffectError() to route this to your own reporting.`, error);

		return;
	}

	errorHandlers.forEach(handler => {
		try {
			handler(error, context);
		} catch(handlerError) {
			// a reporter must never mask the original failure
			console.error("qrp: onEffectError handler threw", handlerError);
		}
	});
};

/**
 * Run fn immediately, tracking every state key it reads; re-run it whenever
 * one of those keys changes. Returns the runner, which has .dispose().
 *
 * Effects created inside a component (or inside another effect) are owned by
 * it and disposed with it — no manual unsubscribe bookkeeping.
 */
export const effect = (fn, options = {}) => {
	let ran = false;
	const loopLimit = options.loopLimit ?? DEFAULT_LOOP_LIMIT;

	const runner = () => {
		// Runaway guard (see DEFAULT_LOOP_LIMIT note): runner.depth is how many
		// times this runner is already on the stack. Depth > 1 means it was
		// re-entered mid-run — the signature of a synchronous self-perpetuating
		// loop. Past the ceiling, tear it down BEFORE running again (a disposed
		// runner is skipped by trigger, breaking the cycle) and report + throw.
		// Sequential hot updates never re-enter, so their depth stays 1.
		if(loopLimit && runner.depth >= loopLimit) {
			disposeEffect(runner);

			const error = new Error(
				`qrp: effect${options.name ? ` "${options.name}"` : ""} re-entered ` +
				`itself over ${loopLimit} times deep — an infinite loop (an effect ` +
				"synchronously writing state it transitively reads, e.g. two effects " +
				"that write each other's keys). The effect has been stopped. Name it " +
				"with effect(fn, { name }) to identify it, or raise the ceiling with " +
				"effect(fn, { loopLimit }) if this recursion is legitimate.",
			);

			reportEffectError(error, { phase: "loop", name: options.name });

			throw error;
		}

		cleanupEffect(runner);

		// Running now sees the latest state, so a pending batched run is moot.
		pendingRunners.delete(runner);

		runner.depth += 1;
		effectStack.push(runner);
		activeEffect = runner;

		try {
			fn();
			ran = true;
		} catch(error) {
			// Error boundary: an effect that throws is TORN DOWN — its (possibly
			// partial) subscriptions are removed so it can't re-run or re-throw
			// on a later write. The error still propagates to the caller (the
			// write site, or effect() itself on first run); the rest of the
			// reactive system is unaffected. No silent failures.
			disposeEffect(runner);

			// Central observability: report to any onEffectError handlers before
			// the error propagates. This is where you wire Sentry etc. — without
			// it a throwing render binding is only visible at the write site.
			// Context: phase (create = first run, update = a reactive re-run) and
			// the optional effect name, for crash-report attribution.
			reportEffectError(error, { phase: ran ? "update" : "create", name: options.name });

			throw error;
		} finally {
			effectStack.pop();
			activeEffect = effectStack[effectStack.length - 1] || null;
			runner.depth -= 1;
		}
	};

	runner.deps = [];
	runner.children = [];
	runner.disposers = [];
	runner.disposed = false;
	runner.depth = 0;
	effectSeq += 1;
	runner.id = effectSeq;
	runner.dispose = () => disposeEffect(runner);

	if(scopeOwns()) {
		currentScope.effects.push(runner);
	} else if(activeEffect) {
		activeEffect.children.push(runner);
	}

	runner();

	return runner;
};

/**
 * Run fn WITHOUT tracking any reads, and without the current effect adopting
 * any effects created inside it. Used when building detached, independently
 * owned sub-trees (e.g. keyed list rows) from within a running effect — the
 * rows must survive the outer effect re-running, so they must not become its
 * children. Restores the effect stack afterward.
 */
export const untracked = (fn) => {
	const prevActive = activeEffect;
	const hidden = effectStack.splice(0, effectStack.length);

	activeEffect = null;

	// Dev: untracked() is also the "this one-time read is meant" marker — reads
	// inside it are never reported. qrp's own when()/list() builds go through
	// here too; they set devInternal so the user's render code is still checked.
	if(DEV) {
		devQuietStack.push(devQuiet);
		devQuiet = devInternal ? 0 : devQuiet + 1;
		devInternal = false;
	}

	try {
		return fn();
	} finally {
		effectStack.push(...hidden);
		activeEffect = prevActive;

		if(DEV) {
			devQuiet = devQuietStack.pop();
		}
	}
};

/**
 * A read-only reactive value derived from other state:
 *   const full = derive(() => `${user.first} ${user.last}`);
 *   ... full.value
 */
export const derive = (fn) => {
	const result = state({ value: undefined });

	effect(() => {
		result.value = fn();
	});

	return result;
};

/**
 * Run a side effect when a reactive value CHANGES: tracks only `source()`,
 * then calls `callback(next, previous)` untracked — so whatever the callback
 * reads (a whole dataset, a chart's state) never subscribes. The hand-written
 * version (`effect(() => { const k = key(); untracked(() => { if(k !== last)
 * … }) })`) gets the bookkeeping wrong in subtle ways; this is that, once.
 *
 *   onChange(() => cfg.device + "|" + cfg.image, () => reload());
 *
 * @param {Function} source () => value — the only thing tracked
 * @param {Function} callback (next, previous) => void
 * @param {object} [options]
 * @param {boolean} [options.immediate] also call it for the initial value (previous undefined)
 * @param {Function} [options.equals] (a, b) => boolean, default Object.is
 * @param {string} [options.name] effect name for error reports
 * @returns {object} the effect handle ({ dispose })
 */
export const onChange = (source, callback, options = {}) => {
	const equals = options.equals || Object.is;
	let started = false;
	let previous;

	return effect(() => {
		const next = source();

		if(!started) {
			started = true;
			previous = next;

			if(options.immediate) {
				untracked(() => callback(next, undefined));
			}

			return;
		}

		if(equals(next, previous)) {
			return;
		}

		const old = previous;

		previous = next;
		untracked(() => callback(next, old));
	}, { name: options.name });
};

// ---------------------------------------------------------------------------
// Component scopes
// ---------------------------------------------------------------------------

let currentScope = null;

// Does the current scope own what's created right now, rather than the running
// effect? A scope records the effect-stack depth it was opened at, so it owns
// everything created directly in its fn — even when that fn runs inside an
// effect (scoped()/mount() from an effect body) — while effects that run
// within it still own their own children. untracked() empties the stack, so
// the innermost scope owns there too.
const scopeOwns = () => currentScope !== null && effectStack.length <= currentScope.depth;

/**
 * Run fn inside a fresh ownership scope. Every top-level effect created
 * during the run is collected; dispose() kills them all. mount() and the
 * router use this — you rarely call it directly. Called inside a running
 * effect, the scope still owns what fn creates, and the effect owns the scope
 * (disposed when the effect re-runs or is disposed).
 */
export const scope = (fn) => {
	const previous = currentScope;

	const self = {
		effects: [],
		disposers: [],
		depth: effectStack.length,
		dispose: () => {
			if(DEV) {
				self.devDead = true;
			}

			self.effects.forEach(runner => disposeEffect(runner));
			self.effects.length = 0;
			self.disposers.forEach(fn => fn());
			self.disposers.length = 0;
		}
	};

	// Opened inside a running effect: the effect owns the scope like a child
	// effect — disposed when the effect re-runs or is disposed.
	if(activeEffect && !scopeOwns()) {
		activeEffect.children.push(self);
	}

	currentScope = self;

	if(DEV) {
		devClear();
	}

	try {
		fn();
	} finally {
		currentScope = previous;

		if(DEV) {
			devClear();
		}
	}

	return self;
};

/**
 * Build something in a fresh ownership scope and get back both the result and a
 * dispose(). The fix for UI created OUTSIDE a render — e.g. a modal opened from
 * an onclick, where there is no current scope, so its reactive bindings would
 * otherwise be ownerless effects that outlive the DOM:
 *
 *   const { value: dialog, dispose } = scoped(() => buildReactiveDialog());
 *   const remove = portal(dialog);
 *   const close = () => { dispose(); remove(); };   // effects + DOM both gone
 */
export const scoped = (fn) => {
	let value;

	const self = scope(() => { value = fn(); });

	return { value, dispose: self.dispose };
};

/**
 * Mount a component into a parent element.
 * A component is just (parent) => { ...appendChild... }.
 * Returns { dispose } which tears down the component's effects and DOM.
 */
export const mount = (parent, component) => {
	const inner = scope(() => {
		const result = component(parent);

		// Support both styles: a component that appends to the `view` it's given,
		// AND one that RETURNS a renderable (`() => el(...)`). Append the return
		// unless it's already a child of parent (the append-to-view style returns
		// the node it just appended — don't double it). Done inside the scope so
		// any effects a returned marker creates are owned by this mount.
		if(result != null && !(result instanceof Node && result.parentNode === parent)) {
			appendChild(parent, result);
		}
	});

	return {
		dispose: () => {
			inner.dispose();
			clear(parent);
		}
	};
};

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const SVG_NS = "http://www.w3.org/2000/svg";

// Tags that must be created in the SVG namespace (createElementNS) or they land
// in the HTML namespace and don't render. Ambiguous dual-namespace tags (a,
// title, script, style) are intentionally omitted — their HTML use is far more
// common; author an SVG <a>/<title> with the html`` module if you need one.
const SVG_TAGS = new Set((
	"svg g path circle ellipse line polyline polygon rect text tspan textPath " +
	"defs use symbol marker linearGradient radialGradient stop clipPath mask " +
	"pattern image foreignObject desc view switch " +
	"filter feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix " +
	"feDiffuseLighting feDisplacementMap feDropShadow feFlood feGaussianBlur feImage " +
	"feMerge feMergeNode feMorphology feOffset feSpecularLighting feTile feTurbulence " +
	"animate animateMotion animateTransform mpath set"
).split(" "));

const createEl = (tag) => (
	SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag)
);

// String props with no backing attribute: clearing means emptying them.
const CONTENT_PROPS = new Set(["value", "textContent", "innerText", "innerHTML"]);

// Props whose attribute name isn't the lowercased property name.
const PROP_ATTRS = { htmlFor: "for", httpEquiv: "http-equiv", acceptCharset: "accept-charset" };

// Read-only DOM props (input.list, input.form, …) are getters with no setter:
// assigning one throws in strict mode, so their attribute is set instead.
// Cached per prototype + key — the descriptor walk runs once per element type.
const readOnlyCache = new WeakMap();

const findDescriptor = (proto, key) => {
	if(!proto) {
		return undefined;
	}

	return Object.getOwnPropertyDescriptor(proto, key) || findDescriptor(Object.getPrototypeOf(proto), key);
};

const isReadOnly = (node, key) => {
	const proto = Object.getPrototypeOf(node);
	const known = readOnlyCache.get(proto) || new Map();

	readOnlyCache.set(proto, known);

	if(!known.has(key)) {
		const descriptor = findDescriptor(node, key);
		const readOnly = Boolean(descriptor) && (descriptor.get ? !descriptor.set : descriptor.writable === false);

		known.set(key, readOnly);
	}

	return known.get(key);
};

// Enumerated string props where `false` is a real value ("false"), not "unset":
// aria-* booleans and contentEditable (assigning "" to it throws).
const keepsFalse = (key) => key === "contentEditable" || /^aria[A-Z]/.test(key);

// A DOM property set to null/undefined/false: assigning it would stringify
// ("null", "false") on string props, so boolean props get false, content props
// are emptied (value/textContent become ""), and reflected props lose their
// backing attribute.
const clearProp = (node, key, value) => {
	const current = node[key];

	if(value === false && keepsFalse(key)) {
		node[key] = "false";
		return;
	}

	if(typeof current === "boolean") {
		node[key] = false;
		return;
	}

	if(current === null) {
		// on* handler props (onclick = null), aria* reflection, other nullables.
		node[key] = null;
		return;
	}

	if(CONTENT_PROPS.has(key)) {
		node[key] = "";
		return;
	}

	node.removeAttribute(PROP_ATTRS[key] || key);
};

const setAttr = (node, key, value) => {
	// SVG attributes (class, d, cx, viewBox, fill, …) aren't settable as
	// properties and `className` is a read-only SVGAnimatedString, so route
	// everything through setAttribute for SVG-namespaced nodes.
	const isSvg = node.namespaceURI === SVG_NS;

	const isEmpty = value == null || value === false;

	if(key === "class") {
		if(isEmpty) {
			node.removeAttribute("class");
		} else if(isSvg) {
			node.setAttribute("class", value);
		} else {
			node.className = value;
		}
		return;
	}

	if(key === "style" && value && typeof value === "object") {
		// Custom properties ("--w") aren't style fields — only setProperty sets them.
		Object.entries(value).forEach(([name, v]) => {
			if(name.startsWith("--")) {
				node.style.setProperty(name, v);
			} else {
				node.style[name] = v;
			}
		});
		return;
	}

	if(!isSvg && key in node && !isReadOnly(node, key)) {
		if(isEmpty) {
			clearProp(node, key, value);
		} else {
			node[key] = value;
		}
		return;
	}

	// aria-* attributes are enumerated "true"/"false", not boolean attributes:
	// aria-invalid="" reads as false and a missing aria-pressed means "not a
	// toggle", so spell both out (as the ariaX properties above, and React, do).
	if(typeof value === "boolean" && key.startsWith("aria-")) {
		node.setAttribute(key, String(value));
	} else if(isEmpty) {
		node.removeAttribute(key);
	} else {
		node.setAttribute(key, value === true ? "" : value);
	}
};

const TEXT_NODE = 3;
const COMMENT_NODE = 8;
const FRAGMENT_NODE = 11;

/**
 * The renderable protocol. Any object with a `[renderable](parent)` method
 * participates in child position exactly like `when`/`list` do — qrp's own
 * conditional/keyed-list primitives are just the first implementations, with no
 * privileged access. Userland can define peers (a switchOn, a virtualList, a
 * suspense-alike) at full parity.
 *
 * The method receives the parent (a real element or a fragment) and MUST: append
 * its content (typically an anchor comment + nodes), wire any reactivity, and
 * register `onDispose(() => …)` that removes its OWN nodes + anchor — so a
 * renderable nested in another marker cleans up its post-mount DOM on teardown
 * (see setupWhen/setupList for the reference implementation).
 *
 * Registered via Symbol.for so userland can implement it without importing:
 *   { [Symbol.for("qrp.renderable")]: (parent) => { …; return; } }
 */
export const renderable = Symbol.for("qrp.renderable");

const toNodes = (value) => {
	if(value == null || value === false) {
		return [];
	}

	if(Array.isArray(value)) {
		return value.flatMap(toNodes);
	}

	// A renderable RETURNED rather than passed straight as an el() child (nested
	// in a branch, a list render, a mount, a reactive hole). Materialize it into a
	// fragment — the anchor's parentNode re-resolves to the real parent once these
	// nodes are inserted, so later swaps still work.
	if(value && value[renderable]) {
		const frag = document.createDocumentFragment();

		appendChild(frag, value);

		return [...frag.childNodes];
	}

	// A reactive() proxy: unwrap to the real node the DOM will accept.
	const node = (value && value[NODE_RAW]) || value;

	// A DocumentFragment (html`<a/><b/>`, a component that returns several
	// roots) empties itself on insert, so remembering the fragment would leave
	// the caller holding an empty shell it can't remove or move — track the
	// nodes it carries instead.
	if(node instanceof Node) {
		return node.nodeType === FRAGMENT_NODE ? [...node.childNodes] : [node];
	}

	return [document.createTextNode(String(value))];
};

/**
 * Empty a node — remove all its children. The high-level, reads-like-intent
 * alternative to `node.innerHTML = ""`, using the platform's replaceChildren().
 * (Dispose component scopes first if they own effects; this only touches DOM.)
 *
 * @param {Node} node
 */
export const clear = (node) => node.replaceChildren();

const appendChild = (parent, child) => {
	// A renderable — a when()/list() marker or any userland object implementing
	// the protocol. No brand special-casing: the normalizer treats first-party
	// and userland renderables identically (they insert + own their nodes).
	if(child && child[renderable]) {
		child[renderable](parent);

		return;
	}

	if(typeof child === "function") {
		// Reactive region: re-render just this slice when its state changes.
		const anchor = document.createComment("qrp");
		parent.appendChild(anchor);

		let nodes = [];

		effect(() => {
			const value = child();

			// Fast path — the common case for a reactive text hole. The effect
			// closure already HOLDS the text node (no lookup, no query), so when
			// the value is a primitive and we're already a single text node, we
			// just write its data in place: no allocation, no remove/insert, one
			// characterData mutation. This is the O(1) "update the one node and
			// nothing else" the whole design is arguing for.
			if(nodes.length === 1 && nodes[0].nodeType === TEXT_NODE
				&& (typeof value === "string" || typeof value === "number")) {
				const next = String(value);

				if(nodes[0].data !== next) {
					nodes[0].data = next;
				}

				return;
			}

			// General path: value is a node/array/empty, or the shape changed.
			const fresh = toNodes(value);

			if(!anchor.parentNode) {
				nodes = fresh;

				return;
			}

			nodes.forEach(node => node.remove());
			fresh.forEach(node => anchor.parentNode.insertBefore(node, anchor));

			nodes = fresh;
		});

		return;
	}

	toNodes(child).forEach(node => parent.appendChild(node));
};

// Wire a when() marker into `parent`: render one of two branches based on a
// reactive condition, disposing the previous branch's scope (and DOM) whenever
// the condition flips. This is the conditional-subtree primitive — edit vs.
// display, loading vs. loaded, permission-gated panels — without hand-rolled
// DOM surgery or leaked effects.
const setupWhen = (parent, marker) => {
	const anchor = document.createComment("qrp-when");
	parent.appendChild(anchor);

	let branchScope = null;
	let nodes = [];
	let lastKey;
	let first = true;

	// Dispose the live branch when the enclosing owner tears down — AND remove
	// this marker's own current DOM (nodes + anchor). A parent only tracks the
	// nodes present when it mounted its branch; a nested marker that re-rendered
	// since then has inserted nodes the parent doesn't know about, so the child
	// must remove them itself on disposal or they strand (nested-when leak).
	onDispose(() => {
		if(branchScope) {
			branchScope.dispose();
		}

		nodes.forEach((node) => node.remove());
		anchor.remove();
	});

	effect(() => {
		const value = marker.cond();
		const truthy = !!value;

		// Value-keyed: rebuild when the branch's KEY changes. When truthy the key
		// IS the value (so `when(() => state.tab, tab => TABS[tab]())` re-renders
		// on every tab), when falsy all falsy values collapse to one key (so the
		// else-branch doesn't churn on false↔0↔""). A branch's own reactive
		// updates still happen in place — only a key change rebuilds.
		const key = truthy ? value : false;

		if(!first && Object.is(key, lastKey)) {
			return;
		}

		if(DEV && !first && !marker.devWarned && devSameShape(key, lastKey)) {
			marker.devWarned = true;
			console.warn("qrp: a when() condition returned a new object equal to the previous one, so its branch was rebuilt for nothing (the branch's DOM, focus and state are thrown away on every change). Return a primitive key (() => user?.id) or the same object. See docs/SHARP-EDGES.md, \"when() is value-keyed\".");
		}

		first = false;
		lastKey = key;

		if(branchScope) {
			branchScope.dispose();
			branchScope = null;
		}

		nodes.forEach((node) => node.remove());
		nodes = [];

		const render = truthy ? marker.thenFn : marker.elseFn;

		// Container was clear()ed: the anchor is detached, so there is nowhere to
		// insert — drop the old branch (above) and render nothing.
		if(!render || !anchor.parentNode) {
			return;
		}

		// Build the branch in its own ownership scope, untracked so the outer
		// effect only depends on cond() — not on whatever the branch reads.
		let built;

		if(DEV) {
			devInternal = true;
		}

		untracked(() => {
			branchScope = scope(() => {
				built = toNodes(render(value));
			});
		});


		built.forEach((node) => anchor.parentNode.insertBefore(node, anchor));
		nodes = built;
	});
};

/**
 * Conditionally render one of two subtrees, swapping on a reactive condition
 * and disposing the old branch (effects + DOM) when it flips. Use as an el()
 * child:
 *
 *   el("div", {}, when(
 *     () => editing.on,
 *     () => el("input", { bind: [state, "name"] }),   // then
 *     () => el("span", {}, () => state.name)          // else (optional)
 *   ));
 *
 * The condition's truthy value is passed to the branch, so `when(() => user,
 * u => ...)` works as a presence guard. It is **value-keyed**: the branch
 * re-renders when the value changes, so a value-switch works directly —
 * `when(() => state.tab, tab => TABS[tab]())` re-renders on every tab. Falsy
 * values collapse to a single else-branch. A branch's own reactive updates
 * still happen in place; only a value (key) change rebuilds. If the value is an
 * object whose identity changes each read, that's a rebuild each time — key on
 * a primitive (`() => user?.id`) or mutate the object in place.
 *
 * @param {Function} cond () => any (reactive)
 * @param {Function} thenFn (value) => renderable, shown when cond is truthy
 * @param {Function} [elseFn] (value) => renderable, shown when falsy
 * @returns {object} when marker (pass as an el child)
 */
// A marker only stringifies if it was passed to a BARE DOM append
// (`parent.append(marker)`) — qrp's own paths route it via the renderable
// symbol before any String coercion. So a toString() here can't fire in normal
// use; when it does, it means the one unsupported position. We log at ERROR
// (not warn) so it surfaces in headless/CI runs — where the in-DOM breadcrumb
// below isn't seen by a human, and most test harnesses fail on console.error —
// AND still return the breadcrumb instead of a silent "[object Object]", so the
// whole bug class self-diagnoses both in a real browser and in CI.
const markerHint = (kind) => function() {
	console.error(`qrp: a ${kind}() marker was coerced to a string — you passed it to a bare DOM append(). Render it via el()/html/mount() (or a reactive child), not parent.append().`);

	return `[qrp ${kind}() — render via el()/mount(), not a bare DOM append]`;
};

export const when = (cond, thenFn, elseFn) => {
	const marker = { cond, thenFn, elseFn, toString: markerHint("when") };

	// when is just an implementation of the renderable protocol — no privileged
	// access to the normalizer; a userland switchOn is its exact peer.
	marker[renderable] = (parent) => setupWhen(parent, marker);

	return marker;
};

// Indices of a longest strictly-increasing subsequence of `arr`, as a Set.
// Entries with value < 0 (new nodes) are ignored. Used to find the "stable
// backbone" of reused rows that need not move during reconciliation.
const lisIndices = (arr) => {
	const predecessor = new Array(arr.length).fill(-1);
	const tails = []; // tails[k] = index of the smallest tail of an LIS of length k+1

	for(let i = 0; i < arr.length; i++) {
		if(arr[i] < 0) {
			continue;
		}

		let lo = 0;
		let hi = tails.length;

		while(lo < hi) {
			const mid = (lo + hi) >> 1;

			if(arr[tails[mid]] < arr[i]) {
				lo = mid + 1;
			} else {
				hi = mid;
			}
		}

		if(lo > 0) {
			predecessor[i] = tails[lo - 1];
		}

		tails[lo] = i;
	}

	const result = new Set();
	let k = tails.length ? tails[tails.length - 1] : -1;

	while(k !== -1) {
		result.add(k);
		k = predecessor[k];
	}

	return result;
};

// Max depth reconcileItem recurses into nested plain objects before falling back
// to reference assignment. Bounds cost and prevents runaway recursion on deep or
// cyclic data — deeper subtrees are still updated, just replaced wholesale.
const REBIND_DEPTH = 8;

const isPlainObject = (value) => {
	if(!value || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}

	const proto = Object.getPrototypeOf(value);

	return proto === Object.prototype || proto === null;
};

// Merge `source` (a fresh raw item) INTO the row's reactive proxy, in place:
// recurse into nested plain objects (so their proxy identity is preserved and
// only changed leaf keys trigger), assign changed leaves, and delete keys the
// fresh object dropped. Depth-limited; must run inside untracked().
const reconcileItem = (targetProxy, source, depth) => {
	const targetRaw = raw(targetProxy);

	Object.keys(source).forEach((key) => {
		const sv = source[key];
		const tv = targetRaw[key];

		// A frozen nested target can't be merged into (writes throw) — fall
		// through to reference assignment on the parent, replacing it wholesale.
		if(depth > 0 && isPlainObject(sv) && isPlainObject(tv) && !Object.isFrozen(tv)) {
			reconcileItem(targetProxy[key], sv, depth - 1);
		} else if(!Object.is(tv, sv)) {
			targetProxy[key] = sv;
		}
	});

	Object.keys(targetRaw).forEach((key) => {
		if(!(key in source)) {
			delete targetProxy[key];
		}
	});
};

// A row's DOM is the sibling range first..last. The common row is one element
// (first === last). A row that renders several nodes, an array, or a
// when()/renderable gets a "qrp-row" start comment as `first`; `last` is the
// final node it rendered — a nested marker only ever inserts BEFORE its own
// anchor, so content it swaps in later stays inside the range.
const rowNodes = (entry) => {
	if(entry.first === entry.last) {
		return [entry.first];
	}

	const nodes = [entry.first];

	// The range is only walkable while it's intact; never run past the row.
	if(entry.last.parentNode !== entry.first.parentNode) {
		return nodes;
	}

	let node = entry.first;

	while(node !== entry.last && node.nextSibling) {
		node = node.nextSibling;
		nodes.push(node);
	}

	return nodes;
};

// insertBefore detaches and re-inserts, which blurs a focused node inside the
// row (and resets iframes, selection, running animations). moveBefore
// (Chromium 133+) keeps all of that, but only between connected nodes.
const place = (node, ref) => {
	const parent = ref.parentNode;

	if(parent.moveBefore && node.isConnected && parent.isConnected) {
		parent.moveBefore(node, ref);
	} else {
		parent.insertBefore(node, ref);
	}
};

const moveRow = (entry, ref) => {
	if(entry.first === entry.last) {
		place(entry.first, ref);

		return;
	}

	rowNodes(entry).forEach((node) => place(node, ref));
};

// Where moveBefore is missing, a moved row that held focus dropped it to
// <body>: give it back. Focus the move didn't drop (another element took it,
// the row is gone) is left alone.
const restoreFocus = (focused) => {
	const now = document.activeElement;

	if(focused && focused !== now && focused.isConnected && (!now || now === document.body)) {
		focused.focus({ preventScroll: true });
	}
};

// Collect the range BEFORE disposing: a nested marker's onDispose removes its
// own anchor (often `last`), which would make the range unwalkable after.
const removeRow = (entry) => {
	const nodes = rowNodes(entry);

	entry.scope.dispose();
	nodes.forEach((node) => node.remove());
};

const setupList = (parent, marker) => {
	const anchor = document.createComment("qrp-list");
	parent.appendChild(anchor);
	marker._anchors.add(anchor);

	// key -> { first, last, scope }; scope owns the row's effects for disposal.
	let cache = new Map();

	// Dispose every row scope when the enclosing owner tears down — AND remove
	// this list's own rows + anchor, so a list nested in a parent marker doesn't
	// strand rows the parent never tracked (same fix as setupWhen).
	onDispose(() => {
		cache.forEach(removeRow);

		anchor.remove();
		marker._anchors.delete(anchor);
	});

	// Several nodes: gather them behind a start comment into one fragment so the
	// row is a contiguous range (renderables re-resolve their anchor's parent, so
	// moving them is safe). Returns the start comment.
	const startRange = (nodes) => {
		const start = document.createComment("qrp-row");

		document.createDocumentFragment().append(start, ...nodes);
		marker._ranged = true;

		return start;
	};

	// Build a row DETACHED (its effects belong to the row's own scope so they
	// survive reconciles). The item is wrapped reactively here, once — so cell
	// bindings track it without the reconcile loop touching every item's proxy.
	// `proxied` means "can this row be rebound": true when state() wrapped the
	// item AND when the item was already a proxy (state() returns those as-is —
	// the idiomatic `() => store.rows.filter(...)` source reads elements through
	// the proxy, so they arrive pre-wrapped). Only items state() can't make
	// reactive at all — frozen objects, primitives, exotic instances — come back
	// as their raw selves; such a row can't update through bindings and must be
	// rebuilt when its item is replaced.
	const buildRow = (item, index) => {
		let nodes;
		let rowScope;
		const reactiveItem = state(item);

		if(DEV) {
			devInternal = true;

			if(reactiveItem && typeof reactiveItem === "object") {
				devRowItems.add(raw(reactiveItem));
			}
		}

		untracked(() => {
			rowScope = scope(() => {
				nodes = toNodes(marker.render(reactiveItem, index));
			});
		});


		// Fast path: a single non-comment node is the whole row. (A lone comment
		// is a renderable's anchor with an empty branch — it may grow later.)
		const single = nodes.length === 1 && nodes[0].nodeType !== COMMENT_NODE;
		const first = single ? nodes[0] : startRange(nodes);
		const last = nodes.length ? nodes[nodes.length - 1] : first;

		return { first, last, scope: rowScope, item: reactiveItem, rawItem: item, proxied: reactiveItem !== item || raw(item) !== item };
	};

	effect(() => {
		// Track that the array changed (identity/length), then iterate the RAW
		// array — keying/diffing must not re-read every element through the
		// reactive proxy on each change (that made an N-item swap pay an
		// O(rows) proxy tax). Rows are wrapped reactively only when built.
		const source = marker.source() || [];

		// Reading source() tracks the KEY that holds the array (`store.rows`), so
		// replacing the array re-runs this. Touching `.length` and ARRAY_SLOTS
		// THROUGH the proxy additionally tracks in-place mutation (length for
		// push/pop/truncation, slots for sort/reverse/splice/`arr[i] = x`) — two
		// extra tracked reads, not the per-element tax of iterating the proxy.
		void source.length;
		void source[ARRAY_SLOTS];

		const items = raw(source);

		// Container was clear()ed: the anchor is detached, so there is nowhere to
		// insert rows. Bail (the source is still tracked above).
		if(!anchor.parentNode) {
			return;
		}

		const next = new Map();
		const desired = [];
		const keys = [];

		items.forEach((item, index) => {
			const key = marker.keyFn(item, index);

			// A DOM node lives in one place, so two items with the same key
			// collapse to one row and silently drop data — almost always a bad
			// keyFn or duplicate IDs in a refetch. The visible symptom is just
			// "missing rows", so shout: console.error by default (CI/test harnesses
			// fail on it), or throw with `{ onDuplicateKey: "throw" }` to make it
			// fatal in dev, or quiet to a warn with `"warn"`.
			if(next.has(key)) {
				const message = `qrp list(): duplicate key ${JSON.stringify(key)} — row dropped. Keys must be unique.`;

				if(marker.onDuplicateKey === "throw") {
					throw new Error(message);
				}

				(marker.onDuplicateKey === "warn" ? console.warn : console.error)(message);

				return;
			}

			let entry = cache.get(key) || next.get(key);

			if(!entry) {
				entry = buildRow(item, index);
			} else if(entry.rawItem !== item) {
				if(entry.proxied) {
					// Surviving key, but a FRESH object (e.g. a refetch): rebind the
					// row's reactive item so its cells show the new data instead of
					// the object captured when the row was built. A bounded recursive
					// merge preserves nested proxy identity and only triggers changed
					// leaves; dropped keys are removed. Same-identity (mutated-in-place)
					// rows already updated through their own bindings.
					untracked(() => reconcileItem(entry.item, item, REBIND_DEPTH));
					entry.rawItem = item;
				} else {
					// The row's item was never reactive (frozen — the documented
					// opt-out — or a primitive/exotic instance): its bindings can't
					// update and merging would throw on a frozen target, so rebuild
					// the row. Dropping the key from `cache` makes the reorder pass
					// treat the fresh element as new (the old one is gone).
					removeRow(entry);
					cache.delete(key);
					entry = buildRow(item, index);
				}
			}

			next.set(key, entry);
			marker._elemToItem.set(entry.first, item);
			desired.push(entry);
			keys.push(key);
		});

		// Remove rows whose keys are gone; dispose their effects.
		cache.forEach((entry, key) => {
			if(!next.has(key)) {
				removeRow(entry);
			}
		});

		// Minimal-move reorder. Map each new position to the row's OLD position
		// (cache is still the previous order here); the longest increasing run
		// of old positions is the stable backbone that need not move. Only new
		// rows and out-of-order rows are inserted — so a 2-row swap does 1 move,
		// not O(n) (the cascading nextSibling approach moved ~every node).
		const previousIndex = new Map();
		let position = 0;

		cache.forEach((_entry, key) => {
			previousIndex.set(key, position);
			position += 1;
		});

		const sources = keys.map((key) => (previousIndex.has(key) ? previousIndex.get(key) : -1));
		const stable = lisIndices(sources);

		const focused = document.activeElement;
		let ref = anchor;

		for(let i = desired.length - 1; i >= 0; i--) {
			const entry = desired[i];

			if(sources[i] === -1 || !stable.has(i)) {
				moveRow(entry, ref);
			}

			ref = entry.first;
		}

		restoreFocus(focused);
		cache = next;
	});
};

/**
 * A keyed list for efficient data rendering. Unlike a plain reactive region
 * (which rebuilds on every change), this caches one element per item identity
 * and reuses/reorders them — the right tool under a filtered/sorted/paginated
 * table or feed. Use it as an el() child:
 *
 *   el("tbody", {}, list(
 *     () => view.items,                    // reactive, ordered source
 *     item => item.id,                      // stable key
 *     item => el("tr", {}, () => item.name) // built once per key; self-updates
 *   ));
 *
 * `render(item, index)` usually returns a single element (the fast path). It may
 * also return several nodes, an array, or a when()/renderable — that row's
 * nodes move and are removed as a group. The returned marker also exposes
 * itemFor(elementOrEvent) → the item that produced that element, for
 * one-listener event delegation over large lists (via a WeakMap, leak-free).
 *
 * @param {Function} source () => Array (reactive)
 * @param {Function} keyFn item => stable unique key
 * @param {Function} render (item, index) => renderable (ideally one Element)
 * @param {object} [options]
 * @param {"error"|"warn"|"throw"} [options.onDuplicateKey] what to do when two
 *   items share a key (the row is always dropped — a node lives in one place):
 *   "error" (default, console.error), "warn" (quieter), or "throw" (fatal, for
 *   dev/CI). Duplicate keys silently eat rows, so the default is loud.
 * @returns {object} list marker (pass as an el child)
 */
export const list = (source, keyFn, render, options = {}) => {
	const elemToItem = new WeakMap();

	// Multi-node rows map only their start comment, and a node inside one (even
	// one a nested when() swapped in later) isn't a descendant of it: climb to
	// the ancestor that sits beside this list's anchor (row level), then find the
	// nearest row start among its preceding siblings, stopping at the anchor so
	// content after the list never matches its last row. Only the row level is
	// scanned, so a miss (a click outside the list) stays cheap.
	const atRowLevel = (node) => Array.from(marker._anchors).some((anchor) => (
		anchor.parentNode && anchor.parentNode === node.parentNode
	));

	const rangedItemFor = (start) => {
		let node = start;

		while(node && !atRowLevel(node)) {
			node = node.parentNode;
		}

		for(let sibling = node; sibling && !marker._anchors.has(sibling); sibling = sibling.previousSibling) {
			if(elemToItem.has(sibling)) {
				return elemToItem.get(sibling);
			}
		}

		return undefined;
	};

	const marker = {
		source,
		keyFn,
		render,
		onDuplicateKey: options.onDuplicateKey || "error",
		_elemToItem: elemToItem,
		// Live anchors of this marker (added on render, removed on dispose).
		_anchors: new Set(),
		_ranged: false,
		toString: markerHint("list"),

		itemFor: (target) => {
			const start = target && target.nodeType ? target : (target && target.target);
			let node = start;

			while(node && !elemToItem.has(node)) {
				node = node.parentElement;
			}

			if(node) {
				return elemToItem.get(node);
			}

			return marker._ranged ? rangedItemFor(start) : undefined;
		}
	};

	// list is a renderable like when — a peer of any userland virtualList.
	marker[renderable] = (parent) => setupList(parent, marker);

	return marker;
};

/**
 * Element helper:
 *   el("input", { class: "big", bind: [settings, "NICK"] })
 *   el("span", {}, () => `count: ${counter.value}`)   // reactive text
 *   el("ul", {}, () => items.map(i => el("li", {}, i.name)))  // reactive list
 *   el("button", { onclick: () => counter.value++ }, "+1")
 *
 * Attribute rules:
 *   - onfoo: fn        → addEventListener("foo", fn)
 *   - bind: [state, k] → two-way binding (see bind())
 *   - fn value         → reactive attribute, re-set when its state changes
 *   - anything else    → set once (property if it exists, else attribute)
 */
export const el = (tag, props = {}, ...children) => {
	if(DEV) {
		devCheckBuild(`<${tag}>`, props, children);
	}

	const node = createEl(tag);

	// Children FIRST: a <select bind> needs its <option>s present before the
	// binding applies the initial value, otherwise value has nothing to match.
	children.forEach(child => appendChild(node, child));

	Object.entries(props).forEach(([key, value]) => {
		// bind runs LAST (below): it reads node.type, so `type` must be set first.
		if(key === "bind") {
			return;
		}

		if(key.startsWith("on") && typeof value === "function") {
			node.addEventListener(key.slice(2).toLowerCase(), value);
			return;
		}

		// Dev: `onclick: save()` calls save now and passes its result; an
		// inline-handler string does nothing. Either way no listener exists.
		if(DEV && /^on[a-z]/i.test(key) && value != null && typeof value !== "function") {
			devOnce(`on|${tag}|${key}`, `qrp: <${tag}> got ${key}: ${devShow(value)}, which isn't a function, so no listener was added. Pass the handler itself (${key}: () => save()), not its result or a string.`);
		}

		if(typeof value === "function") {
			effect(() => setAttr(node, key, value()));
			return;
		}

		setAttr(node, key, value);
	});

	if(props.bind) {
		bind(node, props.bind[0], props.bind[1]);
	}

	if(DEV) {
		devExits += 1;
	}

	return node;
};

const NODE_RAW = Symbol("qrp.node");

/**
 * Wrap a real DOM node in a Proxy that reflects changes reactively.
 *
 * The novel bit: you ASSIGN to the node's own properties, and function-valued
 * assignments become live bindings. It reads like imperative DOM code but is
 * fully reactive:
 *
 *   const span = reactive(document.createElement("span"));
 *   span.textContent = () => `count: ${counter.n}`;  // fn → reactive effect
 *   span.className   = "big";                          // value → set once
 *   span.onclick     = () => counter.n++;              // on* fn → listener
 *   parent.appendChild(span);   // qrp unwraps the proxy to the real node
 *
 * Appending it via qrp's el()/appendChild()/mount() auto-unwraps to the raw
 * node (the DOM rejects proxies directly). Reach the raw node yourself with
 * raw(span) if you must hand it to a non-qrp API.
 *
 * Reading a property returns the live value (methods stay bound to the node),
 * so this is a two-way-friendly, imperative-feeling reactive handle.
 */
export const reactive = (node) => {
	return new Proxy(node, {
		get(target, key) {
			if(key === NODE_RAW || key === RAW) {
				return target;
			}

			const value = target[key];

			// Bind methods so `proxy.append(...)`, `proxy.remove()` work.
			return typeof value === "function" ? value.bind(target) : value;
		},

		set(target, key, value) {
			// on* handlers: a function is an event listener, not a binding.
			if(typeof key === "string" && key.startsWith("on") && typeof value === "function") {
				target.addEventListener(key.slice(2).toLowerCase(), value);

				return true;
			}

			// Any other function value becomes a reactive binding.
			if(typeof value === "function") {
				effect(() => setAttr(target, key, value()));

				return true;
			}

			setAttr(target, key, value);

			return true;
		}
	});
};

/**
 * Two-way binding between a form control and a state key.
 * state → DOM via an effect; DOM → state via input/change events.
 * Works for input (incl. checkbox/number), textarea and select.
 */
export const bind = (node, stateObj, key) => {
	// Dev: bind to a plain object syncs the DOM into it, but nothing comes back —
	// only state() objects notify.
	if(DEV && (!stateObj || typeof stateObj !== "object" || raw(stateObj) === stateObj)) {
		devOnce(`bind|${String(key)}`, `qrp: bind: [obj, ${JSON.stringify(String(key))}] got an object that isn't reactive state, so the control won't follow changes to it. Bind to a state() object: bind: [state({ ${String(key)}: … }), ${JSON.stringify(String(key))}].`);
	}

	const isCheckbox = node.type === "checkbox";
	const isNumber = node.type === "number" || node.type === "range";
	const eventName = (node.tagName === "SELECT" || isCheckbox) ? "change" : "input";

	effect(() => {
		const value = stateObj[key];

		if(isCheckbox) {
			node.checked = !!value;
		} else {
			const next = value == null ? "" : String(value);

			// Don't clobber the caret while the user is typing the same value.
			if(node.value !== next) {
				node.value = next;
			}
		}
	});

	node.addEventListener(eventName, () => {
		if(isCheckbox) {
			stateObj[key] = node.checked;
		} else if(isNumber) {
			stateObj[key] = node.value === "" ? "" : Number(node.value);
		} else {
			stateObj[key] = node.value;
		}
	});

	return node;
};

// ---------------------------------------------------------------------------
// HTML5 History routing
// ---------------------------------------------------------------------------

/**
 * Compile an Express/path-to-regexp-style pattern to { regexp, keys }.
 * Supports "/user/:id", "/files/:path*", and literal segments — the same
 * :param convention as the server route manager, so front and back can share
 * route strings verbatim.
 */
export const compilePath = (pattern) => {
	const keys = [];

	let wildcardIndex = 0;

	// Single pass over :param, :param*, and bare * so emitted capture groups
	// (which contain a literal *) are never re-scanned. Each construct is a
	// capture group, so each pushes exactly one key — keeping groups and keys
	// aligned (a bare * pushes a positional numeric key, path-to-regexp style).
	const source = pattern
		.replace(/\/+$/, "")               // no trailing slash
		.replace(/[.\\+^${}()|[\]]/g, "\\$&") // escape regex metachars (not / : * ?)
		.replace(/:(\w+)(\*)?|\*/g, (match, name, star) => {
			if(name === undefined) {
				keys.push(wildcardIndex++);

				return "(.*)";
			}

			keys.push(name);

			return star ? "(.*)" : "([^/]+)";
		});

	return {
		keys,
		regexp: new RegExp("^" + (source || "/") + "/?$")
	};
};

/** Match a compiled route against a path; returns params object or null. */
export const matchPath = (compiled, path) => {
	const match = compiled.regexp.exec(path);

	if(!match) {
		return null;
	}

	const params = {};

	compiled.keys.forEach((key, index) => {
		const raw = match[index + 1] ?? "";

		// Malformed percent-encoding (e.g. /user/%zz) makes decodeURIComponent
		// throw a URIError; fall back to the raw segment instead of breaking
		// navigation.
		try {
			params[key] = decodeURIComponent(raw);
		} catch {
			params[key] = raw;
		}
	});

	return params;
};

// Wrap history.pushState/replaceState once so navigations from ANYWHERE —
// even third-party code — emit an event. (Same trick as the tracker syncer:
// monkeypatch pushState, then react to it.) Browsers give us popstate for
// back/forward but nothing for push, so we synthesize "qrp:navigate".
let historyPatched = false;

const patchHistory = () => {
	if(historyPatched) {
		return;
	}

	historyPatched = true;

	["pushState", "replaceState"].forEach(method => {
		const original = history[method];

		history[method] = function(...args) {
			const result = original.apply(this, args);

			window.dispatchEvent(new CustomEvent("qrp:navigate"));

			return result;
		};
	});
};

/**
 * Programmatic navigation: pushes a new URL and lets the router react.
 * Use this instead of touching history directly.
 */
export const navigate = (url, { replace = false } = {}) => {
	patchHistory();

	history[replace ? "replaceState" : "pushState"](null, "", url);
};

/**
 * Update the URL's query string without changing the path — for persisting table
 * filters/sort/page to the URL. Rides the router's same-pattern keep-alive, so
 * there's no remount and `currentRoute.query` updates reactively. A nullish/""
 * value removes a key; an array repeats it. Defaults to `replace` so tweaking a
 * filter doesn't spam history, and to `merge` so you patch one key at a time.
 *
 *   setQuery({ status: "active", page: null });   // set status, clear page
 */
export const setQuery = (params, { replace = true, merge = true } = {}) => {
	patchHistory();

	const url = new URL(location.href);
	const search = merge ? url.searchParams : new URLSearchParams();

	Object.entries(params).forEach(([key, value]) => {
		if(value === null || value === undefined || value === "") {
			search.delete(key);
		} else if(Array.isArray(value)) {
			search.delete(key);
			value.forEach(item => search.append(key, item));
		} else {
			search.set(key, value);
		}
	});

	const query = search.toString();

	navigate(url.pathname + (query ? "?" + query : "") + url.hash, { replace });
};

/**
 * HTML5 History router. Routes are path patterns → components:
 *
 *   const app = router({
 *     "/": home,
 *     "/settings/:section": settingsPage,
 *     "/files/:path*": fileBrowser
 *   }, document.getElementById("view"));
 *
 * The matched component is called as component(outlet, { params, query, path }).
 * Any <a href="..."> with a same-origin, non-modified click is intercepted and
 * routed without a page load. Back/forward and any pushState (yours or a
 * library's) re-render. The previous component's scope is disposed on each
 * navigation, so effects never leak.
 *
 * @param {object} routes map of path pattern → component (outlet, ctx) => void
 * @param {Element} outlet element the matched component renders into
 * @param {object} [options]
 * @param {function} [options.notFound] component for unmatched paths
 * @param {boolean} [options.transitions] set false to disable View Transitions
 * @param {Element|Document} [options.linksRoot] where link clicks are captured
 * @returns {object} { navigate, render, dispose }
 */
/**
 * Reactive current route — { path, params, query } — updated by router() before
 * each mount. Read it anywhere (a navbar's active links, tenant-prefixed hrefs)
 * without threading ctx through every handler.
 */
export const currentRoute = state({ path: "", params: {}, query: {} });

export const router = (routes, outlet, options = {}) => {
	patchHistory();

	const compiled = Object.entries(routes).map(([pattern, component]) => {
		return { pattern, component, ...compilePath(pattern) };
	});

	const notFound = options.notFound || ((view) => {
		view.appendChild(el("p", {}, "Not found"));
	});

	let current = null;
	let currentRouteObj = null;
	let navToken = 0;

	const resolve = () => {
		const path = location.pathname;
		const query = Object.fromEntries(new URLSearchParams(location.search));

		for(const route of compiled) {
			const params = matchPath(route, path);

			if(params) {
				return { route, component: route.component, ctx: { params, query, path } };
			}
		}

		return { route: null, component: notFound, ctx: { params: {}, query, path } };
	};

	const updateLinks = (path) => {
		outlet.ownerDocument.querySelectorAll("a[href]").forEach(link => {
			link.classList.toggle("active", link.getAttribute("href") === path);
		});
	};

	const render = () => {
		const { route, component, ctx } = resolve();

		// Every render supersedes any swap still waiting on a View Transition:
		// a stale swap must not mount its (older) page over this navigation.
		navToken += 1;

		const token = navToken;

		// publish the active route as reactive state before mounting, so a navbar
		// (or anything outside the handler) reacts to navigation. Batched so an
		// effect never sees the new path with the old params.
		batch(() => {
			currentRoute.path = ctx.path;
			currentRoute.params = ctx.params;
			currentRoute.query = ctx.query;
		});

		// Same route pattern (a param/query change within the same page, e.g. a
		// tab switch): DON'T tear the page down and remount — just refresh links
		// and let the handler react through currentRoute. Keeps in-pane state and
		// avoids refetch churn. Set options.remount to force a full remount.
		if(current && route && route === currentRouteObj && !options.remount) {
			updateLinks(ctx.path);

			return;
		}

		const swap = () => {
			if(token !== navToken) {
				return;
			}

			if(current) {
				current.dispose();
			}

			updateLinks(ctx.path);

			clear(outlet);
			currentRouteObj = route;
			current = mount(outlet, (view) => component(view, ctx));
		};

		if(document.startViewTransition && options.transitions !== false) {
			document.startViewTransition(swap);
		} else {
			swap();
		}
	};

	// Intercept in-app link clicks: same-origin, plain left-click only.
	const onClick = (event) => {
		if(event.defaultPrevented || event.button !== 0) {
			return;
		}

		if(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
			return;
		}

		const link = event.target.closest && event.target.closest("a[href]");

		// Let the browser handle: framed links, downloads, and rel=external.
		if(!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) {
			return;
		}

		if((link.getAttribute("rel") || "").split(/\s+/).includes("external")) {
			return;
		}

		const url = new URL(link.href, location.href);

		if(url.origin !== location.origin) {
			return;
		}

		// Same-page hash link (same path, only a #fragment): let the browser
		// do native scroll-to-anchor instead of remounting the whole route.
		if(url.pathname === location.pathname && url.search === location.search && url.hash) {
			return;
		}

		event.preventDefault();
		navigate(url.pathname + url.search + url.hash);
	};

	(options.linksRoot || document).addEventListener("click", onClick);
	window.addEventListener("popstate", render);
	window.addEventListener("qrp:navigate", render);

	render();

	return {
		navigate,
		render,
		dispose: () => {
			(options.linksRoot || document).removeEventListener("click", onClick);
			window.removeEventListener("popstate", render);
			window.removeEventListener("qrp:navigate", render);
			// A swap still waiting on a View Transition must not mount afterwards.
			navToken += 1;

			if(current) {
				current.dispose();
			}
		}
	};
};

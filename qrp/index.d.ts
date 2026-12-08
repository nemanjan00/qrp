/**
 * @module qrp
 * Core: reactivity (`state`/`effect`/`derive`/`onChange`), DOM (`el`/`reactive`/`bind`),
 * keyed lists (`list`), conditionals (`when`), components (`mount`/`scope`),
 * and HTML5 routing. `import … from "@nemanjan00/qrp"`.
 *
 * **Dev mode.** The package's `development` export condition loads a dev build
 * (`dist/dev/`) that `console.warn`s about silent mistakes; the default build
 * carries none of that code. Vite's dev server and webpack in development mode
 * pick the dev build automatically; in Node pass `--conditions=development`;
 * with unbuilt source set `globalThis.__QRP_DEV__ = true` before the first
 * import. It warns when a key you read as a plain value into `el()`/`` html`` ``
 * (`el("p", {}, s.count)`) is later written while that component is mounted —
 * the snapshot just went stale, wrap it in `() =>`; when a `when()` condition
 * returns a fresh-but-equal object (rebuilding its branch for nothing); on
 * `bind` to a non-state object; and on an `on*` prop that isn't a function
 * (`onclick: save()`). Reads in thunks, effects, event handlers, `untracked()`
 * and `state()` initial values never warn. See docs/SHARP-EDGES.md.
 */

// --- shared types ----------------------------------------------------------

/**
 * The renderable protocol symbol (registered via `Symbol.for("qrp.renderable")`).
 * An object implementing `[renderable](parent)` participates in child position
 * exactly like `when`/`list` — which are themselves just implementations, with
 * no privileged access. Build userland peers (switchOn, virtualList, …) at parity.
 */
export const renderable: unique symbol;

/** An object that renders itself in child position (the protocol `when`/`list`
 *  implement). The method appends its nodes and registers cleanup via onDispose. */
export interface QrpRenderable {
	[renderable]: (parent: HTMLElement | DocumentFragment) => void;
}

/** Anything qrp can render as an el()/html child. Functions are reactive;
 *  list()/when() markers — and any object implementing the renderable protocol
 *  — are valid children too. */
export type Renderable =
	| string
	| number
	| boolean
	| null
	| undefined
	| Node
	| QrpRenderable
	| Renderable[]
	| (() => Renderable);

/** A two-way binding tuple passed as the `bind` prop: [state, key]. */
export type Bind = [Record<string, any>, string];

/** Props accepted by el(): attributes/properties, `on*` handlers, `bind`,
 *  and function values (reactive). Kept permissive by design. */
export interface Props {
	/** Two-way bind a form control to a state key: `bind: [settings, "name"]`. */
	bind?: Bind;
	[key: string]: any;
}

/** The handle returned by effect() — dispose to stop it re-running. */
export interface EffectHandle {
	(): void;
	dispose(): void;
	disposed: boolean;
}

/** An ownership scope (from scope()/mount()); dispose tears down its effects. */
export interface Scope {
	dispose(): void;
}

/** A mounted component; dispose tears down its effects AND clears the DOM. */
export interface Mounted {
	dispose(): void;
}

/** A reactive computed value produced by derive(). */
export interface Derived<T> {
	readonly value: T;
}

// --- reactivity ------------------------------------------------------------

/**
 * Wrap a plain object/array in a reactive Proxy. Reads inside an effect track
 * per key; writes re-run only the effects that read that key. Primitives,
 * frozen objects, DOM nodes, Map/Set and class instances are returned as-is —
 * so it's safe to stash a node or a `Map` in state, and `Object.freeze(data)`
 * opts a value out of reactivity.
 * @example
 * const s = state({ first: "Ada", last: "Lovelace" });
 * effect(() => console.log(s.first));   // logs now, and whenever `first` changes
 * s.last = "Byron";                     // does NOT re-run the effect above
 */
export function state<T>(obj: T): T;

/** Unwrap a reactive proxy back to its raw object (or return as-is). */
export function raw<T>(obj: T): T;

/**
 * Run fn now and re-run it whenever any state key it read changes. Effects
 * created inside a component/scope are owned by it and disposed with it.
 *
 * Tracking is **transitive**: an effect depends on every key read while it runs,
 * including reads inside functions it calls. `effect(() => { theme.revision;
 * render(); })` also subscribes to whatever `render()` reads — so unrelated data
 * changes re-run (and rebuild) the effect. Wrap the call in {@link untracked} to
 * declare the dependencies yourself: `effect(() => { theme.revision;
 * untracked(render); })`.
 *
 * Edge cases: writing `NaN` over `NaN` does not re-trigger (uses `Object.is`).
 * An effect that reads and writes the *same* key runs once and settles (the
 * trigger skips the currently-running effect) — it does not self-loop. An
 * effect that **throws** is torn down (unsubscribed) and the error propagates
 * to the caller (the write site, or `effect()` on first run); the rest of the
 * system is unaffected. An effect that synchronously (transitively) writes state
 * it reads — two effects writing *each other's* keys, or a body that sets a key
 * it reads — re-enters itself forever; a runaway guard catches this by tracking
 * re-entrancy depth: past `loopLimit` levels deep the effect is torn down and
 * reported via {@link onEffectError} with `phase: "loop"` (default ceiling 1000;
 * `loopLimit: Infinity` disables). Depth — not a rate — is the test, so a
 * legitimately hot effect updated thousands of times in a tick (it runs
 * sequentially, depth 1) never trips.
 * @example
 * const runner = effect(() => render(state.value));
 * runner.dispose();   // stop it
 */
export function effect(fn: () => void, options?: { name?: string; loopLimit?: number }): EffectHandle;

/** Context passed to an onEffectError handler. */
export interface EffectErrorContext {
	/**
	 * "create" = the effect's first run; "update" = a reactive re-run;
	 * "loop" = the runaway guard tripped (see `loopLimit`) and the effect was
	 * stopped.
	 */
	phase: "create" | "update" | "loop";
	/** The name from `effect(fn, { name })`, if any. */
	name?: string;
}

/**
 * Register a handler called when any effect (a render binding, a derive, a user
 * effect) throws — before the error propagates. The central place to wire crash
 * reporting. With no handler registered, qrp `console.error`s the failure by
 * default (so a mount-time throw is never a silent blank page); registering any
 * handler takes over and silences that default. Returns an unsubscribe function.
 * @example
 * onEffectError((error, { phase, name }) => Sentry.captureException(error, { tags: { phase, name } }));
 */
export function onEffectError(handler: (error: unknown, context: EffectErrorContext) => void): () => void;

/**
 * Read state inside fn WITHOUT tracking it as a dependency. Because tracking is
 * transitive, this is how you call a function that reads unrelated state from
 * inside an effect without subscribing to it. It also marks a deliberate
 * one-time read for dev mode: `el("p", {}, untracked(() => s.name))` never
 * warns about a stale snapshot.
 * @example
 * effect(() => {
 * 	theme.revision;         // the ONE dependency this effect wants
 * 	untracked(render);      // render() reads chart data — don't subscribe to it
 * });
 */
export function untracked<T>(fn: () => T): T;

/**
 * Apply several writes as one update. Writes inside fn take effect immediately
 * (reads inside fn see them), but the effects they trigger are held back and run
 * ONCE each after fn returns, against the final state. Without it every write
 * re-runs its effects on the spot, so an effect reading two keys can briefly see
 * the new value of one next to the old value of the other. Nestable (only the
 * outermost batch flushes); returns fn's result. If a flushed effect throws, the
 * remaining effects still run and the first error is rethrown.
 * @example
 * const apply = (next) => batch(() => {
 * 	store.overall = next.overall;
 * 	store.latencyBounds = next.latencyBounds;   // a chart reading both runs once, consistent
 * });
 */
export function batch<T>(fn: () => T): T;

/**
 * A read-only reactive value derived from other state.
 * @example
 * const full = derive(() => `${s.first} ${s.last}`);
 * el("span", {}, () => full.value);
 */
export function derive<T>(fn: () => T): Derived<T>;

/**
 * Run a side effect when a reactive value changes. Only `source()` is tracked;
 * `callback(next, previous)` runs untracked, so what it reads never subscribes.
 * Not called for the initial value unless `immediate`. Compare with `equals`
 * (default `Object.is`) — return a primitive key from `source` for compound values.
 * @example
 * onChange(() => pane.config.device, (device) => reload(device));
 */
export function onChange<T>(
	source: () => T,
	callback: (next: T, previous: T | undefined) => void,
	options?: { immediate?: boolean; equals?: (a: T, b: T) => boolean; name?: string }
): EffectHandle;

/**
 * Register a cleanup to run when the current effect/scope disposes. This is
 * qrp's "on unmount" — there is no `ondisconnect` prop. A component that owns
 * a listener, observer, timer, animation loop or camera stream registers its
 * teardown here, and it runs when the owning `when()` branch switches, its
 * `list()` row is removed, or the `mount()`/`scoped()` handle is disposed:
 *
 *   const Clock = () => {
 *     const now = state({ t: Date.now() });
 *     const id = setInterval(() => { now.t = Date.now(); }, 1000);
 *     const onKey = (e) => { if(e.key === "Escape") close(); };
 *     window.addEventListener("keydown", onKey);
 *     onDispose(() => {
 *       clearInterval(id);
 *       window.removeEventListener("keydown", onKey);
 *     });
 *     return el("time", {}, () => new Date(now.t).toLocaleTimeString());
 *   };
 *
 *   el("div", {}, when(() => ui.showClock, Clock));   // hiding it clears both
 *
 * Cleanup follows **ownership, not the DOM**: removing a node yourself
 * (`node.remove()`, moving it with `append`) runs nothing. For a subtree you
 * insert and remove by hand, build it inside `scoped()` and call its
 * `dispose()` when you take it out. Called outside any effect or scope (at
 * module top level), the cleanup is never run.
 */
export function onDispose(fn: () => void): void;

/**
 * Run fn inside a fresh ownership scope; `dispose()` kills every effect created
 * during it. `mount()` wraps this and also clears the DOM — reach for `scope()`
 * directly only when you're managing effects **without** a DOM subtree to clear
 * (e.g. a bundle of subscriptions you want to tear down together).
 * Called inside a running effect, the scope still owns what its fn creates, and
 * the effect owns the scope — it's disposed when that effect re-runs or is
 * disposed. (Reads in fn are still tracked by the effect; wrap the call in
 * `untracked()` if they shouldn't be.)
 */
export function scope(fn: () => void): Scope;

/**
 * Build a value in a fresh ownership scope; returns `{ value, dispose }`. Use for
 * UI created outside a render (a modal opened from an onclick) so its reactive
 * bindings are owned and torn down with `dispose()` instead of leaking.
 * @example
 * const { value: dialog, dispose } = scoped(() => buildReactiveDialog());
 * const remove = portal(dialog);
 * const close = () => { dispose(); remove(); };
 */
export function scoped<T>(fn: () => T): { value: T; dispose: () => void };

// --- DOM -------------------------------------------------------------------

/**
 * Create a real DOM element — the most-used function in the framework. Every
 * prop is one of five kinds, and children follow their own rule:
 *
 * - **Static value** → set once (a property if it exists on the node, else an
 *   attribute): `el("input", { type: "text", id: "name" })`.
 * - **Function value** → a reactive binding, re-applied when its state changes:
 *   `el("div", { class: () => active.on ? "on" : "" })`.
 * - **`on*: fn`** → an event listener (`addEventListener`):
 *   `el("button", { onclick: (e) => count.n++ })`.
 * - **`bind: [state, key]`** → two-way binding for a form control (with
 *   number/checkbox coercion; applied after the other props, so `type` is set
 *   first): `el("input", { bind: [settings, "name"] })`.
 * - **`class` / `style`** → `class` takes a string or function; `style` takes a
 *   string or an object (`{ color: "red", "--w": "10px" }` — custom properties
 *   go through `setProperty`), each static or reactive.
 * - Properties like **`value` / `checked`** are set as node *properties* (not
 *   attributes), so `checked: () => todo.done` works as expected. A prop whose
 *   value is `false`, `null` or `undefined` **removes** the attribute (so
 *   `disabled: () => x` toggles it, `class: () => on && "active"` drops the
 *   class), and `true` sets it empty. `value: null` empties an input. The
 *   exception is an **`aria-*`** attribute: ARIA values are enumerated, so a
 *   boolean is written out as `"true"`/`"false"` (`"aria-invalid": () => bad`),
 *   as React does; `null`/`undefined` still remove it.
 * - **SVG is namespace-aware**: `el("svg", …)`, `el("path", …)`, etc. are created
 *   in the SVG namespace and their attributes (`d`, `viewBox`, `fill`, `class`)
 *   go through `setAttribute`. (`a`/`title`/`script`/`style` stay HTML — build an
 *   SVG one with the `html\`\`` module if you need it.)
 *
 * Children are `Renderable`: strings/numbers (text), Nodes, arrays, reactive
 * functions (`() => …`), and `list()`/`when()` markers.
 * @example
 * el("button", { class: () => on.value ? "on" : "", onclick: () => on.value = !on.value },
 *   () => `toggled ${on.value}`);
 */
export function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	props?: Props,
	...children: Renderable[]
): HTMLElementTagNameMap[K];
export function el(tag: string, props?: Props, ...children: Renderable[]): HTMLElement;

/** Empty a node (remove all children) via replaceChildren(). */
export function clear(node: Node): void;

/**
 * Wrap a DOM node in a Proxy so assigning a function to a property becomes a
 * reactive binding (`node.textContent = () => state.x`). qrp unwraps it to the
 * raw node on insert.
 */
export function reactive<T extends Node>(node: T): T;

/** Two-way binding between a form control and a state key. */
export function bind(node: Node, state: Record<string, any>, key: string): Node;

// --- keyed lists -----------------------------------------------------------

/** A keyed list() marker (a renderable) — pass as an el() child. */
export interface ListMarker<T> extends QrpRenderable {
	/** Map an element (or an event) back to the item that produced it. */
	itemFor(target: Element | Event | EventTarget | null): T | undefined;
}

/**
 * A keyed list with element reuse: one element per item identity, reused and
 * reordered on change (never rebuilt). Pass as an el() child.
 *
 * `source` is a **thunk that returns the current array** — read reactive state
 * inside it so the list re-runs when the data changes. For a plain reactive
 * array that's `() => store.rows`; when the data comes from a `collection`,
 * `items()` is a method, so it's `() => view.items()`. Both are the same
 * contract (a function returning an array); `collection.items` just happens to
 * be callable rather than a property. Both **replacing** the array
 * (`store.rows = next`) and **mutating it in place** (`push`/`pop`/`shift`/
 * `unshift`/`splice`/`sort`/`reverse`/`fill`/`copyWithin`, or `rows[i] = item`)
 * re-run the list — once per call, against the final array.
 *
 * `list()` is the reactive-array primitive: a spread of `.map()`
 * (`el("ul", {}, ...store.rows.map(Row))`) renders **once** — the spread happens
 * before `el()` is called, so there is no function for qrp to re-run.
 *
 * `render` ideally returns one element per row (the fast path). It may also
 * return several nodes, an array, a `DocumentFragment`, or a `when()`/renderable
 * — that row's nodes (including whatever a nested `when()` swaps in later) move
 * and are removed as a group, and `itemFor()` still resolves them.
 *
 * A reorder moves as few rows as possible, with `moveBefore` where the browser
 * has it; elsewhere an element that lost focus because its row moved is
 * re-focused, so reordering under a focused control doesn't drop focus.
 *
 * `keyFn` must return a **unique** key per item. Duplicate keys drop the row (two
 * items can't share one element) and `console.error` by default — tune with
 * `options.onDuplicateKey`. If `render` throws, the error propagates out of the
 * reconcile (like any effect that throws).
 *
 * **Replacement items under a surviving key** (a refetch, or a `derive()` that
 * rebuilds the array wholesale) are handled: a normal row is *rebound* in place —
 * its bindings update, the element is reused — and a row whose item couldn't be
 * made reactive (frozen — the opt-out idiom — a primitive, or an exotic instance)
 * is *rebuilt* with fresh bindings instead. Bind cells to the item the render
 * callback receives; it stays live across rebuilds of the source array.
 * @example
 * el("tbody", {}, list(
 *   () => store.rows,          // thunk → current array
 *   (row) => row.id,           // stable, unique key
 *   (row) => el("tr", {}, () => row.name)   // built once per key; self-updates
 * ));
 */
export function list<T>(
	source: () => readonly T[],
	keyFn: (item: T, index: number) => unknown,
	render: (item: T, index: number) => Renderable,
	options?: ListOptions
): ListMarker<T>;

export interface ListOptions {
	/**
	 * What to do when two items share a key (the row is dropped either way — a DOM
	 * node lives in one place): "error" (default, console.error — CI-visible),
	 * "warn" (quieter), or "throw" (fatal, for dev/CI).
	 */
	onDuplicateKey?: "error" | "warn" | "throw";
}

// --- conditionals ----------------------------------------------------------

/** A when() marker (a renderable) — pass as an el() child. */
export interface WhenMarker extends QrpRenderable {}

/**
 * Conditionally render one of two subtrees, disposing the old branch (effects +
 * DOM) when it changes.
 *
 * **Value-keyed:** the branch re-renders whenever the condition's value changes
 * (by `Object.is`), so a value-switch works directly — this DOES switch tabs:
 *
 *   when(() => state.tab, (tab) => TABS[tab]())
 *
 * Falsy values collapse to a single else-branch. A branch's own reactive updates
 * still happen in place; only a value change rebuilds. If the value is an object
 * whose identity changes each read, that rebuilds every time — key on a primitive
 * (`() => user?.id`) or mutate the object in place.
 *
 * A `WhenMarker` renders anywhere a Renderable is accepted — as an `el()`/`html`
 * child, returned bare from another branch, a `list()` render, or a component
 * (no wrapper element needed).
 */
export function when<T>(
	cond: () => T,
	thenFn: (value: NonNullable<T>) => Renderable,
	elseFn?: (value: T) => Renderable
): WhenMarker;

// --- components / mount ----------------------------------------------------

/** A component is a function that populates a parent element. */
export type Component<C = unknown> = (parent: HTMLElement, ctx: C) => void;

/**
 * Mount a component into a parent; returns a disposable that tears down its
 * effects and clears the parent. The component may either append to the `parent`
 * it's given, or RETURN a renderable (`() => el(...)`) — both work.
 */
export function mount(parent: HTMLElement, component: (parent: HTMLElement) => unknown): Mounted;

// --- routing ---------------------------------------------------------------

export interface CompiledPath {
	keys: (string | number)[];
	regexp: RegExp;
}

/** Compile an Express-style path pattern (`/user/:id`, `/files/:path*`, `*`). */
export function compilePath(pattern: string): CompiledPath;

/** Match a compiled path against a pathname; returns params or null. */
export function matchPath(compiled: CompiledPath, path: string): Record<string, string> | null;

export interface NavigateOptions {
	/** replaceState instead of pushState. */
	replace?: boolean;
}

/** Programmatic navigation (pushes/replaces the URL; the router reacts). */
export function navigate(url: string, options?: NavigateOptions): void;

/**
 * Update the URL query string without changing the path (persist filters/sort to
 * the URL). Rides the router's same-pattern keep-alive — no remount,
 * `currentRoute.query` updates reactively. Nullish/"" removes a key; array
 * repeats it. Defaults: `replace: true`, `merge: true`.
 */
export function setQuery(
	params: Record<string, string | string[] | null | undefined>,
	options?: { replace?: boolean; merge?: boolean }
): void;

/** Context passed to a matched route component. */
export interface RouteContext {
	params: Record<string, string>;
	query: Record<string, string>;
	path: string;
}

/**
 * Reactive current route, updated by router() before each mount. Read it from
 * anywhere (a navbar's active links, tenant-prefixed hrefs) without threading
 * ctx through every handler.
 * @example
 * el("a", { class: () => currentRoute.path === "/users" ? "active" : "" }, "Users");
 */
export const currentRoute: { path: string; params: Record<string, string>; query: Record<string, string> };

export interface RouterOptions {
	notFound?: (outlet: HTMLElement, ctx: RouteContext) => void;
	/** Set false to disable View Transitions. */
	transitions?: boolean;
	/** Where link clicks are captured (default document). */
	linksRoot?: Element | Document;
	/**
	 * Force a full teardown + remount on EVERY navigation. By default the router
	 * keeps the mounted page when the matched route PATTERN is unchanged (a
	 * param/query change like a tab switch) — in-pane state survives and the
	 * handler reacts through `currentRoute`. Set true for the old always-remount.
	 */
	remount?: boolean;
}

export interface RouterHandle {
	navigate: typeof navigate;
	render(): void;
	dispose(): void;
}

/** HTML5 History router: path patterns → components. */
export function router(
	routes: Record<string, (outlet: HTMLElement, ctx: RouteContext) => void>,
	outlet: HTMLElement,
	options?: RouterOptions
): RouterHandle;

# Getting started with qrp

> **Want a finished app first?** The
> **[10-minute tutorial](https://qrp-shadcdn.onrender.com/docs/tutorial/)**
> goes from an empty folder to a deployed app: a Vite project, qrp from npm,
> shadcn/ui components copied in as source you own (`npx shadcn@latest add`),
> state, a keyed list, a form, then static files on any host. This guide is the
> other way in: qrp's core ideas one by one, with no components and no build.

This is a hands-on tour from an empty file to a small working dashboard. It takes
about ten minutes and assumes only that you know JavaScript and the DOM. There is
**no build step required** — you write an HTML file and open it. (For a real project you'd normally use npm + a bundler; qrp works identically either way — see Install below.)

- [1. Hello, reactive world](#1-hello-reactive-world)
- [2. State and effects](#2-state-and-effects)
- [3. Building DOM with `el`](#3-building-dom-with-el)
- [4. Derived values](#4-derived-values)
- [5. Conditional UI with `when`](#5-conditional-ui-with-when)
- [6. Keyed lists with `list`](#6-keyed-lists-with-list)
- [7. The reactivity cheatsheet](#7-the-reactivity-cheatsheet)
- [8. A small dashboard, end to end](#8-a-small-dashboard-end-to-end)
- [9. Reusable components (the factory pattern)](#9-reusable-components-the-factory-pattern)
- [10. Where to go next](#10-where-to-go-next)

---

## 0. Install (pick one)

**A. npm + a bundler** — the normal path once you have tooling:

```sh
npm i @nemanjan00/qrp
```

```js
import { state, el, mount } from "@nemanjan00/qrp";
```

**B. No bundler — vendor `dist/` + an import map** (the common self-hosted path;
rock-solid, offline). Copy the package's `dist/` folder to your server; the files
are flat, plain names (`qrp.js`, `table.js`), so map the name once — one entry per
subpath you use — and the bare specifiers resolve everywhere:

```html
<script type="importmap">
{ "imports": {
  "@nemanjan00/qrp":        "/vendor/qrp/qrp.js",
  "@nemanjan00/qrp/table":  "/vendor/qrp/table.js",
  "@nemanjan00/qrp/format": "/vendor/qrp/format.js"
} }
</script>
<script type="module">
  import { state, el, mount } from "@nemanjan00/qrp";
  import { table } from "@nemanjan00/qrp/table";
</script>
```

**C. No install at all — a CDN** (quickest for a demo/REPL; a flaky CDN fetch
blanks the page, so vendor it for anything real):

```html
<script type="module">
  import { state, el, mount } from "https://esm.sh/@nemanjan00/qrp";
</script>
```

**D. Let an AI agent do it** — paste this into Claude Code, Cursor, or any
coding agent, then describe the app you want:

```text
Build a web app with qrp, a tiny reactive framework with no JSX and no
virtual DOM. Install it with `npm i @nemanjan00/qrp` (or use the CDN
import `https://esm.sh/@nemanjan00/qrp` for a no-build demo).

Before writing code, read the docs on GitHub (repo: nemanjan00/qrp):
- docs/GETTING-STARTED.md — the core ideas (state, effect, el, when, list)
- docs/API.md — every export, exact signatures
- docs/RECIPES.md — copy-paste patterns
- docs/SHARP-EDGES.md — the gotchas; read this twice
- docs/STYLING.md — styling options

The essentials: state() wraps a plain object in a reactive Proxy; mutate
it and the DOM follows. Components are plain functions returning DOM
nodes built with el(tag, props, ...children). Reactive text/attrs are
thunks: () => `count ${counter.n}`. Use `when` for conditionals and
keyed `list` for arrays. No JSX, no React idioms — write plain JS.

My app: <describe your app here>
```

Every example below is a complete HTML file you can save and open. They use
option C so there is nothing to install. Serve over HTTP once you reach routing
(`python -m http.server`); until then `file://` is fine.

---

## 1. Hello, reactive world

The smallest possible qrp app — a counter:

```html
<!DOCTYPE html>
<div id="app"></div>
<script type="module">
  import { state, el, mount } from "https://esm.sh/@nemanjan00/qrp";

  const counter = state({ n: 0 });

  mount(document.querySelector("#app"), () =>
    el("button", { onclick: () => counter.n++ }, () => `clicked ${counter.n}×`));
</script>
```

Click it. That is the whole loop: you **mutate data** (`counter.n++`) and the DOM
**follows**. No `setState`, no re-render call, no virtual DOM. Two ideas are doing
all the work — let's name them.

---

## 2. State and effects

`state()` wraps a plain object in a `Proxy`. Reading a key inside a reactive
context **tracks** it; writing that key **re-runs** whatever read it — and nothing
else.

```js
import { state, effect } from "https://esm.sh/@nemanjan00/qrp";

const user = state({ name: "Ada", age: 36 });

effect(() => console.log("name is", user.name));  // logs immediately: "name is Ada"

user.age = 37;   // nothing logs — the effect never read `age`
user.name = "Grace";  // logs: "name is Grace"
```

`effect(fn)` runs `fn` once immediately, notes which state keys it read, and
re-runs it whenever one of those changes. That is the entire reactivity model.
Nested objects and arrays are reactive too:

```js
const store = state({ todos: [] });
effect(() => console.log(store.todos.length));
store.todos.push({ text: "learn qrp" });   // logs: 1
```

> **Tip:** `state()` only wraps plain objects and arrays. DOM nodes, `Map`/`Set`,
> and class instances are stored as-is (safe to stash in state). Freeze static
> data with `Object.freeze()` to opt out of reactivity entirely.

---

## 3. Building DOM with `el`

`el(tag, props, ...children)` returns a **real DOM element**. Props and children
that are **functions** become live bindings — an `effect` under the hood — so they
update when the state they read changes.

```js
import { state, el, mount } from "https://esm.sh/@nemanjan00/qrp";

const form = state({ first: "Ada", last: "Lovelace" });

mount(document.body, () =>
  el("div", {},
    // an event handler
    el("input", {
      value: form.first,
      oninput: (e) => form.first = e.target.value
    }),
    // a reactive text child: re-runs when form.first / form.last change
    el("p", {}, () => `Hello, ${form.first} ${form.last}`)
  ));
```

The prop rules, in one glance:

| you write | qrp does |
|---|---|
| `{ id: "x" }` | sets it once (static) |
| `{ class: () => cls }` | reactive — re-applies when `cls`'s state changes |
| `{ onclick: fn }` | adds an event listener |
| `{ value: v, oninput: … }` | sets the property; you wire the write-back |
| a child `"text"` | a text node |
| a child `() => …` | a reactive text node |
| a child `el(...)` | a nested element |

`mount(target, component)` runs a component function, appends what it returns to
`target`, and remembers every effect it created so they can be cleaned up together
later (`mount` returns a handle with `.dispose()`).

---

## 4. Derived values

When a value is *computed* from state, don't recompute it by hand — `derive()` it
once and read `.value`:

```js
import { state, derive, el, mount } from "https://esm.sh/@nemanjan00/qrp";

const cart = state({ price: 20, qty: 3 });
const total = derive(() => cart.price * cart.qty);

mount(document.body, () =>
  el("p", {}, () => `Total: $${total.value}`));   // updates when price or qty change
```

`derive` is a cached effect: it recomputes only when its inputs change, and
readers of `.value` re-run only when the result actually changes.

---

## 5. Conditional UI with `when`

To show one of two subtrees based on a condition — and tear down the one that
leaves — use `when(condition, thenBranch, elseBranch)`:

```js
import { state, el, when, mount } from "https://esm.sh/@nemanjan00/qrp";

const ui = state({ editing: false, name: "Katherine" });

mount(document.body, () =>
  el("div", {}, when(
    () => ui.editing,
    () => el("input", {
      value: ui.name,
      onblur: () => ui.editing = false,
      oninput: (e) => ui.name = e.target.value
    }),
    () => el("strong", { ondblclick: () => ui.editing = true }, () => ui.name)
  )));
```

Double-click to edit. `when` swaps the branch **and disposes the old branch's
effects** — no leaks, no manual DOM surgery. It's the tool for edit-vs-display,
loading-vs-loaded, and permission-gated panels.

---

## 6. Keyed lists with `list`

`list(source, keyFn, render)` turns an array into DOM and **reuses elements** as
the array changes — the primitive under every table.

```js
import { state, el, list, mount } from "https://esm.sh/@nemanjan00/qrp";

const store = state({ todos: [
  { id: 1, text: "learn state" },
  { id: 2, text: "learn list" }
] });
let nextId = 3;

mount(document.body, () =>
  el("div", {},
    el("button", { onclick: () => store.todos.push({ id: nextId++, text: "new" }) }, "Add"),
    el("ul", {}, list(
      () => store.todos,        // source: a THUNK returning the array (note the parens)
      (todo) => todo.id,        // key: a stable, unique id per item
      (todo) => el("li", {}, () => todo.text)   // render: built once per key
    ))
  ));
```

Three things to remember:

- **The source is a thunk** — `() => store.todos`, not `store.todos`. It's read
  reactively so the list re-runs when the data changes. (If the data comes from a
  `collection`, that's `() => view.items()` — `items()` is a method.)
- **Keys must be unique.** Reorder, insert, or remove and qrp *moves* the existing
  elements instead of rebuilding them (a 2-row swap is 1 DOM move, not a redraw).
- **`render` runs once per key.** A surviving row updates in place through its own
  reactive bindings.

---

## 7. The reactivity cheatsheet

Everything above is one rule: **qrp re-runs functions it owns; a bare value is a
snapshot taken once.** If something "doesn't update," it's almost always because a
value was passed where a function was meant. The whole model on one screen:

| you write | updates? | why |
|---|---|---|
| `el("p", {}, () => s.name)` | ✓ | function child → reactive text |
| `el("p", {}, s.name)` | ✗ | the string was read at construction |
| `el("p", { class: () => s.cls })` | ✓ | function prop → re-applied on change |
| `el("p", { class: s.cls })` | ✗ | set once |
| `el("ul", {}, list(() => s.rows, r => r.id, Row))` | ✓ | **the reactive array primitive** |
| `el("ul", {}, ...s.rows.map(Row))` | ✗ | the spread ran *before* `el()` — see below |
| `el("ul", {}, () => s.rows.map(Row))` | ✓ | but rebuilds every row on any change |
| `when(() => s.open, A, B)` | ✓ | the reactive conditional |
| `s.open && el("div", {})` | ✗ | evaluated once |
| `table({ rows: () => s.rows })` | ✓ | thunk |
| `table({ rows: s.rows })` | ✗ | frozen at that value |

### Let dev mode catch it for you

Run your app on qrp's **dev build** and it tells you when a snapshot goes stale.
Vite's dev server and webpack in development mode pick it up automatically (the
package's `development` export condition); in Node, pass
`--conditions=development`. Write `el("p", {}, s.count)`, change `s.count`
while the page is up, and the console says:

```
qrp: .count changed (0 → 1), but <p> still shows a one-time read of it (passed as a child) — read at Counter (src/counter.js:12:30). A plain value is a snapshot; wrap the expression in a thunk (() => …) so it updates, or use untracked(() => …) to mark a one-time read. See docs/SHARP-EDGES.md, "Reactivity".
```

It only speaks up when the key is actually written, so static data that happens
to live in state is never flagged; wrap a read you *mean* to take once in
`untracked(() => s.name)`. The production build has none of this code.

### The `...arr.map()` footgun

This is the one that costs people fifteen minutes, because it *looks* right — it
reads reactive state, so surely qrp tracks it:

```js
// ✗ renders once, then never again
el("select", {}, ...app.targets.map((t) => el("option", {}, t)));
```

It can't work: `...app.targets.map(...)` runs **at the call site**, before `el()`
is ever invoked. `el` receives a fixed list of finished nodes and has no way to
know where they came from — there is no function to re-run. Reach for `list()`,
which owns the array and keeps the rows in sync:

```js
// ✓ keyed, reactive, reuses <option> elements
el("select", {}, list(() => app.targets, (t) => t, (t) => el("option", { value: t }, t)));
```

> **Rule of thumb:** if the array can change after first render, it's `list()`.
> Spread `.map()` only for arrays that are genuinely static.

`() => s.rows.map(Row)` (a *function* child) does update — the thunk re-runs — but
it throws away and rebuilds the whole subtree on every change, losing focus,
scroll and element identity. That's fine for a handful of static-ish nodes and
wrong for a table; `list()` is the keyed version and the default choice.

### The other footgun: tracking is transitive

An effect depends on every state key read *while it runs* — including keys read
inside functions it calls, however deep. That's what makes `el()` bindings work
without you declaring anything, and it's also how an effect ends up with
dependencies you never intended:

```js
// ✗ meant to re-theme the plot; actually rebuilds it on every data point
effect(() => {
  theme.revision;   // the dependency you wanted
  render();         // ...but render() reads chart data, so that's tracked too
});
```

Nothing looks wrong at the call site: the only state *named* in the effect is
`theme.revision`. But `render()` reads `chart.points`, so the effect subscribes
to `chart.points` as well and tears the plot down on every update.

`untracked()` runs a function without recording what it reads, which turns an
implicit dependency list into one you state yourself:

```js
// ✓ re-runs on theme changes only
effect(() => {
  theme.revision;
  untracked(render);
});
```

> **Rule of thumb:** if an effect calls a function that touches state the effect
> shouldn't react to, that call goes in `untracked()`. Read the keys you *do*
> want to depend on at the top of the body, where they're visible.

### The third footgun: writing to the object instead of the proxy

`state()` returns a **proxy**; the object you handed it is still sitting there,
and writes that go to it directly notify nothing:

```js
const row = { id: "a", count: 10 };
const app = state({ rows: [row] });

row.count = 99;              // ✗ the DOM still shows 10 — the proxy never saw it
app.rows[0].count = 99;      // ✓ read it back out of state, then write
```

This bites hardest in a "merge the refetch into what's on screen" helper, where
you keep your own `Map` of rows to preserve their identity: the objects in that
Map are the raw ones, so mutating them updates nothing. Read the row out of
state (or store `state(row)` in the Map — `state()` is idempotent, so wrapping
twice hands back the same proxy) and mutate that.

The confusing part is what it looks like when it happens next to a sort: the
sort re-runs and picks the *new* values, while the cells still show the old
ones, so the table looks mis-sorted rather than stale. Reach for
[`raw()`](./API.md#qrp) only to hand an object to something outside qrp.

### Recipe: a reactive `<select>`

`list()` works anywhere children go, `<select>` included — both the options and
the selection can be live:

```js
const app = state({ targets: ["esp32", "esp8266"], target: "esp32" });

el("select", {
  value: () => app.target,                          // reactive selection
  onchange: (e) => app.target = e.target.value      // write back
},
  list(                                             // reactive options
    () => app.targets,
    (t) => t,                                       // the string itself is the key
    (t) => el("option", { value: t }, t)
  ));
```

`el()` appends children **before** applying props, so the `<option>`s exist by the
time `value` is set — the initial selection sticks. (For a whole settings panel
built this way from a field spec, see [forms](./API.md#forms), whose `select`
input does exactly this for you.)

---

## 8. A small dashboard, end to end

Putting it together — a live, filterable list with a derived count, an add form,
and conditional empty-state. This is a real dashboard in ~30 lines:

```html
<!DOCTYPE html>
<div id="app"></div>
<script type="module">
  import { state, el, list, when, derive, mount } from "https://esm.sh/@nemanjan00/qrp";

  const store = state({
    items: [
      { id: 1, name: "Sensor A", online: true },
      { id: 2, name: "Sensor B", online: false },
      { id: 3, name: "Sensor C", online: true }
    ],
    query: ""
  });
  let nextId = 4;

  const visible = derive(() =>
    store.items.filter((i) => i.name.toLowerCase().includes(store.query.toLowerCase())));
  const onlineCount = derive(() => store.items.filter((i) => i.online).length);

  const addItem = () => store.items.push({ id: nextId++, name: `Sensor ${nextId}`, online: true });

  mount(document.querySelector("#app"), () =>
    el("div", {},
      el("h1", {}, () => `Devices — ${onlineCount.value} online`),

      el("div", {},
        el("input", {
          placeholder: "Filter…",
          value: store.query,
          oninput: (e) => store.query = e.target.value
        }),
        el("button", { onclick: addItem }, "Add device")),

      when(
        () => visible.value.length > 0,
        () => el("ul", {}, list(
          () => visible.value,
          (i) => i.id,
          (i) => el("li", {},
            el("strong", {}, () => i.name),
            el("button", {
              onclick: () => i.online = !i.online
            }, () => i.online ? " ● online" : " ○ offline"))
        )),
        () => el("p", {}, "No devices match."))
    ));
</script>
```

Everything here is the five concepts from above: `state` holds the truth,
`derive` computes the filtered view and the count, `list` renders rows and reuses
them as you filter, `when` handles the empty state, and toggling `i.online`
updates one button through its own binding. No re-render, no reconcile pass.

---

## 9. Reusable components (the factory pattern)

qrp has no `Component` class and no registration step — **a component is just a
function that returns DOM.** To make one reusable, write a factory that takes its
inputs and returns an `el()` tree. That's the whole pattern.

```js
// a component = a function returning a node
const Card = ({ title, body }) =>
  el("div", { class: "card" },
    el("h3", {}, title),
    el("p", {}, body));

// use it — and reuse it — like any function
el("div", { class: "grid" },
  Card({ title: "Reach",   body: "12,481" }),
  Card({ title: "Follows", body: "312" }));
```

**Props are just arguments.** Pass plain values for static content, or a
**thunk / reactive state** for content that should update:

```js
const Stat = ({ label, value }) =>          // value can be a value OR a () => …
  el("div", { class: "stat" },
    el("strong", {}, value),                // el renders a function child reactively
    el("span", { class: "dim" }, label));

const m = state({ reach: 0 });
Stat({ label: "Reach", value: () => m.reach.toLocaleString() });  // live
m.reach = 12481;                             // the strong updates in place
```

**Composition is just calling factories from factories** — no special API:

```js
const Field = ({ label, input }) =>
  el("label", { class: "field" }, el("span", {}, label), input);

const SearchBox = ({ filter }) =>
  Field({ label: "Search", input:
    el("input", { oninput: (e) => filter.q = e.target.value }) });
```

**One gotcha, and it's why factories matter:** a DOM node lives in exactly one
place, so you can't reuse the *same* node twice — you call the factory again to
get a fresh one. That's also why `list()` and repeated slots take a **thunk**:

```js
const Divider = () => el("hr");
el("div", {}, Divider(), Divider());        // ✓ two calls → two nodes
// el("div", {}, theSameNode, theSameNode);  // ✗ the second move steals the first
```

**Lifecycle & cleanup come for free.** Effects a factory creates (via a reactive
prop, `derive`, or `effect`) are owned by the enclosing `mount`/`scope` and
disposed with it — no `unmounted` hook to remember. If a component sets up
something external (a timer, a subscription), register cleanup with `onDispose`:

```js
const Clock = () => {
  const t = state({ now: Date.now() });
  const id = setInterval(() => t.now = Date.now(), 1000);
  onDispose(() => clearInterval(id));        // runs when the owner unmounts
  return el("time", {}, () => new Date(t.now).toLocaleTimeString());
};
```

Want a component with its *own* lifecycle boundary (e.g. opened from an event
handler)? Reach for [`scoped()`](./API.md#qrp--core) — it owns a detached
subtree's effects and hands back `{ value, dispose }`. But for the common case, a
plain factory function is all you need — that's the point.

---

## 10. Where to go next

You now know the core. The rest of qrp is optional modules you import only when a
dashboard needs them:

- **[Forms](./API.md#forms)** — declarative forms from a field spec, with an open
  input-type registry. `form({ settings, fields })` is often the whole settings UI.
- **[Tables](./API.md#table)** — `table()` = `collection` (sort/filter/paginate) +
  `list` (keyed reuse), configured by columns.
- **[HTML templates](./API.md#html--html-templates)** — write markup as HTML
  strings with `` html`` ``. Not just a preference: past about **three levels of
  static nesting**, `el()` trees turn into hard-to-balance paren soup — the
  intended style is to *mix*, `` html`` `` for dense static scaffolds with
  `el()`/thunks for the live bits. Don't hold onto one idiom for consistency's
  sake.
- **[HTTP](./API.md#http)** — a `fetch` client with a reactive in-flight loader
  and centralized errors.
- **[Routing](./API.md#qrp--core)** — `router()` with `:param` patterns over the
  History API.
- **[Behaviors](./API.md#behaviors)** — headless `portal` / `trapFocus` /
  `dismissable` / `anchored` / `disclosure` to build modals, dropdowns, tooltips.
- **[Events](./API.md#events)**, **[toasts](./API.md#toasts)**,
  **[browser wrappers](./API.md#browser)** (reactive `localStorage`, `matchMedia`,
  the URL, …), and **[utils](./API.md#utils)** (memoize/lru/cache/paginate).

**Keep going:**

- **[Full API reference](./API.md)** — every export, signature, and example.
- **[Sharp edges](./SHARP-EDGES.md)** — the handful of behaviors worth knowing once.
- **[Styling](./STYLING.md)** — bring your own CSS, the qrp.css baseline, or a framework.
- **[Live demo](https://qrp.nemanja.top/)** — every feature running.
- **[Runnable examples](../examples/)** — `table.html`, `todomvc.html`, and an
  [ESP32 dashboard](../examples/esp32/) that fits in a microcontroller's flash.

Happy hacking. *Beep boop.*

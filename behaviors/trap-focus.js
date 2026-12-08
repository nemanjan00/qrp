/**
 * behaviors/trap-focus.js — keep Tab focus inside a node, restore it on close.
 * The a11y-critical part of a modal/dialog.
 */

import { onDispose } from "../qrp/index.js";

const FOCUSABLE = [
	"a[href]",
	"button:not([disabled])",
	"input:not([disabled])",
	"select:not([disabled])",
	"textarea:not([disabled])",
	"[tabindex]:not([tabindex=\"-1\"])"
].join(",");

// The selector also matches elements Tab never lands on. If one of those comes
// last (or first), the wrap check below never matches and focus escapes the
// trap, so drop them: negative tabindex, anything under [hidden]/[inert], and
// (where the browser supports it) anything not rendered (display:none etc.).
const isTabbable = (element) => {
	const tabindex = element.getAttribute("tabindex");

	if(tabindex !== null && parseInt(tabindex, 10) < 0) {
		return false;
	}

	if(element.closest("[hidden],[inert]")) {
		return false;
	}

	return typeof element.checkVisibility === "function" ? element.checkVisibility() : true;
};

// A focus target given as an element or as a function that returns one.
const resolve = (target) => (typeof target === "function" ? target() : target);

/**
 * Trap Tab/Shift+Tab within `node`, focus its first focusable (or the node),
 * and restore focus to the previously-focused element on dispose. The teardown
 * also registers with the current scope (`scope`/`scoped`/`mount`), so disposing
 * the owner restores focus — no need to track the undo by hand. The returned
 * undo is idempotent (safe to also call manually).
 *
 * @param {Element} node container to trap focus within
 * @param {object} [options]
 * @param {(Element|Function|false)} [options.initialFocus] what to focus on
 *   open: an element, a function returning one (null falls back to the
 *   default), or false to leave focus where it is. Default: the first tabbable
 *   element, else the node.
 * @param {(boolean|Element|Function|null)} [options.returnFocus] what to focus
 *   on dispose: true (default) for the element focused before the trap, false or
 *   null for nothing (a dialog opened without a trigger), an element, or a
 *   function called at dispose time that returns one.
 * @returns {Function} dispose
 */
export const trapFocus = (node, options = {}) => {
	const previouslyFocused = document.activeElement;

	const focusables = () => [...node.querySelectorAll(FOCUSABLE)].filter(isTabbable);

	const onKey = (event) => {
		if(event.key !== "Tab") {
			return;
		}

		const items = focusables();

		if(items.length === 0) {
			event.preventDefault();

			return;
		}

		const first = items[0];
		const last = items[items.length - 1];

		if(event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last.focus();
		} else if(!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	};

	node.addEventListener("keydown", onKey);

	const initial = options.initialFocus === false ? null : resolve(options.initialFocus) || focusables()[0] || node;

	if(initial && initial.focus) {
		initial.focus();
	}

	let done = false;
	const undo = () => {
		if(done) {
			return;
		}

		done = true;
		node.removeEventListener("keydown", onKey);

		const back = options.returnFocus === undefined || options.returnFocus === true ? previouslyFocused : resolve(options.returnFocus);

		if(back && back.focus) {
			back.focus();
		}
	};

	onDispose(undo);

	return undo;
};

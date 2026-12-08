export interface TrapFocusOptions {
	/**
	 * What to focus on open: an element, a function returning one (null falls
	 * back to the default), or false to leave focus where it is. Default: the
	 * first tabbable element, else the node.
	 */
	initialFocus?: HTMLElement | (() => HTMLElement | null | undefined) | false;
	/**
	 * What to focus on dispose: true (default) for the element focused before the
	 * trap, false or null for nothing (a dialog opened without a trigger), an
	 * element, or a function called at dispose time that returns one.
	 */
	returnFocus?: boolean | HTMLElement | (() => HTMLElement | null | undefined) | null;
}
/**
 * Trap Tab focus within node, focus its first focusable, restore on dispose.
 * Returns an idempotent dispose(); also auto-registers teardown with the scope.
 * @example
 * trapFocus(dialog);                                   // focus first, restore opener
 * trapFocus(dialog, { returnFocus: false });           // opened programmatically
 * trapFocus(menu, { initialFocus: () => menu.querySelector("[aria-checked=true]") });
 */
export function trapFocus(node: Element, options?: TrapFocusOptions): () => void;

export type Side = "top" | "right" | "bottom" | "left";
export type Align = "start" | "center" | "end";
export interface AnchoredOptions {
	/** Preferred side (default "bottom"); flips when it doesn't fit. */
	side?: Side;
	/** Alias of `side` (the older name). */
	placement?: Side;
	/** Cross-axis alignment (default "start" — left edges line up). */
	align?: Align;
	/** Gap from the trigger in px (default 4). */
	sideOffset?: number;
	/** Alias of `sideOffset` (the older name). */
	gap?: number;
	/** Cross-axis nudge in px (default 0). */
	alignOffset?: number;
	/** px kept clear of the viewport edge when flipping/shifting (default 0). */
	collisionPadding?: number;
	/** Flip to the opposite side and shift along the cross axis to stay on screen (default true). */
	avoidCollisions?: boolean;
	/**
	 * When neither the preferred side nor its opposite fits, try the
	 * perpendicular sides (Floating UI's `fallbackAxisSideDirection`): "end" tries
	 * right then left for a top/bottom popup (left then right in RTL) and bottom
	 * then top for a left/right one; "start" the reverse. If nothing fits, the
	 * side that overflows least wins. Default "none" (stay on the main axis).
	 */
	fallbackAxisSide?: "none" | "start" | "end";
	/** Size the floating element to the trigger's width (dropdown-spans-input). */
	matchWidth?: boolean;
}
/** Anything with a bounding rect — an Element or a virtual point. */
export interface AnchorReference { getBoundingClientRect(): DOMRect | { top: number; bottom: number; left: number; right: number; width: number; height: number }; }
export interface AnchoredDispose { (): void; update(): void; }
/**
 * Position `floating` next to `trigger`; returns an idempotent dispose() (with
 * .update()). Also auto-registers teardown with the current scope.
 *
 * The floating element is measured by its layout box (`offsetWidth`/
 * `offsetHeight` when they differ from the bounding rect by a pixel or more),
 * so an entry animation's scale transform (zoom-in-95) doesn't skew the
 * placement while it runs.
 *
 * Writes `data-side` / `data-align` (the side actually used after flipping) and
 * the CSS variables `--qrp-transform-origin`, `--qrp-anchor-width`,
 * `--qrp-anchor-height`, `--qrp-available-width`, `--qrp-available-height`.
 * @example
 * anchored(button, menu, { side: "right", align: "start", sideOffset: 8 });
 * anchored(pointAt(event.clientX, event.clientY), contextMenu);
 */
export function anchored(trigger: Element | AnchorReference, floating: HTMLElement, options?: AnchoredOptions): AnchoredDispose;
/** A virtual reference at a viewport point (anchor a context menu at the cursor). */
export function pointAt(x: number, y: number): AnchorReference;

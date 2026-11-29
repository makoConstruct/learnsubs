/** Fullscreen-only activity policy: reveal on pointer movement, hide after half an idle second, or a second and a half
 * after a touch. A pointer resting on the controls, keyboard focus, native select menus and pointer drags keep them
 * available. While they're hidden, a touch only reveals them, unless it is on `play`, which works hidden: the viewer
 * knows where it is. `touch` tells the owner to let nothing else take the touch meanwhile. */
export function fullscreenActivity(
	surface: HTMLElement,
	controls: HTMLElement,
	play: HTMLElement,
	update: (state: { visible: boolean; cursorHidden: boolean; touch: boolean }) => void
) {
	const abort = new AbortController();
	const signal = abort.signal;
	let visible = false, cursorHidden = false, keyboard = false, pressed = false, swallow = false;
	let touch = matchMedia('(pointer: coarse)').matches;
	let timer: ReturnType<typeof setTimeout>;
	let pointer: { x: number; y: number } | null = null;
	const publish = () => update({ visible, cursorHidden, touch });
	const controlFocus = () => controls.contains(document.activeElement);
	const supportsOpen = CSS.supports('selector(select:open)');
	const focusLocked = () => controlFocus() && (keyboard || (
		document.activeElement instanceof HTMLSelectElement && (!supportsOpen || document.activeElement.matches(':open'))
	));
	// Geometry, not :hover, because the hidden controls take no pointer events until the next move.
	const overControls = () => {
		if (!pointer) return false;
		const r = controls.getBoundingClientRect();
		return pointer.x >= r.left && pointer.x < r.right && pointer.y >= r.top && pointer.y < r.bottom;
	};
	function idle() {
		if (pressed || overControls()) return;
		// Closing a native picker without a value change need not emit change or blur.
		if (focusLocked()) { arm(); return; }
		if (controlFocus()) surface.focus({ preventScroll: true });
		visible = false;
		cursorHidden = true;
		publish();
	}
	function arm() {
		clearTimeout(timer);
		timer = setTimeout(idle, touch ? 1500 : 500);
	}
	function pointerMove(event: PointerEvent) {
		if (event.pointerType === 'touch') return;
		pointer = { x: event.clientX, y: event.clientY };
		keyboard = false;
		touch = false;
		cursorHidden = false;
		visible = true;
		publish();
		arm();
	}
	function pointerDown(event: PointerEvent) {
		keyboard = false;
		pressed = true;
		cursorHidden = false;
		touch = event.pointerType === 'touch';
		// The click and focus a touch makes come after the controls show, on whatever is under the finger by then.
		swallow = touch && !visible && !play.contains(event.target as Node);
		if (touch || controls.contains(event.target as Node)) visible = true;
		publish();
		clearTimeout(timer);
	}
	function pointerUp() {
		if (!pressed) return;
		pressed = false;
		arm();
	}
	function keydown(event: KeyboardEvent) {
		swallow = false;
		if (event.key !== 'Tab' && !controlFocus()) return;
		keyboard = true;
		cursorHidden = false;
		const wasHidden = !visible;
		visible = true;
		publish();
		arm();
		if (event.key === 'Tab' && wasHidden) {
			event.preventDefault();
			// Wait for the owning component to remove visibility:hidden before focusing.
			queueMicrotask(() => {
				if (signal.aborted) return;
				const targets = [...controls.querySelectorAll<HTMLElement>('button,select,[tabindex]')]
					.filter((el) => el.tabIndex >= 0 && !el.matches(':disabled,[disabled]') && el.getClientRects().length);
				(event.shiftKey ? targets.at(-1) : targets[0])?.focus();
			});
		}
	}
	surface.addEventListener('pointermove', pointerMove, { capture: true, signal });
	surface.addEventListener('pointerdown', pointerDown, { capture: true, signal });
	document.addEventListener('pointerup', pointerUp, { capture: true, signal });
	document.addEventListener('pointercancel', pointerUp, { capture: true, signal });
	// Cancelling touchend keeps the browser from making a click (and a focus) of the touch.
	surface.addEventListener('touchend', (event) => { if (swallow) { swallow = false; event.preventDefault(); } }, { capture: true, passive: false, signal });
	surface.addEventListener('click', (event) => { if (swallow) { swallow = false; event.preventDefault(); event.stopPropagation(); } }, { capture: true, signal });
	surface.addEventListener('pointerleave', () => { pointer = null; arm(); }, { signal });
	surface.addEventListener('keydown', keydown, { capture: true, signal });
	controls.addEventListener('focusout', arm, { signal });
	controls.addEventListener('change', (event) => {
		if (!keyboard && event.target instanceof HTMLSelectElement) surface.focus({ preventScroll: true });
		arm();
	}, { signal });
	window.addEventListener('blur', () => { pressed = false; keyboard = false; arm(); }, { signal });
	surface.focus({ preventScroll: true });
	publish();
	arm();
	return () => { abort.abort(); clearTimeout(timer); };
}

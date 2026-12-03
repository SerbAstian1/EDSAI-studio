const DITHER_TARGET = 'button:not([disabled]), .button-link, .nav-item:not(.pending)';

function targetFrom(eventTarget: EventTarget | null): HTMLElement | undefined {
  if (!(eventTarget instanceof Element)) return undefined;
  return (eventTarget.closest(DITHER_TARGET) as HTMLElement | null) ?? undefined;
}

/** Adds a lightweight, delegated pointer treatment without rerendering controls. */
export function installPointerDither(): void {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

  document.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return;
    const target = targetFrom(event.target);
    if (!target) return;

    const bounds = target.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;

    target.style.setProperty('--dither-x', `${((event.clientX - bounds.left) / bounds.width) * 100}%`);
    target.style.setProperty('--dither-y', `${((event.clientY - bounds.top) / bounds.height) * 100}%`);
    target.classList.add('dither-active');
  });

  document.addEventListener('pointerout', (event) => {
    const target = targetFrom(event.target);
    if (!target || (event.relatedTarget instanceof Node && target.contains(event.relatedTarget))) return;
    target.classList.remove('dither-active');
  });
}

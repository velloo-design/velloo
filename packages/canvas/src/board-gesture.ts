/**
 * Whether the board is mid pan or zoom from a wheel or trackpad. A gesture has
 * no end event, so it ends once the wheel has been quiet for a moment — long
 * enough to cover the gaps in a trackpad's momentum.
 */
const SETTLE_MS = 160;

let active = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<(active: boolean) => void>();

function emit(): void {
  for (const listener of listeners) listener(active);
}

/** A wheel tick moved the board, from the board itself or forwarded by a frame. */
export function noteBoardGesture(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    active = false;
    emit();
  }, SETTLE_MS);
  if (!active) {
    active = true;
    emit();
  }
}

export function boardGesturing(): boolean {
  return active;
}

/** Called on a gesture's start and end only, never per tick. */
export function onBoardGesture(listener: (active: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

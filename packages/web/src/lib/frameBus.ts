import type { Frame } from "./timeline";

type Listener = (frame: Frame) => void;

// One clock publishes a frame here and every drawing part listens. Nothing goes through React state.
export class FrameBus {
  last: Frame | null = null;
  private listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    if (this.last) listener(this.last);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(frame: Frame) {
    this.last = frame;
    for (const listener of this.listeners) listener(frame);
  }
}

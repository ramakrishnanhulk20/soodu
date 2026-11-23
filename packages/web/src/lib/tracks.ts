export type Ease = (t: number) => number;

// One number that glides toward a new target. Asking for a new target starts the glide from wherever the number is
// right now, so scrolling back and forth never makes it jump.
export class Track {
  private from: number;
  private to: number;
  private start = 0;
  private duration = 0;
  private ease: Ease = (t) => t;

  constructor(value: number) {
    this.from = value;
    this.to = value;
  }

  get target(): number {
    return this.to;
  }

  at(now: number): number {
    if (this.duration <= 0 || now >= this.start + this.duration) return this.to;
    if (now <= this.start) return this.from;
    return this.from + (this.to - this.from) * this.ease((now - this.start) / this.duration);
  }

  glide(to: number, now: number, duration: number, delay: number, ease: Ease) {
    if (to === this.to) return;
    this.from = this.at(now);
    this.to = to;
    this.start = now + delay;
    this.duration = duration;
    this.ease = ease;
  }

  snap(value: number) {
    this.from = value;
    this.to = value;
    this.duration = 0;
  }
}

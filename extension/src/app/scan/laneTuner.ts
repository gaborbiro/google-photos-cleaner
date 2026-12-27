// How many albums the scan reads at once. It starts at the policy's number and adds a lane after a run of
// clean pages, up to the policy's most; when Google limits requests it halves the lanes and never goes back
// above that for the rest of the run. So the scan finds the fastest rate this account tolerates by trying it,
// not by a guess. Pure numbers: the session asks it, and starts or retires the lanes itself.

export interface LanePolicy {
  /** Lanes at the start. */
  albumLanes: number;
  /** The most lanes it will grow to. */
  albumLanesMax: number;
  /** Clean pages in a row (no retry of any kind) before one more lane is added. */
  albumLanesGrowEveryPages: number;
}

export class LaneTuner {
  private target: number;
  private ceiling: number;
  private clean = 0;
  private peakLanes: number;
  private grownBy = 0;
  private backedOff = 0;

  constructor(private readonly policy: LanePolicy) {
    const { albumLanes: start, albumLanesMax: max, albumLanesGrowEveryPages: every } = policy;
    if (!Number.isInteger(start) || start < 1) throw new Error(`albumLanes must be a whole number of at least 1, not ${start}`);
    if (!Number.isInteger(max) || max < start) throw new Error(`albumLanesMax must be a whole number of at least albumLanes (${start}), not ${max}`);
    if (!Number.isInteger(every) || every < 1) throw new Error(`albumLanesGrowEveryPages must be a whole number of at least 1, not ${every}`);
    this.target = start;
    this.ceiling = max;
    this.peakLanes = start;
  }

  /** The lanes wanted now. */
  get lanes(): number {
    return this.target;
  }

  get summary(): { startLanes: number; peakLanes: number; lanesAdded: number; backoffs: number } {
    return { startLanes: this.policy.albumLanes, peakLanes: this.peakLanes, lanesAdded: this.grownBy, backoffs: this.backedOff };
  }

  /** A page came back with no retry. Returns true when this adds a lane. */
  cleanPage(): boolean {
    this.clean++;
    if (this.clean < this.policy.albumLanesGrowEveryPages || this.target >= this.ceiling) return false;
    this.clean = 0;
    this.target++;
    this.grownBy++;
    this.peakLanes = Math.max(this.peakLanes, this.target);
    return true;
  }

  /** A request needed a retry (the network, or Google refusing): no growth until a new run of clean pages. */
  retried(): void {
    this.clean = 0;
  }

  /** Google limited requests: half the lanes, and no more than that for the rest of the run. */
  rateLimited(): void {
    this.clean = 0;
    const halved = Math.max(1, Math.floor(this.target / 2));
    if (this.target > halved) this.backedOff++;
    this.target = halved;
    this.ceiling = Math.min(this.ceiling, halved);
  }
}

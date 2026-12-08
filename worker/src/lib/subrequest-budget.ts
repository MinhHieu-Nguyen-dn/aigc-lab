/**
 * Per-invocation external-fetch budget. The Free plan allows 50 external subrequests per
 * invocation; the cron tick reserves a margin and charges each work unit its worst-case
 * fetch count BEFORE starting it, so a tick can never be cut off mid-submit by the cap.
 */
export const CRON_EXTERNAL_BUDGET = 40;

export class SubrequestBudget {
  private remaining: number;
  constructor(limit: number) {
    this.remaining = limit;
  }
  get left(): number {
    return this.remaining;
  }
  /** Charges `cost` up front; false (no charge) when the unit cannot fit. */
  consume(cost: number): boolean {
    if (cost > this.remaining) return false;
    this.remaining -= cost;
    return true;
  }
}

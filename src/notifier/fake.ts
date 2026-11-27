import type { Availability, Notification, Notifier, SendResult } from './types.js';

/** In-memory notifier for tests. `failNext` makes the next N sends fail. */
export class FakeNotifier implements Notifier {
  readonly name = 'fake';
  sent: Notification[] = [];
  attempts = 0;
  failNext = 0;
  isAvailable = true;
  delayMs = 0;

  async available(): Promise<Availability> {
    return { ok: this.isAvailable, detail: this.isAvailable ? 'fake ok' : 'fake: no session' };
  }

  async send(n: Notification): Promise<SendResult> {
    this.attempts++;
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.failNext > 0) {
      this.failNext--;
      return { ok: false, error: 'fake failure' };
    }
    this.sent.push(n);
    return { ok: true, id: String(this.sent.length) };
  }
}

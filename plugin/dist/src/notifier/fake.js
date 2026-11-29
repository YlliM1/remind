/** In-memory notifier for tests. `failNext` makes the next N sends fail. */
export class FakeNotifier {
    name = 'fake';
    sent = [];
    attempts = 0;
    failNext = 0;
    isAvailable = true;
    delayMs = 0;
    async available() {
        return { ok: this.isAvailable, detail: this.isAvailable ? 'fake ok' : 'fake: no session' };
    }
    async send(n) {
        this.attempts++;
        if (this.delayMs)
            await new Promise((r) => setTimeout(r, this.delayMs));
        if (this.failNext > 0) {
            this.failNext--;
            return { ok: false, error: 'fake failure' };
        }
        this.sent.push(n);
        return { ok: true, id: String(this.sent.length) };
    }
}

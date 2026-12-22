/* One clock for the whole table.

   Music only sounds together if every browser agrees on what time it is, and
   their own clocks can be seconds apart. So everyone measures the RELAY's
   clock instead — one Durable Object, one clock — the way NTP does: send a
   ping, note when it left and when the answer came back, and assume the relay
   read its clock halfway between. The error of one sample is at most half its
   round trip, so of the recent samples the one with the shortest round trip
   is the one believed.

   The relay answers the sender alone (worker/src/index.ts), so this costs the
   GM nothing however many players there are. */

import { LIMITS } from './protocol';
import { CLOCK_PREFIX } from './transport';

/** Samples kept; the fastest round trip among them wins. */
const WINDOW = 8;
/** Two samples this much further apart than their round trips allow still
    agree: clocks drift a little between them. */
const STEP_SLACK_MS = 250;
/** On connect: a quick burst, so music can start within a few seconds. */
const BURST = 5;
const BURST_GAP_MS = 400;
/* Then one every few seconds for the first minute or so. The burst lands
   while the page is busiest — a player who has just loaded is downloading
   and decrypting every track — so its answers are read late and every one
   of them can be a few hundred ms out. Over the internet that left a player
   audibly off the beat until the next steady sample, 30 s later. A few more
   samples once things are quiet find a clean round trip, and the
   fastest-wins rule keeps it. */
const FOLLOW = 15;
const FOLLOW_GAP_MS = 3000;
/** After that, often enough to follow a drifting clock and no more. A
    computer's clock wanders by a few milliseconds a minute at worst, and
    each ping is a message the relay's free allowance counts. */
const STEADY_MS = 60_000;
/** A ping with no answer by then is forgotten. */
const TIMEOUT_MS = 5000;

/** On connect, how long a message waits for the first answer, so that it is
    dated by the table's clock and not by this computer's. */
const FIRST_WAIT_MS = 2500;

interface Sample { offset: number; rtt: number }

/** A monotonic local clock in epoch milliseconds. `Date.now()` can jump when
    the system clock is corrected; this cannot. */
export function localNow(): number {
    return performance.timeOrigin + performance.now();
}

export class ServerClock {
    private samples: Sample[] = [];
    private sent = new Map<number, number>();
    private n = 0;
    private timers: number[] = [];
    private steady: number | null = null;
    private listeners = new Set<() => void>();

    /** relay time − local time, in ms. */
    offset = 0;
    /** The round trip of the sample `offset` came from. */
    rtt = Infinity;
    /** The newest sample's round trip: how the line is right now. */
    last = Infinity;

    /** An answer has come since the last (re)connect. */
    private heard = false;
    private waiting = new Set<() => void>();

    constructor(private send: (frame: string) => boolean) {}

    get synced(): boolean {
        return this.samples.length > 0;
    }

    /** The table's time, in epoch milliseconds. */
    now(): number {
        return localNow() + this.offset;
    }

    /** The time a message is dated with, and checked against.

        It is the relay's, not this computer's: someone whose clock was more
        than five minutes out — a dual-boot PC, a time zone set by hand — had
        every message of theirs dropped by the others, and dropped every one
        of theirs, with nothing on screen to say so. A correction past
        MAX_CLOCK_FIX_MS is not believed, which bounds how far back a hostile
        relay could reach for something to send round again. */
    wall(): number {
        const own = Date.now();
        if (!this.synced) return own;
        const t = Math.round(this.now());
        return Math.abs(t - own) <= LIMITS.MAX_CLOCK_FIX_MS ? t : own;
    }

    /** How far this computer's clock is ahead (+) or behind (−), in ms. */
    get ownError(): number {
        return this.synced ? Date.now() - this.now() : 0;
    }

    /** Resolves once this connection has a sample, or after a moment without:
        a relay from before clock frames never answers. */
    ready(): Promise<void> {
        if (this.heard) return Promise.resolve();
        return new Promise((resolve) => {
            const done = (): void => { clearTimeout(timer); this.waiting.delete(done); resolve(); };
            const timer = setTimeout(() => { this.heard = true; done(); }, FIRST_WAIT_MS);
            this.waiting.add(done);
        });
    }

    onChange(cb: () => void): () => void {
        this.listeners.add(cb);
        return () => { this.listeners.delete(cb); };
    }

    /** Called on every (re)connect. */
    start(): void {
        this.stop();
        this.heard = false;
        for (let i = 0; i < BURST; i++) {
            this.timers.push(window.setTimeout(() => this.ping(), i * BURST_GAP_MS));
        }
        for (let i = 1; i <= FOLLOW; i++) {
            this.timers.push(window.setTimeout(() => this.ping(), BURST * BURST_GAP_MS + i * FOLLOW_GAP_MS));
        }
        this.steady = window.setInterval(() => this.ping(), STEADY_MS);
    }

    stop(): void {
        for (const t of this.timers) clearTimeout(t);
        this.timers = [];
        if (this.steady !== null) clearInterval(this.steady);
        this.steady = null;
        this.sent.clear();
        for (const done of [...this.waiting]) done();
    }

    /** One more sample now: somebody is looking at the connection. */
    probe(): void { this.ping(); }

    private ping(): void {
        const n = ++this.n;
        const at = localNow();
        if (!this.send(CLOCK_PREFIX + n)) return;
        this.sent.set(n, at);
        for (const [k, t] of this.sent) if (at - t > TIMEOUT_MS) this.sent.delete(k);
    }

    /** `\u0001t<n>:<relay ms>` */
    onFrame(text: string): void {
        const t1 = localNow();
        const m = /^\u0001t(\d{1,12}):(\d{1,16})$/.exec(text);
        if (!m) return;
        const t0 = this.sent.get(Number(m[1]));
        if (t0 === undefined) return;
        this.sent.delete(Number(m[1]));

        const rtt = t1 - t0;
        const offset = Number(m[2]) - (t0 + t1) / 2;
        /* A clock that jumped — a computer that slept, whose page timer may
           stand still meanwhile — leaves samples that cannot all be true: each
           is right to within half its round trip. The newest is, so the ones
           it contradicts go. */
        const agree = this.samples.filter((s) => Math.abs(s.offset - offset) <= (s.rtt + rtt) / 2 + STEP_SLACK_MS);
        this.samples = [...agree, { offset, rtt }].slice(-WINDOW);
        const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
        this.offset = best.offset;
        this.rtt = best.rtt;
        this.last = rtt;
        this.heard = true;
        for (const done of [...this.waiting]) done();
        this.listeners.forEach((l) => l());
    }
}

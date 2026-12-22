/* Who holds how much of the account's storage.

   Every room is an object of its own with a quota of its own, and none can see
   the others. The free plan's storage and its daily row writes are counted
   over the whole account, though — so a script claiming made-up rooms could
   fill them, 256 MB at a time, with no password at all, and every table's maps
   and music would stop. This one object is the view across rooms: a room asks
   it before it takes a claim or writes a file, and tells it when its files go.

   It learns as little as the rest of the relay: a room is its object id, not
   its address, and a caller is a salted hash of the network address, never the
   address itself. What it answers is yes or no. */

/** The most all rooms may hold together. The free plan stops every write of
    the account at 5 GB, the idle wipe's own included: staying well under it is
    what keeps the relay able to clean up. */
const MAX_TOTAL_BYTES = 3_500_000_000;
/** The most rooms filled from one address may hold together: three full
    tables, or one that changed its password a couple of times. */
const MAX_IP_BYTES = 768 * 1024 * 1024;
/** File parts written in a day from one address. A part is a row or two, and
    the plan stops at 100 000 rows a day; a long evening of live map changes
    comes to a couple of thousand. */
const MAX_IP_PARTS = 8000;
/** New rooms claimed in a day from one address. */
const MAX_IP_CLAIMS = 100;
/** A room not heard of for this long is dropped from the books. It says so
    itself when its files go; this is for one that could not. */
const STALE_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type LedgerAsk =
    /** A room with no file store yet is being claimed. */
    | { op: 'claim'; ip: string }
    /** The room will hold `bytes` once these `parts` are written. */
    | { op: 'write'; ip: string; bytes: number; parts: number }
    /** The room's files are gone. */
    | { op: 'forget' };

export type LedgerAnswer = { ok: true } | { ok: false; why: string };

/** The part of an address that stands for one customer: an IPv4 whole, an
    IPv6 by its first 64 bits — a home or a server is handed at least that
    many, and could otherwise come from a new address every time. */
export function ipKey(ip: string): string {
    if (!ip.includes(':')) return ip;
    const [head, tail = ''] = ip.toLowerCase().split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const gap = ip.includes('::') ? Math.max(0, 8 - left.length - right.length) : 0;
    const all = [...left, ...Array<string>(gap).fill('0'), ...right];
    return all.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}

export class StorageLedger implements DurableObject {
    private salt = '';

    constructor(private state: DurableObjectState, private env: { CAP_TOTAL?: string; CAP_IP?: string }) {
        const sql = state.storage.sql;
        sql.exec('CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, ip TEXT NOT NULL, bytes INTEGER NOT NULL, at INTEGER NOT NULL)');
        sql.exec(`CREATE TABLE IF NOT EXISTS days (
            ip TEXT NOT NULL, day INTEGER NOT NULL, parts INTEGER NOT NULL, claims INTEGER NOT NULL, PRIMARY KEY (ip, day))`);
        sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
        const row = sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'salt'").toArray()[0];
        this.salt = row?.v ?? crypto.randomUUID();
        if (!row) sql.exec("INSERT INTO meta (k, v) VALUES ('salt', ?)", this.salt);
    }

    async fetch(req: Request): Promise<Response> {
        const ask = await req.json<LedgerAsk & { room: string }>();
        return Response.json(await this.answer(ask, ask.room));
    }

    private async answer(ask: LedgerAsk, room: string): Promise<LedgerAnswer> {
        const sql = this.state.storage.sql;
        if (ask.op === 'forget') {
            sql.exec('DELETE FROM rooms WHERE id = ?', room);
            return { ok: true };
        }

        /* '' is a relay on the developer's own machine: counted in the total,
           held to nothing else. Hashed before the first read, so nothing
           below waits and two writes cannot both pass on the same figure. */
        const ip = ask.ip ? await this.hash(ask.ip) : '';
        const now = Date.now();
        const day = Math.floor(now / DAY_MS);
        const used = (ip && sql.exec<{ parts: number; claims: number }>(
            'SELECT parts, claims FROM days WHERE ip = ? AND day = ?', ip, day).toArray()[0]) || { parts: 0, claims: 0 };

        if (ask.op === 'claim') {
            if (ip && used.claims >= MAX_IP_CLAIMS) return { ok: false, why: 'too many new tables' };
            this.tally(ip, day, 0, 1);
            return { ok: true };
        }

        if (ip && used.parts + ask.parts > MAX_IP_PARTS) return { ok: false, why: 'daily upload limit' };
        /* A room that holds no more than it did is always let write: a table
           replacing a map is not what fills the account. */
        const mine = sql.exec<{ bytes: number }>('SELECT bytes FROM rooms WHERE id = ?', room).toArray()[0]?.bytes ?? 0;
        if (ask.bytes > mine) {
            sql.exec('DELETE FROM rooms WHERE at < ?', now - STALE_MS);
            const others = (where: string, ...args: string[]) => sql.exec<{ n: number }>(
                'SELECT COALESCE(SUM(bytes), 0) AS n FROM rooms WHERE id != ?' + where, room, ...args).one().n;
            if (others('') + ask.bytes > (Number(this.env.CAP_TOTAL) || MAX_TOTAL_BYTES)) {
                return { ok: false, why: 'relay storage full' };
            }
            if (ip && others(' AND ip = ?', ip) + ask.bytes > (Number(this.env.CAP_IP) || MAX_IP_BYTES)) {
                return { ok: false, why: 'too much stored from this address' };
            }
        }
        sql.exec('INSERT OR REPLACE INTO rooms (id, ip, bytes, at) VALUES (?, ?, ?, ?)', room, ip, ask.bytes, now);
        this.tally(ip, day, ask.parts, 0);
        return { ok: true };
    }

    private tally(ip: string, day: number, parts: number, claims: number): void {
        if (!ip) return;
        const sql = this.state.storage.sql;
        const fresh = sql.exec('SELECT 1 FROM days WHERE ip = ? AND day = ?', ip, day).toArray().length === 0;
        if (fresh) sql.exec('DELETE FROM days WHERE day < ?', day);
        sql.exec(`INSERT INTO days (ip, day, parts, claims) VALUES (?, ?, ?, ?)
            ON CONFLICT (ip, day) DO UPDATE SET parts = parts + excluded.parts, claims = claims + excluded.claims`,
            ip, day, parts, claims);
    }

    private async hash(ip: string): Promise<string> {
        const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(this.salt + '|' + ip));
        return [...new Uint8Array(d).slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
}

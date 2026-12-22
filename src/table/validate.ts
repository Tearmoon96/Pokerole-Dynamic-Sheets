/* Everything arriving from another browser passes through here first.

   The rule this file follows is that a message is not "cleaned up" — it is
   either exactly what the protocol allows or it is dropped. Nothing is coerced,
   no missing field is defaulted, and no unknown field is tolerated. A validator
   that repairs its input is a validator that will one day repair an attack into
   something the rest of the app accepts.

   The one thing that IS rewritten is display text, because there is no valid
   reason for a nickname to contain a bidi override and every reason for someone
   to try. */

import { FILE_MIME_RE, LIMITS } from './protocol';
import { UNSAFE_TEXT } from './text';
import { POISON_KEYS, safeParse } from '../lib/safeJson';
import { MAX_COLOR } from './colors';
import { IMAGE_RE, isCharKey, parseSlimMon, parseSlimTrainer, parseStatus } from './slim';
import type { CharKey } from './slim';
import { parseMegaRules } from '../lib/megaRules';
import { parseMods } from '../lib/combatMods';
import type {
    Body, ChannelId, ChannelState, Fade, Inner, RollExtras, TrackLoad, WireFile, WireMapImage, WireMapPatch, WireMember, WireRoll,
    WireTrack, WireTurnEntry, WireTurns,
} from './protocol';

/* Keys that must never survive a parse. `__proto__` in a JSON object literal is
   inert on its own, but the moment any code spreads or assigns that object into
   another one it becomes prototype pollution, and this page merges remote data
   into React state on every message. Dropped at the door instead. */
export { safeParse };

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Rejects an object carrying any field the protocol does not define. */
function exactly(o: Record<string, unknown>, allowed: readonly string[]): boolean {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) return false;
    return true;
}

function int(v: unknown, min: number, max: number): number | null {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) return null;
    return v;
}


/** Display text, normalised and stripped. Returns '' for anything unusable,
    which every caller treats as a missing field rather than an empty one. */
export function cleanText(v: unknown, max: number): string {
    if (typeof v !== 'string') return '';
    if (v.length > max * 4) return '';
    return v.normalize('NFC').replace(UNSAFE_TEXT, '').trim().slice(0, max);
}

/** A short opaque id — request ids, roll ids, session ids. Never one of the
    prototype names: ids end up as object keys here and there, and `__proto__`
    as a key is a setter, not a field. Nothing this app makes is spelled so. */
function idText(v: unknown): string | null {
    return typeof v === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(v) && !POISON_KEYS.has(v) ? v : null;
}

/** A finite number in range; fractions allowed. */
function num(v: unknown, min: number, max: number): number | null {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) return null;
    return v;
}

function fingerprintText(v: unknown): string | null {
    return typeof v === 'string' && /^[A-Z2-7]{16}$/.test(v) ? v : null;
}

const LABEL_RE = /^(\d{1,2})d(\d{1,4})$/;

/** A roll, with every derived number recomputed from the faces.

    This is stricter than a friendly table strictly needs: the host is the only
    one allowed to publish a roll, so in principle its arithmetic could be taken
    on trust. Recomputing means a compromised host cannot show five successes on
    faces that plainly total three — the numbers on screen always describe the
    dice printed next to them.

    It is also what keeps a scripted roll honest. The GM's predetermined result
    has to be real faces that genuinely produce the outcome, not a claimed
    total, which is exactly why scripting fabricates faces rather than numbers. */
/** The optional bonus / pain / need of a roll or a request. `undefined` means
    the field was malformed, which drops the whole message; an absent field is
    simply not in the result. */
function parseExtras(raw: Record<string, unknown>): RollExtras | undefined {
    const out: RollExtras = {};
    if (raw.bonus !== undefined) {
        const b = int(raw.bonus, LIMITS.MIN_BONUS, LIMITS.MAX_BONUS);
        if (b === null) return undefined;
        out.bonus = b;
    }
    if (raw.pain !== undefined) {
        const p = int(raw.pain, 0, LIMITS.MAX_PAIN);
        if (p === null) return undefined;
        out.pain = p;
    }
    if (raw.low !== undefined) {
        const l = int(raw.low, 0, LIMITS.MAX_LOW);
        if (l === null) return undefined;
        out.low = l;
    }
    if (raw.need !== undefined) {
        const n = int(raw.need, 1, LIMITS.MAX_NEED);
        if (n === null) return undefined;
        out.need = n;
    }
    if (raw.crit !== undefined) {
        const c = int(raw.crit, 0, LIMITS.MAX_CRIT);
        if (c === null || out.need === undefined) return undefined;
        out.crit = c;
    }
    if (raw.fate !== undefined) {
        const f = int(raw.fate, 1, LIMITS.MAX_FATE);
        if (f === null) return undefined;
        out.fate = f;
    }
    if (raw.tyc !== undefined) {
        if (raw.tyc !== true) return undefined;
        out.tyc = true;
    }
    /* A sum roll counts no successes, so there is nothing for pain to strike
       or a target to be measured against, and no failed die to throw again. */
    if (out.bonus !== undefined
        && (out.pain !== undefined || out.low !== undefined || out.need !== undefined
            || out.fate !== undefined || out.tyc !== undefined)) return undefined;
    return out;
}

export function parseRoll(raw: unknown): WireRoll | null {
    if (!isRecord(raw)) return null;
    if (!exactly(raw, ['id', 'label', 'vals', 'total', 'succ', 'net', 't', 'who', 'note', 'bonus', 'pain', 'low', 'need', 'crit', 'fate', 'tyc', 'rr'])) return null;

    const id = idText(raw.id);
    if (!id) return null;

    if (typeof raw.label !== 'string') return null;
    const m = LABEL_RE.exec(raw.label);
    if (!m) return null;
    const count = int(Number(m[1]), LIMITS.MIN_COUNT, LIMITS.MAX_COUNT);
    const sides = int(Number(m[2]), LIMITS.MIN_SIDES, LIMITS.MAX_SIDES);
    if (count === null || sides === null) return null;

    if (!Array.isArray(raw.vals) || raw.vals.length !== count) return null;
    const vals: number[] = [];
    for (const v of raw.vals) {
        const face = int(v, 1, sides);
        if (face === null) return null;
        vals.push(face);
    }

    const t = int(raw.t, 0, Number.MAX_SAFE_INTEGER);
    if (t === null) return null;

    const who = cleanText(raw.who, LIMITS.MAX_NAME);
    if (!who) return null;

    const note = raw.note === undefined
        ? undefined
        : cleanText(raw.note, LIMITS.MAX_NOTE) || undefined;

    const extras = parseExtras(raw);
    if (!extras) return null;

    /* Pokerole counts 4, 5 and 6 as successes; other dice only have a total.
       The same rule as src/gm/dice.ts, applied to the faces we were handed:
       a bonus makes it a sum, and pain and Low Accuracy come off the
       successes. */
    const total = vals.reduce((a, b) => a + b, 0) + (extras.bonus ?? 0);
    const succ = sides === 6 && extras.bonus === undefined ? vals.filter((v) => v >= 4).length : null;
    /* Pushing Fate's successes come after the striking: nothing removes them. */
    const net = succ === null ? null
        : Math.max(0, succ - (extras.pain ?? 0) - (extras.low ?? 0)) + (extras.fate ?? 0);

    /* The reroll: only on a pool that had Take Your Chances, a die that is
       there, and a face that had failed. */
    let rr: [number, number] | undefined;
    if (raw.rr !== undefined) {
        if (!Array.isArray(raw.rr) || raw.rr.length !== 2 || succ === null || !extras.tyc) return null;
        const i = int(raw.rr[0], 0, vals.length - 1), was = int(raw.rr[1], 1, 3);
        if (i === null || was === null) return null;
        rr = [i, was];
    }

    return { id, label: raw.label, vals, total, succ, net, t, who, note, ...extras, ...(rr ? { rr } : {}) };
}

function parseMember(raw: unknown): WireMember | null {
    if (!isRecord(raw)) return null;
    if (!exactly(raw, ['id', 'name', 'host', 'color'])) return null;
    const id = fingerprintText(raw.id);
    const name = cleanText(raw.name, LIMITS.MAX_NAME);
    if (!id || !name || typeof raw.host !== 'boolean') return null;
    if (raw.color === undefined) return { id, name, host: raw.host };
    const color = int(raw.color, 0, MAX_COLOR);
    return color === null ? null : { id, name, host: raw.host, color };
}

export function parseFile(raw: unknown): WireFile | null {
    if (!isRecord(raw) || !exactly(raw, ['id', 'sha', 'size', 'parts', 'mime'])) return null;
    if (typeof raw.id !== 'string' || !/^[a-f0-9]{32}$/.test(raw.id)) return null;
    if (typeof raw.sha !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha)) return null;
    const size = int(raw.size, 1, LIMITS.MAX_FILE_BYTES);
    const parts = int(raw.parts, 1, LIMITS.MAX_PARTS);
    if (size === null || parts === null) return null;
    /* The count must be the one the size implies, or a reference could ask
       for parts that do not exist, or stop short of the end. */
    if (parts !== Math.max(1, Math.ceil(size / 1_000_000))) return null;
    if (typeof raw.mime !== 'string' || !FILE_MIME_RE.test(raw.mime)) return null;
    return { id: raw.id, sha: raw.sha, size, parts, mime: raw.mime };
}

function parseTrack(raw: unknown): WireTrack | null {
    if (!isRecord(raw) || !exactly(raw, ['id', 'title', 'kind', 'file', 'yt', 'dur', 'pre'])) return null;
    if (raw.pre !== undefined && (raw.pre !== true || raw.kind !== 'file')) return null;
    const id = idText(raw.id);
    /* '' is a title the GM has not revealed. */
    const title = raw.title === '' ? '' : cleanText(raw.title, LIMITS.MAX_TITLE);
    const dur = num(raw.dur, 0, LIMITS.MAX_SECONDS);
    if (typeof raw.title !== 'string' || !id || (!title && raw.title !== '') || dur === null) return null;
    if (raw.kind === 'file') {
        if (raw.yt !== undefined) return null;
        const file = parseFile(raw.file);
        if (!file || !/^(audio|video)\/|^application\/octet-stream$/.test(file.mime)) return null;
        return raw.pre ? { id, title, kind: 'file', file, dur, pre: true } : { id, title, kind: 'file', file, dur };
    }
    if (raw.kind === 'yt') {
        if (raw.file !== undefined) return null;
        if (typeof raw.yt !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(raw.yt)) return null;
        return { id, title, kind: 'yt', yt: raw.yt, dur };
    }
    return null;
}

function parseFade(raw: unknown): Fade | null | undefined {
    if (raw === null) return null;
    if (!isRecord(raw) || !exactly(raw, ['dir', 'at', 'ms', 'then'])) return undefined;
    const at = int(raw.at, 0, Number.MAX_SAFE_INTEGER);
    const ms = int(raw.ms, 1, LIMITS.MAX_FADE_MS);
    if (at === null || ms === null) return undefined;
    if (raw.dir === 'in' && raw.then === null) return { dir: 'in', at, ms, then: null };
    if (raw.dir === 'out' && (raw.then === 'pause' || raw.then === 'stop')) return { dir: 'out', at, ms, then: raw.then };
    return undefined;
}

function parseChannel(raw: unknown): ChannelState | null {
    if (!isRecord(raw) || !exactly(raw, ['track', 'playing', 'pos', 'ref', 'loop', 'vol', 'fade'])) return null;
    const track = raw.track === null ? null : idText(raw.track);
    if (raw.track !== null && !track) return null;
    const pos = num(raw.pos, 0, LIMITS.MAX_SECONDS);
    const ref = int(raw.ref, 0, Number.MAX_SAFE_INTEGER);
    const vol = num(raw.vol, 0, 1);
    if (pos === null || ref === null || vol === null) return null;
    if (typeof raw.playing !== 'boolean' || typeof raw.loop !== 'boolean') return null;
    const fade = parseFade(raw.fade);
    if (fade === undefined) return null;
    return { track, playing: raw.playing, pos, ref, loop: raw.loop, vol, fade };
}

function parseMapImage(raw: unknown): WireMapImage | null {
    if (!isRecord(raw) || !exactly(raw, ['file', 'w', 'h'])) return null;
    const file = parseFile(raw.file);
    const w = int(raw.w, 1, LIMITS.MAX_MAP_SIDE);
    const h = int(raw.h, 1, LIMITS.MAX_MAP_SIDE);
    if (!file || w === null || h === null || !file.mime.startsWith('image/')) return null;
    return { file, w, h };
}

function parseMapPatch(raw: unknown): WireMapPatch | null {
    if (!isRecord(raw) || !exactly(raw, ['file', 'x', 'y', 'w', 'h'])) return null;
    const file = parseFile(raw.file);
    const x = int(raw.x, 0, LIMITS.MAX_MAP_SIDE - 1);
    const y = int(raw.y, 0, LIMITS.MAX_MAP_SIDE - 1);
    const w = int(raw.w, 1, LIMITS.MAX_MAP_SIDE);
    const h = int(raw.h, 1, LIMITS.MAX_MAP_SIDE);
    if (!file || x === null || y === null || w === null || h === null || !file.mime.startsWith('image/')) return null;
    if (x + w > LIMITS.MAX_MAP_SIDE || y + h > LIMITS.MAX_MAP_SIDE) return null;
    return { file, x, y, w, h };
}

function parseTurnEntry(raw: unknown): WireTurnEntry | null {
    if (!isRecord(raw) || !exactly(raw, ['id', 'name', 'img', 'own', 'ck', 'done', 'out', 'acted', 'eva', 'clash', 'used'])) return null;
    const id = idText(raw.id);
    const name = cleanText(raw.name, LIMITS.MAX_NAME * 2);
    if (!id || !name) return null;
    if (typeof raw.img !== 'string' || (raw.img !== '' && !IMAGE_RE.test(raw.img))) return null;
    if (typeof raw.done !== 'boolean' || typeof raw.out !== 'boolean') return null;
    const entry: WireTurnEntry = { id, name, img: raw.img, own: '', ck: '', done: raw.done, out: raw.out };
    const acted = raw.acted === undefined ? undefined : int(raw.acted, 0, 5);
    if (acted === null) return null;
    if (raw.own === '') {
        /* The GM's own combatants carry their action count and nothing more. */
        if (raw.ck !== '' || raw.eva !== undefined || raw.clash !== undefined || raw.used !== undefined) return null;
        return acted === undefined ? entry : { ...entry, acted };
    }
    const own = fingerprintText(raw.own);
    if (!own || !isCharKey(raw.ck) || acted === undefined) return null;
    if (typeof raw.eva !== 'boolean' || typeof raw.clash !== 'boolean') return null;
    const out: WireTurnEntry = { ...entry, own, ck: raw.ck, acted, eva: raw.eva, clash: raw.clash };
    if (raw.used !== undefined) {
        if (!Array.isArray(raw.used) || raw.used.length > LIMITS.MAX_USED_MOVES) return null;
        const used = raw.used.map((m) => cleanText(m, LIMITS.MAX_NOTE));
        if (used.some((m) => !m)) return null;
        out.used = used as string[];
    }
    return out;
}

function parseTurns(raw: unknown): WireTurns | null {
    if (!isRecord(raw) || !exactly(raw, ['name', 'round', 'pass', 'run', 'cur', 'order'])) return null;
    if (typeof raw.run !== 'boolean') return null;
    const name = cleanText(raw.name, LIMITS.MAX_TITLE);
    const round = int(raw.round, 1, LIMITS.MAX_ROUND);
    const pass = int(raw.pass, 1, LIMITS.MAX_ROUND);
    if (typeof raw.name !== 'string' || round === null || pass === null) return null;
    if (!Array.isArray(raw.order) || raw.order.length > LIMITS.MAX_TURNS) return null;
    const order: WireTurnEntry[] = [];
    for (const e of raw.order) {
        const parsed = parseTurnEntry(e);
        if (!parsed || order.some((x) => x.id === parsed.id)) return null;
        order.push(parsed);
    }
    const cur = raw.cur === null ? null : idText(raw.cur);
    if (raw.cur !== null && (!cur || !order.some((e) => e.id === cur))) return null;
    return { name, round, pass, run: raw.run, cur, order };
}

/** A pool's new value, when one is sent. */
const poolValue = (v: unknown): number | null | undefined =>
    (v === undefined ? undefined : int(v, 0, 999));

function idList(raw: unknown, max: number): string[] | null {
    if (!Array.isArray(raw) || raw.length > max) return null;
    const out: string[] = [];
    for (const v of raw) {
        const id = idText(v);
        if (!id) return null;
        out.push(id);
    }
    return out;
}

/** A packed piece of a sheet (zpart.ts): base64url, under the frame's size.
    What it holds is checked once it is unpacked, which is asynchronous. */
function zText(v: unknown): string | null {
    return typeof v === 'string' && v.length <= LIMITS.MAX_WIRE_CHARS && /^[A-Za-z0-9_-]+$/.test(v) ? v : null;
}

/** A team's six slots: each a Pokémon's key, or '' for an empty one. */
function slotList(raw: unknown): string[] | null {
    if (!Array.isArray(raw) || raw.length > LIMITS.TEAM_SLOTS) return null;
    const out: string[] = [];
    for (const v of raw) {
        if (v === '') { out.push(''); continue; }
        const id = idText(v);
        if (!id || out.includes(id)) return null;
        out.push(id);
    }
    return out;
}

/** Pieces by Pokémon key; every key must be on the team's slots. */
function zMap(raw: unknown, order: string[] | null): Record<string, string> | null {
    if (!isRecord(raw)) return null;
    const keys = Object.keys(raw);
    if (!keys.length || keys.length > LIMITS.TEAM_SLOTS) return null;
    const out: Record<string, string> = {};
    for (const k of keys) {
        const z = zText(raw[k]);
        if (!idText(k) || !z || (order && !order.includes(k))) return null;
        out[k] = z;
    }
    return out;
}

/** An uncompressed P-256 point, base64url: 65 bytes, 87 characters. */
function dhText(v: unknown): boolean {
    return typeof v === 'string' && /^[A-Za-z0-9_-]{87}$/.test(v);
}

function memberList(raw: unknown): string[] | null {
    if (!Array.isArray(raw) || raw.length > LIMITS.MAX_MEMBERS) return null;
    const out: string[] = [];
    for (const v of raw) {
        const id = fingerprintText(v);
        if (!id || out.includes(id)) return null;
        out.push(id);
    }
    return out;
}

function driftValue(v: unknown): number | null | undefined {
    if (v === null) return null;
    const d = int(v, -3_600_000, 3_600_000);
    return d === null ? undefined : d;
}

/** Boxes sealed to one member each (crypto.ts `boxSeal`). */
function boxList(raw: unknown): { id: string; c: string }[] | null {
    if (!Array.isArray(raw) || !raw.length || raw.length > LIMITS.MAX_MEMBERS) return null;
    const to: { id: string; c: string }[] = [];
    for (const e of raw) {
        if (!isRecord(e) || !exactly(e, ['id', 'c'])) return null;
        const id = fingerprintText(e.id);
        if (!id || to.some((x) => x.id === id)) return null;
        if (typeof e.c !== 'string' || !/^[A-Za-z0-9_-]{40,400}$/.test(e.c)) return null;
        to.push({ id, c: e.c });
    }
    return to;
}

export function parseBody(raw: unknown): Body | null {
    if (!isRecord(raw) || typeof raw.k !== 'string') return null;

    switch (raw.k) {
        case 'hello': {
            if (!exactly(raw, ['k', 'name', 'color'])) return null;
            const name = cleanText(raw.name, LIMITS.MAX_NAME);
            if (!name) return null;
            if (raw.color === undefined) return { k: 'hello', name };
            const color = int(raw.color, 0, MAX_COLOR);
            return color === null ? null : { k: 'hello', name, color };
        }
        case 'roster': {
            if (!exactly(raw, ['k', 'members'])) return null;
            if (!Array.isArray(raw.members) || raw.members.length > LIMITS.MAX_MEMBERS) return null;
            const members: WireMember[] = [];
            for (const m of raw.members) {
                const parsed = parseMember(m);
                if (!parsed) return null;
                members.push(parsed);
            }
            return { k: 'roster', members };
        }
        case 'request': {
            if (!exactly(raw, ['k', 'rid', 'count', 'sides', 'note', 'bonus', 'pain', 'low', 'need', 'crit', 'fate', 'tyc'])) return null;
            const rid = idText(raw.rid);
            const count = int(raw.count, LIMITS.MIN_COUNT, LIMITS.MAX_COUNT);
            const sides = int(raw.sides, LIMITS.MIN_SIDES, LIMITS.MAX_SIDES);
            if (!rid || count === null || sides === null) return null;
            const note = raw.note === undefined
                ? undefined
                : cleanText(raw.note, LIMITS.MAX_NOTE) || undefined;
            const extras = parseExtras(raw);
            if (!extras) return null;
            return { k: 'request', rid, count, sides, note, ...extras };
        }
        case 'result': {
            if (!exactly(raw, ['k', 'rid', 'roll'])) return null;
            const roll = parseRoll(raw.roll);
            if (!roll) return null;
            if (raw.rid !== undefined && !idText(raw.rid)) return null;
            return { k: 'result', rid: raw.rid as string | undefined, roll };
        }
        case 'reroll': {
            if (!exactly(raw, ['k', 'id', 'i', 'tyc'])) return null;
            const id = idText(raw.id);
            const i = int(raw.i, 0, LIMITS.MAX_COUNT - 1);
            if (!id || i === null) return null;
            if (raw.tyc !== undefined && raw.tyc !== true) return null;
            return raw.tyc ? { k: 'reroll', id, i, tyc: true } : { k: 'reroll', id, i };
        }
        case 'sync': {
            if (!exactly(raw, ['k', 'rolls'])) return null;
            if (!Array.isArray(raw.rolls) || raw.rolls.length > LIMITS.MAX_SYNC) return null;
            const rolls: WireRoll[] = [];
            for (const r of raw.rolls) {
                const parsed = parseRoll(r);
                if (!parsed) return null;
                rolls.push(parsed);
            }
            return { k: 'sync', rolls };
        }
        case 'clear': {
            if (!exactly(raw, ['k'])) return null;
            return { k: 'clear' };
        }
        case 'kick': {
            if (!exactly(raw, ['k', 'id'])) return null;
            const id = fingerprintText(raw.id);
            return id ? { k: 'kick', id } : null;
        }
        case 'locked': {
            if (!exactly(raw, ['k', 'id'])) return null;
            const id = fingerprintText(raw.id);
            return id ? { k: 'locked', id } : null;
        }
        case 'library': {
            if (!exactly(raw, ['k', 'tracks'])) return null;
            if (!Array.isArray(raw.tracks) || raw.tracks.length > LIMITS.MAX_TRACKS) return null;
            const tracks: WireTrack[] = [];
            for (const t of raw.tracks) {
                const parsed = parseTrack(t);
                if (!parsed || tracks.some((x) => x.id === parsed.id)) return null;
                tracks.push(parsed);
            }
            return { k: 'library', tracks };
        }
        case 'music': {
            if (!exactly(raw, ['k', 'rev', 'bg', 'scene'])) return null;
            const rev = int(raw.rev, 0, Number.MAX_SAFE_INTEGER);
            const bg = parseChannel(raw.bg);
            const scene = parseChannel(raw.scene);
            if (rev === null || !bg || !scene) return null;
            return { k: 'music', rev, bg, scene };
        }
        case 'mstat': {
            if (!exactly(raw, ['k', 'unlocked', 'ready', 'loading', 'drift', 'stall', 'failed'])) return null;
            if (typeof raw.unlocked !== 'boolean') return null;
            const ready = idList(raw.ready, LIMITS.MAX_TRACKS);
            const failed = idList(raw.failed, LIMITS.MAX_TRACKS);
            if (!ready || !failed) return null;
            if (!Array.isArray(raw.loading) || raw.loading.length > LIMITS.MAX_TRACKS) return null;
            const loading: TrackLoad[] = [];
            for (const l of raw.loading) {
                if (!isRecord(l) || !exactly(l, ['id', 'pct'])) return null;
                const id = idText(l.id);
                const pct = int(l.pct, 0, 100);
                if (!id || pct === null) return null;
                loading.push({ id, pct });
            }
            if (!isRecord(raw.drift) || !exactly(raw.drift, ['bg', 'scene'])) return null;
            const bg = driftValue(raw.drift.bg);
            const scene = driftValue(raw.drift.scene);
            if (bg === undefined || scene === undefined) return null;
            if (!Array.isArray(raw.stall) || raw.stall.length > 2) return null;
            const stall: ChannelId[] = [];
            for (const c of raw.stall) {
                if (c !== 'bg' && c !== 'scene') return null;
                stall.push(c);
            }
            return { k: 'mstat', unlocked: raw.unlocked, ready, loading, drift: { bg, scene }, stall, failed };
        }
        case 'map': {
            if (!exactly(raw, ['k', 'rev', 'show', 'title', 'live', 'image'])) return null;
            const rev = int(raw.rev, 0, Number.MAX_SAFE_INTEGER);
            if (rev === null || typeof raw.show !== 'boolean' || typeof raw.live !== 'boolean') return null;
            const title = raw.title === '' ? '' : cleanText(raw.title, LIMITS.MAX_TITLE);
            if (typeof raw.title !== 'string') return null;
            const image = raw.image === null ? null : parseMapImage(raw.image);
            if (raw.image !== null && !image) return null;
            /* Shown means there is a picture; hidden means there is none on
               the wire at all — a hidden map is not sent and then masked. */
            if (raw.show !== (image !== null)) return null;
            return { k: 'map', rev, show: raw.show, title, live: raw.live, image };
        }
        case 'mapp': {
            if (!exactly(raw, ['k', 'rev', 'base', 'patches'])) return null;
            const rev = int(raw.rev, 0, Number.MAX_SAFE_INTEGER);
            if (rev === null || typeof raw.base !== 'string' || !/^[a-f0-9]{32}$/.test(raw.base)) return null;
            if (!Array.isArray(raw.patches) || raw.patches.length > LIMITS.MAX_MAP_PATCHES) return null;
            const patches = raw.patches.map(parseMapPatch);
            if (patches.some((x) => x === null)) return null;
            return { k: 'mapp', rev, base: raw.base, patches: patches as WireMapPatch[] };
        }
        case 'turns': {
            if (!exactly(raw, ['k', 'rev', 'turns'])) return null;
            const rev = int(raw.rev, 0, Number.MAX_SAFE_INTEGER);
            const turns = raw.turns === null ? null : parseTurns(raw.turns);
            if (rev === null || (raw.turns !== null && !turns)) return null;
            return { k: 'turns', rev, turns };
        }
        case 'rules': {
            if (!exactly(raw, ['k', 'mega', 'noPain'])) return null;
            const mega = parseMegaRules(raw.mega);
            if (raw.noPain !== undefined && raw.noPain !== true) return null;
            return mega ? { k: 'rules', mega, ...(raw.noPain ? { noPain: true as const } : {}) } : null;
        }
        case 'pcop': {
            if (!exactly(raw, ['k', 'to', 'key', 'oid', 'hp', 'will', 'status', 'mods'])) return null;
            const to = fingerprintText(raw.to);
            const oid = idText(raw.oid);
            if (!to || !oid || !isCharKey(raw.key)) return null;
            const hp = poolValue(raw.hp), will = poolValue(raw.will);
            const status = raw.status === undefined ? undefined : parseStatus(raw.status);
            const mods = raw.mods === undefined ? undefined : parseMods(raw.mods);
            if (hp === null || will === null || status === null || mods === null) return null;
            if (hp === undefined && will === undefined && status === undefined && mods === undefined) return null;
            return {
                k: 'pcop', to, key: raw.key, oid,
                ...(hp !== undefined ? { hp } : {}),
                ...(will !== undefined ? { will } : {}),
                ...(status !== undefined ? { status } : {}),
                ...(mods !== undefined ? { mods } : {}),
            };
        }
        case 'pc': {
            if (!exactly(raw, ['k', 'key', 'ack', 'trainer', 'mon'])) return null;
            if (!isCharKey(raw.key)) return null;
            const ack = raw.ack === undefined ? undefined : idText(raw.ack);
            if (ack === null) return null;
            const acked = ack ? { ack } : {};
            /* The trainer under `t`, a Pokémon under a slot, never both. */
            if (raw.key === 't') {
                if (raw.mon !== undefined) return null;
                const trainer = parseSlimTrainer(raw.trainer);
                return trainer ? { k: 'pc', key: 't', ...acked, trainer } : null;
            }
            if (raw.trainer !== undefined) return null;
            const mon = parseSlimMon(raw.mon);
            return mon ? { k: 'pc', key: raw.key, ...acked, mon } : null;
        }
        case 'enter': {
            if (!exactly(raw, ['k', 'rid', 'chars'])) return null;
            const rid = idText(raw.rid);
            if (!rid || !Array.isArray(raw.chars) || !raw.chars.length || raw.chars.length > 7) return null;
            const chars: { key: CharKey; bonus: number }[] = [];
            for (const c of raw.chars) {
                if (!isRecord(c) || !exactly(c, ['key', 'bonus']) || !isCharKey(c.key)) return null;
                const bonus = int(c.bonus, LIMITS.MIN_BONUS, LIMITS.MAX_BONUS);
                if (bonus === null || chars.some((x) => x.key === c.key)) return null;
                chars.push({ key: c.key, bonus });
            }
            return { k: 'enter', rid, chars };
        }
        case 'turn': {
            if (!exactly(raw, ['k', 'op', 'id', 'after', 'mv'])) return null;
            const id = idText(raw.id);
            if (!id || !(raw.op === 'pass' || raw.op === 'delay' || raw.op === 'eva' || raw.op === 'clash' || raw.op === 'acc')) return null;
            if (raw.after !== undefined && (raw.op !== 'delay' || !idText(raw.after))) return null;
            /* The move an attack was for, so the GM's tracker marks it used. */
            const mv = raw.mv === undefined ? undefined : cleanText(raw.mv, LIMITS.MAX_NOTE);
            if (raw.mv !== undefined && (raw.op !== 'acc' || !mv)) return null;
            return {
                k: 'turn', op: raw.op, id,
                ...(raw.after !== undefined ? { after: raw.after as string } : {}),
                ...(mv ? { mv } : {}),
            };
        }
        case 'npcs': {
            if (!exactly(raw, ['k', 'ids', 'only'])) return null;
            const ids = idList(raw.ids, LIMITS.MAX_NPCS);
            if (!ids) return null;
            if (raw.only === undefined) return { k: 'npcs', ids };
            if (!Array.isArray(raw.only) || raw.only.length > LIMITS.MAX_NPCS) return null;
            const only: { id: string; to: string[] }[] = [];
            for (const e of raw.only) {
                if (!isRecord(e) || !exactly(e, ['id', 'to'])) return null;
                const id = idText(e.id);
                const to = memberList(e.to);
                if (!id || !to || !ids.includes(id) || only.some((o) => o.id === id)) return null;
                only.push({ id, to });
            }
            return { k: 'npcs', ids, only };
        }
        case 'npc': {
            if (!exactly(raw, ['k', 'id', 'rev', 'base', 'full', 'name', 'to', 'edit', 'order', 't', 'm'])) return null;
            const id = idText(raw.id);
            const rev = int(raw.rev, 1, Number.MAX_SAFE_INTEGER);
            const base = int(raw.base, 0, Number.MAX_SAFE_INTEGER);
            const name = cleanText(raw.name, LIMITS.MAX_NAME * 2) || 'Trainer';
            const to = raw.to === null ? null : memberList(raw.to);
            const edit = memberList(raw.edit);
            const order = slotList(raw.order);
            if (!id || rev === null || base === null || typeof raw.full !== 'boolean') return null;
            if ((raw.to !== null && !to) || !edit || !order) return null;
            const t = raw.t === undefined ? undefined : zText(raw.t);
            const m = raw.m === undefined ? undefined : zMap(raw.m, order);
            if (t === null || m === null) return null;
            /* Whole means the trainer is in it. */
            if (raw.full && t === undefined) return null;
            return {
                k: 'npc', id, rev, base, full: raw.full, name, to, edit, order,
                ...(t !== undefined ? { t } : {}), ...(m !== undefined ? { m } : {}),
            };
        }
        case 'npcset': {
            if (!exactly(raw, ['k', 'id', 'oid', 'order', 't', 'm'])) return null;
            const id = idText(raw.id);
            const oid = idText(raw.oid);
            const order = raw.order === undefined ? undefined : slotList(raw.order);
            const t = raw.t === undefined ? undefined : zText(raw.t);
            const m = raw.m === undefined ? undefined : zMap(raw.m, null);
            if (!id || !oid || order === null || t === null || m === null) return null;
            if (order === undefined && t === undefined && m === undefined) return null;
            return {
                k: 'npcset', id, oid,
                ...(order !== undefined ? { order } : {}),
                ...(t !== undefined ? { t } : {}), ...(m !== undefined ? { m } : {}),
            };
        }
        case 'npcwant': {
            if (!exactly(raw, ['k', 'id'])) return null;
            const id = idText(raw.id);
            return id ? { k: 'npcwant', id } : null;
        }
        case 'gift': {
            if (!exactly(raw, ['k', 'to', 'oid', 'name', 'z'])) return null;
            const to = fingerprintText(raw.to);
            const oid = idText(raw.oid);
            const name = cleanText(raw.name, LIMITS.MAX_NAME * 2) || 'Pokémon';
            const z = zText(raw.z);
            return to && oid && z ? { k: 'gift', to, oid, name, z } : null;
        }
        case 'key': {
            if (!exactly(raw, ['k', 'dh'])) return null;
            return dhText(raw.dh) ? { k: 'key', dh: raw.dh as string } : null;
        }
        case 'move': {
            if (!exactly(raw, ['k', 'dh', 'to'])) return null;
            const to = boxList(raw.to);
            return to && dhText(raw.dh) ? { k: 'move', dh: raw.dh as string, to } : null;
        }
        case 'priv': {
            if (!exactly(raw, ['k', 'dh', 'to', 'x'])) return null;
            const to = boxList(raw.to);
            if (!to || !dhText(raw.dh)) return null;
            if (typeof raw.x !== 'string' || !/^[A-Za-z0-9_-]{40,24000}$/.test(raw.x)) return null;
            return { k: 'priv', dh: raw.dh as string, to, x: raw.x };
        }
        case 'ver': {
            if (!exactly(raw, ['k', 'rev'])) return null;
            const rev = int(raw.rev, 1, 100_000);
            return rev === null ? null : { k: 'ver', rev };
        }
        case 'giftoff': {
            if (!exactly(raw, ['k', 'oid'])) return null;
            const oid = idText(raw.oid);
            return oid ? { k: 'giftoff', oid } : null;
        }
        case 'wsh': {
            if (!exactly(raw, ['k', 'tid', 'set', 'i', 'n', 'z'])) return null;
            const tid = idText(raw.tid), set = idText(raw.set);
            const n = int(raw.n, 1, 8);
            const i = n === null ? null : int(raw.i, 0, n - 1);
            const z = zText(raw.z);
            return tid && set && n !== null && i !== null && z ? { k: 'wsh', tid, set, i, n, z } : null;
        }
        case 'bye': {
            if (!exactly(raw, ['k'])) return null;
            return { k: 'bye' };
        }
        case 'giftr': {
            if (!exactly(raw, ['k', 'oid', 'ok', 'where'])) return null;
            const oid = idText(raw.oid);
            if (!oid || typeof raw.ok !== 'boolean') return null;
            if (raw.where !== 'team' && raw.where !== 'box' && raw.where !== '') return null;
            /* Accepted is somewhere; refused is nowhere. */
            if (raw.ok !== (raw.where !== '')) return null;
            return { k: 'giftr', oid, ok: raw.ok, where: raw.where };
        }
        default:
            return null;
    }
}

/** The inner message, before its signature has been checked.

    Order matters and is not an accident: this parses untrusted JSON, and only
    once it is known to be structurally sound does the caller verify the
    signature over the ORIGINAL string. Parsing first is safe precisely because
    nothing in here trusts what it reads. */
export function parseInner(raw: unknown, expectedAddr: string): Inner | null {
    if (!isRecord(raw)) return null;
    if (!exactly(raw, ['v', 'a', 'f', 'k', 'sid', 's', 'ts', 'b'])) return null;
    if (raw.v !== 1) return null;
    if (raw.a !== expectedAddr) return null;

    const f = fingerprintText(raw.f);
    const sid = idText(raw.sid);
    const s = int(raw.s, 0, Number.MAX_SAFE_INTEGER);
    const ts = int(raw.ts, 0, Number.MAX_SAFE_INTEGER);
    if (!f || !sid || s === null || ts === null) return null;
    /* An uncompressed P-256 point is 65 bytes, 87 base64url characters. The
       range leaves room for nothing but that. */
    if (typeof raw.k !== 'string' || !/^[A-Za-z0-9_-]{80,120}$/.test(raw.k)) return null;

    const b = parseBody(raw.b);
    if (!b) return null;

    return { v: 1, a: raw.a, f, k: raw.k, sid, s, ts, b };
}

/** The `{p,g}` wrapper. Kept separate so the caller still holds `p` as the
    exact string that was signed. */
export function parseSigned(raw: unknown): { p: string; g: string } | null {
    if (!isRecord(raw)) return null;
    if (!exactly(raw, ['p', 'g'])) return null;
    if (typeof raw.p !== 'string' || typeof raw.g !== 'string') return null;
    if (raw.p.length > LIMITS.MAX_WIRE_CHARS) return null;
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(raw.g)) return null;
    return { p: raw.p, g: raw.g };
}

/* The wire format.

   Three layers, outermost first:

     envelope   {v,n,c}          what the relay forwards. Opaque to it.
     signed     {p,g}            p is the inner JSON *as a string*, g its signature
     inner      {v,a,f,k,sid,s,ts,b}

   The middle layer is a string on purpose. Signing the exact bytes that were
   sent, and verifying those same bytes before parsing them, sidesteps every
   canonical-JSON problem there is: no key ordering to agree on, no number
   formatting to match, no reserialisation that might not reproduce the original.

   `k` carries the sender's public key, so a message is self-certifying — the
   receiver checks that `k` hashes to `f`, then that the signature holds under
   `k`. For anything the host publishes, it additionally checks that `f` equals
   the lobby id, which is the host key's fingerprint. */

import type { GmStatus } from '../gm/ailments';
import type { CharKey, SlimMon, SlimTrainer } from './slim';
import type { MegaRules } from '../lib/megaRules';
import type { CombatMods } from '../lib/combatMods';

export const PROTOCOL_VERSION = 1;

/** What this build can read, announced with `ver`. The validator refuses any
    field or kind it does not know, so two pages of different builds drop each
    other's newer messages in silence; this is how each finds out and says so.
    Raise it with every change to a message. A page that never announces one is
    from before 2 (2026-12-22). */
export const WIRE_REV = 2;

/** A roll as it travels. Deliberately smaller than the GM screen's RollEntry:
    the fields a receiver can recompute are recomputed rather than trusted, and
    nothing about how the roll was produced is included — see `hidden` and
    `scripted` in session.ts, neither of which is ever on the wire. */
export interface WireRoll {
    id: string;
    /** `<count>d<sides>`, e.g. `4d6`. */
    label: string;
    vals: number[];
    total: number;
    succ: number | null;
    net: number | null;
    t: number;
    /** Display name of whoever asked for it. */
    who: string;
    /** Optional free-text label — "Insight", "Clash". */
    note?: string;
    /** A flat number added to the faces. Its presence makes this a SUM roll —
        Initiative, 1d6 + Dexterity + Alert — with no successes counted, the
        same rule as the GM screen's RollEntry.bonus. */
    bonus?: number;
    /** Successes the pain penalty strikes off; `net` is what is left. */
    pain?: number;
    /** Successes a move's Low Accuracy strikes off its accuracy roll, on top
        of pain. The pool is rolled in full either way. */
    low?: number;
    /** The successes an accuracy roll needed: its action number this round. */
    need?: number;
    /** Successes over `need` that make it a critical, when not the usual 3
        (High Critical, a crit offset, a move that always crits). Only with
        `need`. */
    crit?: number;
    /** Pushing Fate: one automatic success bought with Will (never more), added after pain
        and Low Accuracy have struck theirs. */
    fate?: number;
    /** Take Your Chances was on: one failed die may be rolled again. */
    tyc?: true;
    /** That reroll, once the GM's page has made it: the die's index and the
        face it had. `vals` already holds the new face. */
    rr?: [number, number];
}

/** The optional extras a roll request can carry, as they travel. */
export interface RollExtras {
    bonus?: number;
    pain?: number;
    low?: number;
    need?: number;
    crit?: number;
    fate?: number;
    tyc?: true;
}

export interface WireMember {
    id: string;
    name: string;
    host: boolean;
    /** Index into PLAYER_COLORS (colors.ts); absent from an older client. */
    color?: number;
}

/** A file on the relay's file store (blobs.ts). The receiver checks the
    reassembled bytes against `sha`, which is why a reference is only ever
    accepted from the GM. */
export interface WireFile {
    id: string;
    sha: string;
    size: number;
    parts: number;
    mime: string;
}

/** A track in the GM's library: a file everyone downloads ahead of time, or a
    YouTube video everyone loads in their own player. */
export interface WireTrack {
    id: string;
    /** Empty while the GM keeps the title to themself, which is the default. */
    title: string;
    kind: 'file' | 'yt';
    file?: WireFile;
    /** An 11-character YouTube video id. */
    yt?: string;
    /** Seconds; 0 while unknown. */
    dur: number;
    /** A file the GM wants every player to have before it is needed. Any
        other file is fetched only once it is on a deck. Absent, never
        false, so a library without one still reads on an older page. */
    pre?: true;
}

/** The two decks the GM mixes: a Background bed and the current Scene. */
export type ChannelId = 'bg' | 'scene';
export const CHANNELS: readonly ChannelId[] = ['bg', 'scene'];

/** One deck, as everyone should be hearing it.

    The position is not sent as "now": it is sent as `pos` seconds at the
    table-clock instant `ref` (clock.ts), so anyone can work out where the
    track is at any moment — a late joiner, or a player whose tab was
    throttled — without asking. A `ref` in the future is a scheduled start,
    which is how everyone begins on the same beat. */
export interface ChannelState {
    track: string | null;
    playing: boolean;
    pos: number;
    ref: number;
    loop: boolean;
    /** The GM's mix for this deck, 0..1. Players scale it by their own. */
    vol: number;
    /** A fade in or out under way, or null. */
    fade: Fade | null;
}

/** A deck's sound sweeping in or out over `ms`, from table-clock time `at`.
    Everyone works out the same volume from the clock, so the whole table
    fades together. A fade-out ends the deck: it `then` pauses where it got
    to, or stops and goes back to the start. */
export interface Fade {
    dir: 'in' | 'out';
    at: number;
    ms: number;
    then: 'pause' | 'stop' | null;
}

/** A shared map image, as shown. */
export interface WireMapImage {
    file: WireFile;
    w: number;
    h: number;
}

/** A piece of the map on show, laid over its picture at (x, y): what changed
    since the picture was sent, cut out of the GM's new picture pixel for
    pixel. Pieces stack in order. */
export interface WireMapPatch {
    file: WireFile;
    x: number;
    y: number;
    w: number;
    h: number;
}

/** One combatant on the turn strip. Players see who and in what order, and
    whose turn it is; the counts ride only on the entries that are a player's
    own character, which is the one thing about the fight they track. */
export interface WireTurnEntry {
    /** The combatant's id in the GM's tracker. */
    id: string;
    name: string;
    /** A Pokédex image file name for a Pokémon, '' for a trainer or a name. */
    img: string;
    /** The member whose character this is, '' for the GM's own. */
    own: string;
    /** Which of their characters (CharKey), '' when `own` is ''. */
    ck: string;
    /** Has had its turn in this pass. */
    done: boolean;
    /** Has no action left this Round, or is out of the fight. */
    out: boolean;
    acted?: number;
    eva?: boolean;
    clash?: boolean;
    /** A player's character only: the moves it used this Round, by name. */
    used?: string[];
}

export interface WireTurns {
    name: string;
    round: number;
    pass: number;
    /** Turns are being kept (the GM pressed Start). */
    run: boolean;
    /** Whose turn it is, or null before the start and once a Round is spent. */
    cur: string | null;
    order: WireTurnEntry[];
}

/** What a player reports about their music, to the GM only. */
export interface TrackLoad {
    id: string;
    /** Whole percent. */
    pct: number;
}

export type Body =
    /** Any member, on connect and every heartbeat. Doubles as presence. */
    | { k: 'hello'; name: string; color?: number }
    /** Host only. Also the liveness signal players watch for. */
    | { k: 'roster'; members: WireMember[] }
    /** Player to host: please roll this. */
    | ({ k: 'request'; rid: string; count: number; sides: number; note?: string } & RollExtras)
    /** Host only. The result, for everyone. A roll already in the feed comes
        again, under the same id, once its Take Your Chances die is rerolled. */
    | { k: 'result'; rid?: string; roll: WireRoll }
    /** Player to host: Take Your Chances on my roll `id`, die `i`. `tyc`:
        it was bought for this roll after the throw, so the roll lacks it. */
    | { k: 'reroll'; id: string; i: number; tyc?: true }
    /** Host only. Recent public rolls, sent to someone who just joined. */
    | { k: 'sync'; rolls: WireRoll[] }
    /** Host only. */
    | { k: 'clear' }
    /** Host only. */
    | { k: 'kick'; id: string }
    /** Host only. The room is locked and this key was not at the table when
        it was: not let in. */
    | { k: 'locked'; id: string }
    /** Host only. The music library everyone prefetches. */
    | { k: 'library'; tracks: WireTrack[] }
    /** Host only. Both decks. Sent on every change and every few seconds. */
    | { k: 'music'; rev: number; bg: ChannelState; scene: ChannelState }
    /** Player to host: what this player can play, and how far off they are. */
    | {
        k: 'mstat';
        unlocked: boolean;
        ready: string[];
        loading: TrackLoad[];
        /** Milliseconds ahead (+) or behind (−) per deck; null when silent. */
        drift: { bg: number | null; scene: number | null };
        /** Decks that should be playing and cannot (buffering, an advert). */
        stall: ChannelId[];
        failed: string[];
    }
    /** Host only. The shared map, or that there is none on show. */
    | { k: 'map'; rev: number; show: boolean; title: string; live: boolean; image: WireMapImage | null }
    /** Host only. The pieces laid over the map on show, whose picture is the
        file `base`: all of them, in order, every time — one that arrives is
        the whole story, for a latecomer too. A page from before pieces
        ignores this and sees the picture as last sent whole. */
    | { k: 'mapp'; rev: number; base: string; patches: WireMapPatch[] }
    /** Host only. The turn strip, or null when no fight is on the table. */
    | { k: 'turns'; rev: number; turns: WireTurns | null }
    /** Host only. The Mega-Evolution rules the GM set (src/lib/megaRules.ts):
        players' cards and character panels Mega Evolve by them. */
    | { k: 'rules'; mega: MegaRules; noPain?: true }
    /** Host only. The GM changed one of `to`'s characters in the fight: the
        HP, Will, status or combat offsets it now has. Values, not steps, so a
        resend is harmless. */
    | { k: 'pcop'; to: string; key: CharKey; oid: string; hp?: number; will?: number; status?: GmStatus; mods?: CombatMods }
    /** Player to host: one of my characters as the GM's copy should have it.
        `ack` is the last `pcop` applied to it, so the host stops resending. */
    | { k: 'pc'; key: CharKey; ack?: string; trainer?: SlimTrainer; mon?: SlimMon }
    /** Player to host: put these characters into the fight; roll each one's
        initiative, 1d6 + bonus. */
    | { k: 'enter'; rid: string; chars: { key: CharKey; bonus: number }[] }
    /** Player to host: my turn is over, I delay it, or I spent an action on an
        attack, an Evasion or a Clash. */
    | { k: 'turn'; op: TurnOp; id: string; after?: string; mv?: string }
    /** Host only. The GM's trainers shared at the table, by id. A player's
        copy of any other is dropped. `only`: the ones for chosen players, and
        who they are — anyone else drops their copy of it. */
    | { k: 'npcs'; ids: string[]; only?: { id: string; to: string[] }[] }
    /** Host only. A shared trainer (npcShare.ts): whole when `full`, else the
        pieces that changed since `base`. `to` is who may see it (null: the
        whole table), `edit` who may change it. Each piece is a zpart: `t` the
        trainer, `m` a team Pokémon by its key in `order`, the six slots. */
    | {
        k: 'npc'; id: string; rev: number; base: number; full: boolean; name: string;
        to: string[] | null; edit: string[]; order: string[]; t?: string; m?: Record<string, string>;
    }
    /** Player to host: my changes to a shared trainer I may edit. */
    | { k: 'npcset'; id: string; oid: string; order?: string[]; t?: string; m?: Record<string, string> }
    /** Player to host: I missed a piece of this one; all of it again, please. */
    | { k: 'npcwant'; id: string }
    /** Host only. The GM gives `to` a wild Pokémon: `z` is its card, packed. */
    | { k: 'gift'; to: string; oid: string; name: string; z: string }
    /** Host only. The GM took a gift back before it was answered. */
    | { k: 'giftoff'; oid: string }
    /** Player to host: what became of a gift. */
    | { k: 'giftr'; oid: string; ok: boolean; where: GiftWhere }
    /** Player to host, after its hello: the public half of this page's ECDH
        pair (crypto.ts), so a new password can be sealed to it alone. A
        message of its own, not a field on `hello`, so an older GM's page
        drops it and still lets the player in. */
    | { k: 'key'; dh: string }
    /** Player to host: their own trainer for the GM's sheet watch (watch.ts),
        deflated and cut into `n` pieces, this one the `i`th of set `set`. */
    | { k: 'wsh'; tid: string; set: string; i: number; n: number; z: string }
    /** Player to host: leaving the table now (Leave), not just gone quiet. */
    | { k: 'bye' }
    /** Host only. The GM changed the password: each member's copy of the new
        one, sealed to their key with the GM's one-off `dh`. Whoever follows
        joins the new room; anyone not listed stays behind with the old one. */
    | { k: 'move'; dh: string; to: { id: string; c: string }[] }
    /** Anyone, once per page of theirs: what this build can read (WIRE_REV). */
    | { k: 'ver'; rev: number }
    /** A message for some of the table alone (private.ts): `x` is its body,
        sealed under a key that `to` carries sealed to each of them. */
    | { k: 'priv'; dh: string; to: { id: string; c: string }[]; x: string };

/** Where an accepted gift went: the team, a PC box, or nowhere (refused, or
    no room anywhere). */
export type GiftWhere = 'team' | 'box' | '';

/** `acc`: an attack rolled. Like an Evasion or a Clash it is an action done:
    the GM screen fills its pip and marks the move (`mv`) used for the Round. */
export type TurnOp = 'pass' | 'delay' | 'eva' | 'clash' | 'acc';

export interface Inner {
    v: number;
    /** Room address — binds this message to one room. */
    a: string;
    /** Sender fingerprint. */
    f: string;
    /** Sender public key, base64url raw. */
    k: string;
    /** Per page load, so a reloaded tab's counter restarting at 0 is not
        mistaken for a replay. */
    sid: string;
    /** Sequence within this session. */
    s: number;
    ts: number;
    b: Body;
}

/* Every bound a hostile message is checked against. Collected here because a
   limit that lives next to the code that enforces it is a limit nobody can
   audit in one pass. */
export const LIMITS = {
    /** Matches the GM screen's own stepper clamps, so a shared table cannot ask
        for a pool the rest of the app would refuse to draw. */
    MIN_COUNT: 1,
    MAX_COUNT: 99,
    MIN_SIDES: 2,
    MAX_SIDES: 1000,

    MAX_NAME: 24,
    MAX_NOTE: 60,
    MAX_MEMBERS: 16,
    MAX_SYNC: 30,
    /** Initiative's flat bonus: Dexterity + Alert plus a hand modifier. */
    MIN_BONUS: -99,
    MAX_BONUS: 99,
    MAX_PAIN: 5,
    /* The dataset's largest Low Accuracy is 5. */
    MAX_LOW: 5,
    /** Pushing Fate on one roll: one success at most. */
    MAX_FATE: 1,
    MAX_NEED: 5,
    /** The usual critical margin, the most a roll may say it needs. */
    MAX_CRIT: 3,

    /** Kept below the relay's own 32 KB ceiling. */
    MAX_WIRE_CHARS: 24 * 1024,

    /** How far a sender's clock may be out before its messages are ignored.
        Also the window outside which a captured message stops being replayable. */
    CLOCK_SKEW_MS: 5 * 60 * 1000,
    /** How far out a computer's own clock may be and still be corrected by the
        relay's (clock.ts `wall`): any time zone set wrong, and no more. */
    MAX_CLOCK_FIX_MS: 26 * 60 * 60 * 1000,

    /** Roll history kept on screen. Mirrors the GM screen's HISTORY_LIMIT. */
    HISTORY: 30,

    MAX_TRACKS: 40,
    MAX_TITLE: 60,
    /** Matches blobs.ts: 64 parts of 1 000 000 bytes. */
    MAX_FILE_BYTES: 64_000_000,
    MAX_PARTS: 64,
    /** Ten hours: longer than any track or session needs. */
    MAX_SECONDS: 36_000,
    MAX_FADE_MS: 10_000,
    /** The largest map image side, in pixels. */
    MAX_MAP_SIDE: 8192,
    /** ...and its area. A side alone let through a picture of 67 million
        pixels, a quarter of a gigabyte once a phone has unpacked it. The
        Map Maker draws at most 36 million (playerView.ts). */
    MAX_MAP_AREA: 40_000_000,
    /** The pieces laid over one picture, all together, in pictures: each is
        unpacked and held on its own. The Map Maker sends the map whole again
        past 2 (tableLive.ts). */
    MAX_PATCH_PICTURES: 4,
    /** Pieces over one picture before the GM's page sends it whole again. */
    MAX_MAP_PATCHES: 48,
    /** Combatants on the turn strip. */
    MAX_TURNS: 60,
    MAX_ROUND: 999,
    /** Moves marked used in a Round, per combatant: more than any Pokémon
        knows (Insight + 2 tops out well under it). */
    MAX_USED_MOVES: 16,
    /** Trainers the GM may share at once, and gifts waiting for an answer. */
    MAX_NPCS: 8,
    MAX_GIFTS: 6,
    /** Slots on a team. */
    TEAM_SLOTS: 6,
} as const;

/** The types a shared file may carry, and the only ones a downloaded file is
    given in this browser. Pictures are raster only: an SVG is a document that
    runs its scripts when it is opened in a tab of its own ("Open image in new
    tab" on the map), and a blob made from it has this page's origin — so a
    hostile GM could read everything the site keeps in a player's browser. */
export const FILE_MIME_RE = /^(image\/(png|jpeg|webp|gif|avif)|(audio|video)\/[a-z0-9.+-]{1,40}|application\/octet-stream)$/;

/** How often everyone announces themselves, and how long the host waits before
    treating a silent member as gone. Three missed beats, so one dropped packet
    does not empty the roster. */
export const HEARTBEAT_MS = 25_000;
export const PRESENCE_TIMEOUT_MS = 80_000;

export function randomId(bytes = 9): string {
    const raw = crypto.getRandomValues(new Uint8Array(bytes));
    let s = '';
    for (const b of raw) s += b.toString(16).padStart(2, '0');
    return s;
}

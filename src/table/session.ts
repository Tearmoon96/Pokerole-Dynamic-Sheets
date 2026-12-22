/* The rolling table: who is here, what was rolled, and who is allowed to say so.

   Every security decision on the client side lives in this file, so that the
   transport underneath it can be swapped without any of them moving.

   The shape of the thing:

     - The HOST is the only member who rolls dice. Players send a request; the
       host validates it, rolls, and publishes the result. A player cannot
       fabricate a result because the lobby id is the host's public key
       fingerprint, so `f === lobbyId` is a check anyone can make from the id
       they typed into the join box.

     - Inbound messages are decrypted, parsed, key-checked, signature-checked,
       clock-checked and replay-checked BEFORE anything reaches the UI. The
       order matters and is spelled out at `receive` below.

     - The store follows the same pattern as the GM screen's: a mutable state
       object plus a version counter, read through useSyncExternalStore. */

import { savedColor } from './colors';
import { CRIT_MARGIN } from '../gm/constants';
import { canReroll, face, netOf, roll } from '../gm/dice';
import { boxOpen, boxSeal, deriveRoom, exportDhPublic, fingerprint, generateDhKeys, seal, sign, unseal, verify } from './crypto';
import { openPrivate, sealPrivate } from './private';
import type { RoomSecrets } from './crypto';
import { formatLobbyId, fromB64u, generatePassword, normaliseLobbyId, toB64u, utf8 } from './encoding';
import type { Bytes } from './encoding';
import {
    createHostIdentity, forgetMemberIdentity, hasMemberIdentity, hostRoomAddr, loadHostIdentity, memberIdentity,
    rememberHostRoom,
} from './identity';
import type { Identity } from './identity';
import { HEARTBEAT_MS, LIMITS, PRESENCE_TIMEOUT_MS, PROTOCOL_VERSION, WIRE_REV, randomId } from './protocol';
import type { Body, Inner, RollExtras, WireMember, WireRoll } from './protocol';
import type { CharKey } from './slim';
import { roomUrl } from './relay';
import { fabricateD6, fabricateTotal } from './scripted';
import { RelayTransport } from './transport';
import { BlobChannel } from './blobs';
import { ServerClock } from './clock';
import { hostUploadKey } from './identity';
import type { TableApi } from './link';
import { MapShare } from './mapShare';
import { CombatShare } from './combatShare';
import { NpcShare } from './npcShare';
import { SheetWatch, forgetWatch } from './watch';
import { Porter, dropFromMoved, loadMoved, rememberMove, saveMoved } from './porter';
import { RULES_KEY, readGmMegaRules, writeTableMegaRules } from '../lib/megaRules';
import { PAIN_OFF_KEY, painRuleOff, readGmPainOff, writeGmPainOff, writeTablePainOff } from '../lib/pain';
import { MusicController } from './music/music';
import type { TransportStatus } from './transport';
import { TabLock } from './tabLock';
import { cleanText, parseInner, parseRoll, parseSigned, safeParse } from './validate';

/** A roll as this browser holds it. `hidden` is set only on the host's own
    machine, for a roll that was never published — it is not a wire field and
    there is nothing for a patched client elsewhere to reveal. */
export interface LocalRoll extends WireRoll {
    hidden?: boolean;
    /** When this browser got it live (not from a history sync): the feed
        lights a fresh roll up for a moment. Local time, never sent. */
    seenAt?: number;
    /** On the GM's page: whose roll it is, by the key that asked for it. A
        name can pass to somebody else once its owner has left; this cannot.
        Kept with the feed, never sent. */
    by?: string;
}

export interface PendingRoll {
    rid: string;
    label: string;
    at: number;
}

/** `elsewhere`: another tab of this browser took the table (tabLock.ts). */
export type Phase = 'setup' | 'joining' | 'live' | 'elsewhere';

/** A roll set up from a character sheet and waiting for the Roll button. The
    player may still change the dice (or the bonus) for a modifier first. */
export interface PreparedRoll {
    extras: RollExtras;
    /** Reported to the GM screen's tracker when it is rolled: an attack, or
        an Evasion or Clash, which also spends an action. */
    quick: { op: 'acc' | 'eva' | 'clash'; id: string; move?: string } | null;
    /** Initiative into the fight on the table: the GM rolls 1d6 + the bonus. */
    enter: { trainerId: string; key: CharKey; slot: number | null } | null;
    /** Whose Will the buttons beside Roll spend (Pushing Fate, Take Your
        Chances): the character, the Will it had when the roll was set up —
        for a sheet that never stored one — and its Round (lib/willRound.ts).
        Absent for an initiative, which takes neither. A damage roll has it
        with `dmg`: Take Your Chances, never Pushing Fate. Its pain is read
        again from the sheet when Roll is pressed (RollControls). */
    will?: RollWill | null;
}

/** Whose roll it is, for the Will buttons and the pain read at the throw. */
export interface RollWill {
    trainerId: string;
    token: string;
    /** The Will it had when the roll was set up, for a sheet that never stored one. */
    have: number;
    /** Its key and Round in lib/willRound.ts. */
    key: string;
    stamp: string;
    /** A damage roll: no Pushing Fate. */
    dmg?: boolean;
}

export interface TableState {
    phase: Phase;
    /** Connection to the relay, not presence of the GM. */
    status: TransportStatus;
    statusDetail: string;
    /** Reconnecting: when the next try is due (epoch ms), else 0. */
    retryAt: number;
    /** Times the line has dropped since this page joined. */
    drops: number;
    /** Fatal, shown on the join screen. */
    error: string;
    /** Transient, plain text. Never HTML — see the note on notices below. */
    notice: string;

    lobbyId: string;
    password: string;
    myId: string;
    myName: string;
    isHost: boolean;

    members: WireMember[];
    rolls: LocalRoll[];
    pending: PendingRoll[];
    /** False when the GM has gone quiet: the table waits rather than rolls. */
    hostOnline: boolean;
    /** Joining: connected, and waiting for the GM's page to answer. */
    joinWait: boolean;
    /** Members whose page is from an older build than this one, and so misses
        some of what is sent (protocol.ts `WIRE_REV`). The GM's page only. */
    oldPages: string[];
    /** Between this page and the GM's, the one that has to be reloaded. */
    oldBuild: '' | 'mine' | 'gm';

    /* Roll controls. */
    count: number;
    sides: number;
    note: string;
    prep: PreparedRoll | null;
    /** This player's last roll from a character's sheet, once it is back:
        Take Your Chances is bought for it after the throw. Local only. */
    lastOwn: { id: string; will: RollWill } | null;
    /** The roll Take Your Chances was just bought for: its failed dice are
        buttons here before the GM's page has heard of it. Local only. */
    tycArmed: string | null;
    /** Pain Penalization is off for the whole table: the GM's switch, and
        for a player what the GM's page last said. */
    painOff: boolean;
    /** The feed shows a pool's successes before its other dice, as the GM
        screen's Dice panel can. The GM's and each player's own choice:
        display only, this browser only, never sent. */
    successesFirst: boolean;

    /* Host-only controls. Meaningless for a player and never sent. */
    /** The room is locked: only those at the table when it was locked can
        come back. */
    locked: boolean;
    /** Lock and unlock wait this long after a change (epoch ms). */
    lockBusyUntil: number;
    /** Changing the password: the table is moving to its new room. */
    moving: boolean;
    /** Removed by the GM and not let back in: kept out whatever they send. */
    removed: { id: string; name: string }[];
    hideMyRolls: boolean;
    scripted: boolean;
    scriptSuccesses: number;
    scriptTotal: number;
}

function initialState(): TableState {
    return {
        /* A saved session is restored on load, so showing the join form first
           would be a flash of the wrong screen on every refresh. */
        phase: hasSavedSession() ? 'joining' : 'setup',
        status: 'offline',
        statusDetail: '',
        retryAt: 0,
        drops: 0,
        error: '',
        notice: '',
        lobbyId: '',
        password: '',
        myId: '',
        myName: '',
        isHost: false,
        members: [],
        rolls: [],
        pending: [],
        hostOnline: false,
        joinWait: false,
        oldPages: [],
        oldBuild: '',
        count: 4,
        sides: 6,
        note: '',
        /* GMs hide their rolls far more often than not, so that is the state the
           checkbox starts in. Making it opt-in would mean the first roll of
           every session leaks by accident. */
        prep: null,
        lastOwn: null,
        tycArmed: null,
        painOff: painRuleOff(),
        locked: false,
        lockBusyUntil: 0,
        moving: false,
        removed: [],
        hideMyRolls: true,
        scripted: false,
        successesFirst: readFlag(SORT_KEY),
        scriptSuccesses: 2,
        scriptTotal: 10,
    };
}

/* The lobby the browser is currently sitting at, so a refresh does not mean
   retyping a 32-character password. This does put the password in localStorage:
   the alternative is a table that falls apart every time the GM reloads, and
   the same profile already holds the signing keys in IndexedDB, so it changes
   nothing about who can take over a session with access to the machine.
   "Leave table" clears it. */
const SESSION_KEY = 'pokerole_table_session';

/* How long a player's join waits for the GM's page to answer. The GM answers
   a hello at once, from its message handler, so this only has to cover the
   socket opening and a slow phone. */
const JOIN_WAIT_MS = 15_000;

interface SavedSession {
    lobbyId: string;
    password: string;
    name: string;
    /** The GM answered on these credentials, so a reload may rejoin without
        asking again — the GM may well be away when it does. */
    ok?: boolean;
}

function saveSession(s: SavedSession): void {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

function loadSession(): SavedSession | null {
    try {
        const raw = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
        if (!raw || typeof raw !== 'object') return null;
        const lobbyId = normaliseLobbyId(String(raw.lobbyId || ''));
        const password = String(raw.password || '');
        const name = cleanText(raw.name, LIMITS.MAX_NAME);
        if (lobbyId.length !== 16 || !password || !name) return null;
        return { lobbyId, password, name, ok: raw.ok === true };
    } catch {
        return null;
    }
}

/** The table an invite link names (`?lobby=`), if any. */
function linkedLobby(): string | null {
    try {
        const id = normaliseLobbyId(new URLSearchParams(location.search).get('lobby') || '');
        return id.length === 16 ? id : null;
    } catch {
        return null;
    }
}

/** The saved session to rejoin on load — unless the page was opened from an
    invite to a DIFFERENT table. Yesterday's session would otherwise win over
    today's link and drop the player into an empty old room; the link's table
    gets the join form instead (the password is never in a link). */
function sessionToRestore(): SavedSession | null {
    const saved = loadSession();
    if (!saved) return null;
    const linked = linkedLobby();
    return linked && linked !== saved.lobbyId ? null : saved;
}

function hasSavedSession(): boolean {
    return sessionToRestore() !== null;
}

/** The name this browser last sat at a table with, to fill the join form. */
export function lastTableName(): string {
    return loadSession()?.name ?? '';
}

function clearSession(): void {
    try { localStorage.removeItem(SESSION_KEY); } catch { /* nothing to do */ }
}

/* The GM's own feed. Players get theirs back from the GM, but the GM's page
   is the one copy there is — its hidden rolls exist nowhere else — so it is
   kept for the table being hosted, and a reload, or the table moving to
   another tab (tabLock.ts), starts with it. One table's at a time. */
const FEED_KEY = 'pokerole_table_feed';

function saveFeed(lobbyId: string, rolls: LocalRoll[]): void {
    const kept = rolls.map((r) => ({
        ...stripLocal(r), ...(r.hidden ? { hidden: true } : {}), ...(r.by ? { by: r.by } : {}),
    }));
    try { localStorage.setItem(FEED_KEY, JSON.stringify({ lobbyId, rolls: kept })); } catch { /* full, or private mode */ }
}

function loadFeed(lobbyId: string): LocalRoll[] {
    try {
        const raw = JSON.parse(localStorage.getItem(FEED_KEY) || 'null');
        if (!raw || raw.lobbyId !== lobbyId || !Array.isArray(raw.rolls)) return [];
        const out: LocalRoll[] = [];
        for (const r of raw.rolls.slice(0, LIMITS.HISTORY)) {
            if (!r || typeof r !== 'object') continue;
            const { hidden, by, ...wire } = r as Record<string, unknown>;
            const roll = parseRoll(wire);
            if (!roll) continue;
            out.push({
                ...roll, ...(hidden === true ? { hidden: true } : {}),
                ...(typeof by === 'string' && /^[A-Z2-7]{16}$/.test(by) ? { by } : {}),
            });
        }
        return out;
    } catch {
        return [];
    }
}

function forgetFeed(): void {
    try { localStorage.removeItem(FEED_KEY); } catch { /* nothing to do */ }
}

/* The locked room. The GM keeps who was at the table when it was locked —
   their key fingerprints — so a reload of the GM's page keeps it locked and
   keeps letting the same people back. One table's at a time, as the feed. */
const LOCK_KEY = 'pokerole_table_lock';
/** A lock or an unlock, then nothing for this long: no spamming it. */
const LOCK_GAP_MS = 3000;
/** Refusals to people knocking on a locked room: at most one this often. */
const REFUSE_GAP_MS = 1500;

function saveLock(lobbyId: string, ids: Set<string> | null): void {
    try {
        if (ids) localStorage.setItem(LOCK_KEY, JSON.stringify({ lobbyId, ids: [...ids] }));
        else localStorage.removeItem(LOCK_KEY);
    } catch { /* full, or private mode */ }
}

function loadLock(lobbyId: string): Set<string> | null {
    try {
        const raw = JSON.parse(localStorage.getItem(LOCK_KEY) || 'null');
        if (!raw || raw.lobbyId !== lobbyId || !Array.isArray(raw.ids)) return null;
        return new Set(raw.ids.filter((id: unknown) => typeof id === 'string').slice(0, LIMITS.MAX_MEMBERS));
    } catch {
        return null;
    }
}

/* Who the GM removed. A kick used to be undone by the page it was sent to
   simply saying hello again — an honest page leaves, an altered one does not
   have to — and "Lock & change password" then carried that person along with
   everyone else on the roster. So a removed key stays removed, on this table,
   until the GM lets it back; kept like the lock, so a GM reload keeps it. */
const REMOVED_KEY = 'pokerole_table_removed';
const MAX_REMOVED = 64;

function saveRemoved(lobbyId: string, removed: Map<string, string>): void {
    try {
        if (removed.size) localStorage.setItem(REMOVED_KEY, JSON.stringify({ lobbyId, list: [...removed] }));
        else localStorage.removeItem(REMOVED_KEY);
    } catch { /* full, or private mode */ }
}

function loadRemoved(lobbyId: string): Map<string, string> {
    const out = new Map<string, string>();
    try {
        const raw = JSON.parse(localStorage.getItem(REMOVED_KEY) || 'null');
        if (!raw || raw.lobbyId !== lobbyId || !Array.isArray(raw.list)) return out;
        for (const e of raw.list.slice(-MAX_REMOVED)) {
            if (Array.isArray(e) && typeof e[0] === 'string' && /^[A-Z2-7]{16}$/.test(e[0])) {
                out.set(e[0], cleanText(e[1], LIMITS.MAX_NAME) || 'Someone');
            }
        }
    } catch { /* unreadable: nobody removed */ }
    return out;
}

/* The replay record (`seen`) outlives a reload, a rejoin and the table moving
   to another tab. Kept in memory only, it started empty each time, and for the
   five minutes a message's timestamp stays acceptable the relay — or anyone
   who had recorded the traffic — could send the GM's kick or a roll round
   again. Written on every heartbeat too, so a page that crashed forgets half
   a minute and not the evening. Messages are dated by the relay's clock
   (clock.ts `wall`), and a relay that lied about it could reach back as far as
   that correction goes, so the record is kept as long as that. */
const SEEN_KEY = 'pokerole_table_seen';
const SEEN_KEEP_MS = LIMITS.MAX_CLOCK_FIX_MS + LIMITS.CLOCK_SKEW_MS;

type Seen = Map<string, Map<string, number>>;

function saveSeen(lobbyId: string, seen: Seen): void {
    const list = [...seen].map(([f, sids]) => [f, [...sids]]);
    try { localStorage.setItem(SEEN_KEY, JSON.stringify({ lobbyId, at: Date.now(), seen: list })); } catch { /* full, or private mode */ }
}

function loadSeen(lobbyId: string): Seen {
    const out: Seen = new Map();
    try {
        const raw = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null');
        if (!raw || raw.lobbyId !== lobbyId || !Array.isArray(raw.seen)) return out;
        if (typeof raw.at !== 'number' || Math.abs(Date.now() - raw.at) > SEEN_KEEP_MS) return out;
        for (const entry of raw.seen.slice(-SEEN_SENDERS)) {
            if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !Array.isArray(entry[1])) continue;
            const sids = new Map<string, number>();
            for (const pair of entry[1].slice(-SEEN_SIDS)) {
                if (Array.isArray(pair) && typeof pair[0] === 'string' && Number.isInteger(pair[1])) sids.set(pair[0], pair[1]);
            }
            if (sids.size) out.set(entry[0], sids);
        }
    } catch { /* unreadable: start empty, as before */ }
    return out;
}

type Listener = () => void;

export class TableStore {
    private listeners = new Set<Listener>();
    private version = 0;
    state: TableState = initialState();

    subscribe = (cb: Listener): (() => void) => {
        this.listeners.add(cb);
        return () => { this.listeners.delete(cb); };
    };

    getSnapshot = (): number => this.version;

    update(mutate: (s: TableState) => void): void {
        const next = { ...this.state };
        mutate(next);
        this.state = next;
        this.version++;
        this.listeners.forEach((l) => l());
    }
}

/** Token bucket: five rolls in hand, one back every two seconds. Enough that a
    player never notices it, low enough that a script cannot fill the feed. */
interface Bucket { tokens: number; last: number }
const BUCKET_MAX = 5;
const BUCKET_REFILL_MS = 2000;

/* Everything else players send that makes the GM's page work — sheets, turn
   moves, music reports — shares one allowance on the host: far above what a
   table of real people sends (a few a second at a fight's start), and low
   enough that a flood, from any number of keys, leaves the GM's page usable
   and the GM screen's saved board alone. */
const OP_BURST = 80;
const OP_PER_SECOND = 12;

/* The host's replies that go to the whole table, paced: a roster at most once
   a second, and the welcome a newcomer gets (history, map, music, the fight)
   at most once every few seconds, covering everyone who arrived meanwhile.
   A newcomer after a quiet spell still gets both at once. */
const ROSTER_GAP_MS = 1000;
const GREET_GAP_MS = 3000;

/* The replay check remembers this many sessions per sender and this many
   senders; see `fresh`. */
const SEEN_SIDS = 32;
const SEEN_SENDERS = 64;

/** A name stays its owner's this long after their last roll in the feed,
    though they left: someone who took it at once would have the two of them
    read as one there. Short, because a player back from another device is a
    new key too. */
const NAME_HOLD_MS = 30 * 60 * 1000;

/** The GM's page says which build it is in its first message to a newcomer;
    this long without hearing it is a page from before it could. Generous: that
    page may be a hidden tab, whose timers run once a minute. */
const HOST_VER_MS = 90_000;
/** A player's page says it right after its hello. */
const PLAYER_VER_MS = 30_000;

/** Two names that read the same are the same name at the table. */
function nameKey(name: string): string {
    return name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/* What this browser itself may send. The relay closes a socket that sends
   more than 40 frames in 10 seconds — for good, since reconnecting into the
   same flood would only repeat it — and the clock pings come out of the same
   allowance. So messages leave through one queue, at most 12 in a burst and
   two a second after that: the most any 10 seconds can then hold is 12 + 20,
   plus the clock's pings (at most 4 while it settles) and the keepalive, which
   stays under 40 with room to spare. The queue also keeps them in sequence
   order: signing is asynchronous, and two messages overtaking each other on
   the way out would have the later one rejected as a replay. */
const SEND_BURST = 12;
/** The relay's own ceiling on a frame (worker/src/index.ts), less a margin. */
const RELAY_FRAME_CHARS = 32 * 1024 - 512;
const SEND_PER_SECOND = 2;

export class TableSession {
    readonly store = new TableStore();

    private transport: RelayTransport | null = null;
    private room: RoomSecrets | null = null;
    private identity: Identity | null = null;

    /* Fresh with every join (begin), alongside the counter going back to zero,
       so a session starting again is not mistaken for a replay of the old one.
       It used to be fresh only per page load: a player removed by the GM, or
       who left, and joined again without reloading kept the old sid with a
       counter back at 1, and the GM dropped everything they sent as replays —
       they saw the table but could not roll. */
    private sid = randomId(6);
    private seq = 0;
    /** sender -> their session ids, least recently heard first -> the last
        sequence number taken from each. */
    private seen: Seen = new Map();
    /** Player: the session id the GM's page last spoke with. A new one means
        that page started again — see dispatch. */
    private hostSid = '';

    /** This tab's hold on the table, and whether it was at it when another
        tab took it — then taking it back needs no GM to answer first. */
    private tabLock = new TabLock();
    private wasLive = false;

    /* Host-side bookkeeping. Empty on a player. */
    private names = new Map<string, string>();
    /** member -> their colour (colors.ts), as their hello said. */
    private colors = new Map<string, number>();
    private lastSeenAt = new Map<string, number>();
    /* memberId -> the page-load id we last sent history to. Keyed by session
       rather than by member so a player who reloads gets the feed back, while
       a heartbeat from someone already sitting there does not resend it. */
    private greeted = new Map<string, string>();
    /** `<member>:<request id>`: one player's ids say nothing of another's. */
    private handledRids = new Set<string>();
    /** The build each member's page announced, and when each first came: one
        that never says is from before there was anything to say. */
    private builds = new Map<string, number>();
    private firstHeard = new Map<string, number>();
    private buckets = new Map<string, Bucket>();
    private ops: Bucket = { tokens: OP_BURST, last: 0 };
    private rosterAt = 0;
    private rosterTimer: number | null = null;
    private greetAt = 0;
    private greetTimer: number | null = null;
    private fullNoticeAt = 0;
    /** Locked: who may come back. Null while the room is open. */
    private allowed: Set<string> | null = null;
    private refusedAt = 0;
    private refusedNoticeAt = 0;
    /** Removed by the GM: key fingerprint -> the name they went by. */
    private removed = new Map<string, string>();
    private lockTimer: number | null = null;

    /* Requests made while the socket was down. Held as bodies, not as sealed
       envelopes, because they are re-signed with a fresh sequence and timestamp
       on the way out — an old signature would fall outside the replay window by
       the time the GM came back. */
    private queue: Body[] = [];

    /* A player's own requests from a character's sheet: request id -> whose
       roll it is, until the result comes back and becomes `lastOwn`. */
    private ridWill = new Map<string, RollWill>();

    /* A new password reaches each member sealed to them alone (crypto.ts).
       A player's page makes its ECDH pair on every join and announces the
       public half after its hello; the GM's keeps them by member, and keeps a
       door open on every room it left (porter.ts). */
    private dh: CryptoKeyPair | null = null;
    private dhPub = '';
    /** The GM's page session the key was last announced to. */
    private keySentFor: string | null = null;
    private dhKeys = new Map<string, string>();
    /** Player: the GM's page's own half, from the first thing it sealed here. */
    private hostDh = '';
    private hostBuild = 0;
    private hostSince = 0;
    /** Shared trainers and sealed messages are handled one at a time, in the
        order they came: opening one takes a moment, and the next must not
        overtake it. */
    private inTurn: Promise<unknown> = Promise.resolve();
    private porters: Porter[] = [];
    private following = false;

    private heartbeat: number | null = null;
    private hostSeenAt = 0;

    /* A player's join waits here until the lobby's GM answers. */
    private verifying: { lobbyId: string; password: string; name: string; known: boolean } | null = null;
    private verifyTimer: number | null = null;

    private outbox: Promise<unknown> = Promise.resolve();
    private sendTokens = SEND_BURST;
    private sendTokensAt = 0;

    /* The shared map and the music. They reach the table only through this. */
    private files: BlobChannel | null = null;
    readonly clock = new ServerClock((frame) => this.transport?.send(frame) ?? false);
    private api: TableApi = {
        clock: this.clock,
        publish: (body) => this.publish(body),
        publishTo: (ids, body) => this.publishTo(ids, body),
        hasKey: (id) => (this.store.state.isHost ? this.dhKeys.has(id) : !!this.hostDh && id === this.store.state.lobbyId),
        notify: (text) => this.notify(text),
        files: () => this.files,
        isHost: () => this.store.state.isHost,
        lobbyId: () => this.store.state.lobbyId,
        members: () => this.store.state.members,
        myId: () => this.store.state.myId,
        changed: () => this.store.update(() => { /* a feature's view moved */ }),
    };
    readonly map = new MapShare(this.api);
    readonly music = new MusicController(this.api);
    readonly combat = new CombatShare(this.api);
    readonly npcs = new NpcShare(this.api);
    readonly watch = new SheetWatch(this.api, {
        strip: () => this.combat.view.turns,
        boundTrainer: () => this.combat.view.trainerId,
        recentOps: (member) => this.combat.recentOps(member),
    });

    /* ------------------------------------------------------------- joining */

    /** Creates a lobby. The id is the fingerprint of the keypair generated here,
        which is what lets every other client verify the host from the id alone. */
    async createLobby(rawName: string): Promise<void> {
        const name = cleanText(rawName, LIMITS.MAX_NAME);
        if (!name) { this.fail('Choose a name first.'); return; }

        this.store.update((s) => { s.phase = 'joining'; s.error = ''; });
        try {
            const identity = await createHostIdentity();
            const password = generatePassword();
            await this.begin(identity, identity.id, password, name, true, true);
        } catch (e) {
            this.fail('Could not create the lobby: ' + describe(e));
        }
    }

    /** Joins an existing lobby — or rejoins one this browser hosts, which is how
        a GM who reloaded gets their authority back without anyone re-pinning. */
    async joinLobby(rawId: string, password: string, rawName: string, saved: SavedSession | null = null): Promise<void> {
        const lobbyId = normaliseLobbyId(rawId);
        const name = cleanText(rawName, LIMITS.MAX_NAME);

        if (lobbyId.length !== 16) { this.fail('That lobby id is not 16 characters.'); return; }
        if (!password) { this.fail('Enter the lobby password.'); return; }
        if (!name) { this.fail('Choose a name first.'); return; }

        this.store.update((s) => { s.phase = 'joining'; s.error = ''; });
        try {
            const host = await loadHostIdentity(lobbyId);
            const known = host !== null || await hasMemberIdentity(lobbyId);
            const identity = host ?? await memberIdentity(lobbyId);
            /* A GM's saved session holds the password the table was made
               with; a player's is trusted once the GM has answered on it. */
            const trusted = !!saved && (host !== null || saved.ok === true);
            await this.begin(identity, lobbyId, password, name, host !== null, trusted, known);
        } catch (e) {
            this.fail('Could not join: ' + describe(e));
        }
    }

    /** Rejoins whatever table this browser was last at. Called once on load. */
    private restored = false;

    async restore(): Promise<boolean> {
        if (this.restored) return true;
        this.restored = true;
        const saved = sessionToRestore();
        if (!saved) {
            this.store.update((s) => { s.phase = 'setup'; });
            return false;
        }
        await this.joinLobby(saved.lobbyId, saved.password, saved.name, saved);
        return true;
    }

    /** `trusted`: the credentials are known good (a table just made, a saved
        session the GM answered on), so nothing waits for the GM. Otherwise
        a player is let in only once the lobby's GM answers, and a GM only
        with the password the table was made with.

        The relay cannot check either: it sees a room address derived from
        the id and the password together, and any address is a room. A
        wrong id or a wrong password is simply an EMPTY room, so the only
        proof a table exists is its GM's signed answer — the GM's key is
        what the lobby id names, and the room key is what the password makes. */
    private async begin(
        identity: Identity, lobbyId: string, password: string, name: string, isHost: boolean,
        trusted: boolean, known = true,
    ): Promise<void> {
        /* A rejoin, or StrictMode mounting the effect twice: never leave the
           previous socket and heartbeat running alongside the new ones. */
        this.teardown();

        const room = await deriveRoom(lobbyId, password);
        const dh = await generateDhKeys();
        const dhPub = await exportDhPublic(dh);
        if (isHost) {
            const addr = await hostRoomAddr(lobbyId);
            if (addr && addr !== room.addr) {
                this.fail('That is not this table\u2019s password.');
                return;
            }
            /* A table made before the address was kept learns it from its
               saved session, never from a password typed into the form. */
            if (!addr && trusted) await rememberHostRoom(lobbyId, room.addr);
        }
        const uploadKey = isHost ? await hostUploadKey(lobbyId) : null;
        /* Before anything starts: any other tab of this browser at this
           table stands down first (tabLock.ts). Nothing from here waits on
           anything until the socket is started, so a tab that loses the
           table later is one that has wholly begun, and teardown stops all
           of it. */
        await this.tabLock.take(lobbyId, () => this.movedAway());
        this.room = room;
        this.identity = identity;
        this.files = new BlobChannel(this.room.key, this.room.addr, uploadKey);
        this.sid = randomId(6);
        this.seq = 0;
        this.seen = loadSeen(lobbyId);
        this.hostSid = '';
        this.queue = [];
        this.hostSeenAt = isHost ? Date.now() : 0;

        this.names.clear();
        this.lastSeenAt.clear();
        this.greeted.clear();
        this.handledRids.clear();
        this.builds.clear();
        this.firstHeard.clear();
        this.hostDh = '';
        this.hostBuild = this.hostSince = 0;
        this.buckets.clear();
        this.ops = { tokens: OP_BURST, last: Date.now() };
        this.rosterAt = this.greetAt = 0;
        this.colors.clear();
        if (isHost) {
            this.names.set(identity.id, name);
            this.colors.set(identity.id, savedColor());
        }
        this.allowed = isHost ? loadLock(lobbyId) : null;
        this.removed = isHost ? loadRemoved(lobbyId) : new Map();

        const wait = !isHost && !trusted;
        if (wait) {
            this.verifying = { lobbyId, password, name, known };
            this.verifyTimer = window.setTimeout(() => this.noTable(), JOIN_WAIT_MS);
        } else {
            saveSession({ lobbyId, password, name, ok: true });
        }

        this.store.update((s) => {
            s.phase = wait ? 'joining' : 'live';
            s.joinWait = wait;
            s.lobbyId = lobbyId;
            s.password = password;
            s.myId = identity.id;
            s.myName = name;
            s.isHost = isHost;
            s.painOff = isHost ? readGmPainOff() : painRuleOff();
            s.members = isHost ? [{ id: identity.id, name, host: true }] : [];
            s.rolls = isHost ? loadFeed(lobbyId) : [];
            s.pending = [];
            s.hostOnline = isHost;
            s.locked = this.allowed !== null;
            s.removed = [...this.removed].map(([id, name]) => ({ id, name }));
            s.oldPages = [];
            s.oldBuild = '';
            s.drops = 0;
            s.retryAt = 0;
            s.error = '';
        });

        this.dh = dh;
        this.dhPub = dhPub;
        this.keySentFor = null;
        this.dhKeys.clear();
        if (isHost) this.openDoors(identity, lobbyId);
        this.transport = new RelayTransport(roomUrl(this.room.addr, isHost ? 'gm' : 'pl'), {
            onMessage: (text) => { void this.receive(text); },
            onStatus: (status, detail) => this.onStatus(status, detail),
            onClock: (text) => this.clock.onFrame(text),
            onRetry: (at) => { if (this.store.state.retryAt !== at) this.store.update((s) => { s.retryAt = at; }); },
        });
        this.transport.start();
        this.combat.begin(isHost, lobbyId);
        this.npcs.begin(isHost, lobbyId);
        this.watch.begin(isHost, lobbyId);
        if (isHost) window.addEventListener('storage', this.onRulesSaved);

        this.heartbeat = window.setInterval(() => this.tick(), HEARTBEAT_MS);
        window.addEventListener('pagehide', this.keepSeen);

        /* The GM takes the room's file store before anything is uploaded to it;
           both features start once that is settled either way. */
        const files = this.files;
        void (async () => {
            if (isHost && await files.claim() !== 'ours') {
                this.notify('The relay\u2019s file space could not be reached; music and maps will retry.');
            }
            if (this.files !== files) return;
            this.map.onMissing = (id) => this.music.reportMissing(id);
            await this.map.begin(isHost, lobbyId);
            /* Left meanwhile, or moved to another tab: no music here. */
            if (this.files !== files) return;
            await this.music.begin(isHost, lobbyId);
        })();
    }

    /** The lobby's GM let us in: the id and the password are right, and the
        GM's roster lists us. */
    private joined(): void {
        const v = this.verifying;
        if (!v) return;
        this.verifying = null;
        if (this.verifyTimer !== null) { clearTimeout(this.verifyTimer); this.verifyTimer = null; }
        saveSession({ lobbyId: v.lobbyId, password: v.password, name: v.name, ok: true });
        this.store.update((s) => { s.phase = 'live'; s.joinWait = false; });
    }

    /** Nobody answered as the lobby's GM: no such table, a wrong password,
        or a GM who is not there. Out, and nothing of it is kept. */
    private noTable(): void {
        const v = this.verifying;
        if (!v) return;
        const reached = this.store.state.status === 'online';
        this.teardown();
        clearSession();
        if (!v.known) void forgetMemberIdentity(v.lobbyId).catch(() => { /* nothing to undo */ });
        this.store.update((s) => { s.joinWait = false; s.status = 'offline'; });
        this.fail(reached
            ? 'No table answered with that lobby id and password. Check both, and that the GM has the table open.'
            : 'Could not reach the table\u2019s relay. Check your connection and try again.');
    }

    /** The GM's room is locked and we were not at the table when it was.
        A newcomer goes as one whose table never answered — nothing kept; a
        player who had sat here keeps the saved session, so a reload tries
        again (the GM may have unlocked by then). */
    private turnedAway(): void {
        const v = this.verifying;
        this.teardown();
        if (v) {
            clearSession();
            if (!v.known) void forgetMemberIdentity(v.lobbyId).catch(() => { /* nothing to undo */ });
        }
        this.store.update((s) => { s.joinWait = false; s.status = 'offline'; s.members = []; });
        this.fail('The table is locked: only the people who were at it can come back. Ask the GM to unlock it.');
    }

    /** `moved`: the table carries on in another tab of this browser, so the
        Map Maker and the GM screen get no goodbye — it would end a live map
        and drop the fight's link — and the new tab's beat simply takes over. */
    private teardown(moved = false): void {
        this.keepSeen();
        window.removeEventListener('pagehide', this.keepSeen);
        this.verifying = null;
        if (this.verifyTimer !== null) {
            clearTimeout(this.verifyTimer);
            this.verifyTimer = null;
        }
        if (this.heartbeat !== null) {
            clearInterval(this.heartbeat);
            this.heartbeat = null;
        }
        if (this.rosterTimer !== null) { clearTimeout(this.rosterTimer); this.rosterTimer = null; }
        if (this.greetTimer !== null) { clearTimeout(this.greetTimer); this.greetTimer = null; }
        this.map.end(moved);
        this.music.end();
        this.combat.end(moved);
        this.npcs.end();
        this.watch.end();
        window.removeEventListener('storage', this.onRulesSaved);
        this.publishedRules = '';
        this.clock.stop();
        this.transport?.stop();
        this.transport = null;
        this.room = null;
        this.identity = null;
        this.files = null;
        this.tabLock.drop();
        for (const p of this.porters) p.stop();
        this.porters = [];
    }

    /** Only a session that got as far as a room has a record worth keeping;
        the teardown that opens every begin() must not wipe the saved one. */
    private keepSeen = (): void => {
        if (this.room) saveSeen(this.store.state.lobbyId, this.seen);
    };

    private fail(message: string): void {
        this.store.update((s) => { s.phase = 'setup'; s.error = message; });
    }

    /** Another tab of this browser took the table: this one lets go of all of
        it and says so. The lobby, password and name stay, to take it back. */
    private movedAway(): void {
        this.wasLive = this.store.state.phase === 'live';
        this.teardown(true);
        this.store.update((s) => {
            s.phase = 'elsewhere';
            s.joinWait = false;
            s.pending = [];
            s.prep = null;
        });
    }

    /** Takes the table back from the tab that has it, which stands down in
        turn. A tab that was still waiting for the GM to answer waits again. */
    async resume(): Promise<void> {
        const s = this.store.state;
        if (s.phase !== 'elsewhere') return;
        const saved = this.wasLive ? { lobbyId: s.lobbyId, password: s.password, name: s.myName, ok: true } : null;
        await this.joinLobby(s.lobbyId, s.password, s.myName, saved);
    }

    /** A player's Leave button: their sheet's last changes and a goodbye go
        first (the GM's sheet watch compares what it has at once), waiting a
        moment at most. */
    async leaveTable(): Promise<void> {
        if (!this.store.state.isHost && this.room) {
            await Promise.race([
                this.watch.leaving(),
                new Promise((resolve) => window.setTimeout(resolve, 1500)),
            ]);
        }
        this.leave();
    }

    /** A player said goodbye: gone now, not 80 s from now. */
    private onBye(id: string): void {
        this.watch.left(id, 'bye');
        this.lastSeenAt.set(id, 0);
        this.prunePresence();
    }

    /** Leaves for good: stops the socket, forgets the saved session, and resets.
        The host's keypair is deliberately kept, so the same lobby can be hosted
        again later — see identity.ts. */
    leave(): void {
        /* A player's table rules go with the table; a GM's own stay theirs. */
        if (!this.store.state.isHost) { writeTableMegaRules('', null); writeTablePainOff(null); this.npcs.forgetAll(); }
        else { forgetFeed(); forgetWatch(); saveLock('', null); saveMoved(null); saveRemoved('', new Map()); }
        this.teardown();
        clearSession();
        this.store.state = initialState();
        this.store.update(() => { /* reset, and notify */ });
    }

    /* ------------------------------------------------------------ outbound */

    private publish(body: Body): Promise<boolean> {
        const run = this.outbox.then(() => this.publishNow(body));
        this.outbox = run.catch(() => false);
        return run;
    }

    private async takeSendToken(): Promise<void> {
        for (;;) {
            const now = performance.now();
            this.sendTokens = Math.min(SEND_BURST, this.sendTokens + (now - this.sendTokensAt) / 1000 * SEND_PER_SECOND);
            this.sendTokensAt = now;
            if (this.sendTokens >= 1) { this.sendTokens -= 1; return; }
            await new Promise((r) => setTimeout(r, Math.ceil((1 - this.sendTokens) / SEND_PER_SECOND * 1000)));
        }
    }

    /** To `ids` alone (private.ts), each by the key their page announced;
        whoever has announced none is left out. */
    private async publishTo(ids: string[], body: Body): Promise<boolean> {
        const { room, identity, dh, dhPub } = this;
        if (!room || !identity || !dh) return false;
        const host = this.store.state.isHost;
        const to = ids.flatMap((id) => {
            const key = host ? this.dhKeys.get(id) : id === this.store.state.lobbyId ? this.hostDh : '';
            return key ? [{ id, dh: key }] : [];
        });
        if (!to.length) return false;
        /* Sealed inside the queue: what is asked for first leaves first. */
        const run = this.outbox.then(async () => {
            const sealed = await sealPrivate(dh, dhPub, room.addr, identity.id, to, body);
            return sealed && this.room === room ? this.publishNow(sealed) : false;
        });
        this.outbox = run.catch(() => false);
        return run;
    }

    private async publishNow(body: Body): Promise<boolean> {
        if (!this.room || !this.identity || !this.transport?.connected) return false;
        await this.clock.ready();
        await this.takeSendToken();
        if (!this.room || !this.identity) return false;

        const inner: Inner = {
            v: PROTOCOL_VERSION,
            a: this.room.addr,
            f: this.identity.id,
            k: toB64u(this.identity.publicRaw),
            sid: this.sid,
            s: ++this.seq,
            ts: this.clock.wall(),
            b: body,
        };

        /* The exact string that gets signed is the exact string that travels,
           and the receiver verifies before parsing it. No canonical-JSON
           agreement is needed anywhere. */
        const p = JSON.stringify(inner);
        if (p.length > LIMITS.MAX_WIRE_CHARS) {
            this.notify('That message is too large to send.');
            return false;
        }
        const g = await sign(this.identity.pair, utf8(p));
        const wire = await seal(this.room.key, this.room.addr, JSON.stringify({ p, g }));
        /* The relay measures the SEALED frame, and closes the socket for good
           past 32 KB (1009, which the transport does not reconnect from). JSON
           escaped into the envelope, encrypted and base64'd, a dense `p` well
           under its own limit can still cross it. */
        if (wire.length > RELAY_FRAME_CHARS) {
            this.notify('That message is too large to send.');
            return false;
        }

        return this.transport?.send(wire) ?? false;
    }

    private onStatus(status: TransportStatus, detail: string): void {
        this.store.update((s) => {
            if (s.status === 'online' && status !== 'online' && this.transport) s.drops += 1;
            s.status = status;
            s.statusDetail = detail;
            if (status !== 'online') s.hostOnline = s.isHost;
        });

        if (status === 'online') {
            this.clock.start();
            /* Announce first so the host can put us back in the roster, then
               replay anything that piled up while the socket was down. */
            void this.announce().then(() => {
                this.flushQueue();
                this.music.hello();
            });
            /* A relay that idled out forgot the GM's claim; take it back. */
            if (this.store.state.isHost) void this.files?.claim();
        } else {
            this.clock.stop();
        }
    }

    /** The connection panel's "Try now". */
    reconnect(): void {
        this.transport?.retryNow();
    }

    /** When the GM's page was last heard (epoch ms), 0 for never. */
    get lastHeardHost(): number {
        return this.hostSeenAt;
    }

    private announce(): Promise<boolean> {
        const hello = this.publish({ k: 'hello', name: this.store.state.myName, color: savedColor() });
        /* The key once per page of the GM's: on joining, and again when the
           GM's page starts afresh (a reload knows no keys). */
        if (!this.store.state.isHost && this.dhPub && this.keySentFor !== this.hostSid) {
            this.keySentFor = this.hostSid;
            void this.publish({ k: 'key', dh: this.dhPub });
            void this.publish({ k: 'ver', rev: WIRE_REV });
        }
        return hello;
    }

    private flushQueue(): void {
        const queued = this.queue;
        this.queue = [];
        void (async () => {
            for (const body of queued) {
                if (!await this.publish(body)) {
                    /* Still down. Put the rest back and wait for the next open. */
                    this.queue.push(body);
                }
            }
        })();
    }

    private tick(): void {
        void this.announce();
        this.keepSeen();
        this.checkBuilds();

        if (this.store.state.isHost) {
            this.prunePresence();
            this.publishRoster();
            /* Anyone whose socket dropped for a moment missed what changed. */
            this.map.greet();
            this.music.greet();
            this.combat.greet();
            this.npcs.greet(false);
            this.publishRules(false);
        } else {
            const online = Date.now() - this.hostSeenAt < PRESENCE_TIMEOUT_MS;
            if (online !== this.store.state.hostOnline) {
                this.store.update((s) => { s.hostOnline = online; });
            }
        }

        /* A request that never came back — the GM was away when it was sent, or
           dropped it. Expire it rather than leave a spinner forever. */
        const cutoff = Date.now() - PRESENCE_TIMEOUT_MS;
        if (this.store.state.pending.some((p) => p.at < cutoff)) {
            this.store.update((s) => { s.pending = s.pending.filter((p) => p.at >= cutoff); });
        }
    }

    /** Who at the table is on another build. Two of them read each other
        only in part, and what one cannot read it drops without a word. */
    private checkBuilds(): void {
        const now = Date.now();
        const s = this.store.state;
        if (s.isHost) {
            const old: string[] = [];
            let mine = false;
            for (const id of this.names.keys()) {
                if (id === s.myId) continue;
                const rev = this.builds.get(id);
                if (rev !== undefined && rev > WIRE_REV) mine = true;
                else if (rev === undefined ? now - (this.firstHeard.get(id) ?? now) > PLAYER_VER_MS : rev < WIRE_REV) old.push(id);
            }
            const mark = mine ? 'mine' : '';
            if (old.join() === s.oldPages.join() && mark === s.oldBuild) return;
            this.store.update((st) => { st.oldPages = old; st.oldBuild = mark; });
            return;
        }
        const mark = !this.hostSince ? ''
            : this.hostBuild ? (this.hostBuild > WIRE_REV ? 'mine' : this.hostBuild < WIRE_REV ? 'gm' : '')
                : now - this.hostSince > HOST_VER_MS ? 'gm' : '';
        if (mark !== s.oldBuild) this.store.update((st) => { st.oldBuild = mark; });
    }

    /* ------------------------------------------------------------- inbound */

    /** The gauntlet every remote message runs, in this order and no other:

        1. decrypt        — wrong password, tampering, and another room's traffic
                            all fail here and are indistinguishable, as they
                            should be
        2. parse          — strict, unknown fields rejected, prototype keys dropped
        3. key matches id — the announced public key must hash to the claimed
                            fingerprint, so `f` cannot be borrowed
        4. signature      — over the exact bytes that were signed
        5. clock window   — bounds how long a captured message stays replayable
        6. sequence       — monotonic per sender per session

        Only then does anything reach the state. Every failure is a silent drop:
        a hostile sender learns nothing from the difference between "malformed"
        and "bad signature". */
    private async receive(wire: string): Promise<void> {
        if (!this.room || !this.identity) return;
        if (wire.length > LIMITS.MAX_WIRE_CHARS * 2) return;

        const plain = await unseal(this.room.key, this.room.addr, wire);
        if (plain === null) return;

        let outer: unknown;
        try { outer = safeParse(plain); } catch { return; }
        const signed = parseSigned(outer);
        if (!signed) return;

        let innerRaw: unknown;
        try { innerRaw = safeParse(signed.p); } catch { return; }
        const inner = parseInner(innerRaw, this.room.addr);
        if (!inner) return;

        if (inner.f === this.identity.id) return;
        /* A player acts on the GM's key alone (dispatch), so anyone else's
           message is dropped before the costly checks, not after. */
        if (!this.store.state.isHost && inner.f !== this.store.state.lobbyId) return;
        await this.clock.ready();
        if (!this.room || !this.identity) return;
        if (Math.abs(this.clock.wall() - inner.ts) > LIMITS.CLOCK_SKEW_MS) return;

        let publicRaw: Bytes;
        try { publicRaw = fromB64u(inner.k); } catch { return; }
        if (publicRaw.length !== 65) return;
        if (await fingerprint(publicRaw) !== inner.f) return;

        if (!await verify(publicRaw, signed.g, utf8(signed.p))) return;

        if (!this.fresh(inner.f, inner.sid, inner.s)) return;

        this.dispatch(inner);
    }

    /** The replay check: true the first time a sender's session shows this
        sequence number or a higher one, which it then records.

        It has to forget — a long session with reconnects makes new session ids
        — and what it forgets could be replayed within the clock window. So the
        senders whose messages carry weight here are never the ones forgotten:
        the GM on a player's page, the members at the table on the GM's. The
        rest go least recently heard first, so a flood of made-up keys or
        session ids only ever pushes out its own kind. It used to forget the
        OLDEST entry, which was the GM's: 256 junk sessions, and a GM's kick or
        clear from a minute before could be sent round again. */
    private fresh(f: string, sid: string, s: number): boolean {
        const sids = this.seen.get(f) ?? new Map<string, number>();
        const last = sids.get(sid);
        if (last !== undefined && s <= last) return false;
        sids.delete(sid);
        sids.set(sid, s);
        while (sids.size > SEEN_SIDS) {
            const oldest = sids.keys().next().value;
            if (oldest === undefined) break;
            sids.delete(oldest);
        }
        this.seen.delete(f);
        this.seen.set(f, sids);
        if (this.seen.size > SEEN_SENDERS) {
            for (const k of this.seen.keys()) {
                if (this.seen.size <= SEEN_SENDERS) break;
                if (!this.weighs(k)) this.seen.delete(k);
            }
        }
        return true;
    }

    /** A sender whose messages carry weight on this page. */
    private weighs(f: string): boolean {
        return this.store.state.isHost ? this.names.has(f) : f === this.store.state.lobbyId;
    }

    private dispatch(inner: Inner): void {
        const body = inner.b;

        if (this.store.state.isHost) {
            /* The host acts only on what a player is allowed to say. Anything
               claiming authority is ignored outright: there is only one host,
               and this is it. */
            if (body.k === 'hello') this.onHello(inner.f, body.name, inner.sid, body.color);
            else if (body.k === 'request') this.onRequest(inner.f, body);
            else if (body.k === 'reroll') this.onReroll(inner.f, body);
            else if (body.k === 'enter') this.onEnter(inner.f, body);
            else if (!this.names.has(inner.f) || !this.allowOp()) return;
            else if (body.k === 'pc') this.combat.onPc(inner.f, this.names.get(inner.f)!, body);
            else if (body.k === 'turn') this.combat.onTurn(inner.f, body);
            else if (body.k === 'key') {
                const known = this.dhKeys.get(inner.f) === body.dh;
                this.dhKeys.set(inner.f, body.dh);
                if (!known) this.npcs.arrived(inner.f);
            }
            else if (body.k === 'ver') { this.builds.set(inner.f, body.rev); this.checkBuilds(); }
            else if (body.k === 'priv') this.takePrivate(inner.f, body);
            else if (body.k === 'npcset') this.takeInTurn(() => this.npcs.onSet(inner.f, body));
            else if (body.k === 'npcwant') this.npcs.onWant(inner.f, body.id);
            else if (body.k === 'giftr') {
                if (this.npcs.onGiftReply(inner.f, body, this.names.get(inner.f)!)) this.watch.giftTaken(inner.f);
            }
            else if (body.k === 'wsh') void this.watch.onPart(inner.f, this.names.get(inner.f)!, body);
            else if (body.k === 'bye') this.onBye(inner.f);
            else if (body.k === 'mstat') {
                this.music.onStat(inner.f, body);
                if (body.failed.some((id) => this.map.missing(id))) this.map.checkSoon();
            }
            return;
        }

        /* A player accepts authority ONLY from the key the lobby id names.
           This single comparison is what makes a forged roll impossible: an
           impostor would need a keypair whose fingerprint matches the lobby id. */
        if (inner.f !== this.store.state.lobbyId) return;

        this.hostSeenAt = Date.now();

        /* The GM's page has started (again): a reload, the table moving to
           another tab of the GM's browser, or a GM arriving after us. It knows
           nobody yet and drops a roll asked for by anyone who has not said
           hello, so say it now rather than at the next heartbeat. */
        if (inner.sid !== this.hostSid) {
            this.hostSid = inner.sid;
            this.hostSince = Date.now();
            this.hostBuild = 0;
            this.hostDh = '';
            void this.announce();
            /* ...and it has no copy of our sheet to watch against yet. */
            this.watch.resend();
        }

        switch (body.k) {
            case 'roster':
                this.store.update((s) => {
                    s.members = body.members;
                    s.hostOnline = true;
                });
                /* Admitted means listed. Any message from the GM proves the
                   table is real, but a locked room answers a stranger too —
                   with a refusal — and its next heartbeat must not count as
                   letting them in. */
                if (this.verifying && body.members.some((m) => m.id === this.store.state.myId)) this.joined();
                break;

            case 'result':
                this.store.update((s) => {
                    const at = s.rolls.findIndex((r) => r.id === body.roll.id);
                    if (at >= 0) {
                        /* The same roll again: its Take Your Chances die was
                           rerolled. It keeps its place in the feed. */
                        if (body.roll.rr && !s.rolls[at].rr) {
                            s.rolls = s.rolls.map((r, i) => (i === at ? { ...body.roll, seenAt: r.seenAt } : r));
                            if (s.tycArmed === body.roll.id) s.tycArmed = null;
                        }
                        return;
                    }
                    s.rolls = [{ ...body.roll, seenAt: Date.now() }, ...s.rolls].slice(0, LIMITS.HISTORY);
                    if (body.rid) s.pending = s.pending.filter((p) => p.rid !== body.rid);
                    s.hostOnline = true;
                    /* One of this player's rolls from a sheet: Take Your
                       Chances may now be bought for it. */
                    const w = body.rid ? this.ridWill.get(body.rid) : undefined;
                    if (w) {
                        this.ridWill.delete(body.rid!);
                        s.lastOwn = { id: body.roll.id, will: w };
                        s.tycArmed = null;
                    }
                });
                break;

            case 'sync':
                /* Merged, not replaced: the same public history reaches everyone
                   when anyone joins, and replacing would reorder a feed someone
                   is in the middle of reading. */
                this.store.update((s) => {
                    const byId = new Map(s.rolls.map((r) => [r.id, r] as const));
                    for (const r of body.rolls) {
                        const have = byId.get(r.id);
                        if (!have || (r.rr && !have.rr)) byId.set(r.id, r);
                    }
                    s.rolls = [...byId.values()]
                        .sort((a, b) => b.t - a.t)
                        .slice(0, LIMITS.HISTORY);
                    s.hostOnline = true;
                });
                break;

            case 'clear':
                this.store.update((s) => { s.rolls = []; });
                break;

            case 'library':
                this.music.onLibrary(body.tracks);
                break;

            case 'music':
                this.music.onMusic(body);
                break;

            case 'map':
                this.map.onMap(body);
                break;

            case 'mapp':
                this.map.onPatches(body);
                break;

            case 'turns':
                this.combat.onTurns(body.turns);
                break;

            case 'pcop':
                this.combat.onPcop(body);
                break;

            case 'npcs':
                this.takeInTurn(() => this.npcs.onList(body));
                break;

            case 'npc':
                this.takeInTurn(() => this.npcs.onNpc(body));
                break;

            case 'gift':
                /* Not in turn: it may fetch a picture first. */
                void this.npcs.onGift(body);
                break;

            case 'priv':
                this.takePrivate(inner.f, body);
                break;

            case 'ver':
                this.hostBuild = body.rev;
                this.checkBuilds();
                break;

            case 'giftoff':
                this.npcs.onGiftOff(body.oid);
                break;

            case 'rules':
                /* Kept for this browser's cards until the player leaves. */
                writeTableMegaRules(this.store.state.lobbyId, body.mega);
                writeTablePainOff(!!body.noPain);
                if (this.store.state.painOff !== !!body.noPain) {
                    this.store.update((s) => { s.painOff = !!body.noPain; });
                }
                break;

            case 'move':
                void this.follow(body);
                break;

            case 'kick':
                if (body.id === this.store.state.myId) {
                    this.leave();
                    this.store.update((s) => { s.error = 'The GM removed you from the table.'; });
                }
                break;

            case 'locked':
                if (body.id === this.store.state.myId) this.turnedAway();
                break;

            default:
                /* hello, request: other players talking to the host. Not ours. */
                break;
        }
    }

    /** One after another, and never past this room: a table left meanwhile
        takes nothing more of the old one's. */
    private takeInTurn(run: () => unknown): void {
        const room = this.room;
        this.inTurn = this.inTurn.then(() => (this.room === room ? run() : undefined)).catch(() => undefined);
    }

    /** A message for some of the table alone (private.ts). Its sender is
        already proved; what it may hold is settled there. */
    private takePrivate(from: string, msg: Extract<Body, { k: 'priv' }>): void {
        const me = this.store.state.myId;
        if (!msg.to.some((e) => e.id === me)) return;
        this.takeInTurn(async () => {
            const { room, dh } = this;
            if (!room || !dh) return;
            const host = this.store.state.isHost;
            const body = await openPrivate(dh, room.addr, from, me, !host, msg);
            if (!body || this.room !== room) return;
            if (host) {
                if (body.k === 'npcset') await this.npcs.onSet(from, body);
                return;
            }
            this.hostDh = msg.dh;
            if (body.k === 'npc') await this.npcs.onNpc(body);
            else if (body.k === 'gift') void this.npcs.onGift(body);
        });
    }

    /* -------------------------------------------------------- host duties */

    private onHello(id: string, name: string, sid: string, color: number | undefined): void {
        /* Removed by the GM: told so again (an honest page then leaves), at
           most once every REFUSE_GAP_MS whoever knocks, and given no seat. */
        if (this.removed.has(id)) {
            const now = Date.now();
            if (now - this.refusedAt >= REFUSE_GAP_MS) {
                this.refusedAt = now;
                void this.publish({ k: 'kick', id });
            }
            return;
        }
        /* The roster every player's page accepts holds 16 people. Past that a
           newcomer stays outside, so a stream of made-up keys can neither
           push the roster past what players take nor grow the GM's page. */
        if (!this.names.has(id) && this.names.size >= LIMITS.MAX_MEMBERS) {
            if (Date.now() - this.fullNoticeAt > 60_000) {
                this.fullNoticeAt = Date.now();
                this.notify('The table is full (' + LIMITS.MAX_MEMBERS + ' people): someone could not join.');
            }
            return;
        }
        /* Locked: only those at the table when it was locked come back.
           Someone already sitting here (a heartbeat) is one of them. */
        if (this.allowed && !this.allowed.has(id) && !this.names.has(id)) {
            this.refuse(id);
            return;
        }
        this.lastSeenAt.set(id, Date.now());
        /* Settled once per page of theirs: a name does not change under rolls
           already in the feed because somebody else left, or because an
           altered page asks for another. */
        if (!this.names.has(id) || this.greeted.get(id) !== sid) this.names.set(id, this.uniqueName(id, name));
        if (!this.firstHeard.has(id)) this.firstHeard.set(id, Date.now());
        if (color === undefined) this.colors.delete(id);
        else this.colors.set(id, color);

        /* Answered every time, not only on a change. A player who reconnects is
           already known to us, and waiting for the next heartbeat to tell them
           the table is alive would leave their Roll button greyed out for up to
           25 seconds for no reason. */
        this.publishRoster();

        /* The public feed, once per page load of theirs. */
        if (this.greeted.get(id) !== sid) {
            this.greeted.set(id, sid);
            this.greetArrivals();
        }
    }

    /** Tells a stranger at a locked room so, rather than leave an up-to-date
        page waiting out its 15 seconds. One refusal at a time across the
        table, so a flood of made-up keys costs a frame every 1.5 s and no
        more; an older page ignores it and simply never gets a seat. */
    private refuse(id: string): void {
        const now = Date.now();
        if (now - this.refusedAt >= REFUSE_GAP_MS) {
            this.refusedAt = now;
            void this.publish({ k: 'locked', id });
        }
        if (now - this.refusedNoticeAt > 60_000) {
            this.refusedNoticeAt = now;
            this.notify('Someone tried to join the locked table.');
        }
    }

    /** The name a member goes by at this table: the one they asked for, unless
        someone else already has it — the GM's own above all — and then with a
        number after it. Rolls carry who rolled them as this name, so without
        it a player could roll as the GM, or as another player, and have every
        page show it so (their own as "mine"). Someone who has just left still
        counts as having theirs (NAME_HOLD_MS). */
    private uniqueName(id: string, wanted: string): string {
        const taken = new Set<string>();
        for (const [other, n] of this.names) if (other !== id) taken.add(nameKey(n));
        const since = Date.now() - NAME_HOLD_MS;
        for (const r of this.store.state.rolls) if (r.by && r.by !== id && r.t > since) taken.add(nameKey(r.who));
        if (!taken.has(nameKey(wanted))) return wanted;
        for (let i = 2; ; i++) {
            const tag = ' (' + i + ')';
            const candidate = wanted.slice(0, LIMITS.MAX_NAME - tag.length).trimEnd() + tag;
            if (!taken.has(nameKey(candidate))) return candidate;
        }
    }

    /** What a newcomer needs — the public feed, the map, the music, the
        fight. All of it goes to the whole table, so arrivals close together
        share one welcome; and however many hellos arrive, it goes out at most
        once every GREET_GAP_MS. */
    private greetArrivals(): void {
        if (this.greetTimer !== null) return;
        const wait = this.greetAt + GREET_GAP_MS - Date.now();
        if (wait <= 0) { this.greetNow(); return; }
        this.greetTimer = window.setTimeout(() => { this.greetTimer = null; this.greetNow(); }, wait);
    }

    private greetNow(): void {
        this.greetAt = Date.now();
        void this.publish({ k: 'ver', rev: WIRE_REV });
        const rolls = this.store.state.rolls
            .filter((r) => !r.hidden)
            .slice(0, LIMITS.MAX_SYNC)
            .map(stripLocal);
        /* In two parts: a client from before rolls carried a bonus, pain
           or target refuses a whole sync holding one, and would otherwise
           lose every plain roll with it. Receivers merge by id and time. */
        const plain = rolls.filter((r) => !hasExtras(r));
        const extended = rolls.filter(hasExtras);
        if (plain.length) void this.publish({ k: 'sync', rolls: plain });
        if (extended.length) void this.publish({ k: 'sync', rolls: extended });
        this.map.greet();
        this.music.greet();
        this.combat.greet();
        this.npcs.greet(true);
        this.publishRules(true);
    }

    /** The GM's Mega-Evolution rules, to everyone: when they change (read on
        every heartbeat, and at once when the GM screen saves them) and to
        whoever just arrived. */
    private publishedRules = '';
    private publishRules(force: boolean): void {
        if (!this.store.state.isHost || !this.room) return;
        const mega = readGmMegaRules();
        const noPain = readGmPainOff();
        const text = JSON.stringify(mega) + (noPain ? '!' : '');
        if (!force && text === this.publishedRules) return;
        this.publishedRules = text;
        void this.publish({ k: 'rules', mega, ...(noPain ? { noPain: true as const } : {}) });
    }

    private onRulesSaved = (e: StorageEvent): void => {
        if (e.key === RULES_KEY) this.publishRules(false);
        /* The GM screen's own switch, in another tab of this browser. */
        if (e.key === PAIN_OFF_KEY) {
            this.store.update((s) => { s.painOff = readGmPainOff(); });
            this.publishRules(false);
        }
    };

    /** The GM's switch: Pain Penalization off (or back on) for the table. */
    setPainOff(off: boolean): void {
        if (!this.store.state.isHost) return;
        writeGmPainOff(off);
        this.store.update((s) => { s.painOff = off; });
        this.publishRules(false);
    }

    /** Take Your Chances: a player throws one failed die of their own roll
        again. Rolled here like every die, once, and published under the
        roll's own id so it changes in everyone's feed. */
    private onReroll(id: string, body: Extract<Body, { k: 'reroll' }>): void {
        const who = this.names.get(id);
        if (!who || !this.allow(id)) return;
        const r = this.store.state.rolls.find((x) => x.id === body.id);
        /* `tyc` on the request: Take Your Chances was bought for this roll
           after it was thrown (the owner's rule), so the roll did not carry
           it. The Will is the player's to spend, as the dice count of a
           request always was theirs to say. */
        const tyc = r ? !!r.tyc || body.tyc === true : false;
        if (!r || r.hidden || r.by !== id || !canReroll({ ...r, tyc }) || !(r.vals[body.i] < 4)) return;
        const vals = r.vals.slice();
        const was = vals[body.i];
        vals[body.i] = face(6);
        const succ = vals.filter((v) => v >= 4).length;
        const next: LocalRoll = {
            ...r, vals, succ, total: vals.reduce((a, b) => a + b, 0), rr: [body.i, was], tyc: true,
        };
        next.net = netOf(succ, next);
        this.store.update((s) => { s.rolls = s.rolls.map((x) => (x.id === next.id ? next : x)); });
        saveFeed(this.store.state.lobbyId, this.store.state.rolls);
        void this.publish({ k: 'result', roll: stripLocal(next) });
    }

    /** A player asks for that reroll. */
    reroll(id: string, i: number): void {
        const s = this.store.state;
        if (s.isHost) return;
        const r = s.rolls.find((x) => x.id === id);
        const armed = s.tycArmed === id && !!r && !r.tyc;
        void this.publish(armed ? { k: 'reroll', id, i, tyc: true } : { k: 'reroll', id, i });
    }

    private onRequest(
        id: string, body: Extract<Body, { k: 'request' }>,
    ): void {
        const who = this.names.get(id);
        /* Must have introduced themselves first: it is what binds a request to
           a display name, and it means a stranger cannot roll anonymously. */
        if (!who) return;

        /* Delivered twice — a reconnect flush, or a relay hiccup. Rolling again
           would mean two different results for one request, which at a dice
           table is the worst possible failure. */
        const rid = id + ':' + body.rid;
        if (this.handledRids.has(rid)) return;

        if (!this.allow(id)) {
            this.notify(who + ' is rolling faster than the table can follow.');
            return;
        }

        this.handled(rid);
        this.execute(id, body.count, body.sides, who, body.note, body.rid, false, false, extrasOf(body));
    }

    private handled(rid: string): void {
        this.handledRids.add(rid);
        if (this.handledRids.size > 512) {
            const oldest = this.handledRids.values().next().value;
            if (oldest !== undefined) this.handledRids.delete(oldest);
        }
    }

    /** A player brings characters into the fight: one initiative roll each,
        1d6 + Dexterity + Alert + their modifier, rolled here like any other
        die and published, then handed to the GM screen with the totals. */
    private onEnter(id: string, body: Extract<Body, { k: 'enter' }>): void {
        const who = this.names.get(id);
        const rid = id + ':' + body.rid;
        if (!who || this.handledRids.has(rid)) return;
        const keys = body.chars.map((c) => c.key);
        if (!this.combat.canEnter(id, keys)) {
            this.notify(who + ' tried to join a fight, but none is open on the table.');
            return;
        }
        if (!this.allow(id)) {
            this.notify(who + ' is rolling faster than the table can follow.');
            return;
        }
        this.handled(rid);
        const chars = body.chars.map((c) => {
            const name = this.combat.charName(id, c.key) || 'Character';
            const roll = this.execute(id, 1, 6, who, name + ' · Initiative', body.rid, false, false, { bonus: c.bonus });
            return { key: c.key, init: roll.total };
        });
        this.combat.entered(id, who, chars);
    }

    private allow(id: string): boolean {
        const now = Date.now();
        const b = this.buckets.get(id) ?? { tokens: BUCKET_MAX, last: now };
        b.tokens = Math.min(BUCKET_MAX, b.tokens + (now - b.last) / BUCKET_REFILL_MS);
        b.last = now;
        if (b.tokens < 1) {
            this.buckets.set(id, b);
            return false;
        }
        b.tokens -= 1;
        this.buckets.set(id, b);
        return true;
    }

    /** The shared allowance for players' sheets, turn moves and music
        reports (OP_BURST). Over it, a message is dropped. */
    private allowOp(): boolean {
        const now = Date.now();
        const b = this.ops;
        b.tokens = Math.min(OP_BURST, b.tokens + (now - b.last) / 1000 * OP_PER_SECOND);
        b.last = now;
        if (b.tokens < 1) return false;
        b.tokens -= 1;
        return true;
    }

    private prunePresence(): void {
        const cutoff = Date.now() - PRESENCE_TIMEOUT_MS;
        let changed = false;
        for (const [id, at] of this.lastSeenAt) {
            if (id === this.store.state.myId) continue;
            if (at < cutoff) {
                this.watch.left(id, 'gone');
                this.lastSeenAt.delete(id);
                this.names.delete(id);
                this.greeted.delete(id);
                this.firstHeard.delete(id);
                this.buckets.delete(id);
                this.music.forget(id);
                /* The sheets they sent go too, unless a character of theirs is
                   still in the fight: a key that comes and goes must not leave
                   its sheets on the GM's page for good. */
                if (!this.combat.onStrip(id)) this.combat.forget(id);
                changed = true;
            }
        }
        if (changed) this.publishRoster();
    }

    /** The roster on the GM's own screen at once, and to the table at once
        too — unless one went out less than ROSTER_GAP_MS ago, and then once
        at the end of that gap with whatever changed meanwhile. A flood of
        hellos costs one roster a second, not one each. */
    private publishRoster(): void {
        const me = this.store.state.myId;
        const members: WireMember[] = [...this.names].map(([id, name]) => {
            const color = this.colors.get(id);
            return color === undefined ? { id, name, host: id === me } : { id, name, host: id === me, color };
        });
        this.store.update((s) => { s.members = members; });
        if (this.rosterTimer !== null) return;
        const wait = this.rosterAt + ROSTER_GAP_MS - Date.now();
        if (wait <= 0) { this.sendRoster(); return; }
        this.rosterTimer = window.setTimeout(() => { this.rosterTimer = null; this.sendRoster(); }, wait);
    }

    private sendRoster(): void {
        this.rosterAt = Date.now();
        void this.publish({ k: 'roster', members: this.store.state.members });
    }

    /** The only place dice are actually rolled. Host-only by construction: a
        player's copy never reaches here, because a player never dispatches a
        `request` to itself. */
    private execute(
        by: string, count: number, sides: number, who: string, note: string | undefined,
        rid: string | undefined, hidden: boolean, scripted: boolean, extras: RollExtras = {},
    ): LocalRoll {
        let vals: number[];
        /* A sum roll has no successes to script; it is rolled straight. */
        if (scripted && extras.bonus === undefined) {
            const s = this.store.state;
            vals = sides === 6
                ? fabricateD6(count, s.scriptSuccesses)
                : fabricateTotal(count, sides, s.scriptTotal);
        } else {
            /* The GM screen's own roller, not a copy of it, so a shared table
               and a solo session cannot drift apart on what a die does. */
            vals = roll(count, sides, {}, CRIT_MARGIN).vals;
        }

        /* The same arithmetic every receiver redoes in parseRoll. */
        const total = vals.reduce((a, b) => a + b, 0) + (extras.bonus ?? 0);
        const succ = sides === 6 && extras.bonus === undefined ? vals.filter((v) => v >= 4).length : null;

        const entry: LocalRoll = {
            id: randomId(),
            label: count + 'd' + sides,
            vals,
            total,
            succ,
            net: succ === null ? null : netOf(succ, extras),
            t: Date.now(),
            who,
            note: note || undefined,
            ...extras,
            by,
        };

        this.store.update((s) => {
            s.rolls = [{ ...entry, hidden, seenAt: Date.now() }, ...s.rolls].slice(0, LIMITS.HISTORY);
        });
        saveFeed(this.store.state.lobbyId, this.store.state.rolls);

        /* A hidden roll is not published at all, rather than published with a
           flag telling clients to look away. Nothing leaves this browser, so
           there is nothing for a patched client at the table to reveal. */
        if (!hidden) void this.publish({ k: 'result', rid, roll: stripLocal(entry) });
        return entry;
    }

    /* ------------------------------------------------------- player actions */

    /** Asks for a roll. On the host this rolls immediately; on a player it sends
        a request and waits, queueing if the GM is away. */
    requestRoll(): void {
        const s = this.store.state;
        const count = clamp(s.count, LIMITS.MIN_COUNT, LIMITS.MAX_COUNT);
        const sides = clamp(s.sides, LIMITS.MIN_SIDES, LIMITS.MAX_SIDES);
        const note = cleanText(s.note, LIMITS.MAX_NOTE) || undefined;

        const prep = s.prep;
        if (prep && !s.isHost) {
            this.store.update((st) => { st.prep = null; });
            if (prep.enter) {
                const e = prep.enter;
                this.enterCombat(e.trainerId, [{ key: e.key, bonus: prep.extras.bonus ?? 0, slot: e.slot }]);
                return;
            }
            /* Pain and a target number are about successes, which only d6 have. */
            const extras: RollExtras = sides === 6 ? prep.extras
                : prep.extras.bonus !== undefined ? { bonus: prep.extras.bonus } : {};
            this.rollFor(count, sides, note || '', extras, sides === 6 ? prep.will || null : null);
            if (prep.quick) this.combat.act(prep.quick.op, prep.quick.id, undefined, prep.quick.move);
            return;
        }

        if (s.isHost) {
            this.execute(s.myId, count, sides, s.myName, note, undefined, s.hideMyRolls, s.scripted);
            return;
        }

        const rid = randomId(8);
        const body: Body = { k: 'request', rid, count, sides, note };
        this.store.update((st) => {
            st.pending = [...st.pending, { rid, label: count + 'd' + sides, at: Date.now() }];
        });

        void this.publish(body).then((sent) => {
            if (!sent) this.queue.push(body);
        });
    }

    /** A roll off a character sheet — a move's accuracy, an evasion, the
        initiative — rather than off the dice controls. Always a request to the
        GM, published for the whole table: a player's character panel is never
        on the host's page. `who` is still the player's own name; the note says
        which character and what for. */
    rollFor(count: number, sides: number, note: string, extras: RollExtras = {}, will: RollWill | null = null): void {
        const s = this.store.state;
        if (s.isHost) return;
        count = clamp(count, LIMITS.MIN_COUNT, LIMITS.MAX_COUNT);
        sides = clamp(sides, LIMITS.MIN_SIDES, LIMITS.MAX_SIDES);
        const rid = randomId(8);
        if (will && extras.bonus === undefined) {
            this.ridWill.set(rid, will);
            while (this.ridWill.size > 32) this.ridWill.delete(this.ridWill.keys().next().value!);
        }
        const body: Body = {
            k: 'request', rid, count, sides,
            note: cleanText(note, LIMITS.MAX_NOTE) || undefined,
            ...cleanExtras(extras),
        };
        const label = count + 'd' + sides + (extras.bonus !== undefined ? signed(extras.bonus) : '');
        this.store.update((st) => {
            st.pending = [...st.pending, { rid, label, at: Date.now() }];
        });
        void this.publish(body).then((sent) => {
            if (!sent) this.queue.push(body);
        });
    }

    /** Sets a roll up from a character sheet: the dice, what it is for, and
        what goes with it. Nothing is sent until Roll. */
    prepare(count: number, sides: number, note: string, prep: PreparedRoll): void {
        this.store.update((s) => {
            s.count = clamp(count, LIMITS.MIN_COUNT, LIMITS.MAX_COUNT);
            s.sides = clamp(sides, LIMITS.MIN_SIDES, LIMITS.MAX_SIDES);
            s.note = cleanText(note, LIMITS.MAX_NOTE);
            s.prep = prep;
        });
    }

    /** Brings characters into the fight on the table (combatShare.ts); the
        initiative rolls come back like any other. */
    enterCombat(trainerId: string, chars: { key: CharKey; bonus: number; slot: number | null }[]): void {
        const rid = this.combat.enter(trainerId, chars);
        if (!rid) return;
        this.store.update((st) => {
            st.pending = [...st.pending, { rid, label: 'Initiative', at: Date.now() }];
        });
    }

    cancelPending(rid: string): void {
        this.queue = this.queue.filter((b) => b.k !== 'request' || b.rid !== rid);
        this.store.update((s) => { s.pending = s.pending.filter((p) => p.rid !== rid); });
    }

    /* --------------------------------------------------------- host actions */

    clearFeed(): void {
        if (!this.store.state.isHost) return;
        this.store.update((s) => { s.rolls = []; });
        saveFeed(this.store.state.lobbyId, []);
        void this.publish({ k: 'clear' });
    }

    kick(id: string): void {
        if (!this.store.state.isHost || id === this.store.state.myId) return;
        /* Out, and kept out: see REMOVED_KEY. */
        this.removed.delete(id);
        this.removed.set(id, this.names.get(id) || 'Someone');
        while (this.removed.size > MAX_REMOVED) this.removed.delete(this.removed.keys().next().value!);
        this.syncRemoved();
        this.watch.left(id, 'removed');
        this.names.delete(id);
        this.lastSeenAt.delete(id);
        this.greeted.delete(id);
        this.buckets.delete(id);
        this.music.forget(id);
        this.combat.forget(id);
        /* Kicked from a locked room is out until it is unlocked. */
        if (this.allowed?.delete(id)) saveLock(this.store.state.lobbyId, this.allowed);
        /* Nor handed the new password at an old room's door. */
        this.dhKeys.delete(id);
        this.builds.delete(id);
        this.firstHeard.delete(id);
        dropFromMoved(this.store.state.lobbyId, id);
        void this.publish({ k: 'kick', id });
        this.publishRoster();
    }

    private syncRemoved(): void {
        saveRemoved(this.store.state.lobbyId, this.removed);
        this.store.update((s) => { s.removed = [...this.removed].map(([id, name]) => ({ id, name })); });
    }

    /** Lets someone the GM removed join again. In a locked room they are put
        on the list of who may come back, or the lock would still refuse them. */
    letBack(id: string): void {
        if (!this.store.state.isHost || !this.removed.delete(id)) return;
        if (this.allowed) {
            this.allowed.add(id);
            saveLock(this.store.state.lobbyId, this.allowed);
        }
        this.syncRemoved();
    }

    /** Locks the room — whoever is at the table now (and anyone dropped in
        the last 80 s, still on the roster) may come back, nobody else — or
        opens it again. Then nothing for LOCK_GAP_MS either way. */
    setLock(on: boolean): void {
        const s = this.store.state;
        if (!s.isHost || s.locked === on || Date.now() < s.lockBusyUntil) return;
        this.allowed = on ? new Set(this.names.keys()) : null;
        saveLock(s.lobbyId, this.allowed);
        const until = Date.now() + LOCK_GAP_MS;
        this.store.update((st) => { st.locked = on; st.lockBusyUntil = until; });
        if (this.lockTimer !== null) clearTimeout(this.lockTimer);
        this.lockTimer = window.setTimeout(() => {
            this.lockTimer = null;
            this.store.update((st) => { st.lockBusyUntil = 0; });
        }, LOCK_GAP_MS);
    }

    /** A new password, and the table moves to the room it makes. Everyone at
        it follows on their own: each is sent the new password sealed to
        their key alone, so someone kicked — who still has the old one —
        cannot read it. `lock` locks the room first, so the people carried
        over are also the only ones who may come back. Players away at that
        moment are let through the old room's door for an hour (porter.ts). */
    async changePassword(lock: boolean): Promise<void> {
        const s = this.store.state;
        if (!s.isHost || !this.room || !this.identity || s.moving) return;
        /* The players would never hear where the table went. */
        if (!this.transport?.connected) {
            this.notify('The table is not connected right now: try again once it is.');
            return;
        }
        const identity = this.identity;
        const { lobbyId, myId, myName } = s;
        const oldPassword = s.password;
        const oldAddr = this.room.addr;
        const oldFiles = this.files;
        this.store.update((st) => { st.moving = true; });
        try {
            if (lock && !this.allowed) {
                this.allowed = new Set(this.names.keys());
                saveLock(lobbyId, this.allowed);
            }
            const password = generatePassword();
            const next = await deriveRoom(lobbyId, password);
            const members = [...this.names.keys()].filter((id) => id !== myId);
            const eph = await generateDhKeys();
            const to: { id: string; c: string }[] = [];
            for (const id of members) {
                const dh = this.dhKeys.get(id);
                if (dh) to.push({ id, c: await boxSeal(eph.privateKey, dh, oldAddr + '|' + id, password) });
            }
            /* The new room's file store is taken BEFORE anyone is told the
               password that leads to it: the first claim wins, and a member
               with an altered page could otherwise claim it in the moment
               between hearing the password and this page arriving there —
               after which no map or music could be shared in that room. A
               file store that does not answer must not stop the change, which
               may be what keeps someone out: the GM is told instead. */
            const store = new BlobChannel(next.key, next.addr, await hostUploadKey(lobbyId));
            let claimed = await store.claim();
            for (let i = 1; i < 3 && claimed === 'unreachable'; i++) {
                await new Promise((r) => setTimeout(r, 700 * i));
                claimed = await store.claim();
            }
            if (to.length) await this.publish({ k: 'move', dh: await exportDhPublic(eph), to });
            /* Who may still be handed it at the old room's door: everyone at
               the table now, and everyone the lock lets back. */
            const carry = new Set<string>([...members, ...(this.allowed ?? [])]);
            carry.delete(myId);
            for (const id of this.removed.keys()) carry.delete(id);
            rememberMove(lobbyId, oldPassword, carry);
            await rememberHostRoom(lobbyId, next.addr);
            saveSession({ lobbyId, password, name: myName, ok: true });
            /* The move has to leave before this socket closes. */
            await new Promise((r) => setTimeout(r, 400));
            await this.begin(identity, lobbyId, password, myName, true, true);
            /* Nobody reads the old room's files any more. */
            void oldFiles?.clear();
            this.notify('New password set. The players at the table followed; send newcomers the new invite.'
                + (claimed === 'ours' ? '' : ' The relay\u2019s file space did not answer: maps and music may take a while to work.'));
        } catch (e) {
            this.notify('The password could not be changed: ' + describe(e));
        } finally {
            this.store.update((st) => { st.moving = false; });
        }
    }

    /** The GM's page keeps a door open on each room it left this hour. */
    private openDoors(identity: Identity, lobbyId: string): void {
        for (const p of this.porters) p.stop();
        this.porters = (loadMoved(lobbyId)?.rooms ?? [])
            .filter((r) => r.password !== this.store.state.password)
            .map((r) => new Porter(identity, lobbyId, r.password, r.until, () => this.store.state.password, () => this.clock.wall()));
        for (const p of this.porters) void p.start();
    }

    /** The GM changed the password and sealed the new one to this page's
        key: on to the new room, saving it so a reload goes there too. */
    private async follow(body: Extract<Body, { k: 'move' }>): Promise<void> {
        const s = this.store.state;
        if (s.isHost || !this.dh || !this.room || this.following) return;
        const mine = body.to.find((e) => e.id === s.myId);
        if (!mine) return;
        const password = await boxOpen(this.dh.privateKey, body.dh, this.room.addr + '|' + s.myId, mine.c);
        if (!password || password.length < 8 || password.length > 128 || password === s.password) return;
        this.following = true;
        try {
            const saved = { lobbyId: s.lobbyId, password, name: s.myName, ok: true };
            saveSession(saved);
            await this.joinLobby(s.lobbyId, password, s.myName, saved);
            this.notify('The GM changed the table\u2019s password: you are at the new one.');
        } finally {
            this.following = false;
        }
    }

    /* ------------------------------------------------------------ UI state */

    set<K extends keyof TableState>(key: K, value: TableState[K]): void {
        this.store.update((s) => { s[key] = value; });
    }

    /** Plain text, and plain text only.

        The app's toast takes an HTML fragment (`dangerouslySetInnerHTML` in
        src/components/common/Toast.tsx) on the promise that nothing user-typed
        reaches it. A table full of strangers' names would break that promise,
        so notices on this page live in the store and render as text children. */
    notify(text: string): void {
        this.store.update((s) => { s.notice = text; });
        window.setTimeout(() => {
            this.store.update((s) => { if (s.notice === text) s.notice = ''; });
        }, 4000);
    }

    /** The lobby id as it is shown and copied. */
    get prettyLobbyId(): string {
        return formatLobbyId(this.store.state.lobbyId);
    }
}

/* ---------------------------------------------------------------- helpers */

function clamp(v: number, min: number, max: number): number {
    return Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : min;
}

/** Drops the host-only fields before a roll goes on the wire. */
const SORT_KEY = 'pokerole_table_sorted';

function readFlag(key: string): boolean {
    try { return localStorage.getItem(key) === '1'; } catch { return false; }
}

/** Successes first in the feed — this person's own preference, kept in this browser. */
export function saveSuccessesFirst(on: boolean): void {
    try { localStorage.setItem(SORT_KEY, on ? '1' : '0'); } catch { /* private mode */ }
}

function stripLocal(r: LocalRoll): WireRoll {
    return {
        id: r.id, label: r.label, vals: r.vals, total: r.total,
        succ: r.succ, net: r.net, t: r.t, who: r.who, note: r.note,
        ...extrasOf(r),
        ...(r.rr ? { rr: r.rr } : {}),
    };
}

/** Only the extras a message actually carries: an absent field stays absent,
    because the validator reads `undefined` and a missing key alike but an
    older peer's `exactly()` does not. */
function extrasOf(r: RollExtras): RollExtras {
    const out: RollExtras = {};
    if (r.bonus !== undefined) out.bonus = r.bonus;
    if (r.pain !== undefined) out.pain = r.pain;
    if (r.low !== undefined) out.low = r.low;
    if (r.need !== undefined) out.need = r.need;
    if (r.crit !== undefined) out.crit = r.crit;
    if (r.fate !== undefined) out.fate = r.fate;
    if (r.tyc) out.tyc = true;
    return out;
}

/** Clamped to what the validator accepts; a zero pain or Low Accuracy is left off the wire. */
function cleanExtras(e: RollExtras): RollExtras {
    if (e.bonus !== undefined) return { bonus: clamp(e.bonus, LIMITS.MIN_BONUS, LIMITS.MAX_BONUS) };
    const out: RollExtras = {};
    if (e.pain) out.pain = clamp(e.pain, 0, LIMITS.MAX_PAIN);
    if (e.low) out.low = clamp(e.low, 0, LIMITS.MAX_LOW);
    if (e.need !== undefined) out.need = clamp(e.need, 1, LIMITS.MAX_NEED);
    /* The usual margin stays off the wire, so an ordinary attack still reads
       on a page from before the margin travelled. */
    if (out.need !== undefined && e.crit !== undefined && e.crit !== LIMITS.MAX_CRIT) {
        out.crit = clamp(e.crit, 0, LIMITS.MAX_CRIT);
    }
    if (e.fate) out.fate = clamp(e.fate, 1, LIMITS.MAX_FATE);
    if (e.tyc) out.tyc = true;
    return out;
}

function hasExtras(r: WireRoll): boolean {
    return r.bonus !== undefined || r.pain !== undefined || r.low !== undefined || r.need !== undefined
        || r.crit !== undefined || r.fate !== undefined || r.tyc !== undefined || r.rr !== undefined;
}

function signed(n: number): string {
    return n < 0 ? ' − ' + Math.abs(n) : ' + ' + n;
}

function describe(e: unknown): string {
    return e instanceof Error ? e.message : 'unexpected error';
}

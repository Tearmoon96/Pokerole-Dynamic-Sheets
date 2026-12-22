/* The connection, in the bar: one word while all is well, and behind it what
   there is to know when it is not.

   Three things can be wrong and they look alike from a chair — this device
   lost its network, the relay is out of reach, or the GM's page is gone — so
   the panel gives each its own line, with what to do about it. */

import { useEffect, useRef, useState } from 'react';
import { useTable } from '../../table/TableContext';
import type { TableState } from '../../table/session';

/** A computer's clock this far out is worth a word, though the table corrects
    for it (clock.ts). */
const CLOCK_WARN_MS = 2 * 60 * 1000;
/** While the panel is open, a fresh reading this often. */
const PROBE_MS = 10_000;

type Level = 'good' | 'fair' | 'bad' | 'none';

function lineSpeed(ms: number): { level: Level; text: string } {
    if (!Number.isFinite(ms)) return { level: 'none', text: 'Measuring…' };
    const n = Math.round(ms) + ' ms';
    if (ms < 200) return { level: 'good', text: 'Fast (' + n + ')' };
    if (ms < 600) return { level: 'fair', text: 'A little slow (' + n + ')' };
    return { level: 'bad', text: 'Slow (' + n + ')' };
}

function ago(at: number, now: number): string {
    const s = Math.max(0, Math.round((now - at) / 1000));
    if (s < 5) return 'just now';
    if (s < 60) return s + ' s ago';
    const m = Math.round(s / 60);
    return m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago';
}

function span(ms: number): string {
    const m = Math.round(Math.abs(ms) / 60_000);
    if (m < 120) return m + ' minutes';
    const h = Math.floor(m / 60), rest = m % 60;
    return h + ' hours' + (rest ? ' ' + rest + ' min' : '');
}

function nameList(names: string[]): string {
    return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/** What the bar says, and the colour of its dot. */
function summary(s: TableState): { cls: string; text: string } {
    if (s.status === 'online') {
        return s.isHost || s.hostOnline ? { cls: 'live', text: 'Connected' } : { cls: 'waiting', text: 'Waiting for the GM' };
    }
    if (s.status === 'connecting' || s.retryAt) return { cls: 'connecting', text: 'Reconnecting…' };
    return { cls: 'offline', text: 'Offline' };
}

export function ConnectionStatus() {
    const { session, state } = useTable();
    const [open, setOpen] = useState(false);
    const [now, setNow] = useState(() => Date.now());
    const box = useRef<HTMLDivElement>(null);
    const { cls, text } = summary(state);
    const { clock } = session;
    const online = state.status === 'online';

    useEffect(() => {
        if (!open) return;
        const look = () => { if (session.store.state.status === 'online') clock.probe(); };
        look();
        const tick = window.setInterval(() => setNow(Date.now()), 1000);
        const probe = window.setInterval(look, PROBE_MS);
        const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
        const key = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            setOpen(false);
            box.current?.querySelector('button')?.focus();
        };
        document.addEventListener('pointerdown', outside);
        document.addEventListener('keydown', key);
        return () => {
            clearInterval(tick);
            clearInterval(probe);
            document.removeEventListener('pointerdown', outside);
            document.removeEventListener('keydown', key);
        };
    }, [open, session, clock]);

    const wrongClock = Math.abs(clock.ownError) > CLOCK_WARN_MS;
    const old = state.members.filter((m) => state.oldPages.includes(m.id)).map((m) => m.name);
    const attention = wrongClock || old.length > 0 || state.oldBuild !== '';
    const speed = lineSpeed(clock.last);
    const players = state.members.filter((m) => !m.host).length;
    const wait = state.retryAt ? Math.max(0, Math.ceil((state.retryAt - now) / 1000)) : 0;

    const relay: { level: Level; text: string } = online ? { level: 'good', text: 'Connected' }
        : !navigator.onLine ? { level: 'bad', text: 'This device has no network' }
            : state.status === 'connecting' ? { level: 'fair', text: 'Connecting…' }
                : state.retryAt ? { level: 'fair', text: wait ? 'Next try in ' + wait + ' s' : 'Trying again…' }
                    : { level: 'bad', text: 'Closed' };

    const heard = session.lastHeardHost;
    const gm: { level: Level; text: string } = !online ? { level: 'none', text: 'Unknown until reconnected' }
        : state.hostOnline ? { level: 'good', text: 'At the table' + (heard ? ', heard ' + ago(heard, now) : '') }
            : { level: 'fair', text: heard ? 'Away, last heard ' + ago(heard, now) : 'Not here yet' };

    const row = (label: string, v: { level: Level; text: string }, id: string) => (
        <div className="conn-row" data-conn={id}>
            <dt>{label}</dt>
            <dd><i className={'fa-solid fa-circle lv-' + v.level} aria-hidden="true"></i> {v.text}</dd>
        </div>
    );

    return (
        <div className="conn-box" ref={box}>
            <button
                type="button" className={'conn conn-' + cls} aria-expanded={open} aria-controls="conn-panel"
                title="Connection details" onClick={() => { setNow(Date.now()); setOpen((o) => !o); }}
            >
                <i className="fa-solid fa-circle" aria-hidden="true"></i> <span role="status">{text}</span>
                {attention && <i className="fa-solid fa-triangle-exclamation conn-mark" role="img" aria-label="Needs a look"></i>}
            </button>
            {open && (
                <div className="conn-panel" id="conn-panel">
                    <dl>
                        {row('Relay', relay, 'relay')}
                        {online && row('Response', speed, 'speed')}
                        {state.isHost
                            ? row('Players', { level: players ? 'good' : 'none', text: players ? players + ' at the table' : 'Nobody yet' }, 'players')
                            : row('Game Master', gm, 'gm')}
                        {state.drops > 0 && row('Interruptions', {
                            level: state.drops > 5 ? 'fair' : 'none', text: state.drops + ' since you joined',
                        }, 'drops')}
                    </dl>
                    {!online && state.retryAt > 0 && (
                        <button type="button" onClick={() => session.reconnect()}>
                            <i className="fa-solid fa-rotate-right"></i> Try now
                        </button>
                    )}
                    {!online && !state.isHost && (
                        <p>Rolls you ask for now are kept and sent once you are back.</p>
                    )}
                    {online && !state.isHost && !state.hostOnline && (
                        <p>Your connection is fine. Rolls wait until the GM’s page is back: it is the one that throws the dice.</p>
                    )}
                    {wrongClock && (
                        <p data-conn="clock">
                            <i className="fa-solid fa-clock"></i> This device’s clock is {span(clock.ownError)}{' '}
                            {clock.ownError > 0 ? 'fast' : 'slow'}. The table corrects for it, but people on an older
                            version of the page may not see what you send: set the time automatically in its settings.
                        </p>
                    )}
                    {old.length > 0 && (
                        <p data-conn="old">
                            <i className="fa-solid fa-triangle-exclamation"></i> {nameList(old)}{' '}
                            {old.length === 1 ? 'has' : 'have'} an older version of this page open and will miss some
                            things. Ask them to reload it.
                        </p>
                    )}
                    {state.oldBuild !== '' && <p data-conn="old"><OldBuild which={state.oldBuild} host={state.isHost} /></p>}
                </div>
            )}
        </div>
    );
}

function OldBuild({ which, host }: { which: 'mine' | 'gm'; host: boolean }) {
    return which === 'gm'
        ? <>The GM has an older version of this page open, so some things may not reach you. Ask them to reload it.</>
        : <>{host ? 'A player has' : 'The GM has'} a newer version of this page than you. Reload yours, or you will miss some things.</>;
}

/** The same said under the bar, for whoever has to do something about it. */
export function OldPageBanner() {
    const { state } = useTable();
    if (state.oldBuild !== 'mine') return null;
    return (
        <p className="table-sound-banner" role="status" data-old-page>
            <i className="fa-solid fa-triangle-exclamation"></i> <OldBuild which="mine" host={state.isHost} />
            <button className="accent" onClick={() => window.location.reload()}>
                <i className="fa-solid fa-rotate-right"></i> Reload
            </button>
        </p>
    );
}

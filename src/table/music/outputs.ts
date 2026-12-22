/* The two things a deck can play through: an <audio> element for a file the
   table downloaded, and a YouTube player for a link. One interface, so the
   sync loop in music.ts does not care which it is driving. */

export interface Output {
    readonly kind: 'file' | 'yt';
    /** Starts loading a source; a no-op when it is already loaded. */
    load(src: string): void;
    unload(): void;
    time(): number;
    seek(t: number): void;
    play(): Promise<void>;
    pause(): void;
    readonly paused: boolean;
    /** Can play from where it is without waiting. */
    readonly ready: boolean;
    /** Mid-seek: its clock is not to be trusted yet. */
    readonly seeking: boolean;
    /** Told to play and still fetching its first data (YouTube "unstarted"). */
    readonly loading: boolean;
    /** Seconds, 0 while unknown. */
    readonly duration: number;
    /** Fine rate control. YouTube has only a few coarse steps. */
    readonly fineRate: boolean;
    setRate(r: number): void;
    setVolume(v: number): void;
    setLoop(loop: boolean): void;
    /** A problem with this source, in a sentence; '' when none. */
    readonly error: string;
    destroy(): void;
}

/* ------------------------------------------------------------- files */

export class FileOutput implements Output {
    readonly kind = 'file' as const;
    readonly fineRate = true;
    private el: HTMLAudioElement;
    private src = '';
    private rate = 1;
    error = '';

    constructor() {
        this.el = new Audio();
        this.el.preload = 'auto';
        /* A deck sped up 3% to catch up must not sound 3% sharp. */
        this.el.preservesPitch = true;
        this.el.onerror = () => { this.error = 'This browser cannot play that file.'; };
    }

    load(src: string): void {
        if (this.src === src) return;
        this.src = src;
        this.error = '';
        this.el.src = src;
        this.el.load();
    }

    unload(): void {
        if (!this.src) return;
        this.src = '';
        this.el.pause();
        this.el.removeAttribute('src');
        this.el.load();
    }

    time(): number { return this.el.currentTime; }
    seek(t: number): void { if (Number.isFinite(t)) this.el.currentTime = Math.max(0, t); }
    play(): Promise<void> { return this.el.play(); }
    pause(): void { if (!this.el.paused) this.el.pause(); }
    get paused(): boolean { return this.el.paused; }
    get ready(): boolean { return this.el.readyState >= 3; }
    get seeking(): boolean { return this.el.seeking; }
    readonly loading = false;
    get duration(): number { return Number.isFinite(this.el.duration) ? this.el.duration : 0; }

    get rateNow(): number { return this.rate; }
    get volumeNow(): number { return this.el.volume; }

    setRate(r: number): void {
        if (Math.abs(r - this.rate) < 0.001) return;
        this.rate = r;
        this.el.playbackRate = r;
    }

    setVolume(v: number): void {
        const clamped = Math.max(0, Math.min(1, v));
        if (Math.abs(this.el.volume - clamped) > 0.001) this.el.volume = clamped;
    }

    setLoop(loop: boolean): void { this.el.loop = loop; }

    destroy(): void { this.unload(); }
}

/* ------------------------------------------------------------- YouTube */

/* YouTube is driven by messages to its own frame, never by its script.

   The documented way loads `www.youtube.com/iframe_api` into the page, and
   that script then runs with everything this page has: the table's password,
   the signing keys, the player's sheets. All it does with them is build the
   <iframe> and post the messages below to it, so this does that itself. The
   frame is on another origin and can reach nothing here; the only thing taken
   from it is the handful of numbers read in `onMessage`. */
const YT_ORIGIN = 'https://www.youtube-nocookie.com';

let reachable: Promise<void> | null = null;
let reached = false;

/** Finds out once whether YouTube answers from this browser. */
export function loadYouTube(): Promise<void> {
    reachable ??= fetch(YT_ORIGIN + '/generate_204', { mode: 'no-cors', cache: 'no-store', credentials: 'omit' })
        .then(() => { reached = true; }, () => {
            reachable = null;
            throw new Error('YouTube could not be reached.');
        });
    return reachable;
}

export function youTubeReady(): boolean {
    return reached;
}

interface YtPlayerEvents {
    onReady(): void;
    onState(state: number): void;
    onError(code: number): void;
}

/** One YouTube frame and what it last said about itself. */
class YtPlayer {
    readonly frame: HTMLIFrameElement;
    private info = { time: 0, at: 0, duration: 0, state: -1, url: '' };
    private ready = false;
    private greeting: number;

    constructor(box: HTMLElement, video: string, private on: YtPlayerEvents) {
        const q = new URLSearchParams({
            enablejsapi: '1', origin: location.origin, controls: '0', disablekb: '1',
            playsinline: '1', rel: '0', iv_load_policy: '3',
        });
        this.frame = document.createElement('iframe');
        this.frame.width = '192';
        this.frame.height = '108';
        this.frame.tabIndex = -1;
        this.frame.title = 'YouTube';
        this.frame.allow = 'autoplay; encrypted-media';
        this.frame.referrerPolicy = 'strict-origin-when-cross-origin';
        this.frame.src = YT_ORIGIN + '/embed/' + encodeURIComponent(video) + '?' + q;
        window.addEventListener('message', this.onMessage);
        /* The frame answers nothing until it has heard this, and it can only
           hear it once its own page is up: said until it answers. */
        this.greeting = window.setInterval(() => this.post({ event: 'listening' }), 250);
        box.replaceChildren(this.frame);
    }

    private post(msg: Record<string, unknown>): void {
        this.frame.contentWindow?.postMessage(JSON.stringify({ ...msg, id: 1, channel: 'widget' }), YT_ORIGIN);
    }

    private command(func: string, ...args: unknown[]): void {
        this.post({ event: 'command', func, args });
    }

    private onMessage = (e: MessageEvent): void => {
        if (e.source !== this.frame.contentWindow || e.origin !== YT_ORIGIN || typeof e.data !== 'string') return;
        let m: { event?: unknown; info?: unknown };
        try { m = JSON.parse(e.data); } catch { return; }
        if (!m || typeof m !== 'object') return;
        if (!this.ready) {
            this.ready = true;
            clearInterval(this.greeting);
            this.command('addEventListener', 'onStateChange');
            this.command('addEventListener', 'onError');
            this.on.onReady();
        }
        if (m.event === 'onError') { this.on.onError(Number(m.info)); return; }
        if (m.event === 'onStateChange') { this.setState(m.info); return; }
        const i = m.info as Record<string, unknown> | null;
        if ((m.event !== 'infoDelivery' && m.event !== 'initialDelivery') || !i || typeof i !== 'object') return;
        if (typeof i.currentTime === 'number') {
            this.info.time = i.currentTime;
            /* When it read its clock, in epoch seconds: the message itself
               may have waited behind a busy page. */
            const at = i.currentTimeLastUpdated_;
            this.info.at = typeof at === 'number' && Math.abs(Date.now() - at * 1000) < 5000 ? at * 1000 : Date.now();
        }
        if (typeof i.duration === 'number') this.info.duration = i.duration;
        if (typeof i.videoUrl === 'string') this.info.url = i.videoUrl;
        if (i.playerState !== undefined) this.setState(i.playerState);
    };

    private setState(v: unknown): void {
        if (typeof v !== 'number' || v === this.info.state) return;
        /* Carried up to now before it stops or starts running on. */
        this.info.time = this.getCurrentTime();
        this.info.at = Date.now();
        this.info.state = v;
        this.on.onState(v);
    }

    /** Between two reports, a playing video has moved on by itself. */
    getCurrentTime(): number {
        const { time, at, state, duration } = this.info;
        if (state !== 1) return time;
        const t = time + Math.max(0, Date.now() - at) / 1000;
        return duration > 0 ? Math.min(duration, t) : t;
    }

    getDuration(): number { return this.info.duration; }
    getPlayerState(): number { return this.info.state; }
    getVideoUrl(): string { return this.info.url; }

    playVideo(): void { this.command('playVideo'); }
    pauseVideo(): void { this.command('pauseVideo'); }
    setVolume(v: number): void { this.command('setVolume', v); }
    seekTo(t: number): void {
        this.info.time = t;
        this.info.at = Date.now();
        this.command('seekTo', t, true);
    }

    cueVideoById(id: string): void {
        this.info = { ...this.info, time: 0, at: Date.now(), duration: 0, url: '' };
        this.command('cueVideoById', id);
    }

    destroy(): void {
        clearInterval(this.greeting);
        window.removeEventListener('message', this.onMessage);
        this.frame.remove();
    }
}

/** Accepts a bare id or any of YouTube's link shapes. */
export function parseYouTube(raw: string): string | null {
    const s = raw.trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
    try {
        const u = new URL(s);
        const host = u.hostname.replace(/^(www|m|music)\./, '');
        if (host === 'youtu.be') return /^\/([A-Za-z0-9_-]{11})/.exec(u.pathname)?.[1] ?? null;
        if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
            const v = u.searchParams.get('v');
            if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
            return /^\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{11})/.exec(u.pathname)?.[1] ?? null;
        }
    } catch { /* not a URL */ }
    return null;
}

const YT_ERRORS: Record<number, string> = {
    2: 'That YouTube link is not valid.',
    5: 'YouTube could not play that video here.',
    100: 'That YouTube video was removed or is private.',
    101: 'That video’s owner does not allow it to play outside YouTube.',
    150: 'That video’s owner does not allow it to play outside YouTube.',
};

/* Each deck's YouTube player lives in a dock the page owns, outside React: a
   re-render must never tear down an iframe that is playing. Only the sound is
   wanted, so the dock is see-through and takes no clicks or focus. It stays
   inside the viewport at a real size rather than off-screen or display: none,
   which browsers may treat as a frame nobody is watching and throttle. */
function dock(): HTMLElement {
    let d = document.getElementById('yt-dock');
    if (!d) {
        d = document.createElement('div');
        d.id = 'yt-dock';
        d.setAttribute('aria-hidden', 'true');
        document.body.appendChild(d);
    }
    return d;
}

export class YtOutput implements Output {
    readonly kind = 'yt' as const;
    readonly fineRate = false;
    private box: HTMLElement;
    private player: YtPlayer | null = null;
    private playerReady = false;
    private video = '';
    /** The video the player was made with: a track changed while it was
        still getting ready is cued once it is. */
    private madeWith = '';
    private state = -1;
    private wantVolume = 100;
    private loop = false;
    /** The player's clock right after a seek is the old position for a beat. */
    private seekUntil = 0;
    error = '';

    constructor(label: string) {
        this.box = document.createElement('div');
        this.box.className = 'yt-box';
        this.box.dataset.deck = label;
        this.box.hidden = true;
        dock().appendChild(this.box);
    }

    load(src: string): void {
        if (this.video === src) return;
        this.video = src;
        this.error = '';
        this.state = -1;
        this.box.hidden = false;
        if (this.player && this.playerReady) {
            this.player.cueVideoById(src);
            return;
        }
        if (this.player) return;
        this.madeWith = src;
        this.player = new YtPlayer(this.box, src, {
            onReady: () => {
                this.playerReady = true;
                this.player?.setVolume(this.wantVolume);
                if (this.video && this.video !== this.madeWith) { this.state = -1; this.player?.cueVideoById(this.video); }
            },
            onState: (state) => {
                this.state = state;
                /* Ended on a looping deck: round again. */
                if (state === 0 && this.loop) { this.player?.seekTo(0); this.player?.playVideo(); }
            },
            onError: (code) => { this.error = YT_ERRORS[code] ?? 'YouTube could not play that video.'; },
        });
    }

    unload(): void {
        if (!this.video) return;
        this.video = '';
        this.box.hidden = true;
        if (this.player && this.playerReady) this.player.pauseVideo();
    }

    time(): number {
        return this.player && this.playerReady ? this.player.getCurrentTime() || 0 : 0;
    }

    seek(t: number): void {
        if (!this.player || !this.playerReady) return;
        this.player.seekTo(Math.max(0, t));
        this.seekUntil = performance.now() + 700;
    }

    play(): Promise<void> {
        if (this.player && this.playerReady) this.player.playVideo();
        return Promise.resolve();
    }

    pause(): void {
        if (this.player && this.playerReady && (this.state === 1 || this.state === 3)) this.player.pauseVideo();
    }

    /** Playing (1) or buffering on its way to playing (3) is not paused. */
    get paused(): boolean { return this.state !== 1 && this.state !== 3; }
    /** The player exists and is not buffering. A player made with a video id
        stays "unstarted" (-1) without ever reporting "cued", so that counts as
        ready to be told to play; an advert or a slow network shows as
        buffering (3). */
    get ready(): boolean { return this.playerReady && this.state !== 3; }
    get seeking(): boolean { return this.state === 3 || performance.now() < this.seekUntil; }
    /** Unstarted (-1) or cued (5): not playing, and not paused either. */
    get loading(): boolean { return this.state === -1 || this.state === 5; }
    /** Cued or playing: what it reports is about the video it holds. Asked
        of the player itself — one made with a video id is cued without ever
        sending the event. */
    get settledInfo(): boolean {
        if (!this.player || !this.playerReady) return false;
        const s = this.player.getPlayerState();
        return s === 1 || s === 5;
    }

    /** The id of the video the player really holds — not the one asked for. */
    loadedId(): string {
        if (!this.player || !this.playerReady) return '';
        return parseYouTube(this.player.getVideoUrl()) ?? '';
    }

    get duration(): number {
        return this.player && this.playerReady ? this.player.getDuration() || 0 : 0;
    }

    setRate(): void { /* coarse steps only; this output corrects by seeking */ }

    setVolume(v: number): void {
        const vol = Math.round(Math.max(0, Math.min(1, v)) * 100);
        if (vol === this.wantVolume) return;
        this.wantVolume = vol;
        if (this.player && this.playerReady) this.player.setVolume(vol);
    }

    setLoop(loop: boolean): void { this.loop = loop; }

    destroy(): void {
        this.player?.destroy();
        this.player = null;
        this.box.remove();
    }
}

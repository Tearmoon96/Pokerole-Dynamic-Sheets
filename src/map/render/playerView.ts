import { fogLook, fogOf } from '../fog';
import { canvasBlob, drawMap, exportSize } from './exportPng';
import type { DrawnMap, ImageLoader } from './exportPng';
import type { MapDoc } from '../types';
import { isHidden } from '../../lib/tableLink';
import type { MapObjectInfo, PlayerHide } from '../../lib/tableLink';
import { landmarkOf } from '../landmarks';
import { anchorOf } from '../world/placed';
import { itemOf } from '../world/catalog';

/* The map as the players at the shared table see it.

   This is the only picture of a map that ever leaves the GM's browser, so it
   is where the fog of war is enforced, and it is enforced by what is DRAWN,
   never by what is hidden afterwards:

   - the fog is always drawn, whatever the editor's "hide the fog" toggle says
     (that is the GM's view, and this is not), and drawn exactly as the Map
     Maker draws it — soft, so the ground just inside its rim shows faintly,
     the owner's choice over a sealed but harder edge;
   - a landmark, label or token whose anchor is under full fog is not drawn at
     all. Fog covers the map's own area; a label hidden near the edge can
     stick out past the fog, or past the map into the frame, and would be
     read there;
   - a landmark, token or label the GM chose to keep off the table (from the
     table's own map list) is not drawn either, wherever it stands;
   - and the MapDoc itself — terrain, everything under the fog, the GM's
     notes in a label — is never sent. Players get pixels;
   - the GM's own notes (`doc.notes`, notes.ts) are not read here at all, and
     `mapObjects` names things by label or catalogue name, never by a note.
     Keep it that way: they are for the GM's eyes only.

   The reveal guard below is the other half: the live link holds an update
   that uncovers a lot at once until the GM says yes. */

/* How sharp the players' picture is. The Map Maker redraws at the screen's
   resolution at any zoom; a picture cannot, so it is drawn dense enough to
   match the editor at about 3x zoom (96 px a cell, three times the editor's
   own 32): players zooming in on the table see what the GM sees. Measured on
   a 64x44 map: 1.5 s to draw and ~0.8 MB, against 0.7 s and 0.3 MB at the
   old 48. Capped by side and by area, so a phone can still hold it. */
export const PLAYER_MAX_SIDE = 8192;
const PLAYER_MAX_AREA = 36_000_000;
const MAX_PX_PER_CELL = 96;
const MIN_PX_PER_CELL = 4;

export function playerPxPerCell(doc: MapDoc): number {
    let px = Math.max(MIN_PX_PER_CELL, Math.min(MAX_PX_PER_CELL, Math.floor(PLAYER_MAX_SIDE / Math.max(doc.cols, doc.rows))));
    while (px > MIN_PX_PER_CELL) {
        const s = exportSize(doc, px);
        if (s.ok && s.w <= PLAYER_MAX_SIDE && s.h <= PLAYER_MAX_SIDE && s.w * s.h <= PLAYER_MAX_AREA) break;
        px--;
    }
    return px;
}

/** Whether the point (in cells) lies under full-strength fog. */
function hiddenAt(doc: MapDoc, fog: Uint8Array | null, x: number, y: number): boolean {
    if (!fog) return false;
    const w = doc.cols * doc.res, h = doc.rows * doc.res;
    const sx = Math.min(w - 1, Math.max(0, Math.floor(x * doc.res)));
    const sy = Math.min(h - 1, Math.max(0, Math.floor(y * doc.res)));
    const look = fogLook(fog[sy * w + sx]);
    return !!look && look.alpha >= 1;
}

/** The map with everything under full fog taken out, and whatever the GM
    keeps off the table. A path or a sketch is dropped only when every point
    of it is hidden: a road running out of the fog is drawn, and its hidden
    stretch is covered like the ground under it. */
export function playerDoc(doc: MapDoc, hide: PlayerHide | null = null): MapDoc {
    const fog = fogOf(doc);
    if (!fog && !hide) return doc;
    return {
        ...doc,
        stamps: doc.stamps.filter((s) => !hiddenAt(doc, fog, s.x, s.y) && !isHidden(hide, 'stamp', s.id)),
        labels: doc.labels.filter((l) => !hiddenAt(doc, fog, l.x, l.y) && !isHidden(hide, 'label', l.id)),
        tokens: doc.tokens.filter((t) => !hiddenAt(doc, fog, t.x, t.y) && !isHidden(hide, 'token', t.id)),
        paths: doc.paths.filter((p) => !p.points.every(([x, y]) => hiddenAt(doc, fog, x, y))),
        sketches: doc.sketches.filter((k) => !k.points.every(([x, y]) => hiddenAt(doc, fog, x, y))),
        /* A building goes with its front door: under full fog, or kept off
           the table as a landmark, it is not drawn at all. */
        placed: doc.placed.filter((o) => !hiddenAt(doc, fog, ...anchorOf(o)) && !isHidden(hide, 'stamp', o.id)),
    };
}

/** The landmarks, tokens and labels on a map, for the table's GM to choose
    from. Names only: the table never gets the map itself. */
export function mapObjects(doc: MapDoc): MapObjectInfo[] {
    const fog = fogOf(doc);
    const out: MapObjectInfo[] = [];
    for (const s of doc.stamps) {
        const name = (s.label || '').trim() || landmarkOf(s.landmark).name;
        out.push({ id: s.id, kind: 'stamp', name, fogged: hiddenAt(doc, fog, s.x, s.y) });
    }
    /* Buildings and props are listed with the landmarks: the table hides them the same way. */
    for (const o of doc.placed) {
        const name = (o.label || '').trim().split('\n')[0] || itemOf(o.item).name;
        out.push({ id: o.id, kind: 'stamp', name, fogged: hiddenAt(doc, fog, ...anchorOf(o)) });
    }
    for (const t of doc.tokens) {
        out.push({ id: t.id, kind: 'token', name: t.name.trim() || 'Token', fogged: hiddenAt(doc, fog, t.x, t.y) });
    }
    for (const l of doc.labels) {
        out.push({ id: l.id, kind: 'label', name: l.text.trim().replace(/\s+/g, ' ') || 'Label', fogged: hiddenAt(doc, fog, l.x, l.y) });
    }
    return out.slice(0, 600).map((o) => ({ ...o, name: o.name.slice(0, 80) }));
}

export interface PlayerView {
    blob: Blob;
    width: number;
    height: number;
}

/** How the players' picture is encoded, whole or in pieces. */
export const PLAYER_TYPE = 'image/webp';
export const PLAYER_QUALITY = 0.95;

/** The players' picture, drawn and not yet encoded. */
export async function drawPlayerView(doc: MapDoc, load: ImageLoader, hide: PlayerHide | null = null): Promise<DrawnMap> {
    return drawMap(playerDoc(doc, hide), { pxPerCell: playerPxPerCell(doc), grid: doc.grid.show, tokens: true, fog: true }, load);
}

export async function renderPlayerView(doc: MapDoc, load: ImageLoader, hide: PlayerHide | null = null): Promise<PlayerView> {
    const res = await drawPlayerView(doc, load, hide);
    const blob = await canvasBlob(res.canvas, PLAYER_TYPE, PLAYER_QUALITY);
    return { blob, width: res.width, height: res.height };
}

/* ------------------------------------------------------------ pieces */

/** The side of the squares two pictures are compared in. A multiple of 16,
    so a piece lines up with the picture's own compression blocks. */
export const PATCH_TILE = 256;

export interface PixelBox { x: number; y: number; w: number; h: number }

/** Where `next` differs from `prev`, pixel for pixel, as rectangles of whole
    squares: each row's runs of changed squares, joined with the run below
    when they span the same columns. Same-sized canvases only. */
export function changedRects(prev: HTMLCanvasElement, next: HTMLCanvasElement, tile = PATCH_TILE): PixelBox[] {
    const W = next.width, H = next.height;
    const a = prev.getContext('2d', { willReadFrequently: true })!;
    const b = next.getContext('2d', { willReadFrequently: true })!;
    const cols = Math.ceil(W / tile), rows = Math.ceil(H / tile);
    const runs: PixelBox[][] = [];
    for (let ty = 0; ty < rows; ty++) {
        const row: PixelBox[] = [];
        let open: PixelBox | null = null;
        for (let tx = 0; tx < cols; tx++) {
            const x = tx * tile, y = ty * tile, w = Math.min(tile, W - x), h = Math.min(tile, H - y);
            const pa = new Uint32Array(a.getImageData(x, y, w, h).data.buffer);
            const pb = new Uint32Array(b.getImageData(x, y, w, h).data.buffer);
            let changed = false;
            for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) { changed = true; break; }
            if (changed) {
                if (open) open.w += w;
                else { open = { x, y, w, h }; row.push(open); }
            } else open = null;
        }
        runs.push(row);
    }
    /* Down the rows: a run continues the one above with the same span. */
    const out: PixelBox[] = [];
    let above: PixelBox[] = [];
    for (const row of runs) {
        const next: PixelBox[] = [];
        for (const r of row) {
            const up = above.find((u) => u.x === r.x && u.w === r.w && u.y + u.h === r.y);
            if (up) { up.h += r.h; next.push(up); } else { out.push(r); next.push(r); }
        }
        above = next;
    }
    return out;
}

/** One rectangle of a canvas, as its own picture. Copied 1:1, so the piece
    is exactly those pixels. */
export function cutOut(src: HTMLCanvasElement, r: PixelBox): Promise<Blob> {
    const c = document.createElement('canvas');
    c.width = r.w;
    c.height = r.h;
    c.getContext('2d')!.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    return canvasBlob(c, PLAYER_TYPE, PLAYER_QUALITY);
}

/** A small copy of a picture, for the GM's "last sent" preview. */
export function thumbnail(src: HTMLCanvasElement, width = 720): Promise<Blob> {
    const k = Math.min(1, width / src.width);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * k));
    c.height = Math.max(1, Math.round(src.height * k));
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return canvasBlob(c, 'image/jpeg', 0.85);
}

/* ------------------------------------------------------------ the guard */

/** What is under the fog, as the reveal guard measures it. */
export interface FogSnapshot {
    cols: number;
    rows: number;
    res: number;
    fog: string;
}

export function fogSnapshot(doc: MapDoc): FogSnapshot {
    return { cols: doc.cols, rows: doc.rows, res: doc.res, fog: doc.fog };
}

/** How much fog weighs at one sample, 0..1. */
function weight(v: number): number {
    return fogLook(v)?.alpha ?? 0;
}

export interface RevealStats {
    /** Share of the map, 0..1, that this update uncovers. */
    revealed: number;
    /** There was fog, and now there is none at all. */
    clearedAll: boolean;
    /** The new map has fog anywhere. */
    hasFog: boolean;
}

/** Compares the fog players last saw with the fog about to be published.

    "Uncovered" is measured in fog strength, so thinning a whole map from 100%
    to 50% counts as revealing half of it — which, to a player, it does. */
export function revealStats(before: FogSnapshot | null, doc: MapDoc): RevealStats {
    const after = fogOf(doc);
    const hasFog = !!after;
    if (!before || !before.fog) return { revealed: 0, clearedAll: false, hasFog };

    const prev = fogOf(before);
    if (!prev) return { revealed: 0, clearedAll: false, hasFog };
    const clearedAll = !after;

    const sameGrid = before.cols === doc.cols && before.rows === doc.rows && before.res === doc.res;
    if (sameGrid) {
        let lost = 0;
        for (let i = 0; i < prev.length; i++) {
            const d = weight(prev[i]) - (after ? weight(after[i]) : 0);
            if (d > 0) lost += d;
        }
        return { revealed: lost / prev.length, clearedAll, hasFog };
    }

    /* Resized: compare how much of each map is covered. */
    const cover = (data: Uint8Array | null) => {
        if (!data) return 0;
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += weight(data[i]);
        return sum / data.length;
    };
    return { revealed: Math.max(0, cover(prev) - cover(after)), clearedAll, hasFog };
}

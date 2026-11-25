import { styleOf, tokenRing } from '../styles';
import type { MapStyle } from '../styles';
import { fillerTerrain, landmarkOf } from '../landmarks';
import { fillerCanvas } from '../fillerStamps';
import { TERRAINS } from '../terrain';
import { landmarkChain, markerChain, pokemonTokenChain, terrainTextureUrl } from '../sprites';
import { midpoint, polygonD, riverInkD, sampleCurve, smoothPathD, taperOutline } from '../geometry';
import type { Pt } from '../geometry';
import { typeColors, TYPE_ICONS } from '../../lib/themeTables';
import { CELL } from './patterns';
import { fogImage } from './fog';
import { drawSketch } from '../sketch';
import { buildGeometry, drawGrid, drawTerrain, geometryKey } from './terrain';
import type { TerrainGeometry } from './terrain';
import { loadPicture } from '../picture';
import { depthOrder, drawPlaced, spriteBox } from '../world/placed';
import { drawRoom } from '../world/room';
import { lookOf } from '../world/looks';
import type { TextureSource } from './terrain';
import type { MapDoc, MapLabel, MapPath, MapPlaced, MapStamp, MapToken } from '../types';
import {
    applyLabelTransform, fontOf, isPlain, labelType, layoutGlyphs, lineBaselines, measureWith, plainLineX, shadowOf,
} from '../labelText';

/* The whole map as one PNG.

   The page draws the ground on a canvas and everything else as elements, so
   an export redraws the lot onto one canvas, in the page's own order and with
   its own measurements: terrain, grid, paths, landmarks, labels, sketches,
   tokens, fog.

   Every picture goes through `load`, which the caller supplies, because where
   a picture may come from decides whether the canvas can be saved at all. A
   canvas that has drawn an image the page is not allowed to read is
   "tainted", and refuses to become a file. On the hosted site the pictures
   are same-origin and fine; opened from the disk they are not, and have to be
   read out of a folder the user chose (see exportImages.ts). */

export interface ExportOptions {
    pxPerCell: number;
    grid: boolean;
    tokens: boolean;
    /** The fog of war, over everything else. */
    fog?: boolean;
    /** The image format; PNG unless asked. */
    type?: 'image/png' | 'image/webp' | 'image/jpeg';
    quality?: number;
    /** Only this rectangle of the picture, in its pixels. Everything is drawn
        in world coordinates under one transform — the soft edges' masks, the
        paper and the fog included — so a rectangle comes out pixel for pixel
        as the same spot of the whole picture (tableLive's patches). */
    region?: PixelRect;
}

export interface PixelRect { x: number; y: number; w: number; h: number }

export interface LoadedImage {
    img: CanvasImageSource;
    w: number;
    h: number;
    /** Which candidate answered. */
    url: string;
}
export type ImageLoader = (candidates: string[]) => Promise<LoadedImage | null>;

/** Browsers cap a canvas; stay well inside every one of them. */
export const MAX_SIDE = 16384;
export const MAX_AREA = 120_000_000;

export function exportSize(doc: MapDoc, pxPerCell: number): { w: number; h: number; ok: boolean } {
    const style = styleOf(doc.styleId);
    const m = Math.ceil(style.frame.width * pxPerCell / CELL);
    const w = Math.round(doc.cols * pxPerCell) + 2 * m, h = Math.round(doc.rows * pxPerCell) + 2 * m;
    return { w, h, ok: w <= MAX_SIDE && h <= MAX_SIDE && w * h <= MAX_AREA };
}

/* ------------------------------------------------------------ glyphs */

const glyphs = new Map<string, string>();

/** The character a FontAwesome class draws, read off the stylesheet, so the
    canvas can draw the same glyph with the icon font. */
function faGlyph(icon: string): string {
    const hit = glyphs.get(icon);
    if (hit !== undefined) return hit;
    const el = document.createElement('i');
    el.className = 'fa-solid ' + icon;
    el.style.position = 'absolute';
    el.style.visibility = 'hidden';
    document.body.appendChild(el);
    const content = getComputedStyle(el, '::before').content;
    el.remove();
    const ch = content && content !== 'none' ? content.replace(/^["']|["']$/g, '') : '?';
    glyphs.set(icon, ch);
    return ch;
}

const FA_FONT = '"Font Awesome 6 Free"';

function glyph(ctx: CanvasRenderingContext2D, icon: string, x: number, y: number, size: number, color: string): void {
    ctx.save();
    ctx.font = `900 ${size}px ${FA_FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(faGlyph(icon), x, y);
    ctx.restore();
}

/* ------------------------------------------------------------ paths */

function drawPath(ctx: CanvasRenderingContext2D, p: MapPath, style: MapStyle): void {
    const look = style.paths[p.kind];
    const w = Math.max(0.05, p.width * look.widthScale) * CELL;
    const casing = Math.max(2, w * 0.3);
    if (look.taper && look.engraved) {
        const ws = look.widthScale;
        const ink = riverInkD(p.points as Pt[], p.width * 0.25 * ws, p.width * ws, CELL);
        const bank = Math.max(1.2, CELL * 0.05);
        ctx.save();
        ctx.fillStyle = look.color;
        ctx.fill(new Path2D(ink.body));
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.strokeStyle = look.engraved;
        ctx.globalAlpha = 0.7; ctx.lineWidth = bank * 0.55; ctx.stroke(new Path2D(ink.shade));
        ctx.globalAlpha = 0.55; ctx.lineWidth = bank * 0.5; ctx.stroke(new Path2D(ink.flow));
        ctx.globalAlpha = 0.8; ctx.lineWidth = bank * 0.45; ctx.stroke(new Path2D(ink.hatch));
        ctx.globalAlpha = 1; ctx.lineWidth = bank; ctx.stroke(new Path2D(ink.banks));
        ctx.restore();
    } else if (look.taper) {
        const body = new Path2D(polygonD(taperOutline(sampleCurve(p.points as Pt[]), p.width * 0.25, p.width), CELL));
        if (look.casing) {
            ctx.fillStyle = look.casing;
            ctx.strokeStyle = look.casing;
            ctx.lineWidth = casing;
            ctx.lineJoin = 'round';
            ctx.fill(body);
            ctx.stroke(body);
        }
        ctx.fillStyle = look.color;
        ctx.fill(body);
    } else {
        const d = new Path2D(smoothPathD(p.points as Pt[], CELL));
        ctx.lineJoin = 'round';
        ctx.lineCap = look.cap;
        if (look.casing) {
            ctx.setLineDash([]);
            ctx.strokeStyle = look.casing;
            ctx.lineWidth = w + casing * 2;
            ctx.stroke(d);
        }
        ctx.setLineDash(look.dash ? look.dash.map((x) => x * w) : []);
        ctx.strokeStyle = look.color;
        ctx.lineWidth = w;
        ctx.stroke(d);
        ctx.setLineDash([]);
    }

    const lab = style.label.route;
    if (p.label) {
        const size = lab.size * CELL * 0.8;
        ctx.font = `${lab.italic ? 'italic ' : ''}${lab.weight} ${size}px ${lab.font}`;
        textAlongPath(ctx, sampleCurve(p.points as Pt[]).map(([x, y]) => [x * CELL, y * CELL] as Pt),
            p.label, -(p.width * CELL) / 2 - size * 0.3, lab.color, lab.halo, size * 0.22);
    }
    if (p.kind === 'route' && p.routeNo) {
        const [mx, my] = midpoint(p.points as Pt[]);
        ctx.save();
        ctx.translate(mx * CELL, my * CELL);
        ctx.beginPath();
        ctx.roundRect(-CELL * 0.55, -CELL * 0.38, CELL * 1.1, CELL * 0.76, CELL * 0.16);
        ctx.fillStyle = style.badge.fill;
        ctx.fill();
        ctx.strokeStyle = style.badge.border;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.font = `700 ${CELL * 0.46}px ${lab.font}`;
        ctx.fillStyle = style.badge.text;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(p.routeNo, 0, 0);
        ctx.restore();
    }
}

/** Text laid along a polyline, centred on it, each letter turned to the line
    — what the page does with an SVG <textPath>. `dy` lifts it off the line. */
function textAlongPath(ctx: CanvasRenderingContext2D, pts: Pt[], text: string, dy: number,
    fill: string, halo: string, haloWidth: number): void {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = cum[cum.length - 1];
    const width = ctx.measureText(text).width;
    let s = total / 2 - width / 2;
    const at = (d: number): { x: number; y: number; a: number } => {
        d = Math.max(0, Math.min(total, d));
        let i = 1;
        while (i < cum.length - 1 && cum[i] < d) i++;
        const seg = cum[i] - cum[i - 1] || 1;
        const t = (d - cum[i - 1]) / seg;
        const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
        return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, a: Math.atan2(y1 - y0, x1 - x0) };
    };
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    for (const ch of text) {
        const cw = ctx.measureText(ch).width;
        const p = at(s + cw / 2);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.a);
        ctx.translate(0, dy);
        ctx.strokeStyle = halo;
        ctx.lineWidth = haloWidth;
        ctx.strokeText(ch, 0, 0);
        ctx.fillStyle = fill;
        ctx.fillText(ch, 0, 0);
        ctx.restore();
        s += cw;
    }
}

/* ------------------------------------------------------------ stamps */

async function drawStamp(ctx: CanvasRenderingContext2D, s: MapStamp, style: MapStyle, load: ImageLoader): Promise<boolean> {
    const def = landmarkOf(s.landmark);
    const px = s.size * CELL;
    /* A single filler is the style's own marker, drawn here and now — at
       the size it will be on the picture, so it stays sharp. */
    const filler = fillerTerrain(s.landmark);
    const drawn = filler ? fillerCanvas(style, filler, s.variant ?? 0, Math.min(2048, Math.ceil(px * 1.5))) : null;
    const art = drawn ? { img: drawn.canvas, w: drawn.canvas.width, h: drawn.canvas.height }
        : filler ? null : await load(landmarkChain(style, s.landmark));
    ctx.save();
    ctx.translate(s.x * CELL, s.y * CELL);
    ctx.rotate(s.rotation * Math.PI / 180);
    if (art) {
        const k = Math.min(px / art.w, px / art.h);
        const w = art.w * k, h = art.h * k;
        ctx.save();
        if (s.flip) ctx.scale(-1, 1);
        ctx.imageSmoothingEnabled = !style.pixelated;
        ctx.drawImage(art.img, -w / 2, -h / 2, w, h);
        ctx.restore();
    } else if (style.marker === 'shield') {
        /* The same shield as .map-ph.shield, on its 100-unit box. */
        const d = px * 0.86, u = (v: number) => (v - 50) / 100 * d;
        const shield = (x0: number, x1: number, y0: number, mid: number, cx0: number, cy: number, tip: number) => {
            const p = new Path2D();
            p.moveTo(u(x0), u(y0)); p.lineTo(u(x1), u(y0)); p.lineTo(u(x1), u(mid));
            p.bezierCurveTo(u(x1), u(cy), u(100 - cx0), u(tip - 11), u(50), u(tip));
            p.bezierCurveTo(u(cx0), u(tip - 11), u(x0), u(cy), u(x0), u(mid));
            p.closePath();
            return p;
        };
        ctx.save();
        ctx.shadowColor = '#0006'; ctx.shadowBlur = 3; ctx.shadowOffsetY = 1;
        ctx.fillStyle = '#3a2b1c';
        ctx.fill(shield(12, 88, 5, 44, 29, 69, 96));
        ctx.restore();
        ctx.strokeStyle = '#eadcb8';
        ctx.lineWidth = d * 0.03;
        ctx.stroke(shield(18, 82, 11, 44, 32, 65, 89));
        ctx.save();
        if (s.flip) ctx.scale(-1, 1);
        glyph(ctx, def.icon, 0, -d * 0.06, px * 0.36, '#eadcb8');
        ctx.restore();
    } else {
        const r = px * 0.39;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fillStyle = def.color;
        ctx.fill();
        ctx.strokeStyle = '#0006';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.save();
        if (s.flip) ctx.scale(-1, 1);
        glyph(ctx, def.icon, 0, 0, px * 0.45, '#fff');
        ctx.restore();
    }
    if (s.type && typeColors[s.type]) {
        const d = px * 0.3, cx = px / 2 - px * 0.04 - d / 2, cy = -px / 2 + px * 0.04 + d / 2;
        ctx.beginPath();
        ctx.arc(cx, cy, d / 2, 0, Math.PI * 2);
        ctx.fillStyle = tokenRing(style, typeColors[s.type]);
        ctx.fill();
        ctx.strokeStyle = style.token?.halo ?? '#fff';
        ctx.lineWidth = 2;
        ctx.stroke();
        glyph(ctx, TYPE_ICONS[s.type] || 'fa-circle', cx, cy, px * 0.16, style.token?.halo ?? '#fff');
    }
    /* A label shown only on hover has no place in a picture. Several lines
       are stacked as the page stacks them, 1.1 apart. */
    if (s.label && s.labelShow !== 'hover') {
        const lab = style.label.small;
        const size = Math.max(10, lab.size * CELL * 1.1);
        ctx.font = `${lab.italic ? 'italic ' : ''}${lab.weight} ${size}px ${lab.font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = lab.halo;
        ctx.lineWidth = size * 0.3;
        const lines = s.label.split('\n');
        lines.forEach((line, i) => ctx.strokeText(line, 0, px / 2 + i * size * 1.1));
        ctx.fillStyle = lab.color;
        lines.forEach((line, i) => ctx.fillText(line, 0, px / 2 + i * size * 1.1));
    }
    ctx.restore();
    return !!art || !!filler;
}

/* ------------------------------------------------------------ labels */

function drawLabel(ctx: CanvasRenderingContext2D, l: MapLabel, style: MapStyle): void {
    const t = labelType(l, style, CELL);
    const font = fontOf(t);
    const measure = measureWith(font);
    ctx.save();
    ctx.globalAlpha = t.opacity;
    const T = ctx.getTransform();
    const k = Math.hypot(T.a, T.b);
    applyLabelTransform(ctx, l, t, CELL);
    ctx.font = font;
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = t.halo;
    ctx.lineWidth = t.haloWidth;
    ctx.fillStyle = t.color;
    const plain = isPlain(t);
    const glyphs = plain ? [] : layoutGlyphs(t, measure).glyphs;
    const x0 = plain ? plainLineX(t, measure) : 0;
    const baselines = lineBaselines(t);
    /* `outline` draws only the outermost silhouette — the halo, or the
       letters when there is none — which is what casts the shadow. */
    const paint = (outline: boolean) => {
        const ink = (text: string, x: number, y: number) => {
            if (t.haloWidth > 0) ctx.strokeText(text, x, y);
            if (!outline || t.haloWidth <= 0) ctx.fillText(text, x, y);
        };
        if (plain) {
            (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = t.spacing + 'px';
            ctx.textAlign = t.align;
            /* The same baselines as the page's <tspan>s. */
            baselines.forEach((y, i) => ink(t.lines[i], x0, y));
            return;
        }
        ctx.textAlign = 'center';
        /* Every halo, then every letter, as on the page. */
        const each = (draw: (ch: string) => void) => {
            for (const g of glyphs) {
                ctx.save();
                ctx.translate(g.x, g.y);
                if (g.rot) ctx.rotate(g.rot * Math.PI / 180);
                if (g.sx !== 1 || g.sy !== 1) ctx.scale(g.sx, g.sy);
                draw(g.ch);
                ctx.restore();
            }
        };
        if (t.haloWidth > 0) each((ch) => ctx.strokeText(ch, 0, 0));
        if (!outline || t.haloWidth <= 0) each((ch) => ctx.fillText(ch, 0, 0));
    };
    /* The shadow first, for the whole label at once, so no letter's shadow
       falls across its neighbour. In device px and unturned, as on the page,
       where it sits on a group outside the label's transform. */
    if (t.shadow) {
        const sh = shadowOf(t);
        ctx.save();
        ctx.shadowColor = sh.color;
        ctx.shadowBlur = sh.blur * k;
        ctx.shadowOffsetX = sh.dx * k;
        ctx.shadowOffsetY = sh.dy * k;
        paint(true);
        ctx.restore();
    }
    paint(false);
    ctx.restore();
}

/* ------------------------------------------------------------ tokens */

async function drawToken(ctx: CanvasRenderingContext2D, t: MapToken, style: MapStyle, load: ImageLoader): Promise<boolean> {
    const px = t.size * CELL;
    const ring = Math.max(2, px * 0.07);
    const x = t.x * CELL, y = t.y * CELL;
    const chain = t.kind === 'pokemon' && t.image
        ? pokemonTokenChain(t.image).map((c) => c.url)
        : markerChain(style, t.kind === 'trainer' ? 'trainer' : 'wild');
    const art = await load(chain);
    const look = style.token;
    const color = tokenRing(style, t.color);
    const ringW = look ? Math.max(2, px * 0.05) : ring;
    const inner = px / 2 - ringW;

    ctx.save();
    ctx.shadowColor = look ? '#0005' : '#0007';
    ctx.shadowBlur = look ? 3 : 6;
    ctx.shadowOffsetY = look ? 1 : 2;
    ctx.beginPath();
    ctx.arc(x, y, px / 2, 0, Math.PI * 2);
    ctx.fillStyle = look ? look.disc : '#ffffffd9';
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, inner, 0, Math.PI * 2);
    ctx.clip();
    if (art) {
        ctx.imageSmoothingEnabled = !style.pixelated;
        if (look) ctx.filter = look.filter;
        const d = inner * 2;
        if (/BoxSprites/.test(art.url)) {
            /* A Box sprite is a whole body in a square. The page frames it
               `object-fit: cover; object-position: 50% 30%` and scales it by
               1.25, so it reads as a head in a circle like the rest. */
            const k0 = Math.max(d / art.w, d / art.h);
            const iw = art.w * k0, ih = art.h * k0;
            const cx = -d / 2 + (d - iw) * 0.5 + iw / 2, cy = -d / 2 + (d - ih) * 0.3 + ih / 2;
            const w = iw * 1.25, h = ih * 1.25;
            ctx.drawImage(art.img, x + cx * 1.25 - w / 2, y + cy * 1.25 - h / 2, w, h);
        } else {
            const k = Math.min(d / art.w, d / art.h);
            const w = art.w * k, h = art.h * k;
            ctx.drawImage(art.img, x - w / 2, y - h / 2, w, h);
        }
    } else {
        ctx.fillStyle = color;
        ctx.fillRect(x - inner, y - inner, inner * 2, inner * 2);
        glyph(ctx, t.kind === 'trainer' ? 'fa-user' : 'fa-question', x, y, px * 0.45, '#fff');
    }
    ctx.restore();

    ctx.beginPath();
    ctx.arc(x, y, px / 2 - ringW / 2, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = ringW;
    ctx.stroke();
    if (look) {
        ctx.beginPath();
        ctx.arc(x, y, px / 2 + 0.5, 0, Math.PI * 2);
        ctx.strokeStyle = look.ink;
        ctx.lineWidth = 1;
        ctx.stroke();
    }

    if (t.name && look) {
        /* Lettered like the map's labels: ink on a halo of paper. */
        const size = Math.max(9, px * 0.26);
        ctx.font = `italic 400 ${size}px ${look.font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const ty = y + px / 2 + 2 + size * 0.675;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = look.halo + 'cc';
        ctx.lineWidth = size * 0.3;
        ctx.strokeText(t.name, x, ty);
        ctx.fillStyle = look.ink;
        ctx.fillText(t.name, x, ty);
    } else if (t.name) {
        const size = Math.max(9, px * 0.26);
        ctx.font = `600 ${size}px Outfit, sans-serif`;
        const w = ctx.measureText(t.name).width + size * 0.7;
        const h = size * 1.35;
        ctx.beginPath();
        ctx.roundRect(x - w / 2, y + px / 2 + 2, w, h, size * 0.5);
        ctx.fillStyle = t.color;
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(t.name, x, y + px / 2 + 2 + h / 2);
    }
    return !!art;
}

/** A placed building's label, under its sprite, as the editor letters it. */
function drawPlacedLabel(ctx: CanvasRenderingContext2D, p: MapPlaced): void {
    const b = spriteBox(p);
    const size = 12;
    ctx.save();
    ctx.font = `600 ${size}px Outfit, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    const x = (b.x + b.w / 2) * CELL;
    p.label!.split('\n').forEach((line, i) => {
        const y = (b.y + b.h) * CELL + 4 + i * size * 1.1;
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 3.5;
        ctx.strokeText(line, x, y);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(line, x, y);
    });
    ctx.restore();
}

/* ------------------------------------------------------------ the export */

export interface ExportResult {
    blob: Blob;
    width: number;
    height: number;
    /** Pictures that fell back to their placeholder. */
    missing: number;
}

export interface DrawnMap {
    canvas: HTMLCanvasElement;
    /** The whole picture's size, whatever region was drawn. */
    width: number;
    height: number;
    missing: number;
}

/* The terrain's geometry is the slow part to build and depends only on the
   ground (geometryKey): the live link draws the same map again and again, as
   the editor does, so the last few are kept. */
const geometries: { key: string; geo: TerrainGeometry }[] = [];
function geometryOf(doc: MapDoc, style: MapStyle): TerrainGeometry {
    const key = geometryKey(doc, style);
    const hit = geometries.find((g) => g.key === key);
    if (hit) return hit.geo;
    const geo = buildGeometry(doc, style);
    geometries.unshift({ key, geo });
    geometries.length = Math.min(geometries.length, 3);
    return geo;
}

/** Encodes a canvas. */
export function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
    return new Promise<Blob>((resolve, reject) => {
        try {
            canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The browser could not encode the image.'))), type, quality);
        } catch (e) {
            reject(e);
        }
    });
}

export async function renderMapPng(doc: MapDoc, opts: ExportOptions, load: ImageLoader): Promise<ExportResult> {
    const drawn = await drawMap(doc, opts, load);
    const blob = await canvasBlob(drawn.canvas, opts.type ?? 'image/png', opts.quality);
    return { blob, width: drawn.width, height: drawn.height, missing: drawn.missing };
}

/** The map drawn onto a fresh canvas: the whole picture, or `opts.region` of it. */
export async function drawMap(doc: MapDoc, opts: ExportOptions, load: ImageLoader): Promise<DrawnMap> {
    const style = styleOf(doc.styleId);
    const { w, h, ok } = exportSize(doc, opts.pxPerCell);
    if (!ok) throw new Error('That is too big for one image — choose fewer pixels per cell.');
    const r = opts.region ?? { x: 0, y: 0, w, h };
    const k = opts.pxPerCell / CELL;
    const m = Math.ceil(style.frame.width * k);

    /* Fonts first: a canvas draws with whatever is loaded NOW, and an icon
       font that has not arrived draws its glyphs as empty boxes. */
    const fonts = new Set<string>([`900 20px ${FA_FONT}`, '600 20px Outfit']);
    for (const l of Object.values(style.label)) fonts.add(`${l.italic ? 'italic ' : ''}${l.weight} 20px ${l.font}`);
    for (const l of doc.labels) fonts.add(fontOf({ ...labelType(l, style, CELL), size: 20 }));
    await Promise.all([...fonts].map((f) => document.fonts.load(f).catch(() => [])));

    const textures = new Map<string, LoadedImage | null>();
    await Promise.all(TERRAINS.map(async (t) => { textures.set(t.slug, await load([terrainTextureUrl(style, t.slug)])); }));
    const textureSource: TextureSource = (_s, slug) => textures.get(slug) ?? null;

    const canvas = document.createElement('canvas');
    canvas.width = r.w;
    canvas.height = r.h;
    /* `willReadFrequently` puts the canvas in memory rather than on the GPU.
       A GPU canvas draws the landmarks' icon glyphs, at this size and under
       this transform, with a hairline along the edges of each glyph's box —
       a square of thin lines round every landmark in the picture. The file
       is read back off the canvas anyway, so nothing is lost. */
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = style.backdrop;
    ctx.fillRect(0, 0, r.w, r.h);
    ctx.setTransform(k, 0, 0, k, m - r.x, m - r.y);

    const picture = doc.picture ? await loadPicture(doc.picture.id) : null;
    drawTerrain(ctx, geometryOf(doc, style), doc, style, textureSource, picture);
    if (opts.grid) {
        drawGrid(ctx, { ...doc, grid: { ...doc.grid, show: true, opacity: doc.grid.opacity || 0.5 } }, style, k,
            { x0: 0, y0: 0, x1: doc.cols, y1: doc.rows });
    }

    let missing = 0;
    for (const p of doc.paths) drawPath(ctx, p, style);
    for (const s of doc.stamps) if (!(await drawStamp(ctx, s, style, load))) missing++;
    /* A city or interior (World Builder): the look's filter over the ground
       drawn so far, then its buildings and tokens together, back to front,
       as the editor shows them — under the labels. */
    const city = doc.kind !== 'world';
    if (city) {
        const filter = lookOf(doc.look).ground(doc.styleId);
        if (filter) {
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.filter = filter;
            ctx.globalCompositeOperation = 'copy';
            ctx.drawImage(canvas, 0, 0);
            ctx.restore();
        }
        if (doc.room) drawRoom(ctx, doc.room, CELL, doc.look, doc.cols, doc.rows);
        for (const e of depthOrder(doc.placed, opts.tokens ? doc.tokens : [])) {
            if (e.kind === 'placed') drawPlaced(ctx, e.obj, CELL, doc.look);
            else if (!(await drawToken(ctx, e.obj, style, load))) missing++;
        }
        for (const p of doc.placed) if (p.label && p.labelShow !== 'hover') drawPlacedLabel(ctx, p);
    }
    for (const l of doc.labels) drawLabel(ctx, l, style);
    if (doc.sketches.length) {
        /* Kept on the map: a fat line along the edge would otherwise spill
           into the frame, where the fog does not reach. */
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, doc.cols * CELL, doc.rows * CELL);
        ctx.clip();
        for (const k of doc.sketches) drawSketch(ctx, k, CELL);
        ctx.restore();
    }
    if (opts.tokens && !city) for (const t of doc.tokens) if (!(await drawToken(ctx, t, style, load))) missing++;
    const fog = opts.fog ? fogImage(doc) : null;
    if (fog) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(fog, 0, 0, doc.cols * CELL, doc.rows * CELL);
    }
    return { canvas, width: w, height: h, missing };
}

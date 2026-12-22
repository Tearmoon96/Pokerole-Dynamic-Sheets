import { WORKING_KEY, cardStorageKey } from './cardContext';
import type { CardContext } from './cardContext';
import { defaultCardSheet } from './defaults';
import { lockedGender } from './gender';
import { derivedPoolMax } from './pools';
import type { CardSheet, Specialty } from './types';
import type { PokedexEntry } from '../data/types';
import type { MonEntry, TrainerState } from '../state/types';
import { coerceSheet } from '../state/coerce';
import { showAlert } from '../lib/dialog';

/* Where a card sheet is read from and written to: inside the trainer's working
   set when the card was opened from a licence, else its own localStorage key. */

interface WorkingSetShape {
    trainers: { id: string; name: string; fileName: string | null; data: TrainerState }[];
    active: number;
}

export function readWorking(): WorkingSetShape | null {
    try {
        const w = JSON.parse(localStorage.getItem(WORKING_KEY) || 'null');
        if (!w || typeof w !== 'object' || !Array.isArray(w.trainers)) return null;
        /* Entries that are not trainers at all are no entries. The sheets
           inside are checked where they are read (normalizeCardSheet). */
        w.trainers = w.trainers.filter((t: unknown) => !!t && typeof t === 'object' && !Array.isArray(t));
        return w;
    } catch { return null; }
}

function workingTrainer(w: WorkingSetShape | null, trainerId: string | null) {
    return (w && Array.isArray(w.trainers)) ? w.trainers.find((t) => t.id === trainerId) : null;
}

/** Locate this card's Pokémon inside the trainer, wherever it now sits: by uid
    across the team and every PC box, else by the legacy slot index. Returns the
    live object out of `w`, so callers mutate it and write `w` back. */
export function trainerMonEntry(w: WorkingSetShape | null, ctx: CardContext): MonEntry | null {
    const t = workingTrainer(w, ctx.trainerId);
    if (!t || !t.data) return null;
    const team = Array.isArray(t.data.team) ? t.data.team : [];
    if (ctx.monUid) {
        const hit = team.find((s) => s && s.uid === ctx.monUid);
        if (hit) return hit;
        const boxes = Array.isArray(t.data.boxes) ? t.data.boxes : [];
        for (const b of boxes) {
            const mon = ((b && Array.isArray(b.mons)) ? b.mons : [])
                .find((m) => m && m.uid === ctx.monUid);
            if (mon) return mon;
        }
        /* Released while this tab was open: fall through to the slot index only
           if the URL carried one, otherwise write nothing rather than clobber
           whoever holds that slot now. */
        if (isNaN(ctx.trainerSlot)) return null;
    }
    return team[ctx.trainerSlot] || null;
}

/** Merge a saved sheet onto a fresh default, running every migration the page
    has accumulated. */
export function normalizeCardSheet(p: PokedexEntry, parsed: Partial<CardSheet> | null): CardSheet {
    const base = defaultCardSheet(p);
    /* A value of the wrong kind goes, and the default below takes its place
       (state/coerce.ts). */
    parsed = coerceSheet(parsed);
    if (!parsed) return base;

    const sheet: CardSheet = { ...base, ...parsed };
    /* Sheets saved before the status tracker existed have no status object;
       partial ones get the missing keys back. */
    sheet.status = { ...base.status, ...(parsed.status || {}) };
    /* Poison used to be a plain on/off toggle; it now cycles through Poisoned
       and Badly Poisoned, so a sheet saved poisoned before that has no stage. */
    if (sheet.status.major === 'poison' && !sheet.status.poisonStage) sheet.status.poisonStage = 1;
    /* Disable used to sit among the status icons, but it afflicts a Move rather
       than the Pokémon; it is now a toggle on the move card. An old sheet has no
       way to say which Move it meant, so the flag is simply dropped. */
    delete (sheet.status as unknown as Record<string, unknown>).disable;

    // Migrate old string-based specialties to object-based
    if (sheet.specialties && sheet.specialties.length > 0) {
        sheet.specialties = (sheet.specialties as unknown[]).map((spec): Specialty => {
            if (typeof spec === 'string') return { name: spec, value: 1 };   // default to 1 filled dot
            return spec as Specialty;
        });
    }

    /* Social attributes used to start at a base of 1; they now start at 0 so a
       value of 0 is possible. Older sheets get +1 trained on each social stat
       (unless the base was customised) so their existing totals are preserved. */
    if (!parsed.socialBaseZeroMigrated) {
        sheet.trainedStats = sheet.trainedStats || {};
        (['tough', 'cool', 'beauty', 'cute', 'clever'] as const).forEach((key) => {
            if (sheet.customBaseStats[key] === undefined) {
                sheet.trainedStats[key] = (sheet.trainedStats[key] || 0) + 1;
            }
        });
    }
    sheet.socialBaseZeroMigrated = true;
    /* The stats editor used to write every social base as 1 (`parseInt(x) ||
       1`) whenever any stat was saved, which put an unclickable base dot on
       all five. A social attribute has no base but 0; drop any override. */
    if (sheet.customBaseStats) {
        const cleaned = { ...sheet.customBaseStats };
        (['tough', 'cool', 'beauty', 'cute', 'clever'] as const).forEach((key) => { delete cleaned[key]; });
        sheet.customBaseStats = cleaned;
    }

    /* Pool sizes used to be stored as absolute numbers, which froze HP and Will
       the moment either was resized by hand — raising Vitality (or evolving)
       then changed nothing. Turn an old absolute into the offset it represents,
       measured against the pool the current attributes derive. */
    const src = { pokemon: p, sheet };
    if (parsed.hpMax != null) {
        sheet.hpMaxBonus = parsed.hpMax - derivedPoolMax(src, 'hp');
        sheet.hpMax = null;
    }
    if (parsed.willMax != null) {
        sheet.willMaxBonus = parsed.willMax - derivedPoolMax(src, 'will');
        sheet.willMax = null;
    }
    /* A genderless or single-gender species carries the dex's answer, whatever
       the sheet said: the toggle used to let any species cycle ♂/♀, and a wild
       rolled by hand or an evolution into a single-gender line can disagree. */
    const locked = lockedGender(p);
    if (locked !== null) sheet.gender = locked;
    return sheet;
}

export function loadCardSheet(p: PokedexEntry, ctx: CardContext): CardSheet {
    let saved: string | null = null;
    if (ctx.inTrainerMode) {
        const entry = trainerMonEntry(readWorking(), ctx);
        saved = (entry && entry.sheet) ? JSON.stringify(entry.sheet) : null;
    } else {
        saved = localStorage.getItem(cardStorageKey(ctx, p._id));
    }
    if (!saved) return defaultCardSheet(p);
    try {
        return normalizeCardSheet(p, JSON.parse(saved));
    } catch (e) {
        console.error('Error parsing saved state:', e);
        return defaultCardSheet(p);
    }
}

/** False when the browser refused the write — its storage is full — and the
    sheet on screen is therefore NOT kept. The caller says so: this used to
    swallow the failure, and a card went on showing edits that were gone at
    the next reload.

    The trainer's slot says which species it holds, and a save never changes
    that. It used to: a card tab the browser had put to sleep came back from
    its old address after the Pokémon had evolved elsewhere, and its next save
    turned the species back without a word. Now nothing is written, and the
    card moves to the species in the slot (`syncFromStorage`). Changing it on
    purpose is `setSlotSpecies`, or an evolution. */
export function saveCardSheet(p: PokedexEntry, ctx: CardContext, sheet: CardSheet): boolean {
    if (ctx.inTrainerMode) {
        const w = readWorking();
        const entry = trainerMonEntry(w, ctx);
        if (entry && entry.dexId && entry.dexId !== p._id) return true;
        if (entry) {
            entry.sheet = sheet;
            entry.dexId = p._id;
            try { localStorage.setItem(WORKING_KEY, JSON.stringify(w)); } catch { return false; }
        }
        return true;
    }
    try { localStorage.setItem(cardStorageKey(ctx, p._id), JSON.stringify(sheet)); }
    catch { return false; }
    return true;
}

/** The species a trainer's slot holds, for a card opened from one. */
export function slotSpecies(ctx: CardContext): string | null {
    return ctx.inTrainerMode ? trainerMonEntry(readWorking(), ctx)?.dexId || null : null;
}

/** Puts another species in the slot, its sheet kept: Load Pokémon on a card
    opened from a trainer. False when storage refused it. */
export function setSlotSpecies(ctx: CardContext, dexId: string): boolean {
    const w = readWorking();
    const entry = trainerMonEntry(w, ctx);
    if (!entry) return true;
    entry.dexId = dexId;
    try { localStorage.setItem(WORKING_KEY, JSON.stringify(w)); } catch { return false; }
    return true;
}

let fullTold = false;

/** Says, once per page, that a change could not be kept. */
export function tellStorageFull(): void {
    if (fullTold) return;
    fullTold = true;
    void showAlert('This browser\u2019s storage is full, so changes to this card are not being kept.\n\n'
        + 'Open the Trainer\u2019s License and press Save All, then close trainers you are not using, or remove '
        + 'maps and custom art you no longer need. Changes made here until then will be lost on reload.',
        { title: 'Browser storage is full', icon: 'fa-triangle-exclamation', danger: true });
}

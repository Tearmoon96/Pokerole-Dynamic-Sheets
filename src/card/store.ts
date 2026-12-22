import { loadCardSheet, readWorking, saveCardSheet, tellStorageFull, trainerMonEntry } from './persistence';
import { WORKING_KEY, cardStorageKey } from './cardContext';
import type { CardContext } from './cardContext';
import type { CardSheet } from './types';
import type { PokedexEntry } from '../data/types';
import type { StatSource } from './pools';
import { npcReadOnly } from '../state/npcMode';

/* One mutable store behind the card, in the same shape as the trainer sheet's.

   The store owns both halves, the species and its sheet, and hands them out
   together as the StatSource every calculation takes. The species does not
   change under it: evolving, mega-evolving and loading another Pokémon all
   reopen the page on the new one. */

type Listener = () => void;

export class CardStore {
    private listeners = new Set<Listener>();
    private version = 0;
    /** The stored text of this card's sheet as this tab last read or wrote
        it: another tab's write is told apart by it no longer matching. */
    private lastRaw: string | null = null;
    /** The whole working set as text, last time it was looked through: every
        trainer with every Pokémon, so it is only parsed when it changed. */
    private lastWorking: string | null = null;

    pokemon: PokedexEntry;
    sheet: CardSheet;
    readonly ctx: CardContext;

    constructor(pokemon: PokedexEntry, ctx: CardContext, sheet?: CardSheet) {
        this.pokemon = pokemon;
        this.ctx = ctx;
        this.sheet = sheet ?? loadCardSheet(pokemon, ctx);
        this.remember();
    }

    private remember(): void {
        this.lastRaw = this.stored().raw;
        this.lastWorking = this.working();
    }

    private working(): string | null {
        if (!this.ctx.inTrainerMode) return null;
        try { return localStorage.getItem(WORKING_KEY); } catch { return null; }
    }

    /** This card's sheet as storage has it now, and the species its trainer
        slot says it is (null for a card that is not in a trainer). */
    private stored(): { raw: string | null; dexId: string | null } {
        if (this.ctx.inTrainerMode) {
            const entry = trainerMonEntry(readWorking(), this.ctx);
            return { raw: entry && entry.sheet ? JSON.stringify(entry.sheet) : null, dexId: entry ? entry.dexId || null : null };
        }
        let raw: string | null = null;
        try { raw = localStorage.getItem(cardStorageKey(this.ctx, this.pokemon._id)); } catch { /* private mode */ }
        return { raw, dexId: null };
    }

    subscribe = (cb: Listener): (() => void) => {
        this.listeners.add(cb);
        return () => { this.listeners.delete(cb); };
    };

    getSnapshot = (): number => this.version;

    notify(): void {
        this.version++;
        this.listeners.forEach((l) => l());
    }

    /** The pair every pool and move calculation takes. */
    get src(): StatSource {
        return { pokemon: this.pokemon, sheet: this.sheet };
    }

    /** Apply a mutation to the sheet, persist it and re-render. */
    update(mutate: (s: CardSheet) => void): void {
        /* A Pokémon of a GM's trainer this player may only look at. */
        if (npcReadOnly()) { this.notify(); return; }
        const next = { ...this.sheet };
        mutate(next);
        this.sheet = next;
        this.save();
        this.notify();
    }

    save(): void {
        if (npcReadOnly()) return;
        if (!saveCardSheet(this.pokemon, this.ctx, this.sheet)) {
            /* Not kept. Storage still has the older sheet, and reading it
               back (syncFromStorage) would put that on screen: remember what
               is there as seen, so this tab keeps showing its own. */
            this.remember();
            tellStorageFull();
            return;
        }
        this.remember();
    }

    /** Re-read from storage — for when another tab has written the sheet. */
    reload(): void {
        this.sheet = loadCardSheet(this.pokemon, this.ctx);
        this.remember();
        this.notify();
    }

    /** Takes in what another tab wrote to this card's sheet — the rolling
        table's or the GM screen's HP, Will, status or combat offsets. Nothing
        happens unless the stored text changed since this tab last saw it, so
        the card's own edits never bounce back. Returns the new species when
        the trainer's slot holds another one now (a Mega Evolution made at the
        table): the caller reopens the card on it, since saving here would put
        the old species back. */
    syncFromStorage(): string | null {
        const working = this.working();
        if (this.ctx.inTrainerMode && working === this.lastWorking) return null;
        const now = this.stored();
        if (now.dexId && now.dexId !== this.pokemon._id) return now.dexId;
        this.lastWorking = working;
        if (now.raw === null || now.raw === this.lastRaw) return null;
        this.reload();
        return null;
    }
}

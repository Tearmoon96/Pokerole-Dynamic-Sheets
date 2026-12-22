import type { ItemEntry, MoveEntry, PokedexEntry } from '../data/types';
import { damageBonuses } from '../gm/moves';
import type { DamageBonus } from '../gm/moves';
import { RANKS } from '../lib/ranks';
import { formatPoolTotal, painPenalty, resolvePoolString } from './pools';
import type { StatSource } from './pools';
import type { CardSheet, MoveOverride } from './types';

/* One move as the card works with it: the dataset record plus whatever the
   sheet has overridden, and the fields the card adds on top. */
export interface CardMove extends MoveEntry {
    Accuracy3?: string;
    AccuracyOffset?: number;
    PowerOffset?: number;
    AilmentOverride?: string;
    Learned?: string;
    Attributes?: { AccuracyReduction?: number;[key: string]: unknown };
    AddedEffects?: { Ailments?: { Type: string; Affects?: string; ChanceDice?: number }[];[key: string]: unknown };
}

/** The species' own learnset, each move with the rank it is learned at. */
export function speciesMovesOf(p: PokedexEntry, moves: MoveEntry[]): CardMove[] {
    return (p.Moves || [])
        .map((m) => {
            const full = moves.find((x) => x.Name === m.Name);
            return full ? ({ ...full, Learned: m.Learned } as CardMove) : null;
        })
        .filter((m): m is CardMove => !!m);
}

/** The moves added by hand on this sheet. */
export function customMovesOf(sheet: CardSheet, moves: MoveEntry[]): CardMove[] {
    return sheet.customMoves
        .map((name) => moves.find((m) => m.Name === name))
        .filter((m): m is MoveEntry => !!m)
        .map((m) => ({ ...(m as CardMove), Learned: 'Custom' }));
}

/** Items by the name typed on a sheet, whatever its case. */
export function itemFinder(items: ItemEntry[]): (name: string) => ItemEntry | null {
    return (name) => {
        const want = String(name || '').trim().toLowerCase();
        if (!want) return null;
        return items.find((i) => String(i.Name || '').trim().toLowerCase() === want) || null;
    };
}

export function applyMoveOverrides(sheet: CardSheet, move: CardMove): CardMove {
    const o: MoveOverride | undefined = sheet.moveOverrides[move.Name];
    if (!o) return move;
    const m: CardMove = { ...move };
    if (o.acc1 !== undefined) m.Accuracy1 = o.acc1;
    if (o.acc2 !== undefined) m.Accuracy2 = o.acc2;
    if (o.acc3 !== undefined) m.Accuracy3 = o.acc3;
    if (o.power !== undefined) m.Power = o.power;
    if (o.accOffset !== undefined) m.AccuracyOffset = o.accOffset;
    if (o.powOffset !== undefined) m.PowerOffset = o.powOffset;
    if (o.damage !== undefined) { m.Damage1 = o.damage; m.Damage2 = ''; }
    if (o.target !== undefined) m.Target = o.target;
    if (o.effect !== undefined) m.Effect = o.effect;
    if (o.ailment !== undefined) m.AilmentOverride = o.ailment;
    return m;
}

/* A move's own accuracy penalty — the rulebook's "Low Accuracy N".

   Always a penalty: the field is named Reduction, every Effect string in the
   dataset that mentions it says "Low Accuracy", and "High Accuracy" appears
   nowhere in Pokerole. Three records (Head Smash, Bleakwind Storm, Triple Axel)
   carry a positive number contradicting their own text, so the magnitude is what
   counts — trusting the sign would hand those three a bonus instead of the
   penalty they describe. */
export function moveAccuracyPenalty(move: CardMove): number {
    const n = move.Attributes && move.Attributes.AccuracyReduction;
    return n ? -Math.abs(n) : 0;
}

export function ailmentSummary(move: CardMove): string {
    if (!move.AddedEffects || !move.AddedEffects.Ailments) return '';
    return move.AddedEffects.Ailments.map((a) => {
        let s = a.Type;
        if (a.Affects) s += ' on ' + a.Affects;
        if (a.ChanceDice) s += ` (${a.ChanceDice} Chance Die/Dice)`;
        return s;
    }).join('; ');
}

export interface MoveTotals {
    acc: string | null;
    pow: string | null;
    accOffset: number;
    movePenalty: number;
    userOffset: number;
    /** Pain travels as a flag, never folded into the pools — see below. */
    pain: number;
    accBase: number;
    powBase: number;
    powOffset: number;
    /** STAB and a type-boosting held item, each a die on the damage pool.
        Empty unless the caller passed an item lookup. */
    bonus: DamageBonus;
}

/** Dice pool totals: resolve stat/skill names against the sheet's current values. */
export function computeMoveTotals(
    src: StatSource, move: CardMove,
    /* Given, the damage total also counts STAB (+1 die when the move shares a
       type with the Pokémon) and a held item that boosts the move's type
       (Charcoal: +1 to every Fire move, whatever the holder's own type) —
       the same two the GM screen's move panel adds. */
    itemByName?: (name: string) => ItemEntry | null,
): MoveTotals {
    /* Two separate things, and only one of them is in the pool. What the user
       typed into the move editor adds or removes dice. The move's own Low
       Accuracy does not: the whole pool is rolled, and it then takes that many
       successes off the result — exactly as Pain does. So it travels as a flag
       beside the total, like Pain, and never inside it. */
    const movePenalty = moveAccuracyPenalty(move);
    const userOffset = move.AccuracyOffset || 0;
    /* Pain is NOT in the totals. It takes a success off the result of the roll,
       flat — it does not shrink the pool you roll, which is what these numbers
       are. So it travels with the totals only as a flag, to be drawn beside them
       and subtracted from the successes once the dice are read. */
    const pain = -painPenalty(src);
    const accOffset = userOffset;
    const powOffset = move.PowerOffset || 0;

    let acc: string | null = null;
    let accBase = 0;
    const accParts = [move.Accuracy1, move.Accuracy2, move.Accuracy3].filter(Boolean) as string[];
    if (accParts.length > 0 || movePenalty || userOffset) {
        /* Offset is a flat modifier added on top of the resolved stat pool,
           applied after the stat totals so it always reads as the final value. */
        const r = resolvePoolString(src, accParts.join(' + '));
        accBase = r.total;
        acc = formatPoolTotal(r, accOffset);
    }
    let pow: string | null = null;
    let powBase = 0;
    const noBonus: DamageBonus = { parts: [], total: 0 };
    const hasPower = move.Power > 0 || !!move.Damage1 || !!move.Damage2 || !!powOffset;
    const bonus = itemByName && hasPower
        ? damageBonuses(src.pokemon, src.sheet, move, itemByName) : noBonus;
    if (hasPower) {
        const r = resolvePoolString(src, [move.Damage1, move.Damage2].filter(Boolean).join(' + '));
        powBase = r.total + (move.Power || 0);
        pow = formatPoolTotal(r, (move.Power || 0) + powOffset + bonus.total);
    }
    return { acc, pow, accOffset, movePenalty, userOffset, pain, accBase, powBase, powOffset, bonus };
}

/** Signed number with a real minus sign, for anything the reader has to add up. */
export function signed(n: number): string {
    return (n > 0 ? '+' : '\u2212') + Math.abs(n);
}

/* Custom moves on top, then the eight ranks in RANKS order. Derived from the
   one list rather than spelt out: the old hand-written copy stopped at Ace, so
   Master and Champion moves — over a thousand learnset entries — sorted to the
   end tied and could not be filtered on. */
export const RANK_ORDER: Record<string, number> = Object.fromEntries(
    [['Custom', 0], ...RANKS.map((r, i) => [r, i + 1])],
);

export const ATTR_ICONS: Record<string, string> = {
    SoundMove: 'fa-volume-high',
    IgnoreDefenses: 'fa-shield-halved',
    NeverMiss: 'fa-crosshairs',
    UserFaints: 'fa-skull',
    Duration: 'fa-clock',
    ProjectileMove: 'fa-meteor',
    WindMove: 'fa-wind',
};

/** The move list in the order it is drawn: rank order, then any saved drag
    arrangement, then pinned moves floated to the very top. */
export function getOrderedMoves(
    speciesMoves: CardMove[], customMoves: CardMove[], sheet: CardSheet,
): CardMove[] {
    const allMoves = speciesMoves.concat(customMoves);
    const sorted = allMoves.slice().sort((a, b) =>
        (RANK_ORDER[a.Learned ?? ''] ?? 99) - (RANK_ORDER[b.Learned ?? ''] ?? 99));
    let ordered = sorted;
    if (sheet.moveOrder.length > 0) {
        /* A saved drag arrangement wins; names not in it (moves added after the
           last drag) sort first, like the Custom-on-top default. */
        const pos = new Map(sheet.moveOrder.map((n, i) => [n, i]));
        ordered = sorted.sort((a, b) => (pos.get(a.Name) ?? -1) - (pos.get(b.Name) ?? -1));
    }
    /* Pinned moves float to the very top, in pin order; the sort is stable so
       everything else keeps its relative position. */
    const pinned = sheet.pinnedMoves || [];
    if (pinned.length > 0) {
        const pinPos = new Map(pinned.map((n, i) => [n, i]));
        ordered = ordered.slice().sort((a, b) =>
            (pinPos.has(a.Name) ? pinPos.get(a.Name)! : Infinity)
            - (pinPos.has(b.Name) ? pinPos.get(b.Name)! : Infinity));
    }
    return ordered;
}

/** The Low Accuracy glyph's own words. `penalty` is negative. */
export function lowAccuracyTitle(penalty: number): string {
    const n = Math.abs(penalty);
    return 'Low Accuracy ' + n + ': \u2212' + n + (n === 1 ? ' success' : ' successes')
        + ' after the roll. The pool is rolled in full.';
}

export function painFlagTitle(pain: number): string {
    const n = Math.abs(pain);
    return (n > 1 ? 'Severe Pain: ' : 'Pain: ') + '\u2212' + n + (n === 1 ? ' success' : ' successes');
}

/* Spells the sum out on hover of the badge itself, so no glyph has to carry the
   whole story. A title on a child wins over this one, which is exactly what we
   want: on a glyph you get that glyph\u2019s meaning, anywhere else in the badge
   you get the arithmetic. */
export function totalTitle(totals: MoveTotals, kind: 'acc' | 'pow'): string {
    const acc = kind === 'acc';
    const manual = acc ? totals.userOffset : totals.powOffset;
    const extras = acc ? [] : totals.bonus.parts;
    if (!manual && !extras.length) return '';
    const base = acc ? totals.accBase : totals.powBase;
    const bits = [(acc ? 'Accuracy pool ' : 'Power ') + base];
    if (manual) bits.push('manual offset ' + signed(manual));
    extras.forEach((b) => bits.push(b.label + ' ' + signed(b.value)));
    /* Pain and the move's Low Accuracy are absent on purpose: neither is part
       of this sum. Each has its own glyph saying what it costs, off the
       successes rather than the pool. */
    const extra = extras.reduce((a, b) => a + b.value, 0);
    return bits.join(' \u00b7 ') + ' = ' + (base + manual + extra);
}

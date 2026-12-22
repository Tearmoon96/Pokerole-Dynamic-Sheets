import type { AppData } from '../../data/types';
import type { PokedexEntry } from '../../data/types';
import type { CardSheet } from '../../card/types';
import type { PokemonSheet } from '../../state/types';
import type { StatSource } from '../../card/pools';
import {
    defenceValue, getPoolMax, getStatBase, getStatMax, resolvePoolValue,
} from '../../card/pools';
import {
    applyMoveOverrides, computeMoveTotals, customMovesOf, getOrderedMoves, itemFinder, moveAccuracyPenalty,
    speciesMovesOf,
} from '../../card/moves';
import type { CardMove } from '../../card/moves';
import { rankIndex } from '../../lib/ranks';
import { COMBAT_STATS, SOCIAL_STATS, STAT_LABELS } from '../../lib/pills';
import { typeColors } from '../../lib/themeTables';
import { TYPE_EFF_ROWS, computeTypeEffectiveness } from '../../card/typeChart';
import { MonSprite } from '../common/MonSprite';
import { megaStoneOf } from '../common/MonName';
import { stripMegaSuffix } from '../../lib/sprites';
import { CATEGORIES } from '../card/SkillsPanel';
import { DotRow, Fact, PoolBoxes, Section, dice } from './parts';

export type MoveChoice = 'pinned' | 'rank' | 'all';
export interface PokemonPrintOptions { moves: MoveChoice; effects: boolean; notes: boolean }

const GENDER: Record<string, string> = { M: '♂', F: '♀' };
const MAJOR: Record<string, string> = {
    burn: 'Burn', paralysis: 'Paralysis', poison: 'Poisoned', frozen: 'Frozen', sleep: 'Sleep',
};

function movesOf(src: StatSource, data: AppData): CardMove[] {
    const { pokemon, sheet } = src;
    return getOrderedMoves(speciesMovesOf(pokemon, data.moves), customMovesOf(sheet, data.moves), sheet);
}

/** What the page offers first: the pinned moves when there are some, else what
    the Pokémon's rank can use, else the lot. */
export function defaultMoveChoice(sheet: CardSheet): MoveChoice {
    if ((sheet.pinnedMoves || []).length) return 'pinned';
    return rankIndex(sheet.rank) >= 0 ? 'rank' : 'all';
}

export function pickMoves(src: StatSource, data: AppData, choice: MoveChoice): CardMove[] {
    const all = movesOf(src, data);
    if (choice === 'pinned') return all.filter((m) => (src.sheet.pinnedMoves || []).includes(m.Name));
    const rank = rankIndex(src.sheet.rank);
    /* A rank of the table's own, or none: there is nothing to cut at. */
    if (choice === 'all' || rank < 0) return all;
    return all.filter((m) => rankIndex(m.Learned) <= rank);
}

function conditions(sheet: CardSheet): string {
    const s = sheet.status;
    if (!s) return '';
    const list: string[] = [];
    if (s.major === 'burn') list.push('Burn' + (s.burnDegree > 1 ? ', degree ' + s.burnDegree : ''));
    else if (s.major === 'poison') list.push(s.poisonStage > 1 ? 'Badly Poisoned' : 'Poisoned');
    else if (s.major) list.push(MAJOR[s.major] || s.major);
    if (s.confusion) list.push('Confusion');
    if (s.flinch) list.push('Flinch');
    if (s.inLove) list.push('In Love');
    return list.join(', ');
}

function MoveRow({ src, move, data, effects }: { src: StatSource; move: CardMove; data: AppData; effects: boolean }) {
    const m = applyMoveOverrides(src.sheet, move);
    const t = computeMoveTotals(src, m, itemFinder(data.items));
    const acc = [m.Accuracy1, m.Accuracy2, m.Accuracy3].filter(Boolean).join(' + ');
    const dmg = [m.Damage1, m.Damage2].filter(Boolean).join(' + ');
    const low = moveAccuracyPenalty(m);
    return (
        <tbody className={src.sheet.disabledMove === m.Name ? 'pr-off' : undefined}>
            <tr>
                <td>
                    <b>{m.Name}</b>
                    {src.sheet.disabledMove === m.Name && ' (disabled)'}
                </td>
                <td><i className="pr-type" style={{ background: typeColors[m.Type] || '#999' }} />{m.Type}</td>
                <td>{m.Category || '—'}</td>
                <td><b>{t.acc ?? '—'}</b> <small>{acc}{low ? ' (Low Accuracy ' + Math.abs(low) + ')' : ''}</small></td>
                <td>
                    <b>{t.pow ?? '—'}</b>{' '}
                    <small>
                        {[dmg, m.Power ? 'Power ' + m.Power : '', ...t.bonus.parts.map((b) => b.label + ' +' + b.value)]
                            .filter(Boolean).join(' + ')}
                    </small>
                </td>
                <td>{m.Target || '—'}</td>
            </tr>
            {effects && (m.Effect || m.AilmentOverride) && (
                <tr className="pr-effect">
                    <td colSpan={6}>
                        {m.Effect}{m.AilmentOverride ? ' Ailment: ' + m.AilmentOverride + '.' : ''}
                    </td>
                </tr>
            )}
        </tbody>
    );
}

export function PokemonPrint({ pokemon: p, sheet, data, options, trainer }: {
    pokemon: PokedexEntry;
    sheet: CardSheet;
    data: AppData;
    options: PokemonPrintOptions;
    trainer?: string;
}) {
    const src: StatSource = { pokemon: p, sheet };
    const stone = megaStoneOf(p);
    const species = stone ? stripMegaSuffix(p.Name) : p.Name;
    const val = (k: string) => resolvePoolValue(src, k) || 0;
    const own = (k: string) => getStatBase(src, k) + (sheet.trainedStats[k] || 0);
    const types = [p.Type1, p.Type2].filter((t) => t && t !== 'None');

    const names = [p.Ability1, p.Ability2, p.HiddenAbility].filter(Boolean);
    if (sheet.customAbility && !names.some((n) => n.toLowerCase() === sheet.customAbility.toLowerCase())) {
        names.push(sheet.customAbility);
    }
    const inUse = sheet.abilityInUse || (names.length === 1 ? names[0] : '');
    const chart = computeTypeEffectiveness(types, inUse);
    const against = TYPE_EFF_ROWS.filter((r) => r.key !== '1' && chart[r.key].length);
    const moves = pickMoves(src, data, options.moves);
    const state = conditions(sheet);
    const def = defenceValue(src, 'def').total, spDef = defenceValue(src, 'spDef').total;

    return (
        <article className="pr-sheet" style={{ ['--pr-accent' as string]: typeColors[p.Type1] || '#c8383b' }}>
            <header className="pr-head">
                <MonSprite
                    pokemon={p} sheet={sheet as unknown as PokemonSheet} loading="eager" className="pr-sprite"
                    preview={{ spriteType: sheet.spriteType || 'Home' }}
                />
                <div className="pr-title">
                    <h1>
                        {sheet.nickname || species} {GENDER[sheet.gender] || ''}
                        {sheet.shiny && <small> ★ Shiny</small>}
                    </h1>
                    <p>
                        {sheet.nickname && species + ' · '}{stone && stone + ' · '}#{p.DexID || p.Number}
                        {types.map((t) => (
                            <span className="pr-tag" key={t}>
                                <i className="pr-type" style={{ background: typeColors[t] || '#999' }} />{t}
                            </span>
                        ))}
                    </p>
                    <div className="pr-facts">
                        {trainer !== undefined && <Fact label="Trainer">{trainer}</Fact>}
                        <Fact label="Rank">{sheet.rank}</Fact>
                        <Fact label="Nature">{sheet.nature}</Fact>
                        <Fact label="Held item">{sheet.heldItem}</Fact>
                        <Fact label="EXP">{String(sheet.exp || 0)}</Fact>
                        <Fact label="Happiness">{String(sheet.happiness)}</Fact>
                        <Fact label="Loyalty">{String(sheet.loyalty)}</Fact>
                        {!!sheet.disobedience && <Fact label="Disobedience">{String(sheet.disobedience)}</Fact>}
                        {state && <Fact label="Condition">{state}</Fact>}
                    </div>
                </div>
            </header>

            <div className="pr-pools">
                <PoolBoxes label="HP" value={sheet.hp} max={getPoolMax(src, 'hp')} />
                <PoolBoxes label="Will" value={sheet.will} max={getPoolMax(src, 'will')} />
            </div>
            <div className="pr-facts pr-quick">
                <Fact label="Defense">{String(def)}</Fact>
                <Fact label="Sp. Defense">{String(spDef)}</Fact>
                <Fact label="Initiative">{'1d6 + ' + (val('dexterity') + val('alert'))}</Fact>
                <Fact label="Evasion">{dice(val('dexterity') + val('evasion'))}</Fact>
                <Fact label="Clash (Strength)">{dice(val('strength') + val('clash'))}</Fact>
                <Fact label="Clash (Special)">{dice(val('special') + val('clash'))}</Fact>
            </div>

            <div className="pr-cols pr-cols-2">
                <Section title="Attributes">
                    {COMBAT_STATS.map((k) => <DotRow key={k} label={STAT_LABELS[k]} value={own(k)} max={getStatMax(src, k)} />)}
                </Section>
                <Section title="Social Attributes">
                    {SOCIAL_STATS.map((k) => <DotRow key={k} label={STAT_LABELS[k]} value={own(k)} max={getStatMax(src, k)} />)}
                </Section>
            </div>

            <Section title="Skills">
                <div className="pr-cols pr-cols-4">
                    {CATEGORIES.map((c) => (
                        <div key={c.key}>
                            <h3>{c.label}{sheet.categoryEnabled[c.key] ? ' ' + (sheet.categoryRatings[c.key] || 0) : ''}</h3>
                            {c.skills.map((s) => <DotRow key={s.key} label={s.label} value={sheet.skills[s.key] || 0} />)}
                        </div>
                    ))}
                </div>
                {sheet.specialties.some((s) => s.name) && (
                    <div className="pr-cols pr-cols-4">
                        {sheet.specialties.filter((s) => s.name).map((s, i) => <DotRow key={i} label={s.name} value={s.value || 0} />)}
                    </div>
                )}
            </Section>

            <Section title="Abilities">
                {names.map((n) => {
                    const info = data.abilities.find((a) => a.Name.toLowerCase() === n.toLowerCase());
                    return (
                        <p key={n} className={'pr-ability' + (inUse && n !== inUse ? ' pr-off' : '')}>
                            <b>{n}</b>
                            {n === p.HiddenAbility && ' (hidden)'}
                            {names.length > 1 && n === inUse && ' (in use)'}
                            {info?.Effect && <>: {info.Effect}</>}
                        </p>
                    );
                })}
            </Section>

            {against.length > 0 && (
                <Section title="Damage taken by type">
                    <p className="pr-against">
                        {against.map((r) => <span key={r.key}><b>{r.label}</b> {chart[r.key].join(', ')}</span>)}
                    </p>
                </Section>
            )}

            {moves.length > 0 && (
                <Section title={'Moves' + (options.moves === 'pinned' ? ' (pinned)' : '')} className="pr-long">
                    <table className="pr-moves">
                        <thead>
                            <tr><th>Move</th><th>Type</th><th>Kind</th><th>Accuracy</th><th>Damage</th><th>Target</th></tr>
                        </thead>
                        {moves.map((m, i) => <MoveRow key={i} src={src} move={m} data={data} effects={options.effects} />)}
                    </table>
                </Section>
            )}

            {options.notes && sheet.notes.trim() && (
                <Section title="Notes" className="pr-long"><p className="pr-text">{sheet.notes}</p></Section>
            )}
        </article>
    );
}

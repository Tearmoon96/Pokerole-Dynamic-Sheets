import { useEffect, useState } from 'react';
import { useSheetStore } from '../../state/SheetContext';
import { useAppData } from '../../data/AppDataContext';
import { poolMax } from '../../state/defaults';
import { EQUIP_SLOTS } from '../../state/constants';
import { COMBAT_STATS, SKILL_GROUPS, SOCIAL_STATS, STAT_LABELS } from '../../lib/pills';
import { readCustomImage } from '../../lib/fileSystem';
import { photoAdjustVars } from '../../lib/photo';
import { normalizeCardSheet } from '../../card/persistence';
import { getPoolMax } from '../../card/pools';
import type { CardSheet } from '../../card/types';
import type { PokedexEntry } from '../../data/types';
import type { BagItem, MonEntry, TrainerState } from '../../state/types';
import { MonName } from '../common/MonName';
import { MonSprite } from '../common/MonSprite';
import { POTION_TYPES, chargesOf } from '../license/Potions';
import { PokemonPrint, defaultMoveChoice } from './PokemonPrint';
import { DotRow, Fact, PoolBoxes, Section, dice } from './parts';
import { PrintCheck, PrintChoice, PrintDialog } from './PrintDialog';

type TeamChoice = 'none' | 'list' | 'cards';

/** The photo's frame on the License, whose offsets are in its pixels. */
const ARCH_HEIGHT = 330;
const PRINT_PHOTO = 150;

function BagList({ title, items }: { title: string; items: BagItem[] }) {
    const kept = items.filter((i) => i.name);
    if (!kept.length) return null;
    return <p><b>{title}</b> {kept.map((i) => i.name + (i.qty > 1 ? ' ×' + i.qty : '')).join(', ')}</p>;
}

function TeamRow({ mon, pokemon }: { mon: MonEntry; pokemon: PokedexEntry }) {
    const sheet = normalizeCardSheet(pokemon, mon.sheet as unknown as Partial<CardSheet> | null);
    const src = { pokemon, sheet };
    return (
        <div className="pr-mon">
            <MonSprite pokemon={pokemon} sheet={mon.sheet} preview={{ ...mon.preview, scale: 1, offsetX: 0, offsetY: 0 }} loading="eager" />
            <div>
                <b><MonName mon={mon} pokemon={pokemon} /></b>
                <span>{[pokemon.Type1, pokemon.Type2].filter((t) => t && t !== 'None').join(' / ')}{sheet.rank && ' · ' + sheet.rank}</span>
                <span>HP {sheet.hp}/{getPoolMax(src, 'hp')} · Will {sheet.will}/{getPoolMax(src, 'will')}</span>
                {sheet.heldItem && <span>{sheet.heldItem}</span>}
            </div>
        </div>
    );
}

function TrainerSheet({ sheet, team, notes }: {
    sheet: TrainerState; team: { mon: MonEntry; pokemon: PokedexEntry }[]; notes: boolean;
}) {
    /* The full copy in the working folder, when it can be read. */
    const [fullRes, setFullRes] = useState<string | null>(null);
    useEffect(() => {
        setFullRes(null);
        if (!sheet.photoFile) return;
        let live = true;
        void readCustomImage('Trainers', sheet.photoFile).then((url) => { if (live && url) setFullRes(url); })
            .catch(() => { /* not readable: the copy in the sheet stays */ });
        return () => { live = false; };
    }, [sheet.photoFile]);

    const { stats, skills } = sheet;
    const extras = sheet.extras.filter((x) => x.name);
    const done = sheet.achievements.filter((a) => a.text.trim());
    const badges = sheet.badges.filter((b) => b.earned).map((b) => b.type || 'Badge');
    const worn = EQUIP_SLOTS.map((s) => ({ ...s, entry: sheet.equipment?.[s.key] })).filter((s) => s.entry?.name.trim());
    const potions = POTION_TYPES.filter((p) => sheet.potionQty[p.key] > 0);
    const carried = sheet.equipBag.some((i) => i.name);
    const bag = potions.length > 0 || !!sheet.otherMeds.trim() || [...sheet.bagOut, ...sheet.bagBattle].some((i) => i.name);
    const money = sheet.currency === 'medieval'
        ? `${sheet.coins.g} gold, ${sheet.coins.s} silver, ${sheet.coins.c} copper` : sheet.money + ' ₽';

    return (
        <article className="pr-sheet">
            <header className="pr-head">
                {sheet.photo && (
                    <div className="pr-photo">
                        <img src={fullRes || sheet.photo} alt="" style={photoAdjustVars(sheet, PRINT_PHOTO / ARCH_HEIGHT) as React.CSSProperties} />
                    </div>
                )}
                <div className="pr-title">
                    <h1>{sheet.name || 'Trainer'} {sheet.gender === 'M' ? '♂' : sheet.gender === 'F' ? '♀' : ''}</h1>
                    <p>Pokémon League Trainer’s License</p>
                    <div className="pr-facts">
                        <Fact label="Player">{sheet.player}</Fact>
                        <Fact label="Age">{sheet.age}</Fact>
                        <Fact label="Rank">{sheet.rank}</Fact>
                        <Fact label="Nature">{sheet.nature}</Fact>
                        <Fact label="Money">{money}</Fact>
                        <Fact label="EXP">{String(sheet.exp || 0)}</Fact>
                    </div>
                </div>
            </header>

            <div className="pr-pools">
                <PoolBoxes label="HP" value={Math.min(sheet.hp, poolMax('hp', sheet))} max={poolMax('hp', sheet)} />
                <PoolBoxes label="Will" value={Math.min(sheet.will, poolMax('will', sheet))} max={poolMax('will', sheet)} />
            </div>
            <div className="pr-facts pr-quick">
                <Fact label="Initiative">{'1d6 + ' + (stats.dexterity + skills.alert)}</Fact>
                <Fact label="Evasion">{dice(stats.dexterity + skills.evasion)}</Fact>
                <Fact label="Clash">{dice(stats.strength + skills.clash)}</Fact>
                <Fact label="Healing Item">{dice(stats.clever + skills.medicine)}</Fact>
            </div>

            <div className="pr-cols pr-cols-2">
                <Section title="Attributes">{COMBAT_STATS.map((k) => <DotRow key={k} label={STAT_LABELS[k]} value={stats[k]} />)}</Section>
                <Section title="Social Attributes">{SOCIAL_STATS.map((k) => <DotRow key={k} label={STAT_LABELS[k]} value={stats[k]} />)}</Section>
            </div>

            <Section title="Skills">
                <div className="pr-cols pr-cols-4">
                    {SKILL_GROUPS.map((g) => (
                        <div key={g.label}>
                            <h3>{g.label}</h3>
                            {g.skills.map((s) => (
                                <DotRow key={s.key} label={s.label} value={(skills as unknown as Record<string, number>)[s.key] || 0} />
                            ))}
                        </div>
                    ))}
                </div>
                {extras.length > 0 && (
                    <div className="pr-cols pr-cols-4">{extras.map((x, i) => <DotRow key={i} label={x.name} value={x.value} />)}</div>
                )}
            </Section>

            {team.length > 0 && (
                <Section title="Pokémon Team">
                    <div className="pr-team">{team.map((t, i) => <TeamRow key={i} mon={t.mon} pokemon={t.pokemon} />)}</div>
                </Section>
            )}

            <div className="pr-cols pr-cols-2">
                {bag && <Section title="Bag">
                    <BagList title="Out of battle:" items={sheet.bagOut} />
                    <BagList title="In battle:" items={sheet.bagBattle} />
                    {potions.length > 0 && (
                        <p><b>Potions:</b> {potions.map((p) => `${p.label} ×${sheet.potionQty[p.key]} (`
                            + `${chargesOf(sheet.potionCharges[p.key], p.charges).filter(Boolean).length} of ${p.charges} charges left)`).join(', ')}</p>
                    )}
                    {sheet.otherMeds.trim() && <p className="pr-text"><b>Other:</b> {sheet.otherMeds}</p>}
                </Section>}
                {(worn.length > 0 || carried) && <Section title="Equipment">
                    {worn.map((s) => (
                        <p key={s.key}><b>{s.label}:</b> {s.entry.name}{s.entry.notes ? ' — ' + s.entry.notes : ''}</p>
                    ))}
                    <BagList title="Carried:" items={sheet.equipBag} />
                </Section>}
            </div>

            {(done.length > 0 || badges.length > 0) && (
                <div className="pr-cols pr-cols-2">
                    <Section title="Achievements">
                        {done.map((a, i) => <p key={i}><span className={'pr-tick' + (a.done ? ' on' : '')} /> {a.text}</p>)}
                    </Section>
                    <Section title="Gym Badges"><p>{badges.join(', ') || 'None yet'}</p></Section>
                </div>
            )}

            {notes && sheet.notes.trim() && (
                <Section title="Notes" className="pr-long"><p className="pr-text">{sheet.notes}</p></Section>
            )}
        </article>
    );
}

/** The License's print dialog, always mounted so that Ctrl+P finds it. */
export function TrainerPrint({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { sheet } = useSheetStore();
    const { data } = useAppData();
    const [team, setTeam] = useState<TeamChoice>('list');
    const [notes, setNotes] = useState(true);

    const draw = () => {
        const mons = sheet.team.flatMap((mon) => {
            const pokemon = mon.dexId ? data.pokemon.find((p) => p._id === mon.dexId) : null;
            return pokemon ? [{ mon, pokemon }] : [];
        });
        return (
            <>
                <TrainerSheet sheet={sheet} team={team === 'none' ? [] : mons} notes={notes} />
                {team === 'cards' && mons.map(({ mon, pokemon }, i) => {
                    const card = normalizeCardSheet(pokemon, mon.sheet as unknown as Partial<CardSheet> | null);
                    return (
                        <PokemonPrint
                            key={i} pokemon={pokemon} sheet={card} data={data} trainer={sheet.name}
                            options={{ moves: defaultMoveChoice(card), effects: true, notes }}
                        />
                    );
                })}
            </>
        );
    };

    return (
        <PrintDialog
            open={open} onClose={onClose} title="Print this trainer"
            name={(sheet.name || 'Trainer') + ' - Trainer License'}
            options={(
                <>
                    <PrintChoice
                        label="Pokémon team" value={team} onChange={setTeam}
                        choices={[['list', 'A short list'], ['cards', 'The list, and each Pokémon’s own sheet'], ['none', 'Leave it out']]}
                    />
                    <PrintCheck label="Notes" checked={notes} onChange={setNotes} />
                </>
            )}
            sheet={draw}
        />
    );
}

import { useState } from 'react';
import { useCard } from '../../card/CardContext';
import { useAppData } from '../../data/AppDataContext';
import { readWorking } from '../../card/persistence';
import { PokemonPrint, defaultMoveChoice, pickMoves } from './PokemonPrint';
import type { MoveChoice } from './PokemonPrint';
import { PrintCheck, PrintChoice, PrintDialog } from './PrintDialog';

/** The Pokémon card's print dialog, always mounted so that Ctrl+P finds it. */
export function CardPrint({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { pokemon, sheet, src, store } = useCard();
    const { data } = useAppData();
    const [picked, setPicked] = useState<MoveChoice | null>(null);
    const [effects, setEffects] = useState(true);
    const [notes, setNotes] = useState(true);
    const moves = picked ?? defaultMoveChoice(sheet);

    const trainerName = () => {
        const w = readWorking();
        const t = w && Array.isArray(w.trainers) ? w.trainers.find((x) => x.id === store.ctx.trainerId) : null;
        return t && t.data && typeof t.data.name === 'string' ? t.data.name : '';
    };

    /* Counting them walks the whole learnset: only while it is on screen. */
    const count = (c: MoveChoice) => open ? ' (' + pickMoves(src, data, c).length + ')' : '';
    const choices: [MoveChoice, string][] = [
        ['pinned', 'Pinned' + count('pinned')],
        ['rank', (sheet.rank ? 'Up to ' + sheet.rank : 'Up to its rank') + count('rank')],
        ['all', 'All' + count('all')],
    ];

    return (
        <PrintDialog
            open={open} onClose={onClose} title="Print this Pokémon"
            name={(sheet.nickname || pokemon.Name) + ' - Pokerole card'}
            options={(
                <>
                    <PrintChoice label="Moves" value={moves} choices={choices} onChange={setPicked} />
                    <PrintCheck label="What each move does" checked={effects} onChange={setEffects} />
                    <PrintCheck label="Notes" checked={notes} onChange={setNotes} />
                </>
            )}
            sheet={() => (
                <PokemonPrint
                    pokemon={pokemon} sheet={sheet} data={data} options={{ moves, effects, notes }}
                    trainer={store.ctx.inTrainerMode ? trainerName() : undefined}
                />
            )}
        />
    );
}

import { safeParse } from '../../lib/safeJson';
import { useRef } from 'react';
import { useSheetStore } from '../../state/SheetContext';
import { useAppData } from '../../data/AppDataContext';
import { useToast } from '../common/Toast';
import { WILD_MARKER } from '../../state/constants';
import { HOMEBREW_FIELD, adoptHomebrew } from '../../data/homebrew';
import { genUid } from '../../state/defaults';
import { addMonToTrainer } from '../../state/boxes';
import type { MonEntry, TrainerState } from '../../state/types';
import { showAlert } from '../../lib/dialog';

/** Import a wild Pokémon JSON, exported from a Pokémon card, into this trainer. */
export function CaptureWildButton() {
    const { store } = useSheetStore();
    const { data } = useAppData();
    const toast = useToast();
    const input = useRef<HTMLInputElement>(null);

    const capture = async (file: File) => {
        let parsed: Record<string, unknown>;
        try { parsed = safeParse(await file.text()) as Record<string, unknown>; }
        catch { void showAlert('That file is not valid JSON.', { title: 'Cannot open that file', icon: 'fa-file-circle-xmark' }); return; }

        if (!parsed || !parsed[WILD_MARKER] || !parsed.dexId) {
            void showAlert('That is not a wild Pokémon file.\n\nExport one from a Pokémon card '
                + '(Manage a Wild Pokémon → Export Wild Pokémon).', { title: 'Cannot open that file', icon: 'fa-file-circle-xmark' });
            return;
        }

        adoptHomebrew(parsed[HOMEBREW_FIELD]);
        const dexId = parsed.dexId as string;
        const p = data.pokemon.find((x) => x._id === dexId);
        const caught = p ? p.Name : dexId;
        const mon: MonEntry = {
            uid: genUid(), dexId,
            sheet: (parsed.sheet as MonEntry['sheet']) || null, preview: null,
        };

        let message = '';
        let icon = '';
        let failure = '';
        store.update((s: TrainerState) => {
            /* Team full: the capture still succeeds, it just goes to storage —
               same as the games, and better than losing it */
            const put = addMonToTrainer(s, mon);
            if (!put) {
                failure = "This trainer's team is full (6 Pokémon) and every PC box is full too.\n\n"
                    + 'Release something, or add a box, before capturing another.';
                return;
            }
            icon = put.where === 'team' ? 'fa-hand-sparkles' : 'fa-box-archive';
            message = 'Captured ' + caught + (put.where === 'team'
                ? '!' : ' — team was full, sent to ' + put.box + '.');
        });

        if (failure) void showAlert(failure);
        else if (message) toast(icon, message);
    };

    return (
        <>
            <button
                className="pokemon-picker-btn"
                title="Import a wild Pokémon JSON into an empty team slot"
                onClick={() => input.current?.click()}
            >
                <i className="fa-solid fa-hand-sparkles"></i> Capture Wild Pokémon
            </button>
            <input
                ref={input}
                type="file"
                id="wild-import-input"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = '';
                    if (file) void capture(file);
                }}
            />
        </>
    );
}


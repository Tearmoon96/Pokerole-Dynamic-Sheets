import { useEffect, useState } from 'react';
import { useSheetStore } from '../../state/SheetContext';
import { useTheme } from '../../hooks/useTheme';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { PhotoArch } from './PhotoArch';
import { LicensePlate } from './LicensePlate';
import { CombatPills, SocialPills } from './StatPills';
import { SkillsTower } from './SkillsTower';
import { Achievements } from './Achievements';
import { NatureRank } from './NatureRank';
import { ExtraPanel } from './ExtraPanel';
import { PoolsRow, AgeMoneyRow } from './AgeMoneyExp';
import { TeamGrid } from './TeamGrid';
import { BagColumns } from './Bag';
import { PotionTallies } from './Potions';
import { BadgeStrip } from './Badges';
import { ThemePicker } from './ThemePicker';
import { BadgePicker } from './BadgePicker';
import { LicenseHeader } from './LicenseHeader';
import { SessionDialogs } from './SessionDialogs';
import { TrainerNav, TrainerPicker } from './TrainerSwitcher';
import { InfoModal } from './InfoModal';
import { TeamPicker } from './TeamPicker';
import { SpriteModal } from './SpriteModal';
import { PhotoModal } from './PhotoModal';
import { RemovePokemonModal } from './RemovePokemonModal';
import { BoxModal } from './BoxModal';
import { EquipmentModal } from './EquipmentModal';
import { CaptureWildButton } from './CaptureWild';
import { ManualPicker } from './ManualPicker';
import { useUpdateCheck } from '../../hooks/useUpdateCheck';
import { useAppData } from '../../data/AppDataContext';
import { openCard } from '../../lib/navigation';
import { GuidedTour, useFirstTimeTour } from '../common/Tour';
import { LICENSE_STEPS, LICENSE_TOUR_INTRO } from './tourSteps';
import { NpcBanner } from '../common/NpcBanner';
import { NPC_ID, WORKING_KEY } from '../../state/constants';
import { useToast } from '../common/Toast';
import { showAlert } from '../../lib/dialog';
import { hasFileSystemAccess } from '../../lib/fileSystem';
import { backupIsStale, daysSinceBackup, warnIfNearlyFull } from '../../lib/storageUse';
import { useSession } from '../../state/SessionContext';
import { TrainerPrint } from '../print/TrainerPrint';

/* The four quadrants of the licence, plus the notepad under them.

   Which dialog is open is plain component state here rather than a set of
   display:none divs in the markup — a closed modal is simply not rendered. */

export function LicenseApp() {
    const { sheet, store } = useSheetStore();

    useTheme(sheet.themeType);
    useDocumentTitle(sheet.name);

    const { data } = useAppData();
    const update = useUpdateCheck(data.version, data.repo);
    const [themeOpen, setThemeOpen] = useState(false);
    const [infoOpen, setInfoOpen] = useState(false);
    const [printOpen, setPrintOpen] = useState(false);
    const [photoOpen, setPhotoOpen] = useState(false);
    const [pickSlot, setPickSlot] = useState<number | null>(null);
    const [spriteSlot, setSpriteSlot] = useState<number | null>(null);
    const [removeSlot, setRemoveSlot] = useState<number | null>(null);
    const [boxOpen, setBoxOpen] = useState(false);
    const [equipOpen, setEquipOpen] = useState(false);
    const [manualOpen, setManualOpen] = useState(false);
    const [badgeIndex, setBadgeIndex] = useState<number | null>(null);

    /* A Pokémon card edited in another tab writes the working set; pull those
       changes back in when this tab regains focus. */
    useEffect(() => {
        const onFocus = () => store.syncFromStorage();
        /* And at once while it is in view: the GM screen, the rolling table
           (a player's change to a shared trainer, a Pokémon accepted as a
           gift) and the cards all write the working set, and this page's own
           next edit would otherwise write its older copy back over theirs. */
        const onStorage = (e: StorageEvent) => { if (e.key === WORKING_KEY) store.syncFromStorage(); };
        window.addEventListener('focus', onFocus);
        window.addEventListener('storage', onStorage);
        return () => {
            window.removeEventListener('focus', onFocus);
            window.removeEventListener('storage', onStorage);
        };
    }, [store]);

    /* Warn before leaving with changes not written to disk. */
    useEffect(() => {
        const onLeave = (e: BeforeUnloadEvent) => {
            /* A GM's shared trainer is never saved to disk from here. */
            if (!NPC_ID && store.anyDirty()) { e.preventDefault(); e.returnValue = ''; }
        };
        window.addEventListener('beforeunload', onLeave);
        return () => window.removeEventListener('beforeunload', onLeave);
    }, [store]);

    const healingItem = (sheet.stats.clever || 0) + (sheet.skills.medicine || 0);

    /* The store's warnings need somewhere to go. Nothing set this before, so
       a full storage dropped every change without a word; and it is said in
       a dialog as well, since a toast is gone in two seconds and this is the
       one message that must be read. */
    const toast = useToast();
    const pending = useSession().pendingRestore;
    useEffect(() => {
        store.onToast = toast;
        store.onStorageFull = () => {
            void showAlert('This browser\u2019s storage is full, so your changes are no longer being kept in it.\n\n'
                + 'They are still on this page. Press Save All now to write them to your files (or the download '
                + 'button for a backup), then close trainers you are not using, or remove maps and custom art you no '
                + 'longer need.', { title: 'Browser storage is full', icon: 'fa-triangle-exclamation', danger: true });
        };
        warnIfNearlyFull(toast);
        /* Where the folder cannot be written the download is the only copy
           that lasts: say so when there is none, or an old one. */
        const n = pending?.trainers.length || 0;
        if (!NPC_ID && !hasFileSystemAccess() && n > 0 && backupIsStale()) {
            const days = daysSinceBackup();
            toast('fa-download', (days === null
                ? 'No backup of your trainers has been downloaded from this browser yet.'
                : 'Your last backup was ' + days + ' days ago.')
                + ' Use the download button to keep a copy.');
        }
        return () => { store.onToast = null; store.onStorageFull = null; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [store, toast, pending]);

    useFirstTimeTour('license');

    return (
        <>
            {/* Trainer switcher: edge arrows + a label, shown only when more
                than one trainer is loaded from a folder */}
            <TrainerNav />
            <NpcBanner />

            <main className="license-container">

                {/* QUADRANT 1: the license itself — photo, name, player */}
                <section className="panel license-panel">
                    <LicenseHeader
                        onOpenTheme={() => setThemeOpen(true)}
                        onOpenInfo={() => setInfoOpen(true)}
                        onPrint={() => setPrintOpen(true)}
                        hasUpdate={update.newer}
                        updateVersion={update.latest}
                    />
                    <PhotoArch onAdjust={() => setPhotoOpen(true)} onOpenEquipment={() => setEquipOpen(true)} />
                    <LicensePlate />
                    <div className="license-footer">
                        <button className="pokemon-picker-btn" onClick={() => openCard('pokemon-card.html')}>
                            <i className="fa-solid fa-paw"></i> Open a Pokémon card
                        </button>
                        <button className="pokemon-picker-btn" onClick={() => setManualOpen(true)}>
                            <i className="fa-solid fa-book"></i> Open Pokerole Manual
                        </button>
                    </div>
                </section>

                {/* QUADRANT 2: attributes, skills, achievements, nature & rank,
                    the badge case at the foot — the room between them is what
                    the Extra box grows into */}
                <section className="panel q2-panel">
                    <div className="q2-grid">
                        <CombatPills />
                        <SocialPills />
                        <SkillsTower />
                        <Achievements />
                        <NatureRank />
                        <ExtraPanel />
                        <div className="badge-case">
                            <div className="section-bar small">Gym Badge Case</div>
                            <BadgeStrip onPick={setBadgeIndex} />
                        </div>
                    </div>
                </section>

                {/* QUADRANT 3: pools, age & money, the team */}
                <section className="panel">
                    <PoolsRow />
                    <AgeMoneyRow />
                    <div className="section-bar" style={{ marginTop: '16px' }}>Pokémon Team</div>
                    <div className="team-capture-row">
                        <CaptureWildButton />
                        <button
                            className="pokemon-picker-btn"
                            title="PC Storage — Pokémon this trainer owns but isn't carrying"
                            onClick={() => setBoxOpen(true)}
                        >
                            <i className="fa-solid fa-box-archive"></i> PC Storage
                        </button>
                    </div>
                    <TeamGrid
                        onPick={setPickSlot}
                        onRemove={setRemoveSlot}
                        onEditSprite={setSpriteSlot}
                    />
                </section>

                {/* QUADRANT 4: bag, potion satchel, other stuff */}
                <section className="panel q4-panel" data-tour="bag">
                    <div className="section-bar">Bag</div>
                    <BagColumns />

                    <div className="potions-row">
                        <div
                            className="heal-box"
                            title={'Healing Item = Clever + Medicine.\nItems and healing moves restore at most 3 HP per round.'}
                        >
                            <span className="heal-box-label">
                                <i className="fa-solid fa-kit-medical"></i> Healing Item
                            </span>
                            <span className="heal-box-val"><strong id="heal-item-value">{healingItem}</strong></span>
                        </div>
                        <PotionTallies />
                        <div className="other-box">
                            <div className="hwe-label">Other Stuff</div>
                            <textarea
                                className="other-textarea"
                                id="other-meds"
                                placeholder="Camping Kit x2, etc..."
                                value={sheet.otherMeds}
                                onChange={(e) => {
                                    const otherMeds = e.currentTarget.value;
                                    store.update((s) => { s.otherMeds = otherMeds; });
                                }}
                            />
                        </div>
                    </div>

                </section>

                {/* Full-width notepad */}
                <section className="panel notepad-panel full-width">
                    <h2 className="stats-title"><i className="fa-solid fa-note-sticky"></i> Notes</h2>
                    <textarea
                        id="notes-area"
                        className="notepad-textarea"
                        placeholder="Campaign notes, goals, contacts, secrets..."
                        value={sheet.notes}
                        onChange={(e) => {
                            const notes = e.currentTarget.value;
                            store.update((s) => { s.notes = notes; });
                        }}
                    />
                </section>
            </main>

            <ThemePicker open={themeOpen} onClose={() => setThemeOpen(false)} />
            <BadgePicker index={badgeIndex} onClose={() => setBadgeIndex(null)} />
            <InfoModal open={infoOpen} onClose={() => setInfoOpen(false)} update={update} />
            <TrainerPrint open={printOpen} onClose={() => setPrintOpen(false)} />
            <TrainerPicker />
            <TeamPicker slot={pickSlot} onClose={() => setPickSlot(null)} />
            <SpriteModal slot={spriteSlot} onClose={() => setSpriteSlot(null)} />
            <PhotoModal open={photoOpen} onClose={() => setPhotoOpen(false)} />
            <RemovePokemonModal slot={removeSlot} onClose={() => setRemoveSlot(null)} />
            <BoxModal open={boxOpen} onClose={() => setBoxOpen(false)} />
            <EquipmentModal open={equipOpen} onClose={() => setEquipOpen(false)} />
            <ManualPicker open={manualOpen} onClose={() => setManualOpen(false)} />
            <SessionDialogs />
            <GuidedTour id="license" steps={LICENSE_STEPS} intro={LICENSE_TOUR_INTRO} />
        </>
    );
}

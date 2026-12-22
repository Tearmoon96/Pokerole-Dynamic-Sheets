import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

/* The one transient message the sheet shows — saves, storage warnings, the
   "that's trainer gear" nudge. An icon and a text, drawn as text: names people
   type, and what a file or an error says, go in it as they are. */

const TOAST_MS = 2400;

/* The GM screen's toast is its own element with its own timing — `#toast`, held
   for 3.2s — while the two character sheets share `.save-toast` at 2.4s. Same
   behaviour either way, so the page picks the skin rather than owning a copy. */
export interface ToastSkin {
    id: string;
    className: string;
    ms: number;
}

export const SHEET_TOAST: ToastSkin = { id: 'save-toast', className: 'save-toast', ms: TOAST_MS };
export const GM_TOAST: ToastSkin = { id: 'toast', className: '', ms: 3200 };

/** `icon` is a FontAwesome name, e.g. `fa-download`. */
export type ToastFn = (icon: string, text: ReactNode) => void;

const Ctx = createContext<ToastFn>(() => {});

export function useToast(): ToastFn {
    return useContext(Ctx);
}

export function ToastProvider(
    { children, skin = SHEET_TOAST }: { children: ReactNode; skin?: ToastSkin },
) {
    const [note, setNote] = useState<{ icon: string; text: ReactNode } | null>(null);
    const [shown, setShown] = useState(false);
    const timer = useRef<number | null>(null);

    const flash = useCallback<ToastFn>((icon, text) => {
        setNote({ icon, text });
        setShown(true);
        if (timer.current != null) clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setShown(false), skin.ms);
    }, [skin.ms]);

    useEffect(() => () => { if (timer.current != null) clearTimeout(timer.current); }, []);

    return (
        <Ctx.Provider value={flash}>
            {children}
            <div
                id={skin.id}
                className={(skin.className + (shown ? ' show' : '')).trim()}
            >
                {note && <><i className={'fa-solid ' + note.icon}></i> {note.text}</>}
            </div>
        </Ctx.Provider>
    );
}

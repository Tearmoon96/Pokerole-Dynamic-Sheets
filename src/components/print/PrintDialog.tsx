/* Printing a sheet.

   The page itself is not what gets printed: it is dark, laid out for a screen
   and half of it is buttons. A sheet of its own is drawn for paper into
   #print-root, a direct child of <body>, and print/sheet.css hides everything
   else while the browser prints. */

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Modal, ModalClose, ModalTitle } from '../common/Modal';

/** Pictures get this long to arrive before the print goes ahead without. */
const PICTURES_MS = 4000;

async function picturesReady(root: HTMLElement): Promise<void> {
    const until = Date.now() + PICTURES_MS;
    /* Asked again on every pass: a sprite that fails moves on to its next
       address, which is a new wait. */
    while (Date.now() < until) {
        const waiting = [...root.querySelectorAll('img')].filter((i) => !i.complete);
        if (!waiting.length) break;
        await new Promise((r) => { setTimeout(r, 60); });
    }
    await Promise.race([
        Promise.all([
            document.fonts.ready,
            ...[...root.querySelectorAll('img')].map((i) => i.decode().catch(() => { /* prints without it */ })),
        ]),
        new Promise((r) => { setTimeout(r, Math.max(300, until - Date.now())); }),
    ]);
}

export function PrintDialog({ open, onClose, title, name, options, sheet }: {
    open: boolean;
    onClose: () => void;
    title: string;
    /** What the browser offers as the PDF's file name. */
    name: string;
    options: ReactNode;
    sheet: () => ReactNode;
}) {
    /* Ctrl+P, or the browser's own menu: the same sheet, with the options as
       they were left. It is drawn in the event itself, which the browser waits
       for. */
    const [asked, setAsked] = useState(false);
    const [busy, setBusy] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const nameNow = useRef(name);
    nameNow.current = name;
    const close = useRef(onClose);
    close.current = onClose;

    useEffect(() => {
        let was: string | null = null;
        const before = () => {
            flushSync(() => setAsked(true));
            if (was === null) was = document.title;
            document.title = nameNow.current;
        };
        const after = () => {
            if (was !== null) document.title = was;
            was = null;
            setAsked(false);
            close.current();
        };
        window.addEventListener('beforeprint', before);
        window.addEventListener('afterprint', after);
        return () => {
            window.removeEventListener('beforeprint', before);
            window.removeEventListener('afterprint', after);
        };
    }, []);

    const print = async () => {
        if (!root.current || busy) return;
        setBusy(true);
        try { await picturesReady(root.current); } finally { setBusy(false); }
        window.print();
    };

    return (
        <>
            <Modal open={open} onClose={onClose} boxClassName="print-box">
                <ModalClose onClick={onClose} />
                <ModalTitle icon="fa-print">{title}</ModalTitle>
                <div className="print-options">{options}</div>
                <p className="print-hint">To keep it as a file, choose “Save as PDF” as the printer.</p>
                <div className="print-actions">
                    <button type="button" className="pokemon-picker-btn" id="print-now" disabled={busy} onClick={() => { void print(); }}>
                        <i className="fa-solid fa-print"></i> {busy ? 'Getting ready…' : 'Print'}
                    </button>
                </div>
            </Modal>
            {(open || asked) && createPortal(
                <div id="print-root" ref={root} aria-hidden="true">{sheet()}</div>, document.body,
            )}
        </>
    );
}

export function PrintButton({ onClick }: { onClick: () => void }) {
    return (
        <button type="button" className="type-eff-btn" id="print-btn" onClick={onClick} title="Print this sheet, or save it as a PDF">
            <i className="fa-solid fa-print"></i>
        </button>
    );
}

export function PrintCheck({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
    return (
        <label className="print-check">
            <input type="checkbox" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} /> {label}
        </label>
    );
}

export function PrintChoice<T extends string>({ label, value, choices, onChange }: {
    label: string; value: T; choices: [T, string][]; onChange: (v: T) => void;
}) {
    return (
        <fieldset className="print-choice">
            <legend>{label}</legend>
            {choices.map(([v, text]) => (
                <label className="print-check" key={v}>
                    <input type="radio" name={'print-' + label} checked={v === value} onChange={() => onChange(v)} /> {text}
                </label>
            ))}
        </fieldset>
    );
}

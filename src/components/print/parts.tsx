import type { ReactNode } from 'react';

/* The pieces both printed sheets are made of. */

/** Past this a row of boxes says nothing a number does not. */
const MAX_BOXES = 30;

/** `value` filled dots out of `max`. */
export function Dots({ value, max }: { value: number; max: number }) {
    return (
        <span className="pr-dots">
            {Array.from({ length: Math.max(max, value) }, (_, i) => <i key={i} className={i < value ? 'on' : ''} />)}
        </span>
    );
}

export function DotRow({ label, value, max = 5 }: { label: string; value: number; max?: number }) {
    return <div className="pr-row"><span>{label}</span><Dots value={value} max={max} /><b>{value}</b></div>;
}

/** HP or Will: the number as it stands, and a box each to cross off by hand. */
export function PoolBoxes({ label, value, max }: { label: string; value: number; max: number }) {
    return (
        <div className="pr-pool">
            <b>{label}</b> <span className="pr-now">{value} / {max}</span>
            {max <= MAX_BOXES && (
                <span className="pr-boxes">{Array.from({ length: max }, (_, i) => <i key={i} />)}</span>
            )}
        </div>
    );
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
    return <div className="pr-fact"><span>{label}</span><b>{children || '\u00a0'}</b></div>;
}

export function Section({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
    return <section className={'pr-section' + (className ? ' ' + className : '')}><h2>{title}</h2>{children}</section>;
}

export function dice(n: number): string {
    return n + (n === 1 ? ' die' : ' dice');
}

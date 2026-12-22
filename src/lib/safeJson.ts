/* Reading JSON that came from somewhere else: a file somebody was sent, or a
   message at the table.

   `__proto__` in a JSON object is inert on its own, but the moment any code
   spreads or assigns that object into another it becomes the other's
   prototype. So the three names that can do it are dropped as they are read.
   Nothing this app writes uses them. */

export const POISON_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** JSON.parse without them. Throws on bad JSON, as JSON.parse does. */
export function safeParse(text: string): unknown {
    return JSON.parse(text, function reviver(key, value) {
        if (POISON_KEYS.has(key)) return undefined;
        return value;
    });
}

/** A picture a sheet carries, if it is one that stays on this device: the
    bytes themselves, one made on this page, or a file beside the app. An
    address on the web is not kept — opening somebody's file would tell that
    server who opened it, and when. */
export function localPicture(url: string): boolean {
    if (url === '' || url.startsWith('data:image/') || url.startsWith('blob:')) return true;
    return !/^\s*(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(url);
}

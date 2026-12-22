/* A message only some of the table may read.

   Everything on the socket is sealed with the room key, which everyone at the
   table holds. That is right for a roll and wrong for a trainer the GM shares
   with one player: a page someone altered could read it anyway. So such a
   message travels inside another (`priv`): its body deflated and sealed under
   a key of its own, and that key sealed to each recipient's ECDH half
   (crypto.ts `boxSeal`), bound to the room, the sender and the recipient.
   Everyone else sees that something was sent, and to whom, but not what.

   The outer message is signed like any other, so who sent it is settled by
   the session before anything here runs. */

import { boxOpen, boxSeal, openText, randomKeyText, sealText } from './crypto';
import { LIMITS } from './protocol';
import type { Body } from './protocol';
import { parseBody } from './validate';
import { packPart, unpackPart } from './zpart';

export type PrivateBody = Extract<Body, { k: 'priv' }>;

/** What may travel this way. Anything else inside one is dropped, so a sealed
    message is never a second way round the session's own rules. */
const FROM_HOST: readonly string[] = ['npc', 'gift'];
const FROM_PLAYER: readonly string[] = ['npcset'];

const info = (addr: string, from: string, to: string): string => addr + '|priv|' + from + '|' + to;

/** `to`: each recipient's id and the public half their page announced. */
export async function sealPrivate(
    mine: CryptoKeyPair, minePub: string, addr: string, from: string,
    to: { id: string; dh: string }[], body: Body,
): Promise<PrivateBody | null> {
    const people = to.slice(0, LIMITS.MAX_MEMBERS);
    if (!people.length) return null;
    const key = randomKeyText();
    const x = await sealText(key, addr + '|' + from, await packPart(JSON.stringify(body)));
    const boxes: { id: string; c: string }[] = [];
    for (const p of people) {
        /* A key that is no point on the curve: that page gets nothing. */
        try { boxes.push({ id: p.id, c: await boxSeal(mine.privateKey, p.dh, info(addr, from, p.id), key) }); } catch { /* skipped */ }
    }
    return boxes.length ? { k: 'priv', dh: minePub, to: boxes, x } : null;
}

/** The body inside, checked like any other, or null when it is not for this
    page, not whole, or not a kind its sender may send privately. */
export async function openPrivate(
    mine: CryptoKeyPair, addr: string, from: string, me: string, fromHost: boolean, msg: PrivateBody,
): Promise<Body | null> {
    const box = msg.to.find((e) => e.id === me);
    if (!box) return null;
    const key = await boxOpen(mine.privateKey, msg.dh, info(addr, from, me), box.c);
    if (!key) return null;
    const z = await openText(key, addr + '|' + from, msg.x);
    if (z === null) return null;
    const body = parseBody(await unpackPart(z));
    return body && (fromHost ? FROM_HOST : FROM_PLAYER).includes(body.k) ? body : null;
}

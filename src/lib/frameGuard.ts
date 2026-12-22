/* These pages are never meant to sit inside another site's.

   Framed invisibly under somebody else's buttons, a click there is a click
   here. The policy that forbids it (`frame-ancestors`) only works as a
   response header, and GitHub Pages sends none of ours, so the page checks:
   inside a frame of another origin it shows itself as a link and nothing
   more. The check is that reading the outer page's address throws. */

function framedByAnother(): boolean {
    if (window.top === window.self) return false;
    try { return window.top!.location.origin !== window.location.origin; } catch { return true; }
}

if (framedByAnother()) {
    const show = (): void => {
        const a = document.createElement('a');
        a.href = window.location.href;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = 'Open Pokerole Dynamic Sheets in its own tab';
        a.style.cssText = 'display:block;padding:2rem;font:16px system-ui,sans-serif;color:#efe9e7';
        document.body.replaceChildren(a);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show);
    else show();
    /* Stops the page's own start, which would draw over it. */
    throw new Error('Not shown inside another site.');
}

export {};

// The title treatment, built from text and plain boxes so the loading screen can carry the same
// mark before any script has run (index.html holds a static copy with this exact structure).
//
//   VICE '86          Display type, white, with the year in pink
//   ───────           a pink leaning line with a soft glow: the one neon touch
//    ── ─             two fainter echo stripes under it, the nod to a sunset's bands
//   REVANCED · PALOMA DRIVE · 1986  the edition and the street, in small spaced capitals
//
// The renderer has a name and an identity module behind it (src/render/identity.js) -- it is used in
// crash reports and on the console, where the person reading it is diagnosing something -- but it is
// not printed over the title any more. A mark is the game's face, not a place for credits.

import { el } from './dom.js';

/** The game's full name: browser tab, loading and title marks, and assistive labels. */
export const GAME_TITLE = "VICE '86 Revanced";
export const TAG_LINE = 'Revanced \u00b7 Paloma Drive \u00b7 1986';

export function wordmark(doc, className = '') {
  const root = el(doc, 'div', `wordmark ${className}`.trim(),
    el(doc, 'div', 'wordmark__title', el(doc, 'span', 'wordmark__word', 'VICE'), el(doc, 'span', 'wordmark__year', '\u201986')),
    el(doc, 'div', 'wordmark__line'),
    el(doc, 'div', 'wordmark__stripes', el(doc, 'i', ''), el(doc, 'i', '')),
    el(doc, 'div', 'wordmark__tag', TAG_LINE));
  root.setAttribute('role', 'img');
  root.setAttribute('aria-label', GAME_TITLE);
  return root;
}

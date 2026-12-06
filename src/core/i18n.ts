/**
 * Languages the bot speaks. A member picks one at /start; anything not listed here is served
 * in English. Texts are written side by side with `tx(lang, english, spanish)` where they are
 * used, so the two versions of a message are always read (and changed) together.
 */
export type Lang = 'en' | 'es';

export const SUPPORTED: Lang[] = ['en', 'es'];

export function langOf(code?: string | null): Lang {
  return code === 'es' ? 'es' : 'en';
}

export function tx(lang: Lang, en: string, es: string): string {
  return lang === 'es' ? es : en;
}

/** Date and time as the member reads it: "Sun, 06 Dec 12:15 UTC" / "dom, 06 dic 12:15 UTC". */
export function fmtDateTime(iso: string, lang: Lang): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString(lang === 'es' ? 'es-ES' : 'en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC' });
  return `${day} ${d.toISOString().slice(11, 16)} UTC`;
}

/** "2026-12-13 18:00 UTC" → "13/12 18:00 UTC" (same in both languages). */
export function fmtShort(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)} ${iso.slice(11, 16)} UTC`;
}

import type { Repo, Subscriber } from '../db/repo.js';
import type { Pick } from '../engine/types.js';
import type { Publisher, Sender } from './publisher.js';
import { computeStats } from './stats.js';
import { langOf, tx } from './i18n.js';
import { esc } from './text.js';

const DAY = 86_400_000;

export interface WeekRecap {
  wins: number;
  losses: number;
  total: number;
  rate: number;
  bestOdds?: number;
  bestRun: number;
}

/**
 * Keeping members around:
 *  - Weekly recap (Mondays): the member's own week as an image to share, with their invite link.
 *    Only sent after a good week (3+ settled picks, more wins than losses); never a bad one.
 *  - Win-back: one "we miss you" with their real record after 7 days without any action.
 *    Sent once per member, and only when that record is a winning one.
 */
export class Retention {
  constructor(
    private readonly repo: Repo,
    private readonly publisher: Publisher,
    private readonly sender: Sender,
    private readonly images?: { recap: (d: WeekRecap & { lang: 'en' | 'es' }) => Buffer },
  ) {}

  /** The member's last 7 days: every pick they received that has a result. */
  weekOf(sub: Subscriber, now = new Date()): WeekRecap {
    const since = new Date(now.getTime() - 7 * DAY);
    const week = this.repo.userResolvedSince(sub.id, since);
    const s = computeStats(week);
    const won = week.filter((p) => p.status === 'won').map((p) => (JSON.parse(p.snapshot) as Pick).odds);
    return { wins: s.wins, losses: s.losses, total: s.total, rate: s.rate, bestOdds: won.length ? Math.max(...won) : undefined, bestRun: s.best };
  }

  static isGoodWeek(w: WeekRecap): boolean {
    return w.total >= 3 && w.wins > w.losses;
  }

  /**
   * Sends the recap to one member. `onDemand` (the /recap command) also answers when the week
   * was thin or bad, with the plain numbers and no image to share.
   */
  async sendRecap(sub: Subscriber, now = new Date(), onDemand = false): Promise<boolean> {
    const w = this.weekOf(sub, now);
    const l = langOf(sub.language);
    if (!Retention.isGoodWeek(w)) {
      if (!onDemand) return false;
      const text =
        w.total === 0
          ? tx(l, '📊 No results in the last 7 days yet.', '📊 Aún no hay resultados en los últimos 7 días.')
          : tx(l, `📊 Your last 7 days: <b>${w.wins} won</b> · ${w.losses} lost`, `📊 Tus últimos 7 días: <b>${w.wins} ganados</b> · ${w.losses} perdidos`);
      await this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, text));
      return true;
    }
    const caption = [
      tx(l, '🏆 <b>YOUR WEEK</b>', '🏆 <b>TU SEMANA</b>'),
      '',
      tx(l, `✅ <b>${w.wins} won</b> · ${w.losses} lost · <b>${w.rate}%</b> hit rate`, `✅ <b>${w.wins} ganados</b> · ${w.losses} perdidos · <b>${w.rate}%</b> de acierto`),
      ...(w.bestOdds ? [tx(l, `🚀 Best win: <b>@${w.bestOdds.toFixed(2)}</b>`, `🚀 Mejor cuota ganada: <b>@${w.bestOdds.toFixed(2)}</b>`)] : []),
      '',
      tx(l, '📣 Share it and earn free picks 👇', '📣 Compártelo y gana picks gratis 👇'),
    ].join('\n');
    const share = tx(
      l,
      `✅ ${w.wins}/${w.total} this week with METRIKA picks 🔥 Join free:`,
      `✅ ${w.wins}/${w.total} esta semana con los picks de METRIKA 🔥 Entra gratis:`,
    );
    const image = this.images?.recap({ ...w, lang: l }) ?? null;
    const ok = await this.publisher.deliver(sub, null, 'text', () => this.sender.sendShareable(sub, image, caption, share, `recap:${l}:${w.wins}:${w.total}:${w.bestOdds ?? ''}:${w.bestRun}`), {
      what: 'recap',
      ...w,
    });
    if (ok) this.repo.logEvent(sub.id, 'recap.sent', { ...w, onDemand });
    return ok;
  }

  /** Mondays from 09:00 UTC, once per week: the recap to every member with a good week. */
  async runWeeklyRecaps(now = new Date()): Promise<number> {
    if (now.getUTCDay() !== 1 || now.getUTCHours() < 9) return 0;
    const week = now.toISOString().slice(0, 10);
    if (this.repo.getMeta('recap_week') === week) return 0;
    // Each member is checked against their own "recap sent this week" event, so a restart in
    // the middle neither repeats a recap nor loses it for the members not reached yet.
    const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    let sent = 0;
    for (const sub of this.repo.activeSubscribers()) {
      if (this.repo.hasEventSince(sub.id, 'recap.sent', monday)) continue;
      try {
        if (await this.sendRecap(sub, now)) sent++;
      } catch (e) {
        console.error(`weekly recap for #${sub.id} failed`, e instanceof Error ? e.message : e);
      }
    }
    this.repo.setMeta('recap_week', week);
    return sent;
  }

  /**
   * Win-back: members with no action for 7 days get one message with what the picks we kept
   * sending them did meanwhile. Once per member; skipped (and tried again later) while that
   * record is not a winning one.
   */
  async runWinBack(now = new Date()): Promise<number> {
    let sent = 0;
    for (const sub of this.repo.silentSubscribers(7, now)) {
      // Not for members who are clearly still with us: Premium, a purchase in the last 30 days,
      // or a weekly recap in the last 2 days (same numbers, no need to say it twice).
      if (this.repo.activeSubscription(sub.id, now)) continue;
      if (this.repo.hasEventSince(sub.id, 'purchase', new Date(now.getTime() - 30 * DAY))) continue;
      if (this.repo.hasEventSince(sub.id, 'recap.sent', new Date(now.getTime() - 2 * DAY))) continue;
      const w = this.weekOf(sub, now);
      if (w.total < 2 || w.wins <= w.losses) continue;
      const l = langOf(sub.language);
      const name = sub.first_name ? `, ${esc(sub.first_name)}` : '';
      const text = [
        tx(l, `👋 <b>We miss you${name}</b>`, `👋 <b>¡Cuánto tiempo${name}!</b>`),
        '',
        tx(l, 'While you were away, the picks we sent you:', 'Mientras no estabas, los picks que te enviamos:'),
        tx(l, `✅ <b>${w.wins} won</b> · ${w.losses} lost · <b>${w.rate}%</b> hit rate`, `✅ <b>${w.wins} ganados</b> · ${w.losses} perdidos · <b>${w.rate}%</b> de acierto`),
        '',
        tx(l, '👆 They are all above. The next one is on its way.', '👆 Los tienes todos arriba. El siguiente está en camino.'),
        tx(l, '<i>Too many messages? /stop pauses them.</i>', '<i>¿Demasiados mensajes? /stop los pausa.</i>'),
      ].join('\n');
      // Counted as sent only when it arrived; after 3 failed tries the member is left alone.
      if (await this.publisher.deliver(sub, null, 'text', () => this.sender.sendText(sub, text), { what: 'winback' })) {
        this.repo.logEvent(sub.id, 'winback.sent', { ...w });
        sent++;
      } else {
        this.repo.logEvent(sub.id, 'winback.failed', {});
      }
    }
    return sent;
  }
}

import { funnelLine, refreshFunnel } from './funnel.js';
import type { Repo } from '../db/repo.js';
import type { AdminStats } from './adminStats.js';
import { engagementBoard } from './engagement.js';

/**
 * Operations for the owners, without opening /admin:
 *  - a daily report every morning (08:00 UTC): users, record, revenue, Premium, what needs attention;
 *  - an alert when a paid pick has been waiting too long to be delivered (once per purchase).
 */
export class Ops {
  constructor(
    private readonly repo: Repo,
    private readonly stats: AdminStats,
    private readonly notifyOwners: (html: string) => Promise<void>,
  ) {}

  dailyReport(now = new Date()): string {
    const o = this.stats.overview(now);
    const eur = (v: number) => `€${v.toFixed(2)}`;
    const money = (m: { real: number; test: number }) => `<b>${eur(m.real)}</b>` + (m.test ? ` <i>(+${eur(m.test)} test)</i>` : '');
    const board = engagementBoard(this.repo, now.getTime());
    const lv = (l: string) => board.filter((x) => x.e.level === l).length;
    const tickets = this.repo.countOpenTickets();
    const stuck = this.repo.staleDeliveries(10, now).length;
    const settled = o.picks.won7d + o.picks.lost7d;
    const attention = [
      ...(tickets ? [`🆘 ${tickets} support ticket${tickets === 1 ? '' : 's'} waiting · /tickets`] : []),
      ...(stuck ? [`⏳ ${stuck} paid pick${stuck === 1 ? '' : 's'} not delivered yet`] : []),
      ...(o.premium.expiring3d ? [`💎 ${o.premium.expiring3d} Premium ending within 3 days`] : []),
    ];
    return [
      `☀️ <b>DAILY REPORT</b> · ${now.toISOString().slice(0, 10)}`,
      '',
      `👥 Subscribers: <b>${o.users.active}</b> · new today: <b>${o.users.newToday}</b> · 7 days: ${o.users.new7d}`,
      `🔥 Hot ${lv('hot')} · 🙂 Warm ${lv('warm')} · 🧊 Cold ${lv('cold')} · 💤 Dormant ${lv('dormant')} · 🌱 New ${lv('new')}`,
      funnelLine(refreshFunnel(this.repo, now)),
      '',
      `🎯 Picks, last 7 days: <b>${o.picks.won7d}W-${o.picks.lost7d}L</b>` + (settled ? ` (${Math.round((o.picks.won7d / settled) * 100)}%)` : '') + ` · open: ${o.picks.open}`,
      `💰 Revenue today: ${money(o.revenue.today)} · 7 days: ${money(o.revenue.d7)}`,
      `💎 Premium active: <b>${o.premium.active}</b> · paying users (30 d): ${o.payers.real30d}`,
      '',
      ...(attention.length ? ['<b>Needs attention</b>', ...attention] : ['✅ Nothing needs your attention.']),
      '',
      'More: /admin',
    ].join('\n');
  }

  /** Every 10 minutes: the daily report once after 08:00 UTC, and alerts for stuck paid picks. */
  async tick(now = new Date()): Promise<void> {
    const day = now.toISOString().slice(0, 10);
    if (now.getUTCHours() >= 8 && this.repo.getMeta('daily_report') !== day) {
      this.repo.setMeta('daily_report', day);
      await this.notifyOwners(this.dailyReport(now));
    }
    for (const job of this.repo.staleDeliveries(10, now)) {
      const key = `alert_job:${job.id}`;
      if (this.repo.getMeta(key)) continue;
      this.repo.setMeta(key, now.toISOString());
      const u = this.repo.getSubscriberById(job.subscriber_id);
      const who = u ? (u.username ? `@${u.username}` : (u.first_name ?? u.external_id)) : `user ${job.subscriber_id}`;
      await this.notifyOwners(
        [`⏳ <b>Paid pick not delivered yet</b>`, `${who} (user ${job.subscriber_id}) · ${job.productId} · waiting ${job.minutes} min`, 'No pick fits the product rules. It is sent as soon as one does.'].join('\n'),
      );
    }
  }
}

import { InlineKeyboard, type Bot } from 'grammy';
import type { Repo } from '../db/repo.js';
import { config, isOwner } from '../config.js';
import { langOf, tx, type Lang } from '../core/i18n.js';
import { supportFacts, supportHistory, supportMemberData, type SupportDrafter } from '../core/supportAgent.js';

/**
 * /support: members write to us (opinions, problems, payments, anything else).
 *   1. /support → pick a topic → write one message (a screenshot is fine).
 *   2. The ticket is stored and sent to every owner (ADMIN_IDS) with Reply / Close buttons.
 *   3. An owner taps Reply and writes the answer: the member gets it in the bot.
 * Owners list waiting tickets with /tickets. Everything is logged as events.
 *
 * With a support agent (drafter), each ticket also gets a drafted answer for the owners:
 * ✅ Send (as drafted) · ✏️ Edit (copy, change, send) · ✋ I'll answer (write it yourself).
 */
export const SUPPORT_TOPICS: Record<string, string> = {
  opinion: '💡 Opinion or idea',
  problem: '🛠 A problem',
  payment: '💳 Payment',
  other: '❓ Something else',
};
const SUPPORT_TOPICS_ES: Record<string, string> = {
  opinion: '💡 Opinión o idea',
  problem: '🛠 Un problema',
  payment: '💳 Pago',
  other: '❓ Otra cosa',
};
const topicLabel = (id: string, l: Lang) => (l === 'es' ? SUPPORT_TOPICS_ES[id] : SUPPORT_TOPICS[id]) ?? id;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const REPLY_KEY = (adminId: number) => `support_reply:${adminId}`;

function topicsKeyboard(l: Lang): InlineKeyboard {
  const kb = new InlineKeyboard();
  Object.keys(SUPPORT_TOPICS).forEach((id, i) => {
    kb.text(topicLabel(id, l), `sup:topic:${id}`);
    if (i % 2 === 1) kb.row();
  });
  return kb;
}

export function registerSupport(bot: Bot, repo: Repo, opts: { drafter?: SupportDrafter | null; referralsPerGift?: number } = {}): void {
  const ticketKeyboard = (id: number) => new InlineKeyboard().text('↩️ Reply', `sup:reply:${id}`).text('✅ Close', `sup:close:${id}`);
  const draftKeyboard = (id: number) =>
    new InlineKeyboard().text('✅ Send', `sup:send:${id}`).text('✏️ Edit', `sup:edit:${id}`).row().text('✋ I’ll answer', `sup:reply:${id}`);
  const facts = supportFacts(opts.referralsPerGift);

  /** Sends an answer to the member and marks the ticket answered. False when it could not be delivered. */
  async function deliverAnswer(ticketId: number, text: string, by: 'draft' | 'owner', ownerId: number): Promise<boolean> {
    const ticket = repo.getTicket(ticketId);
    const member = ticket && repo.getSubscriberById(ticket.subscriber_id);
    if (!ticket || !member) return false;
    try {
      const l = langOf(member.language);
      const head = `💬 <b>${tx(l, 'METRIKA SUPPORT', 'SOPORTE METRIKA')}</b> · ticket #${ticket.id}`;
      const reply_markup = new InlineKeyboard().text(tx(l, '✍️ Write again', '✍️ Escribir de nuevo'), 'sup:new');
      try {
        await bot.api.sendMessage(member.external_id, [head, '', text].join('\n'), { parse_mode: 'HTML', reply_markup });
      } catch (e) {
        // A draft can carry a tag Telegram does not accept: send the same answer as plain text.
        if (!/can't parse entities/i.test(e instanceof Error ? e.message : '')) throw e;
        await bot.api.sendMessage(member.external_id, [head, '', text].join('\n').replace(/<[^>]+>/g, ''), { reply_markup });
      }
    } catch {
      return false;
    }
    repo.answerTicket(ticket.id, text, by);
    repo.logEvent(ticket.subscriber_id, 'support.answered', { ticket: ticket.id, by: ownerId, source: by });
    return true;
  }

  /** Drafts an answer with the support agent and shows it to every owner. Never throws. */
  async function draftFor(ticketId: number): Promise<void> {
    if (!opts.drafter) return;
    const ticket = repo.getTicket(ticketId);
    const sub = ticket && repo.getSubscriberById(ticket.subscriber_id);
    if (!ticket || !sub) return;
    let card: string;
    let keyboard: InlineKeyboard;
    try {
      const d = await opts.drafter.draft({
        facts,
        member: supportMemberData(repo, sub),
        history: supportHistory(repo, sub, ticket.id),
        topic: SUPPORT_TOPICS[ticket.category] ?? ticket.category,
        message: ticket.text,
      });
      if (!d) throw new Error('no draft');
      repo.setTicketDraft(ticket.id, d.reply, d.escalate);
      repo.logEvent(sub.id, 'support.drafted', { ticket: ticket.id, escalate: d.escalate });
      card = [
        `🤖 <b>Draft for ticket #${ticket.id}</b>`,
        ...(d.escalate ? [`⚠️ <i>Better answered by you: ${esc(d.escalate)}</i>`] : []),
        '',
        d.reply,
      ].join('\n');
      keyboard = draftKeyboard(ticket.id);
    } catch (e) {
      console.error(`support agent: no draft for #${ticketId}`, e instanceof Error ? e.message : e);
      card = `🤖 No draft for ticket #${ticket.id} (the agent failed). Answer it yourself.`;
      keyboard = ticketKeyboard(ticket.id);
    }
    for (const owner of config.adminIds) {
      await bot.api.sendMessage(owner, card, { parse_mode: 'HTML', reply_markup: keyboard }).catch(async () => {
        // The draft may contain HTML Telegram rejects: send it as plain text instead.
        await bot.api.sendMessage(owner, card.replace(/<[^>]+>/g, ''), { reply_markup: keyboard }).catch(() => undefined);
      });
    }
  }

  bot.command('support', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat.id));
    if (sub) repo.setAwaiting(sub.id, null);
    const l = langOf(sub?.language);
    await ctx.reply(
      [
        tx(l, '💬 <b>SUPPORT</b>', '💬 <b>SOPORTE</b>'),
        '',
        tx(l, 'Tell us anything: what you think, a problem, an idea.', 'Cuéntanos lo que quieras: tu opinión, un problema, una idea.'),
        tx(l, 'We read every message.', 'Leemos todos los mensajes.'),
        '',
        tx(l, '<b>What is it about?</b>', '<b>¿Sobre qué es?</b>'),
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: topicsKeyboard(l) },
    );
  });

  bot.callbackQuery('sup:new', async (ctx) => {
    await ctx.answerCallbackQuery();
    const l = langOf(repo.getSubscriber(String(ctx.chat!.id))?.language);
    await ctx.reply(tx(l, '<b>What is it about?</b>', '<b>¿Sobre qué es?</b>'), { parse_mode: 'HTML', reply_markup: topicsKeyboard(l) });
  });

  bot.callbackQuery(/^sup:topic:(\w+)$/, async (ctx) => {
    const topic = ctx.match[1]!;
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    if (!sub || !SUPPORT_TOPICS[topic]) return ctx.answerCallbackQuery();
    repo.setAwaiting(sub.id, `support:${topic}`);
    await ctx.answerCallbackQuery();
    const l = langOf(sub.language);
    await ctx.editMessageText(
      [
        `💬 <b>${tx(l, 'SUPPORT', 'SOPORTE')}</b> · ${topicLabel(topic, l)}`,
        '',
        tx(l, '✍️ <b>Write your message below.</b>', '✍️ <b>Escribe tu mensaje aquí abajo.</b>'),
        tx(l, 'You can add a screenshot.', 'Puedes añadir una captura.'),
        '',
        tx(l, '<i>/cancel to stop</i>', '<i>/cancel para salir</i>'),
      ].join('\n'),
      { parse_mode: 'HTML' },
    );
  });

  bot.command('cancel', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat.id));
    if (sub?.awaiting) repo.setAwaiting(sub.id, null);
    if (ctx.from) repo.setMeta(REPLY_KEY(ctx.from.id), '');
    await ctx.reply(tx(langOf(sub?.language), '👍 Cancelled.', '👍 Cancelado.'));
  });

  // Owners: Reply / Close on a ticket.
  bot.callbackQuery(/^sup:(reply|close|send|edit):(\d+)$/, async (ctx) => {
    if (!isOwner(ctx.from.id)) return ctx.answerCallbackQuery();
    const [, action, idText] = ctx.match;
    const ticket = repo.getTicket(Number(idText));
    if (!ticket) return ctx.answerCallbackQuery('Ticket not found');
    if (ticket.status !== 'open') return ctx.answerCallbackQuery(`Ticket #${ticket.id} is already ${ticket.status}`);
    if (action === 'send') {
      if (!ticket.draft) return ctx.answerCallbackQuery('No draft for this ticket');
      const ok = await deliverAnswer(ticket.id, ticket.draft, 'draft', ctx.from.id);
      await ctx.answerCallbackQuery(ok ? `Sent · ticket #${ticket.id} answered` : 'Could not deliver it');
      if (ok) await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }).catch(() => undefined);
      return;
    }
    if (action === 'edit') {
      if (!ticket.draft) return ctx.answerCallbackQuery('No draft for this ticket');
      repo.setMeta(REPLY_KEY(ctx.from.id), String(ticket.id));
      await ctx.answerCallbackQuery();
      await ctx.reply(
        [`✏️ <b>Edit the draft for ticket #${ticket.id}</b>`, 'Tap the text to copy it, change it and send it here.', '', `<pre>${esc(ticket.draft)}</pre>`, '<i>/cancel to stop</i>'].join('\n'),
        { parse_mode: 'HTML' },
      );
      return;
    }
    if (action === 'close') {
      repo.closeTicket(ticket.id);
      repo.logEvent(ticket.subscriber_id, 'support.closed', { ticket: ticket.id, by: ctx.from.id });
      await ctx.answerCallbackQuery(`Ticket #${ticket.id} closed`);
      return ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() }).catch(() => undefined);
    }
    repo.setMeta(REPLY_KEY(ctx.from.id), String(ticket.id));
    await ctx.answerCallbackQuery();
    await ctx.reply(`✍️ Write your answer to <b>ticket #${ticket.id}</b>. It goes to the member as it is.\n<i>/cancel to stop</i>`, { parse_mode: 'HTML' });
  });

  bot.command('tickets', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return;
    const open = repo.openTickets();
    if (open.length === 0) return ctx.reply('✅ No tickets waiting.');
    for (const t of open) {
      const s = repo.getSubscriberById(t.subscriber_id);
      const who = s ? (s.username ? `@${s.username}` : (s.first_name ?? s.external_id)) : `#${t.subscriber_id}`;
      await ctx.reply(
        [`🆘 <b>Ticket #${t.id}</b> · ${SUPPORT_TOPICS[t.category] ?? t.category}`, `From ${esc(who)} · ${t.created_at.slice(0, 16)} UTC`, '', esc(t.text)].join('\n'),
        { parse_mode: 'HTML', reply_markup: ticketKeyboard(t.id) },
      );
    }
  });

  // Messages: a member writing a ticket, or an owner writing an answer. Anything else goes on.
  bot.on(['message:text', 'message:photo', 'message:document'], async (ctx, next) => {
    const text = ctx.message.text ?? ctx.message.caption ?? '';
    if (text.startsWith('/')) return next();

    // Owner answering a ticket.
    const replyTo = ctx.from && isOwner(ctx.from.id) ? Number(repo.getMeta(REPLY_KEY(ctx.from.id)) || 0) : 0;
    if (replyTo) {
      const ticket = repo.getTicket(replyTo);
      repo.setMeta(REPLY_KEY(ctx.from!.id), '');
      if (!ticket) return ctx.reply('Ticket not found.');
      if (!text) return ctx.reply('Send the answer as text, please.');
      const ok = await deliverAnswer(ticket.id, esc(text), 'owner', ctx.from!.id);
      return ctx.reply(ok ? `✅ Sent to the member. Ticket #${ticket.id} answered.` : '⚠️ Could not deliver it: the member may have blocked the bot.');
    }

    // Member writing a ticket.
    const sub = repo.getSubscriber(String(ctx.chat.id));
    const awaiting = sub?.awaiting ?? '';
    if (!sub || !awaiting.startsWith('support:')) return next();
    const topic = awaiting.split(':')[1] ?? 'other';
    const hasMedia = !!(ctx.message.photo || ctx.message.document);
    if (!text && !hasMedia) return next();
    const id = repo.createTicket({ subscriberId: sub.id, category: topic, text: text.slice(0, 3000) || '(screenshot only)', hasMedia });
    repo.setAwaiting(sub.id, null);
    repo.logEvent(sub.id, 'support.ticket', { ticket: id, topic, chars: text.length, media: hasMedia });
    await ctx.reply(tx(langOf(sub.language), `✅ <b>Thanks!</b> We got it: ticket <b>#${id}</b>.\nWe’ll answer you here.`, `✅ <b>¡Gracias!</b> Lo hemos recibido: ticket <b>#${id}</b>.\nTe responderemos aquí.`), { parse_mode: 'HTML' });

    // Every owner gets the ticket (and the screenshot) with Reply / Close.
    const who = sub.username ? `@${sub.username}` : (sub.first_name ?? sub.external_id);
    const card = [`🆘 <b>New ticket #${id}</b> · ${SUPPORT_TOPICS[topic] ?? topic}`, `From ${esc(who)} (user ${sub.id})`, '', esc(text || '(screenshot only)')].join('\n');
    for (const owner of config.adminIds) {
      try {
        if (hasMedia) await ctx.api.copyMessage(owner, ctx.chat.id, ctx.message.message_id);
        await ctx.api.sendMessage(owner, card, { parse_mode: 'HTML', reply_markup: ticketKeyboard(id) });
      } catch (e) {
        console.error(`support: could not notify owner ${owner}`, e instanceof Error ? e.message : e);
      }
    }
    // The agent's draft follows in a separate message (it takes a few seconds).
    void draftFor(id);
  });
}

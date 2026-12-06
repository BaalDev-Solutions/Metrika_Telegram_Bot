import { InlineKeyboard, type Bot } from 'grammy';
import type { Repo } from '../db/repo.js';
import { config, isOwner } from '../config.js';

/**
 * /support: members write to us (opinions, problems, payments, anything else).
 *   1. /support → pick a topic → write one message (a screenshot is fine).
 *   2. The ticket is stored and sent to every owner (ADMIN_IDS) with Reply / Close buttons.
 *   3. An owner taps Reply and writes the answer: the member gets it in the bot.
 * Owners list waiting tickets with /tickets. Everything is logged as events.
 */
export const SUPPORT_TOPICS: Record<string, string> = {
  opinion: '💡 Opinion or idea',
  problem: '🛠 A problem',
  payment: '💳 Payment',
  other: '❓ Something else',
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const REPLY_KEY = (adminId: number) => `support_reply:${adminId}`;

function topicsKeyboard(): InlineKeyboard {
  const kb = new InlineKeyboard();
  Object.entries(SUPPORT_TOPICS).forEach(([id, label], i) => {
    kb.text(label, `sup:topic:${id}`);
    if (i % 2 === 1) kb.row();
  });
  return kb;
}

export function registerSupport(bot: Bot, repo: Repo): void {
  const ticketKeyboard = (id: number) => new InlineKeyboard().text('↩️ Reply', `sup:reply:${id}`).text('✅ Close', `sup:close:${id}`);

  bot.command('support', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat.id));
    if (sub) repo.setAwaiting(sub.id, null);
    await ctx.reply(['💬 <b>SUPPORT</b>', '', 'Tell us anything: what you think, a problem, an idea.', 'We read every message.', '', '<b>What is it about?</b>'].join('\n'), {
      parse_mode: 'HTML',
      reply_markup: topicsKeyboard(),
    });
  });

  bot.callbackQuery('sup:new', async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.reply('<b>What is it about?</b>', { parse_mode: 'HTML', reply_markup: topicsKeyboard() });
  });

  bot.callbackQuery(/^sup:topic:(\w+)$/, async (ctx) => {
    const topic = ctx.match[1]!;
    const sub = repo.getSubscriber(String(ctx.chat!.id));
    if (!sub || !SUPPORT_TOPICS[topic]) return ctx.answerCallbackQuery();
    repo.setAwaiting(sub.id, `support:${topic}`);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      [`💬 <b>SUPPORT</b> · ${SUPPORT_TOPICS[topic]}`, '', '✍️ <b>Write your message below.</b>', 'You can add a screenshot.', '', '<i>/cancel to stop</i>'].join('\n'),
      { parse_mode: 'HTML' },
    );
  });

  bot.command('cancel', async (ctx) => {
    const sub = repo.getSubscriber(String(ctx.chat.id));
    if (sub?.awaiting) repo.setAwaiting(sub.id, null);
    if (ctx.from) repo.setMeta(REPLY_KEY(ctx.from.id), '');
    await ctx.reply('👍 Cancelled.');
  });

  // Owners: Reply / Close on a ticket.
  bot.callbackQuery(/^sup:(reply|close):(\d+)$/, async (ctx) => {
    if (!isOwner(ctx.from.id)) return ctx.answerCallbackQuery();
    const [, action, idText] = ctx.match;
    const ticket = repo.getTicket(Number(idText));
    if (!ticket) return ctx.answerCallbackQuery('Ticket not found');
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
      const member = ticket && repo.getSubscriberById(ticket.subscriber_id);
      repo.setMeta(REPLY_KEY(ctx.from!.id), '');
      if (!ticket || !member) return ctx.reply('Ticket not found.');
      if (!text) return ctx.reply('Send the answer as text, please.');
      try {
        await ctx.api.sendMessage(member.external_id, [`💬 <b>METRIKA SUPPORT</b> · ticket #${ticket.id}`, '', esc(text)].join('\n'), {
          parse_mode: 'HTML',
          reply_markup: new InlineKeyboard().text('✍️ Write again', 'sup:new'),
        });
      } catch {
        return ctx.reply('⚠️ Could not deliver it: the member may have blocked the bot.');
      }
      repo.answerTicket(ticket.id, text);
      repo.logEvent(ticket.subscriber_id, 'support.answered', { ticket: ticket.id, by: ctx.from!.id });
      return ctx.reply(`✅ Sent to the member. Ticket #${ticket.id} answered.`);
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
    await ctx.reply(`✅ <b>Thanks!</b> We got it: ticket <b>#${id}</b>.\nWe’ll answer you here.`, { parse_mode: 'HTML' });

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
  });
}

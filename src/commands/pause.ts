import { MessageFlags, TimestampStyles, time } from 'discord.js';
import type { ChatInputCommandInteraction, SlashCommandSubcommandBuilder } from 'discord.js';
import { rebuildDigest } from '../digest.ts';
import { advanceIfDue, ensureOpen, threadName, toEmbed } from '../event.ts';
import type { Ctx } from '../types/config.ts';
import type { Event, EventEntry } from '../types/event.ts';
import { content, ephemeral, resolveEvent } from './shared.ts';

export const pauseSubcommand = (sub: SlashCommandSubcommandBuilder) =>
  sub
    .setName('pause')
    .setDescription('Hide this event from the digest until you resume it or the duration expires')
    .addStringOption((o) =>
      o
        .setName('duration')
        .setDescription('Use 30m, 2h, 3d or 1 week, or omit for an indefinite pause')
        .setMaxLength(100),
    );

function parsePause(input: string | null): Event['pausedUntil'] {
  if (input === null || /^indefinite(ly)?$/i.test(input.trim())) return 'indefinite';
  // Match the whole input so a typo cannot silently shorten the requested pause.
  const match = /^(\d+(?:\.\d+)?)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)$/i.exec(input.trim());
  if (!match) return null;
  const units: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
  const duration = Number(match[1]) * units[match[2][0].toLowerCase()];
  const deadline = new Date(Date.now() + duration);
  return duration > 0 && Number.isSafeInteger(duration) && Number.isFinite(deadline.getTime())
    ? deadline
    : null;
}

export async function setPause(ctx: Ctx, { thread, message, event }: EventEntry, pausedUntil: Event['pausedUntil']) {
  event.pausedUntil = pausedUntil;
  if (pausedUntil === null) advanceIfDue(event);
  await ensureOpen(thread);
  await message.edit({ embeds: [toEmbed(event)] });
  // Renames have a tighter rate limit, so refresh the digest before waiting on the dot.
  await rebuildDigest(ctx);
  const name = threadName(event);
  if (thread.name !== name) await thread.setName(name);
}

export async function handlePause(interaction: ChatInputCommandInteraction, ctx: Ctx) {
  const found = await resolveEvent(interaction, ctx, 'pause');
  if (typeof found === 'string') return interaction.reply(ephemeral(found));
  const pausedUntil = parsePause(interaction.options.getString('duration'));
  if (!pausedUntil) {
    return interaction.reply(ephemeral(
      'Use a positive duration such as `30m`, `2h` or `3d`, or omit it to pause indefinitely.',
    ));
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await setPause(ctx, found, pausedUntil);
  if (pausedUntil === 'indefinite') {
    return interaction.editReply(content('Paused indefinitely. Hidden from the digest until you run `/event resume`.'));
  }
  return interaction.editReply(content(
    `Paused until ${time(pausedUntil, TimestampStyles.FullDateShortTime)} ` +
      `(${time(pausedUntil, TimestampStyles.RelativeTime)}). ` +
      'Hidden from the digest during this pause. Use `/event resume` to end it early.',
  ));
}

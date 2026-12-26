import { MessageFlags } from 'discord.js';
import type { ChatInputCommandInteraction, SlashCommandSubcommandBuilder } from 'discord.js';
import { isPaused } from '../event.ts';
import type { Ctx } from '../types/config.ts';
import { setPause } from './pause.ts';
import { content, ephemeral, resolveEvent } from './shared.ts';

export const resumeSubcommand = (sub: SlashCommandSubcommandBuilder) =>
  sub.setName('resume').setDescription("End this event's pause (run inside its thread)");

export async function handleResume(interaction: ChatInputCommandInteraction, ctx: Ctx) {
  const found = await resolveEvent(interaction, ctx, 'resume');
  if (typeof found === 'string') return interaction.reply(ephemeral(found));
  if (!isPaused(found.event)) return interaction.reply(ephemeral("This event isn't paused."));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await setPause(ctx, found, null);
  return interaction.editReply(content(
    found.event.cancelled ? 'Pause ended. This event is still cancelled.' : 'Event resumed.',
  ));
}

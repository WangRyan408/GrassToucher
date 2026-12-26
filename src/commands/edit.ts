/**
 * `/event edit` — changes any field on an existing event, and un-cancels one.
 *
 * The cancellation helpers come from `./cancel.ts`: `uncancel:` undoes what that file did, and
 * has to word the DM identically or the two flows drift.
 */
import { MessageFlags, TimestampStyles, escapeMarkdown, time } from 'discord.js';
import type { ChatInputCommandInteraction, SlashCommandSubcommandBuilder } from 'discord.js';
import { rebuildDigest } from '../digest.ts';
import { advanceIfDue, ensureOpen, forumPreview, notifyRecipients, rsvpRow, threadName, toEmbed } from '../event.ts';
import { isRecurrenceFrequency, RECURRENCE_CHOICES } from '../recurrence.ts';
import type { Ctx } from '../types/config.ts';
import { deliveryNotes, notifyAttendees } from './cancel.ts';
import { imageOption, parseDescription } from './description.ts';
import { content, ephemeral, parseTimeZone, parseWhen, resolveEvent } from './shared.ts';

export const editSubcommand = (sub: SlashCommandSubcommandBuilder) =>
  sub
    .setName('edit')
    .setDescription('Edit this event in its thread (organizer or anyone with Manage Threads)')
    .addStringOption((o) => o.setName('title').setDescription('New name').setMaxLength(100))
    .addStringOption((o) =>
      o
        .setName('when')
        .setDescription('New start time — try "friday 7pm" or "TBD" to clear the date')
        .setAutocomplete(true),
    )
    .addStringOption((o) =>
      o
        .setName('where')
        .setDescription('New location — type to search OpenStreetMap, or write anything')
        .setMaxLength(1024)
        .setAutocomplete(true),
    )
    .addStringOption((o) => o.setName('description').setDescription('New description, a direct image link, or both'))
    .addAttachmentOption(imageOption)
    .addBooleanOption((o) => o.setName('remove-image').setDescription('Remove the event image'))
    .addStringOption((o) =>
      o
        .setName('timezone')
        .setDescription('Timezone for "when" — type a city or abbreviation')
        .setAutocomplete(true),
    )
    .addBooleanOption((o) =>
      o.setName('uncancel').setDescription("It's back on — undo a cancellation"),
    )
    .addStringOption((o) =>
      o.setName('recurring').setDescription('Change the recurrence, or choose none to stop repeating')
        .addChoices(...RECURRENCE_CHOICES, { name: 'none', value: 'none' }),
    );

export async function handleEdit(interaction: ChatInputCommandInteraction, ctx: Ctx) {
  const found = await resolveEvent(interaction, ctx, 'edit');
  if (typeof found === 'string') return interaction.reply(ephemeral(found));
  const { thread, message, event } = found;

  const title = interaction.options.getString('title');
  const when = interaction.options.getString('when');
  const where = interaction.options.getString('where');
  const details = parseDescription(interaction, ctx);
  if (typeof details === 'string') return interaction.reply(ephemeral(details));
  const { description, imageUrl, files } = details;
  const removeImage = interaction.options.getBoolean('remove-image') ?? false;
  if (removeImage && imageUrl) {
    return interaction.reply(ephemeral('Choose either a new image or `remove-image: True`.'));
  }
  const changeImage = removeImage || imageUrl !== null;
  const frequency = interaction.options.getString('recurring');
  // `uncancel: False` is nothing to change, same as leaving it out.
  const uncancel = interaction.options.getBoolean('uncancel') ?? false;
  if (!title && !when && !where && !description && !changeImage && !uncancel && frequency === null) {
    return interaction.reply(ephemeral('Nothing to change — pass at least one option.'));
  }
  if (uncancel && !event.cancelled) {
    return interaction.reply(ephemeral("That event isn't cancelled."));
  }
  if (frequency !== null && frequency !== 'none' && !isRecurrenceFrequency(frequency)) {
    return interaction.reply(ephemeral('Choose `daily`, `weekly`, `bi-weekly`, `monthly` or `none` for recurring.'));
  }

  let timeZone = event.recurring?.timeZone ?? ctx.config.defaultTz;
  if (when) {
    // Match the timezone shown by autocomplete: an explicit option, otherwise DEFAULT_TZ.
    const parsed = parseWhen(interaction, ctx);
    if (typeof parsed === 'string') return interaction.reply(ephemeral(parsed));
    // A reminder for the old date must not suppress the one for a newly scheduled event.
    if (event.startsAt?.getTime() !== parsed.startsAt?.getTime()) event.reminded = false;
    event.startsAt = parsed.startsAt;
    timeZone = parsed.tz;
    if (event.recurring) {
      event.recurring = { ...event.recurring, timeZone, anchor: parsed.startsAt };
    }
  } else if (frequency && frequency !== 'none') {
    const parsed = parseTimeZone(interaction, ctx, timeZone);
    if (typeof parsed === 'string') return interaction.reply(ephemeral(parsed));
    timeZone = parsed.tz;
  }
  if (frequency !== null) {
    event.recurring = frequency === 'none' ? null : {
      frequency, timeZone, anchor: event.startsAt,
    };
  }
  if (title) event.title = title;
  if (where) event.where = where;
  if (description) event.description = description;
  if (changeImage) event.imageUrl = imageUrl;
  // Clearing the marker is the whole of un-cancelling: every render below already asks
  // `event.cancelled` what to draw, so the banner, buttons, colour and name follow.
  if (uncancel) {
    event.cancelled = false;
    // The reinstatement DM needs the next date even if the sweep hasn't run yet.
    advanceIfDue(event);
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await ensureOpen(thread);
  // A cancelled event keeps its banner and stays button-less through an edit.
  await message.edit({
    ...forumPreview(event),
    embeds: [toEmbed(event)],
    components: event.cancelled ? [] : [rsvpRow()],
    // Omit attachments to keep the existing upload. A replacement must drop the old file.
    attachments: changeImage ? [] : undefined,
    files,
  });
  // Rename on any drift, not just a new title: un-cancelling has to take the marker off the
  // post name and turn the dot back to green, and a new `when:` can move the dot on its own.
  const name = threadName(event);
  if (thread.name !== name) await thread.setName(name);
  await rebuildDigest(ctx);

  if (!uncancel) {
    // Only when the time moved: the same per-viewer echo create does, for the same reason — this
    // is the one command that can silently reschedule an event into the wrong zone. Left off the
    // other fields, where a timestamp nobody changed reads as if something had.
    return interaction.editReply(
      content(
        when
          ? event.startsAt
            ? `Updated — now starts ${time(event.startsAt, TimestampStyles.FullDateShortTime)} ` +
              `(${time(event.startsAt, TimestampStyles.RelativeTime)}).`
            : 'Updated — date TBD.'
          : 'Updated.',
      ),
    );
  }

  // Those people were told it was off. Leaving that DM standing is worse than one more.
  const delivery = await notifyAttendees(
    ctx,
    event,
    interaction.user,
    thread,
    notifyRecipients(event, interaction.user.id),
    { restored: true },
  );
  return interaction.editReply(
    content(deliveryNotes(`**${escapeMarkdown(event.title)}** is back on.`, delivery)),
  );
}

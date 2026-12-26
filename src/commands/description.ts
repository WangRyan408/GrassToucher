import { PermissionFlagsBits } from 'discord.js';
import type { AttachmentPayload, ChatInputCommandInteraction, SlashCommandAttachmentOption } from 'discord.js';
import type { Ctx } from '../types/config.ts';

// Discord accepts more formats as uploads than it can display inside an embed.
const EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp'] as const;
const imageExtension = (path: string) => EXTENSIONS.find((ext) => path.toLowerCase().endsWith(ext));

export const imageOption = (option: SlashCommandAttachmentOption) =>
  option.setName('image').setDescription('Paste or upload an image for the event')
    .setFileTypes(...EXTENSIONS);

/** A slash command string can carry a link. Clipboard files arrive as a separate attachment. */
export function parseDescription(
  interaction: ChatInputCommandInteraction,
  ctx: Ctx,
): { description: string | null; imageUrl: string | null; files?: AttachmentPayload[] } | string {
  const description = interaction.options.getString('description');
  const upload = interaction.options.getAttachment('image');
  if (upload) {
    const ext = imageExtension(upload.name);
    if (!ext || upload.contentType !== `image/${ext === '.jpg' ? 'jpeg' : ext.slice(1)}`) {
      return 'Choose a PNG, JPEG, GIF or WebP image.';
    }
    if (upload.size > interaction.attachmentSizeLimit) {
      return 'That image is too large. Try a smaller file or paste a direct image link in `description:`.';
    }
    if (!ctx.forum.permissionsFor(ctx.client.user)?.has(PermissionFlagsBits.AttachFiles)) {
      return 'I need Attach Files in the event forum to upload images. You can also paste an image link in `description:`.';
    }

    // The interaction upload is temporary. Give the starter message its own copy.
    const name = `event-${upload.id}${ext}`;
    return { description, imageUrl: `attachment://${name}`, files: [{ attachment: upload.url, name }] };
  }

  // Only Discord fetches pasted links. Passing one to `files` would make the bot fetch it.
  if (!description) return { description, imageUrl: null };
  for (const match of description.matchAll(/(?<!\S)https?:\/\/\S+/gi)) {
    const url = URL.parse(match[0]);
    if (!url || url.username || url.password || !imageExtension(url.pathname)) continue;
    const before = description.slice(0, match.index);
    const after = description.slice(match.index + match[0].length).trimStart();
    return { description: (before + after).trim() || null, imageUrl: url.href };
  }
  return { description, imageUrl: null };
}

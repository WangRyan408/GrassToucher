import { expect, test } from 'vitest';
import {
  CANCELLED_SUFFIX,
  COLOR_CANCELLED,
  COLOR_PAUSED,
  COLOR_UPCOMING,
  MAX_PER_LIST,
  STATUS,
  applyRsvp,
  displayTitle,
  embedColor,
  forumPreview,
  fromEmbed,
  isPaused,
  notifyRecipients,
  threadName,
  toEmbed,
} from '../src/event.ts';
import type { Event } from '../src/types/event.ts';

/**
 * Spelled out rather than leaning on the fixture's own date: status is decided against
 * `Date.now()`, so a test that assumed `sample()` was upcoming would start failing on its
 * start date and read as a code regression.
 */
const FUTURE = new Date('2999-01-01T00:00:00.000Z');
const PAST = new Date('2020-01-01T00:00:00.000Z');

/** Annotated `Event`, so the fixture is checked against the real record, not just itself. */
const sample = (over: Partial<Event> = {}): Event => ({
  title: 'Touch Grass',
  description: 'Outside. The big room.',
  imageUrl: null,
  where: 'Dolores Park',
  startsAt: new Date('2026-08-15T17:30:00.000Z'),
  organizerId: '111111111111111111',
  reminded: false,
  cancelled: false,
  recurring: null,
  pausedUntil: null,
  rsvp: { going: ['111111111111111111', '222222222222222222'], maybe: ['333333333333333333'], no: [] },
  ...over,
});

/** The embed is the datastore, so a lossy round-trip means silent data loss. */
const roundTrip = (event: Event) => fromEmbed(toEmbed(event).toJSON());

test('survives a round-trip through the embed', () => {
  const event = sample();
  expect(roundTrip(event)).toStrictEqual(event);
});

test('linked images stay embedded and uploads stay available as forum attachments', () => {
  const linked = sample({ imageUrl: 'https://cdn.discordapp.com/attachments/123/456/walk.png?ex=123' });
  expect(toEmbed(linked).toJSON().image?.url).toBe(linked.imageUrl);
  expect(roundTrip(linked)).toStrictEqual(linked);
  const uploaded = sample({ imageUrl: 'attachment://event-123.png' });
  expect(toEmbed(uploaded).toJSON().image).toBeUndefined();
  expect(roundTrip(uploaded)).toStrictEqual(uploaded);
});

test('forum excerpts preserve emoji and leave the full description in the event', () => {
  const description = '🌳'.repeat(201);
  const event = sample({ description });
  expect(forumPreview(event).content).toBe('🌳'.repeat(199) + '…');
  expect(roundTrip(event).description).toBe(description);
});

test('a blank description adds no placeholder and a long image link is never cut in half', () => {
  const imageUrl = 'https://example.org/park.png?' + 'x'.repeat(2000);
  const event = sample({ description: '   ', imageUrl });
  expect(forumPreview(event).content).toBe('');
  expect(roundTrip(event).imageUrl).toBe(imageUrl);
});

test('TBD survives an embed round-trip without acquiring a timestamp', () => {
  for (const cancelled of [false, true]) {
    const event = sample({ startsAt: null, cancelled });
    const embed = toEmbed(event).toJSON();
    expect(embed.timestamp).toBeUndefined();
    expect(embed.fields?.find((field) => field.name === 'When')?.value).toBe('TBD');
    expect(roundTrip(event)).toStrictEqual(event);
    expect(embed.color).toBe(cancelled ? COLOR_CANCELLED : COLOR_UPCOMING);
    expect(threadName(event).startsWith(cancelled ? STATUS.cancelled.dot : STATUS.upcoming.dot)).toBe(true);
  }
});

test('a missing legacy timestamp is not silently turned into TBD', () => {
  const embed = toEmbed(sample()).toJSON();
  delete embed.timestamp;
  expect(fromEmbed(embed).startsAt).toEqual(new Date(0));
});

test('recurring and pause state survive an embed round-trip, including milliseconds', () => {
  const event = sample({ recurring: { frequency: 'weekly', timeZone: 'UTC', anchor: FUTURE }, pausedUntil: new Date('2999-01-01T00:00:00.123Z') });
  expect(roundTrip(event)).toStrictEqual(event);
  const embed = toEmbed(event).toJSON();
  expect(embed.fields?.find((field) => field.name === 'Recurring')?.value).toBe('Weekly (UTC)');
  expect(embed.fields?.find((field) => field.name === 'Paused until')?.value).toContain('<t:');
  expect(embed.color).toBe(COLOR_PAUSED);
  expect(threadName(event)).toBe('🟡 Touch Grass');
});

test('an indefinite pause survives the embed without a deadline and cancellation still takes priority', () => {
  const event = sample({ pausedUntil: 'indefinite' });
  expect(roundTrip(event)).toStrictEqual(event);
  const embed = toEmbed(event).toJSON();
  expect(embed.footer?.text).toContain('paused:indefinite');
  expect(embed.fields?.find((field) => field.name === 'Paused indefinitely')?.value).toContain('/event resume');
  expect(embed.fields?.some((field) => field.name === 'Paused until')).toBe(false);
  expect(embed.color).toBe(COLOR_PAUSED);
  expect(threadName(event)).toBe('🟡 Touch Grass');
  event.cancelled = true;
  expect(roundTrip(event)).toStrictEqual(event);
  expect(embedColor(event)).toBe(COLOR_CANCELLED);
  expect(threadName(event)).toBe('🔴 Touch Grass — CANCELLED');
});

test('legacy posts default to one-off and unpaused, and malformed pause markers are ignored', () => {
  const embed = toEmbed(sample()).toJSON();
  expect(fromEmbed(embed).recurring).toBeNull();
  expect(fromEmbed(embed).pausedUntil).toBeNull();
  for (const marker of ['paused:garbage', 'paused:indefiniteOops', 'paused:999999999999999999999999999999999999', 'not-recurring']) {
    embed.footer = { text: `GrassToucher · org:111111111111111111 · ${marker}` };
    expect(fromEmbed(embed).pausedUntil).toBeNull();
    expect(fromEmbed(embed).recurring).toBeNull();
  }
});

test('old boolean recurrence stays listed without inventing a cadence', () => {
  const embed = toEmbed(sample()).toJSON();
  embed.footer = { text: 'GrassToucher · org:111111111111111111 · recurring' };
  const event = fromEmbed(embed);
  expect(event.recurring).toEqual({ frequency: null, timeZone: null, anchor: null });
  expect(roundTrip(event)).toEqual(event);
  expect(toEmbed(event).toJSON().fields?.find((field) => field.name === 'Recurring')?.value)
    .toContain('/event edit recurring:');
});

test('recurring events stay green after the start time, and an expired pause no longer hides them', () => {
  const recurring = sample({ startsAt: PAST, recurring: { frequency: 'weekly', timeZone: 'UTC', anchor: FUTURE }, pausedUntil: PAST });
  expect(isPaused(recurring)).toBe(false);
  expect(threadName(recurring)).toBe('🟢 Touch Grass');
  expect(embedColor(recurring)).toBe(COLOR_UPCOMING);
  expect(toEmbed(recurring).toJSON().fields?.some((field) => field.name === 'Paused until')).toBe(false);
});

test('carries the reminded marker without disturbing the organizer id', () => {
  const event = sample({ reminded: true });
  const back = roundTrip(event);
  expect(back.reminded).toBe(true);
  expect(back.organizerId).toBe(event.organizerId);
});

test('round-trips events with optional fields missing', () => {
  const event = sample({ description: null, where: null, rsvp: { going: [], maybe: [], no: [] } });
  expect(roundTrip(event)).toStrictEqual(event);
});

test('an empty list stays empty rather than picking up the placeholder', () => {
  const back = roundTrip(sample({ rsvp: { going: [], maybe: [], no: [] } }));
  expect(back.rsvp).toStrictEqual({ going: [], maybe: [], no: [] });
});

test('a full list of attendees still round-trips inside the field limit', () => {
  const going = Array.from({ length: MAX_PER_LIST }, (_, i) => String(100000000000000000n + BigInt(i)));
  const embed = toEmbed(sample({ rsvp: { going, maybe: [], no: [] } })).toJSON();
  // A missing field leaves `undefined` here, which toBeLessThanOrEqual rejects — so this
  // still fails loudly rather than passing vacuously.
  const field = embed.fields?.find((f) => f.name.startsWith('✅'));

  expect(field?.value.length, `field was ${field?.value.length} chars`).toBeLessThanOrEqual(1024);
  expect(fromEmbed(embed).rsvp.going).toStrictEqual(going);
});

test('a cancelled event round-trips with a clean title', () => {
  const event = sample({ cancelled: true });
  const rendered = toEmbed(event).toJSON();

  expect(rendered.title?.endsWith(CANCELLED_SUFFIX), rendered.title).toBe(true);
  expect(rendered.color).toBe(COLOR_CANCELLED);
  expect(roundTrip(event)).toStrictEqual(event); // Title comes back without the marker.
});

test('re-rendering a cancelled event does not stack the marker', () => {
  const once = toEmbed(sample({ cancelled: true })).toJSON();
  const twice = toEmbed(fromEmbed(once)).toJSON();

  expect(twice.title).toBe(once.title);
  expect(twice.title?.match(/CANCELLED/g)).toHaveLength(1);
});

test('un-cancelling leaves no trace of the cancellation', () => {
  // What /event edit uncancel does: read the post back, clear the flag, re-render.
  const cancelled = fromEmbed(toEmbed(sample({ cancelled: true, startsAt: FUTURE })).toJSON());
  const back = toEmbed({ ...cancelled, cancelled: false }).toJSON();

  expect(back.title).toBe('Touch Grass');
  expect(back.footer?.text.includes('cancelled'), back.footer?.text).toBe(false);
  expect(back.color).toBe(COLOR_UPCOMING);
  expect(displayTitle({ ...cancelled, cancelled: false }, 100)).toBe('Touch Grass');
});

test('cancelled outranks past when picking the colour', () => {
  const past = new Date('2020-01-01T00:00:00.000Z');
  expect(embedColor(sample({ startsAt: past, cancelled: true }))).toBe(COLOR_CANCELLED);
});

test('displayTitle truncates the title, never the marker', () => {
  const long = 'g'.repeat(100);
  const shown = displayTitle(sample({ title: long, cancelled: true }), 100);

  expect(shown.length).toBe(100);
  expect(shown.endsWith(CANCELLED_SUFFIX), shown).toBe(true);
});

test('the post name carries a status dot, and the colour agrees with it', () => {
  const states = [
    ['upcoming', sample({ startsAt: FUTURE })],
    ['past', sample({ startsAt: PAST })],
    // Past *and* cancelled, so this also pins the precedence: red, not grey.
    ['cancelled', sample({ startsAt: PAST, cancelled: true })],
  ] as const;

  for (const [status, event] of states) {
    // The dot and the colour are one fact drawn twice, and the sweep's drift check assumes
    // they can't disagree — a post that says "over" in the channel list while its embed is
    // still green is the exact failure this pairing exists to prevent.
    expect(threadName(event).startsWith(STATUS[status].dot), threadName(event)).toBe(true);
    expect(embedColor(event), status).toBe(STATUS[status].color);
  }

  const dots = states.map(([status]) => STATUS[status].dot);
  expect(new Set(dots).size, dots.join(' ')).toBe(dots.length);
});

test('the post name truncates the title, never the dot or the marker', () => {
  const long = 'g'.repeat(200);

  for (const [status, startsAt, cancelled] of [
    ['upcoming', FUTURE, false],
    ['past', PAST, false],
    ['cancelled', PAST, true],
  ] as const) {
    const name = threadName(sample({ title: long, startsAt, cancelled }));

    // Discord rejects a thread name over 100. 🟢 and 🔴 are astral and cost two UTF-16 units
    // where ⚫ costs one, so a fixed allowance would overrun on exactly two of these three.
    expect(name.length, `${status} was ${name.length}: ${name}`).toBeLessThanOrEqual(100);
    expect(name.startsWith(STATUS[status].dot), name).toBe(true);
    if (cancelled) expect(name.endsWith(CANCELLED_SUFFIX), name).toBe(true);
  }
});

test('the status dot stays out of the embed, so it never reaches the record', () => {
  const event = sample({ startsAt: PAST });

  // The dot needs no undoing in `fromEmbed` precisely because it never gets written there —
  // if that ever stops holding, every re-render stacks another dot onto the stored title.
  expect(threadName(event).startsWith(STATUS.past.dot)).toBe(true);
  expect(toEmbed(event).toJSON().title).toBe('Touch Grass');
  expect(roundTrip(event)).toStrictEqual(event);
});

test('notifies everyone who might turn up, except whoever changed the plan', () => {
  const event = sample({
    organizerId: 'organizer',
    rsvp: { going: ['organizer', 'goer'], maybe: ['maybe'], no: ['declined'] },
  });

  expect(notifyRecipients(event, 'organizer')).toStrictEqual(['goer', 'maybe']);
  // A mod cancelling someone else's event still tells the organizer, exactly once.
  expect(notifyRecipients(event, 'mod')).toStrictEqual(['organizer', 'goer', 'maybe']);
});

test('recipients survive an event with no organizer in the footer', () => {
  const event = sample({ organizerId: null, rsvp: { going: ['goer'], maybe: [], no: [] } });
  expect(notifyRecipients(event, 'mod')).toStrictEqual(['goer']);
});

test('rsvp adds and moves', () => {
  const event = sample({ rsvp: { going: [], maybe: [], no: [] } });

  expect(applyRsvp(event, 'u1', 'going')).toBe('added');
  expect(event.rsvp.going).toStrictEqual(['u1']);

  expect(applyRsvp(event, 'u1', 'maybe')).toBe('moved');
  expect(event.rsvp).toStrictEqual({ going: [], maybe: ['u1'], no: [] });
});

test('re-picking the same answer is a no-op, not a withdrawal', () => {
  for (const choice of ['going', 'maybe', 'no'] as const) {
    const event = sample({ rsvp: { going: [], maybe: [], no: [] } });
    applyRsvp(event, 'u1', choice);

    // The click that used to silently drop them off the list.
    expect(applyRsvp(event, 'u1', choice), choice).toBe('unchanged');
    expect(event.rsvp[choice], `${choice} kept its member`).toStrictEqual(['u1']);
  }
});

test('a user never appears on two lists at once', () => {
  const event = sample({ rsvp: { going: ['u1'], maybe: ['u1'], no: [] } });
  applyRsvp(event, 'u1', 'no');
  expect(event.rsvp).toStrictEqual({ going: [], maybe: [], no: ['u1'] });
});

test('refuses to overflow a list instead of dropping names', () => {
  const going = Array.from({ length: MAX_PER_LIST }, (_, i) => `u${i}`);
  const event = sample({ rsvp: { going, maybe: [], no: [] } });

  expect(applyRsvp(event, 'late', 'going')).toBe('full');
  expect(event.rsvp.going.length, 'nobody was evicted').toBe(MAX_PER_LIST);
  expect(event.rsvp.going).not.toContain('late');

  // A full Going list must not block the other lists.
  expect(applyRsvp(event, 'late', 'maybe')).toBe('added');
});

test('someone already on a full list is not told it is full', () => {
  const going = Array.from({ length: MAX_PER_LIST }, (_, i) => `u${i}`);
  const event = sample({ rsvp: { going, maybe: [], no: [] } });

  // Their own slot must not count against them, so 'unchanged' has to win the race.
  expect(applyRsvp(event, 'u0', 'going')).toBe('unchanged');
  expect(event.rsvp.going.length).toBe(MAX_PER_LIST);

  // And leaving a full list for another one still works.
  expect(applyRsvp(event, 'u0', 'no')).toBe('moved');
  expect(event.rsvp.going.length).toBe(MAX_PER_LIST - 1);
});

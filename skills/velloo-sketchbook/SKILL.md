---
name: velloo-sketchbook
description: >-
  Explore how a design could look before building it, with Velloo's sketchbook:
  write a brief from the app (or with the user, for something new), let the
  user correct it, propose the directions they ask for with their tokens, let them pick and draw
  inspiration and full-page mocks on the canvas, and build the screens they
  choose from the app's own components, each direction on its own Look. Use when the user wants a
  redesign, a new look, a fresh direction, or to see options before anything is
  built. Triggers: "redesign this page", "give me some directions", "show me
  options", "new look for the site", "start a sketchbook", "mood board", or a
  message from the canvas's sketchbook stage.
---

# The sketchbook

A redesign built from words alone stays close to what was there: the agent
moves the same blocks around. Pictures first breaks that. The user picks a
direction by looking at its tokens, inspiration images and full-page mocks,
and you build the screens they choose. The full flow, operation by operation, is the guide
`velloo://guide/sketchbook`; read it first. This skill is the judgement around
it.

## Who does what

- **You** write the brief, then stop: the user corrects it and picks how
  many directions to see. Then you propose that many, each with its token
  `proposal`, and stop again; you answer the user's asks and build the screens.
- **The user** narrows on the canvas (`?view=sketchbook`): picks and edits
  directions, picks the inspiration to draw and the image model, draws and
  redraws the images, and chooses what each screen is designed from (a mock,
  an inspiration image, or the direction alone). Give them the canvas link
  and let them drive; don't draw images or move the stage on unasked. Every
  image costs their credits.
- **Or they choose in the chat.** Someone who answers here never needs the
  canvas: record what they said with `update_sketchbook`, tell them the price
  before drawing what they ask for, and go on to screens with
  `build_sketchbook { directions }`. Record their words, not your guess.
  Where `show_sketchbook` is offered, it puts the sketchbook in the chat with
  those choices as buttons: show it when you stop for them.
- **Or they say "you decide".** Then set `agentDecides: { maxCredits }` with
  the most they allow, go on without stopping, and report your choices and why
  at the end. Only on their say.
- **`get_sketchbook`** tells you where things stand and ends with `next`. Read it
  at the start of every turn that touches the sketchbook: the user may have
  changed everything since your last call.

## Writing a brief that holds

The brief is what keeps the mocks about *this* product. For an app that
exists, `content` is the page's real copy in order, taken from the code: every
heading, button label, figure and footer line. The image model reproduces what
it is given, so keep every one of those word for word; the whole copy fits in
1,450 characters, so shorten long paragraphs and cut repeated list items
rather than drop a section. Mark sections as `[HERO]`, pictures as
`[Image: what it shows]` and notes as `[like this]`: the canvas sets them out.
The user may have picked the page on the canvas: `get_sketchbook` names it. For something new, ask a few
questions at a time (what it is, who it's for, what the first page must say,
what to avoid) and write the copy with the user before any direction.

## Directions worth choosing between

- **As many as asked, and different.** Vary the axis that matters: era, material,
  density, colour temperature, type family. Make one a stretch. Three shades of
  the same tasteful minimalism is one direction.
- **Away from what the app has.** Read its current theme first; a direction
  that restates it wastes the user's pick. (Unless the look stays: see below.)
- **Drawable.** Hex values for the palette, the kind of typeface, the textures,
  the imagery, two or three motifs ("trail badges and ticket stubs"). An image
  model draws nouns, not "modern and clean".
- **A layout too.** One sentence on the hero and one on how the sections
  carry the content, in that look.
- **Tokens that say the same.** The `proposal` is the direction as a theme:
  its palette light and dark, radius and a Google Fonts pairing, every text
  pair at AA (the write answers with `underAA`). The canvas shows it beside
  the words; a proposal that contradicts the description reads as two
  directions.
- **From the references.** When the user added `references` (screenshots of
  sites they like), open each `file` and read its `note` before proposing, and
  draw at least one direction from them: name its source in the description
  and list the reference ids in its `references`, so they go to the image model.

## When the look stays

A redesign often has to fit what is already there: the person keeps a
board's look (**Follow “board”** on the canvas, the default whenever a
board exists), and `scope` is `layout`. Then a direction is a layout, not
a look:

- **Different structures.** Vary what leads, the order of the sections, the
  density and the hierarchy, not the palette or the type. No `proposal`,
  no hex values: the Look named by `look` supplies them.
- **Sketched, not drawn.** Compose each one as a rough screen on the
  sketchbook's `sketchBoard` from the app's own components and the brief's
  real copy, and record it as the direction's `sketch`. It costs no
  credits, and the person compares it with the page as it is.
- **Built where the page lives.** The screens go on the followed board,
  finished from the kept sketches, and no Look is made. Leave the Look's
  tokens alone.

## Several sketchbooks

A design keeps every sketchbook the user starts, so they can go back to
one and take it further. Every sketchbook call takes an `id`; the message
from the canvas names it, and without one the tools use the one changed last
(`get_sketchbook` lists the `others`).

## Kinds of image

Beside mood boards and mocks, the cloud may draw a palette in context, a type
poster, a UI kit sheet, an imagery study, an icon sheet, a mobile mock and a
close-up (`get_sketchbook`'s `kinds`), and a `custom` image the user describes
(`ask`). Draw one with `generate_sketchbook { kind, directions }` when the
user asks. Mobile mocks and close-ups are pages like mocks; the rest show
the system (colours, faces, components, imagery). All of them come with the
build.

## Building the screens

The user keeps the directions to design from (`toDesign`), and may leave
single images out of the set (`excluded`: ignore those) and asks for
`screenCount` screens from each: make them different takes on the direction
(another composition, hero and rhythm each), on its board (`buildBoards`),
which is pinned to the direction's Look, and follow what they added
(`buildNotes`). Each screen is designed from the whole direction: its words,
its Look's tokens, the brief, its inspiration and its mocks. A direction with
no images is designed from its words alone.

The mock is the target for layout, type, colour and rhythm. It is not the
source of truth for content or legibility:

- Where the mock's palette, fonts or radius differ from the board's Look, set
  them on that Look (`set_theme { theme }`) before composing, and write the
  direction's rules with `update_look`; never touch the default theme.
- Compose from the app's own components and the design's rules; a mock's
  button is the app's `Button` in the mock's colours, not a new drawing.
- Use the brief's copy. Anything the mock invented (numbers, names, trails,
  testimonials) is sample data: list it for the user.
- Draw the mock's photographs and illustrations with `generate_asset` only
  when `generateImages` is true: the user chose that when they handed you the
  mock, because every image costs credits. False means simple art of your own
  or clear placeholders; null means ask.
- Mocks ignore contrast and text size. Keep every text pair at WCAG AA and no
  text below the design's minimum, even where the mock is paler or smaller.
- Screenshot beside the mock and fix the three biggest differences, up to
  three rounds, before you call it done.

Report: the direction, what you set in the theme, what differs from the mock
and why, the sample data still on the page, and anything you couldn't check.

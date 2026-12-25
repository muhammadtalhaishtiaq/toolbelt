# Design — frames that don't look AI-made

A film is judged frame by frame, muted, at phone width, in a feed full of
other people's polish. Generic motion graphics read as AI slop in under a
second, and the product inherits the judgement. This playbook is the film
translation of forge's `ANTI-SLOP.md` (read it too if forge is installed;
its Never list applies). The product's own world always wins over these
defaults: its materials, documents, units, UI, type.

## Tokens before compose

Design decisions are made at board stage, written into `film/DESIGN.md`,
and approved with the board — not improvised per scene in compose.

- **4–6 colour tokens**: canvas, ink, muted, hairline/border, one accent,
  one semantic pair at most (pass/fail). Every colour in every frame comes
  from a token. If a scene needs a new colour, the token list was wrong;
  fix the list, not the scene.
- **2–3 type roles**: a characterful display face, a readable body face,
  mono for code, terminal and data. Name the actual fonts and weights.
- **Scales**: one spacing scale, one radius scale, one type scale
  (display / title / body / caption / label). Scenes pick from the scale;
  no one-off sizes.
- **One signature detail** borrowed from the product's world — its label
  chips, its log table, its diff colours, its paper form. That detail is
  what stops the film belonging to any other product.

## Colour discipline

- **Colour means something.** Accent marks the one thing the viewer should
  look at; green/red only where pass/fail is literally true; a brand or
  label colour only where that label really appears. Decorative colour is
  how frames start looking generated.
- **No near-black canvas + single neon accent by default**, no
  purple-to-blue gradient, no glow blobs or dot grids as wallpaper. Dark
  films are designed dark (surfaces, hairlines, muted ink), not a black
  void with floating cards. If the product's real UI is light, a light
  film that matches the captures usually beats a fake dark one.
- **Contrast is measured, not vibes**: body text ≥ 4.5:1 against its
  actual background, large display text ≥ 3:1, captions ≥ 7:1 (they are
  read at arm's length, outdoors, muted).
- **Captures set the palette.** Sample tokens from the real UI being
  shown so motion graphics and footage sit in one world instead of the
  capture landing as a foreign slab.

## Type

- Display face with a point of view, used with restraint; body face chosen
  for legibility, not safety. Inter, Space Grotesk or Roboto "because
  it's safe" is a tell. The product's own typeface, when it has one and
  the licence allows, is usually the right answer.
- **Legible at phone width**: shrink the frame to 390 px wide. Titles
  still read, body still reads, captions still read. Anything smaller is
  texture, and texture that looks like text is a defect.
- Hierarchy through size, weight and space before colour. One accent word
  per title at most — and only if the accent means something.
- ≤ 7 words per title (MOTION-RULES), sentence case unless the product's
  own UI shouts, no letterspaced eyebrow labels as decoration.
- Mono only for things that are actually code, commands or logs.

## Layout for frames

- **A grid, aligned edges, shared baselines.** Pick margins (safe areas
  in MOTION-RULES) and a left edge most scenes honour. Everything centred
  in every scene is the default nobody chose.
- **Hierarchy: type, space and rule lines first; cards last.** A card is
  for an object that is genuinely separate (an issue, a window, a
  receipt). The same rounded card + drop shadow on every block, chips and
  pills for every noun, is the stock AI look in film form.
- **One bold move per scene**, everything around it quiet: the refusal
  banner, the number, the merge click. Two bold moves cancel out.
- **Fill the frame on purpose.** A small card floating in a large empty
  canvas reads unfinished. Either the object is big enough to inspect or
  the negative space is clearly composed (type anchored to the grid,
  not drifting centre-frame).
- **Safe areas are layout, not an afterthought**: platform UI (bottom
  20% on 9:16, right rail on TikTok/Reels), captions, and the progress
  bar never fight the subject. Design the caption zone into the grid.
- Fake chrome (traffic-light window dots, invented browser bars, stock
  device frames) only if that chrome is really in the capture. Borrowed
  chrome is borrowed credibility.

## Captions

- Burned in for social, 2 lines max, ≤ 42 characters per line, one
  consistent plate style from the tokens, same position every scene.
- Caption text never duplicates on-screen text verbatim in the same frame.
- Wording exact to the VO; timing checked against the spoken line, not
  assumed.

## Motion restraint

MOTION-RULES owns timing; design owns what moves. One motion idea per
scene, arrivals ease-out, nothing bounces or wobbles unless the product
itself is playful. Shadows and glows don't animate for decoration. If a
still frame doesn't look designed, motion won't save it — fix the still.

## Real captures, framed honestly

- Captures are evidence: full-bleed, or on a flat panel with a hairline
  border and a plain "real capture" label in the label type role. No
  drop-shadow float, no tilt, no glow ring.
- Crop so the claim is legible at phone width; if it isn't legible, it's
  texture — say so in QA or re-capture tighter.
- Motion graphics that imitate product UI (an issue card, a label) use
  the product's real tokens and are never presented as screenshots.

## Never (film edition)

1. Near-black canvas + one neon accent; purple-blue gradients; glow
   blobs, dot grids, glassmorphism as decoration.
2. Same rounded card + shadow for every block; pills/chips for every noun.
3. Everything centred, every scene; small objects adrift in empty canvas.
4. Generic safe type everywhere; accent-coloured words as decoration.
5. Emoji as icons; fake window chrome; stock device frames.
6. Rainbow status colours with no semantic job.
7. Captions that clash with on-screen text, platform UI, or each other.
8. A capture too small to read, framed like it matters.

## Frame audit — before any draft is shown

QA stage, after the contact sheet. Extract one still per beat at its
settled moment (plus any frame the contact sheet makes you suspicious of)
and audit each still like forge's design-critic audits a screenshot.
Write the result into `film/QA.md`, ranked most-visible first:

- [ ] Any Never item above? Quote what you see, name the beat.
- [ ] Could this frame belong to any other product? Name the missing
      subject detail.
- [ ] One bold move, obvious in 3 seconds, muted? Competing weights?
- [ ] Grid: edges and baselines aligned, margins honoured, nothing
      orphaned or adrift in empty canvas?
- [ ] Type: scale respected, ≤ 3 roles, legible shrunk to 390 px wide?
- [ ] Colour: tokens only, colour carrying meaning, contrast measured
      for text and captions?
- [ ] Captions: plate, position, safe area, no duplication of on-screen
      text?
- [ ] Captures: honest framing, claim legible, "real capture" labelled?
- [ ] Board drift: does the frame match the approved board and tokens?

**Pass only if no Never item remains and nothing ranked high is open.**
Fix, re-render, re-audit the changed beats. Then show the user.

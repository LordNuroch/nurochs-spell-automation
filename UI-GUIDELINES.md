# Interface guidelines for Nuroch's modules

These apply to everything the four modules show: chat cards, the parts we add to other cards, prompts and dialogs,
settings, and anything on the canvas. The aim is a clean, calm interface that the GM and the players can read at a
glance, at the table, on a small chat sidebar.

## 1. Readable first

- **Text size.** Body text is the chat card's own size (1em). Secondary text (hints, notes, "waiting for…") is 0.85em.
  Nothing a person needs to read is smaller than 0.8em, and that size is only for short labels such as result tags.
- **Contrast.** Secondary text uses the muted ink colour (`--nga-muted`), not transparency. Opacity below 0.75 is only
  for decoration (an icon that isn't hovered), never for words.
- **Names wrap; they're never cut off.** No ellipsis on creature names. Long names go onto a second line.
- **Numbers that matter are big.** A save's total, damage applied: bold and larger (1.3–1.45em), right-aligned, so the
  eye finds them down the column.
- **Results are tags, not coloured words.** Degrees of success always use the result tags (`.nga-chip-*`): solid green
  for a critical success, light green for a success, light red for a failure, solid red for a critical failure. The tag
  also has the word, so colour is never the only signal.

## 2. One look for the same thing

- **Lists of creatures** (saves, damage, anything per target) all use the same row: picture (28px, round), name with
  its tag under it, the number on the right, and buttons on a line below. Rows alternate between the two tans
  (`--nga-row-a`, `--nga-row-b`) inside a box with a thin border.
- **Sections we add to a card** start with a thin rule and a small upper-case heading on the left, details (save, DC,
  damage) next to it, and the section's own tools on the right.
- **Buttons** come in one size: 24px tall, 0.82em text, width to fit the label. A button says what it does in words
  ("Roll", "Reroll with a Hero Point", "Apply all"); icon-only buttons are for well-known actions (ping, shield, undo)
  and always have a tooltip. The button the module suggests gets the accent outline (`.nga-suggested`).
- **Notes the module posts** (what was applied, what was rolled) are short: a bold first line saying what happened, then
  one line per result in a plain list. No walls of text.
- **Dialogs** use Foundry's own DialogV2 and form groups, a title that names the thing ("Saving throw: Tail Sweep"), and
  buttons with clear words ("Roll", "Not now"), the safe or likely choice as the default.

## 3. Show each person what they need

- **Players see what their characters would know.** Respect the system's settings: hidden names show "Unknown
  creature", results hidden by the metagame setting aren't shown, the DC only shows when "Show the save DC to players"
  is on, and secret rolls say "Rolled in secret".
- **GM tools are GM-only.** Adjust, Roll for a player, Undo and Set targets only appear for the GM (or the card's
  author, where that makes sense). Players never see buttons they can't use.
- **No noise.** Don't add a section with nothing in it. Don't repeat what the system's card already says. Hide the
  system's controls only when ours replace them (and make that a setting).

## 4. Calm and consistent

- **Colours come from the shared variables** at the top of General Automations' stylesheet. Other modules use them with
  a fallback (`var(--nga-muted, #5e5546)`), so they look the same with or without General Automations.
- **Spacing** is in small steps: 0.25em, 0.4em, 0.5em. Sections have 0.5em above them.
- **No hard-coded white text on light backgrounds**, no saturated backgrounds behind long text, no animations.
- **Hover helps, but never hides essentials.** Breakdowns, hints and pings can live on hover; results, names and what
  happened are always visible.

## 5. Words

- Plain English, sentence case, normal capitalisation in titles. Say what happens ("Half damage", "Waiting for Kyra's
  roll…"), not how the code works.
- Settings: the name says what it does; the hint says what changes for the table and what the default is.

## Checklist before a release

1. Look at every new or changed card, prompt and dialog at the chat sidebar's normal width (about 300px), as the GM and
   as a player.
2. Is every word at least 0.8em, and secondary text in the muted colour rather than faded?
3. Do lists of creatures use the shared row, tags and button size?
4. Does a player see only what their character would know?
5. Is anything shown that the table doesn't need?

# PF2e Nuroch's Spell Automation

Applies spell damage and spell conditions automatically, based on attack results and saves.

## What it does

- **Spell attacks.** On a hit, the spell's damage is rolled automatically on the caster's own client, so their target is used. The damage is applied to the target: double on a critical hit, normal on a hit, nothing on a miss.
- **Extra effects on a critical hit.** Whatever the spell adds on a critical hit is applied too:
  - Ignition's persistent fire damage, using the formula that scales with rank, and the d6 version when it's cast in melee.
  - Acid Splash's "on a critical success, the target also takes persistent acid damage".
  - Live Wire's persistent electricity damage.
  - Any conditions the Critical Success text gives.
- **Critical damage is shown in the roll.** A critical spell attack rolls its damage as a Critical Hit, with the doubling in the roll ("2 × (2d4)"), like a Strike's critical damage. If someone rolls normal damage by hand after a crit, a doubled card is posted and applied instead. For save spells, every target shares one damage roll, so each target that takes double damage gets its own doubled card. These cards say "applied automatically", so don't click their damage buttons.
- **Stunned and Frightened each turn.** The PF2e system doesn't reduce these by itself. At the start of a creature's turn it loses actions to Stunned, and the stunned value goes down by the actions lost (3, or 4 if quickened). A short chat line says how many actions were lost. At the end of its turn, Frightened goes down by 1, or 2 with Dwarven Doughtiness or Calm and Centered. Conditions that come with a timed effect (e.g. "stunned for 1 round") are left to that effect. This steps aside where PF2e Workbench's "Auto-reduce Stunned" or "Decrease Frightened each turn" setting is on.
- **Persistent damage every turn.** When the system rolls persistent damage at the end of a creature's turn, it's applied automatically and the DC 15 flat check to end it is rolled. This works for persistent damage from any source. It steps aside if PF2e Workbench's "apply persistent damage" setting is on.
- **Damage on a miss.** Spells that still deal damage on a miss follow their text. Live Wire deals only its electricity damage, and Warshard Shot its spirit damage.
- **Spells with both an attack and a save** (like Ray of Corruption) apply their damage and effects from the target's save, as the spell text describes.
- **Basic saves.** Each target takes damage based on its save: nothing on a critical success, half on a success, full on a failure, double on a critical failure. It doesn't matter whether the saves or the damage roll come first.
- **Other save spells.** The damage follows each result's text: "unaffected", "half damage", "full damage", "double damage", "As failure, but…". Persistent damage is handled separately, so "half damage and no persistent damage" (Heat Metal, Sawtooth Terrain) and "double the persistent fire damage" are applied as written.
- **Damage written into the spell text.** Formulas in the description are rolled at the cast rank and applied. That covers Phantom Pain's persistent mental damage, a "takes 20d10 bludgeoning damage" in one result, or Massacre's fixed failure damage. Persistent damage becomes the system's normal persistent damage condition. Damage that depends on something ("If you already dealt damage…", "creatures that are already unconscious…") is left for you and listed in the GM summary.
- **NPC saves.** When a save spell is cast at NPCs, their saves are rolled automatically, as blind GM rolls by default. Players still roll their own saves from the spell card.
- **Conditions and effects from the spell text.** The module reads the spell's Critical Success / Success / Failure / Critical Failure text and applies the conditions and spell effects it links. For example, Fear on a critical failure gives Frightened 3 plus Fleeing for 1 round.
  - **Timed conditions.** A condition followed by "for 1 round", "for 1 minute", "for the spell's duration" or "until the start of its next turn" is added through an effect with that duration, so it goes away on its own:
    - "For 1 round" and "for 1 minute" end at the start of the caster's turn once the time is up.
    - "Until the start/end of its next turn" ends at the target's own next turn, this round if the target hasn't acted yet, otherwise next round.
    - The removal is done by the system's "Remove expired effects" automation setting (on by default), so keep it on.
  - **"As failure".** A critical failure that says "As failure, but…" also gets the failure's conditions, keeping the higher value.
  - **Riders in the main text.** Lines like Daze's "If the target critically fails the save, it is also Stunned 1" are picked up too.
  - **Conditions in plain text.** Conditions named without a link ("is blinded for 1 minute", "clumsy 3", "knocked prone") are applied too. Mentions like "no longer frightened", "while frightened", "the slowed condition increases" or "to a maximum of slowed 4" are ignored.
- **GM summary (optional, off by default).** When turned on, the GM is whispered a line for each target: the result, the damage applied, anything rolled from the text, and the conditions added.

## Summon spells

When someone casts a summon spell (Summon Animal, Summon Undead, Summon Elemental, Summon Fey, Summon Dragon, Summon Lesser Servitor…):

1. **Choose:** the caster gets a searchable list of every creature they can summon at that rank (rare and unique ones included and tagged; a setting limits the rarities), with the right trait and level (rank 1 → level –1, rank 2 → 1, rank 3 → 2, rank 4 → 3, rank 5 → 5, and so on up to rank 10 → 15). Highest level first. Summon Dragon also follows its tradition rule. Spells that summon one specific creature, like Phantasmal Minion, skip the list.
2. **Place:** they click the map where the creature should appear, and a preview of the token follows the cursor. Right-click or Escape cancels.
3. **Created by the GM's client:** the creature goes into a "Summoned Creatures" actor folder, and the caster's player gets ownership so they can move and control it. The token gets the **minion** and **summoned** traits, plus a "Summoned" effect lasting the spell's duration. When that effect ends or is deleted, the token is removed.

Creatures come from Monster Core, Monster Core 2, Howl of the Wild, Rage of Elements, Bestiary 1–3 and Book of the Dead. You can change the list in the settings, and the first compendium wins when names repeat, so the remastered versions are used. If PF2e Summons Assistant is enabled, this steps aside so you don't get two prompts.

## Thralls

Create Thrall and the other thrall spells moved to **PF2e Nuroch's Class Automation** (Necromancer) in version 2.7.0. Install that module to keep them.

## Placing areas

When a spell or action with an area is used (a spell's burst, an impulse's cone, a feat's line), placing it starts right away:

- **Cones and lines** start from the caster's space and swing around it toward the cursor. They snap to the 8 grid directions; hold **Shift** to aim freely.
- **Bursts, cylinders and cubes** follow the cursor (snapped to the grid) inside a range limit taken from the text ("within 60 feet"). Outside the range they turn red and won't place.
- **Emanations** go straight on the caster, with no clicking.
- **Creatures inside are highlighted** with a count while you aim. **Left-click** places the area, **right-click or Esc** cancels.
- **When there are two options** (Shard Strike's cone or line), the area waits for the option you chose.
- **After placing**, the creatures inside become the targets (yours, the card's and Target Helper's). NPC saves are rolled and players get their save prompts. Toolbelt's own template dialog is skipped for these areas.

Areas clean themselves up:

- **Instant areas** are removed a few seconds after every creature inside has its save and the damage is rolled, or at the end of the caster's turn at the latest.
- **Lasting areas** count the caster's turns. "Until the end of your next turn" goes away then unless Sustained; "1 minute" lasts 10 rounds.
- **The card's buttons:** **Place area** (or Place again), **Sustain** and **Remove area**.
- **Shortcut:** **Shift+Delete** removes the last area you placed (it can be changed in Configure Controls).

## Save prompts for players

When a spell, or an action or feat with a save (an impulse, for example), targets a player's creature, that player gets a prompt to roll the save. The prompt shows the DC if your PF2e metagame settings show DCs to players. The result feeds straight into the automation. Targets added later through Target Helper are prompted too, once each.

## Lucky Number

1. **Casting** rolls the d10 (whispered to the GM and the caster) and puts the spell effect on with the number on its badge (shown once; the badge can't be clicked up or down by accident). The effect grants That's My Number.
2. **The trigger:** when the caster's d20 shows that number on a non-secret attack roll, save or skill check, they're offered That's My Number. It uses their reaction, shared with the Shield Block module when that's installed.
3. **The reroll:** if the reroll shows the same number again, it becomes a critical failure.
4. **Afterwards:** the spell ends and a "Lucky Number Immunity" effect is added. Delete it at your next daily preparations.

**Areas decide who's affected.** When a card's area is about to be placed, whatever was targeted beforehand is
ignored: no saves are rolled or prompted, and no damage is rolled, until the area is down. Then only the creatures
inside it are used. If you cancel the placement (or it can't be placed), the card falls back to your current targets.

## All saves on one card

Whenever a card asks several creatures for a save, their saves don't each get a chat card. This covers spells
(including ones cast from scrolls, wands and staves), actions and feats of any class, NPC abilities like a dragon's
Breath Weapon, and items: consumables (poisons, talismans, bombs with a save), equipment, weapons, shields and armor
whose text asks for a save.

- **NPC saves are rolled for you** for every targeted NPC (or every NPC in the area once it's placed). The user of the
  ability is left out.
- **Players always roll their own.** Player characters and familiars, and anything a player owns, are never rolled for:
  their player gets a prompt. If that player isn't logged in, or only the GM owns the character, the prompt goes to
  the GM instead (setting: "Player saves: ask the GM when the player isn't here").
- **Where they go:** PF2e Toolbelt Target Helper's save section when the card has one; otherwise a **Saves** list at the
  bottom of the card, one line per creature with its save, result and total, and "waiting…" for anyone who hasn't
  rolled. Private NPC saves show "?" to players.
- **A second save in the text** (a Will save on a critical failure, say) isn't rolled by itself, since it usually only
  applies sometimes. Each creature's line gets a button for it; the GM can roll it for NPCs and players for their own
  characters, and the result goes on the same line.
- **Used-up consumables:** the save a consumable asks for is remembered when its card is posted, so it still works
  after the item is gone.
- **The DC** is worked out the way the system's own save link does it: the written DC (moved by 2 for elite or weak
  creatures), or the creature's statistic it names (class, spell, class-or-spell…). Actions and feats with no DC
  written use the creature's class DC; items with no DC written (Emetic Paste, say) aren't asked for. Saves the user
  rolls on themselves aren't asked of the targets.

Damage, conditions and area clean-up read these saves as before (for spells; for other actions the saves are recorded
for you and Target Helper to use). That's My Number works on a prompted save (the reroll replaces the result on the
card), and the Reaction Prompter still offers reactions like "you fail a Will save", including for second saves.
Kineticist impulses' NPC saves are rolled by the Class Automation module when it's installed. Turn off **All saves on
one card** to go back to a card per save. Saves rolled by hand from the card's own inline save link are the system's
roll and still post their own card.

## Hero Points, rerolls and the GM's adjustments

- **Hero Point button.** Check cards (attacks, saves, skill checks, Perception) get a **Hero Point** button for the
  roll's owner when they have a Hero Point and the roll hasn't been rerolled yet. It's the system's own reroll (keep the
  new result), also in the card's right-click menu. Each line of a card's Saves list has the same button.
- **Adjust (GM).** The GM gets an **Adjust** button on check cards and each line of the Saves list: change the total by
  a number (a forgotten bonus, cover) and let the result follow from the DC, or pick the result outright. The card notes
  the adjustment.
- **When a result changes**, whether by a Hero Point, That's My Number, a fortune effect or the GM, what the old result
  applied (conditions, effects, damage) is taken back and the new result is applied, with a note to the GM. Forced
  movement isn't undone. A second ordinary save by mistake doesn't count; only a reroll replaces the first result.
- Setting: "Hero Point and Adjust buttons".

## Works with your other modules

- **PF2e Nuroch's Reaction Prompter.** Automatically applied damage still offers Shield Block. If the player blocks after the damage has landed, it's undone and re-applied with the block.
- **PF2e Toolbelt Target Helper.** Saves rolled from the Target Helper rows are used too, and targets whose damage was applied are marked as done there. Don't also click Toolbelt's "Roll NPC Saves" button, because this module already rolls them.
  - Target Helper's damage card shows each target's result, so no second, doubled copy of the damage is posted.
  - NPC saves and player save prompts go into the spell card's save section instead of their own chat cards.
- **PF2e Target Helper (Reyzor's module).** Treated like Toolbelt's Target Helper:
  - Its damage card shows each target's result, so no second, doubled copy of the damage is posted ("Let Target Helper show the damage").
  - Results in its save rows are used, and NPC saves this module rolls, and players' prompted saves, are written into those rows.
  - If it's set to auto-roll saves itself, this module leaves those creatures to it (no double rolls).
  - Areas placed by this module give it their creatures for its save rows.
  - It can also apply damage automatically. This module and Class Automation already apply spell and impulse damage, so
    each hit would land twice: the first time the GM loads the world with both on, you're asked whether to turn off its
    automatic damage (its rows and buttons stay).
- **PF2e Workbench.** If Workbench is set to auto-roll spell attack damage, this module leaves the rolling to Workbench and only applies the damage.
- **PF2e Automations.** If it also applies conditions for the same spells, set "Apply conditions and effects from the spell text" to Off here.
- **PF2e Nuroch's Class Automation (Necromancer).** Grave spells that use a thrall place their area from the thrall's space (emanations on it, cones and lines from it), and the used thrall is never a target. Bony Barrage's bone armor keeps you and your allies out of the area's targets.

## Installing

Install it the same way as the Shield Block module: Import Wizard → Zip File on The Forge, or unzip into `Data/modules/` on a self-hosted Foundry. Then enable it in the world.

## Settings

| Setting | Default |
|---|---|
| Roll damage on spell attack hits | on |
| Apply spell attack damage | on |
| Apply basic save damage | on |
| Roll NPC saves automatically | on (privately) |
| Apply conditions and effects from the spell text | every degree of success (can be set to critical failures only, or off) |
| Show critical doubling in the roll | on |
| Apply persistent damage each turn | on |
| Roll the persistent damage flat check | on |
| Reduce Stunned and Frightened each turn | on |
| Summon spells: choose and place the creature | on |
| Summon spells: include uncommon creatures | off |
| Summon spells: let PF2e Summons Assistant handle it if active | on |
| Post a GM summary | off |

## Limits

- A GM has to be logged in. The GM's client does the applying.
- Each target is processed once per cast. A Hero Point reroll or a GM adjustment takes back what the old result applied and applies the new one (see above).
- Afflictions ("afflicted with imp venom at stage 1"), movement, teleporting, ongoing saves ("attempt a Fortitude save at the end of each of its turns") and other narrative effects are not automated. The GM summary flags afflictions and quotes the text.
- A condition with a duration that isn't a simple time ("until it Escapes", "for as long as it's immobilized") is applied without an end time, so remove it when it ends.
- Fixed numbers in a spell's Heightened entries aren't used for damage written into the text. Formulas that scale with the spell's rank are.
- The text reading is English-based. Spell descriptions translated by another module may be read only partly.
- Targets have to be selected when the spell is cast or its damage is rolled.

## Settings (added in 1.1.0)

| Setting | Default |
|---|---|
| Apply save spell damage (basic and non-basic) | on |
| Roll damage written in the spell text | on |
| Apply conditions named in plain text | on |

- Summoned creatures are not added to the combat tracker. Under the summon rules they act when the caster Sustains the spell.
- Summon Lesser Servitor's "animal from the Outer Sphere" option isn't offered, because the bestiaries don't mark which animals come from there.

## Publishing on GitHub

1. Put the contents of this folder at the top of the repository, with module.json at the root, not inside a subfolder. Include the `.github` folder.
2. Publish a release whose tag is the version, for example `v1.0.0`. The workflow in `.github/workflows/release.yml` fills in module.json's version, url, manifest and download, and attaches `module.json` and `module.zip` to the release.
3. In Foundry, install with this manifest URL: `https://github.com/<you>/<repository>/releases/latest/download/module.json`

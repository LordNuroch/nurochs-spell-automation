# Nuroch's Spell Automation

*Renamed in 2.14.2 (was PF2e Nuroch's Spell Automation). The module id, `pf2e-spell-auto-apply`, is unchanged, so settings and saved data carry over.*

Applies spell damage and spell conditions automatically, based on attack results and saves.

## What it does

- **Spell attacks.** On a hit, the spell's damage is rolled automatically on the caster's own client, so their target is used. The damage is applied to the target: double on a critical hit, normal on a hit, nothing on a miss.
- **Extra effects on a critical hit.** Whatever the spell adds on a critical hit is applied too:
  - Ignition's persistent fire damage, using the formula that scales with rank, and the d6 version when it's cast in melee.
  - Acid Splash's "on a critical success, the target also takes persistent acid damage".
  - Live Wire's persistent electricity damage.
  - Any conditions the Critical Success text gives.
- **Critical damage is shown in the roll.** A critical spell attack rolls its damage as a Critical Hit, with the doubling in the roll ("2 × (2d4)"), like a Strike's critical damage. If someone rolls normal damage by hand after a crit, a doubled card is posted and applied instead. For save spells, every target shares one damage roll, so each target that takes double damage gets its own doubled card. These cards say "applied automatically", so don't click their damage buttons.
- **Damage on a miss.** Spells that still deal damage on a miss follow their text. Live Wire deals only its electricity damage, and Warshard Shot its spirit damage.
- **Spells with both an attack and a save** (like Ray of Corruption) apply their damage and effects from the target's save, as the spell text describes.
- **Basic saves.** Each target takes damage based on its save: nothing on a critical success, half on a success, full on a failure, double on a critical failure. It doesn't matter whether the saves or the damage roll come first.
- **Other save spells.** The damage follows each result's text: "unaffected", "half damage", "full damage", "double damage", "As failure, but…". Persistent damage is handled separately, so "half damage and no persistent damage" (Heat Metal, Sawtooth Terrain) and "double the persistent fire damage" are applied as written.
- **Damage written into the spell text.** Formulas in the description are rolled at the cast rank and applied. That covers Phantom Pain's persistent mental damage, a "takes 20d10 bludgeoning damage" in one result, or Massacre's fixed failure damage. Persistent damage becomes the system's normal persistent damage condition. Damage that depends on something ("If you already dealt damage…", "creatures that are already unconscious…") is left for you and listed in the GM summary.
- **NPC saves and player prompts** are run by Nuroch's General Automation (see below).
- **Conditions and effects from the spell text.** The module reads the spell's Critical Success / Success / Failure / Critical Failure text and applies the conditions and spell effects it links. For example, Fear on a critical failure gives Frightened 3 plus Fleeing for 1 round.
  - **Timed conditions.** A condition followed by "for 1 round", "for 1 minute", "for the spell's duration" or "until the start of its next turn" is added through an effect with that duration, so it goes away on its own:
    - "For 1 round" and "for 1 minute" end at the start of the caster's turn once the time is up.
    - "Until the start/end of its next turn" ends at the target's own next turn, this round if the target hasn't acted yet, otherwise next round.
    - The removal is done by the system's "Remove expired effects" automation setting (on by default), so keep it on.
  - **"As failure".** A critical failure that says "As failure, but…" also gets the failure's conditions, keeping the higher value.
  - **Riders in the main text.** Lines like Daze's "If the target critically fails the save, it is also Stunned 1" are picked up too.
  - **Conditions in plain text.** Conditions named without a link ("is blinded for 1 minute", "clumsy 3", "knocked prone") are applied too. Mentions like "no longer frightened", "while frightened", "the slowed condition increases" or "to a maximum of slowed 4" are ignored.
- **Spells without a save or attack** (Haste, Heroism, Fly, Shield…): the spell effect the text links goes where it
  belongs when the spell is cast, with the cast rank. Casting it again refreshes it.
  - **Targeted spells:** on the targets. With nobody targeted, on the caster (with a note, in case it was meant for
    someone else). "You" spells always go on the caster, unless the rank it's cast at gives it targets (Darkvision at
    3rd rank).
  - **A spell with several effects to choose from** (Dinosaur Form, Element Embodied, Darkvision's 24-hour version):
    the caster is asked which one.
  - **Effects that mark a foe** (Vision of Weakness, Celestial Brand, True Target): on the caster, marking the targeted
    creature.
  - **Auras** (Bless, Benediction, Protective Wards…): on the caster; the aura carries them to allies.
  - **Area buffs for allies** (Courageous Anthem, Triple Time, Call to Arms, Font of Serenity…): on the allies in the
    area once it's placed, and on you when the text says "you and your allies". Enemies in the area get nothing.
  - **A condition with no spell effect** ("It becomes concealed", "rendering it invisible"): an effect named after the
    spell grants it for the spell's duration (Blur, Invisibility, Glass Form, Time Skip…).
  - Not included: rituals, immunity effects (Shield's comes from Shield Block), and areas
    that affect whoever is in them (Downpour, Anointed Ground, Circle of Protection, Gentle Breeze, Soothing Blossoms,
    Garden of Healing).
  - Setting: "Apply effects of spells without a save or attack".
- **Spells whose effect waits for a check.** When the effect depends on a check the caster makes, nothing happens at
  the cast; the result decides when the check is rolled. A Hero Point reroll or the GM's Adjust takes back the old
  result.
  - **Ki Cutting Sight:** a successful Perception check against the target's Fortitude DC puts its effect on you.
  - **Fortissimo Composition:** success makes your next courageous anthem, rallying anthem or song of strength give
    +2 (+3 on a critical success) to everyone it reaches. On a failure the Focus Point is given back.
  - **Lingering Composition:** your next composition cantrip lasts 3 rounds (4 on a critical success). On a failure
    the Focus Point is given back.
  - **Foresee the Path** and others whose results aren't effects: the result is noted.
  - A check that only goes with the effect (Flashy Disappearance's Hide, Wind Jump's Acrobatics) doesn't hold it up:
    the effect comes with the cast.
- **Telekinetic Maneuver.** The caster picks Disarm, Shove, Trip or Reposition, and the spell attack roll is compared
  with the target's Fortitude DC. The result is applied like the action's (Nuroch's General Automation does the
  maneuver: the push, prone, the dropped weapon, and the critical failure's drawback). Reposition gets a note: move
  the target yourself.
- **Counteracting.**
  - **Dispel Magic:** the caster picks a spell effect on the targeted creature and rolls the counteract check (their
    spellcasting modifier) against the DC of whoever cast it (the standard DC for its rank if that's unknown). If it's
    counteracted, the effect ends.
  - **Cleanse Affliction:** the caster picks an affliction on the target (one General Automation is tracking). Its
    stage goes down by one, once per case. Heightened to 3rd (poisons and diseases) or 4th (curses too), the caster
    also rolls the counteract check against the affliction's DC, and a success cures it.
  - Dispel Magic on an unattended magic item, and other spells that counteract, are left to you.
- **Healing spells.** Heal, Soothe and the like heal the targets they heal when the healing is rolled: the living for
  Heal, undead for Harm, anyone for plain healing. Those creatures aren't asked to save (undead hit by Heal still are),
  and constructs aren't affected by Heal or Harm.
- **GM summary (optional, off by default).** When turned on, the GM is whispered a line for each target: the result, the damage applied, anything rolled from the text, and the conditions added.

## Lasting areas (2.17.0)

Spells whose area keeps working after the cast. The area is placed as usual; the module reads the spell's text and
gives the region a hazard (General Automation's terrain behaviour):

- **When it hits:** a creature that enters, starts its turn in or ends its turn in the area, as the spell says. It
  takes the spell's damage at the cast rank, with its save against your spell DC (players roll their own), or regains
  Hit Points for healing areas. Only the creatures the spell names are affected: living, undead, breathing, or enemies.
- **Casting:** a spell that does nothing when cast (Toxic Cloud, Petal Storm, Field of Life…) asks no
  saves then. One that also hits when cast (Rose's Thorns, Coral Eruption, Brimstone Rain) keeps the
  normal saves on the cast.
- **Tree of Life and Death:** place the death tree, then the life tree. The death tree deals void damage to the living
  (basic Fortitude), the life tree heals.
- **Emanations around you** follow your token.
- **Sustained damage:** spells that deal damage again the first time each round you Sustain them (Shroud of Flame,
  Devouring Void, Animated Assault, Sanguine Mist, Interstellar Void, Fiendish Rift, Unravel Existence, Steal Shadow,
  Seize Identity, Blood in the Water) roll it when the area is sustained, or give a "Sustained: damage again" button on
  the cast card when there's no area.

About 36 spells get a lasting area. Spell terrain (2.12.0) still handles Spike Stones, Bramble Bush and the like first.

**Left to the table:** walls, trails and lines (Blade Barrier, Wall of Flesh, Burning Trail), separate squares or bulbs
(Instant Minefield, Pollen Pods, Explosive Dust, Fire Seeds), areas that grab (Black Tentacles, Ravenous Darkness,
Gluttonous Growth), areas that move when sustained (Cyclone Rondo, Rouse Skeletons), things that happen later (Incendiary
Fog), Asterism, Dragon Turret, Nature's Enmity, Stars of Another Sky, and Sustain damage that only some creatures take
(Grasping Earth, Palm-Held Sun). Spells with no duration, compositions and summons are handled elsewhere.

Setting: **Lasting areas** (on by default).

## From the spell audit (2.16.0)

An audit of all 2,036 spells in the PF2e compendium found the ones that got nothing from this module. These were
added, each group with its own setting:

- **Other results from the spell text:** when a save result names no effect or condition this module reads, General
  Automation's reader takes over: penalties and bonuses ("a –2 status penalty to attack rolls for 1 round"), timed
  conditions, and pushes and pulls ("pushed 10 feet away", Gravity Well's "moves 15 feet toward the center"). About 17
  spells, among them Grease, Celestial Accord, Delusional Pride, Radiant Heart of Devotion, Kinetic Ram and Airburst.
  Damage written as plain text ("takes 1d6 bludgeoning damage") is rolled by the reader only for spells with no damage
  of their own, so nothing is dealt twice.
- **Effects for spells whose results only set a duration:** Uncontrollable Dance, Seal Fate, Steal Voice, Forced Quiet,
  Clouded Focus, Binding Muzzle, Curse of Verse and about a dozen more. The target gets "Spell Effect: <spell>" with the
  spell's text, lasting what its result says (dice are rolled, "its normal duration" is the spell's).
- **Damage written only in the text:** Telekinetic Rend (the caster picks bludgeoning or slashing), Sacred Beasts (the GM
  picks the animal's damage type), Weapon Storm (four dice of the held weapon's die and type, one more per rank above
  4th) and Retributive Pain (the GM enters the damage that triggered it). The damage card goes through the saves like
  any spell damage.
- **Lay on Hands and Touch of the Void:** a living target of Lay on Hands (an undead one of Touch of the Void) regains 6
  Hit Points per rank and, if it isn't the caster, gets the +2 AC effect. The other kind saves (basic Fortitude)
  against 1d6 per rank vitality or void damage and takes −2 AC for 1 round on a failure. Before this, the healing wasn't
  applied at all and an undead target got the AC bonus.
- **Aura spells:** Overflowing Sorrow, Reaper's Lantern, Nymph's Grace, Destructive Aura and Divine Aura follow the
  caster as a ring; their effects apply only inside.
  - Overflowing Sorrow and Reaper's Lantern: one save, kept for the casting (the card, entering, or Overflowing
    Sorrow's start of a turn inside). Reaper's Lantern: a failed undead is enfeebled 1 inside, a failed living creature
    gets half healing there. Sustaining grows it 5 feet.
  - Nymph's Grace: enemies save each round they enter or start their turn inside; a failure confuses them for 1 round
    (it lasts after they leave).
  - Destructive Aura (resistances −2, more when heightened) and Divine Aura (+1 status to AC and saves for you and your
    allies): no save, the caster included. Sustaining Divine Aura grows it 10 feet.
- **Individual spells:** Stabilize (removes dying), Power Word Stun and Blind (by the target's level, thresholds up 2
  a rank, then 10 minutes' immunity), Faerie Fire (the creatures in the area get its effect for 5 minutes), Jealous Hex
  (the condition goes with the target's highest attribute, 1 or 2), Belittling Boast (one Intimidation check against
  every enemy within 30 feet; frightened ones take the penalty, and you get the bonus if any did), Restoration (the
  caster picks what to reduce), Qi Rush (concealed until your next turn) and Rallying Banner (+1 status to attack
  rolls for you and your allies).

**Left to the table:** rituals; information, travel, social and memory spells; walls and prisons (Wall of Force, Hedge
Prison, Osseous Cage); concealing clouds (Darkness, Mist, Choking Fog); Divine Plagues, Victory Cry, Bone Shield,
Shielded Arm and Quicken Time; and spells whose damage is a weapon's or a summoned creature's Strike (Invoke the
Crimson Oath, Phantasmal Protagonist, Avenging Wildwood, Cinder Swarm's insects). Kinetic Ram's 2-action version
(doubled push, prone and 1d6 on a critical failure) is the GM's, since the number of actions isn't known.

## Automation per player

With General Automation's **Automation per player** panel (per player since General 1.15.0), the GM can switch spells
off for a player's creatures: their spells then apply nothing by themselves (effects, saves, damage, compositions). A creature saving against someone
else's spell still counts.

## Bard compositions (2.13.0)

Composition spells that need more than their effect (each has its own setting, all on):

- **Dirge of Doom:** enemies in the emanation are frightened 1, and one that would drop below 1 while it's in the
  area stays at 1.
- **Hymn of Healing:** its temporary Hit Points come back the first time each round it's Sustained (or Sustained for
  free with Effortless Concentration).
- **Allegro:** the targeted ally is quickened until the start of the bard's next turn.
- **Soothing Ballad:** the bard picks the effect. Counteracting fear or paralysis: the GM checks each effect's rank and
  DC (filled in from its source where possible), the bard's counteract check is rolled, and what's counteracted ends.
  Healing is rolled from the card as usual.
- **Symphony of the Unfettered Heart:** the same with Performance, against what grabs, immobilizes, paralyzes,
  restrains, slows or stuns the target (up to four targets at 9th rank).
- **Fatal Aria:** 16th level or lower dies; 17th dies at 50 Hit Points or fewer, else drops to 0 and dying 1; 18th or
  higher takes 50 damage and dies at 0. Then it's immune to your Fatal Aria for a minute.
- **Theatrical Throwdown:** at the start of the target's turn, its player (or the GM) Performs against the spell DC or
  refuses (as a failure). Critical success ends it; success gives –1 to attack rolls and skill checks; failure adds
  4d6 mental (+1d6 a rank), doubled on a critical failure. Extra targets when Sustained are left to the table.
- **House of Imaginary Walls:** the bard picks the side; a 10-foot wall that blocks movement (not sight) goes up there
  and comes down when the spell ends. Disbelieving it is left to the GM.
- **Songbird's Call:** a creature that enters or ends its turn in the birds takes the damage, with a basic Reflex save.
  Concealment is left to the table.
- Already handled before: Courageous Anthem, Rallying Anthem, Song of Strength, Triple Time, Uplifting Overture,
  Silver's Refrain, Hymn of Healing's effect, Lingering Composition and Fortissimo Composition. Pied Piping and Song of
  the Fallen use the save handling every save spell gets. Counter Performance, Loremaster's Etude and Ode to Ouroboros
  are in Reaction Automation.

## Spells that create terrain (2.12.0)

When a spell's area is placed and its text makes the area difficult or hazardous terrain (Spike Stones, Entangling
Flora, Bramble Bush, Ice Storm, Weapon Tide, Wall of Thorns and more), the area gets General Automation's
"Difficult or hazardous terrain" behaviour from the spell's text:
- Difficult or greater difficult terrain, on the ground or for flying creatures, for everyone or only enemies.
- Damage for each square moved into, on entering, or at the start or end of a turn inside, at the cast rank.
- The spell's save and spell DC, and any once-per-round limit.

The area stays for as long as the terrain lasts, such as "until the start of your next turn" or "for 1 minute".
Setting: "Terrain from spells" (on). Needs General Automation 1.9.0.

## Save spells: damage once the saves are in (2.11.0)

When every target of a save spell has its result, the caster's client rolls the spell's damage at the cast rank, and
it's applied by each result as before. The setting picks everyone (the default), NPC casters, NPC casters with players asked
"Roll the damage now?", anyone unless a target is a player character, everyone, or off. Damage rolled before the saves still waits for them.

Damage cards also get General Automation's per-target damage rows, which show what Spell Automation applied.

## Spells that keep working after the cast (2.10.0)

These run through General Automation's rule engine, so each is listed in its rule editor (under "Built-in rules") and
can be turned off there. The setting "Ongoing spell effects" turns them all off.

- **Sanctuary:** a creature that attacks the warded creature rolls a Will save first (players roll their own). On a
  failure the attack is wasted and it can't attack the warded creature that turn; on a critical failure, not for the
  rest of the spell; a critical success ends Sanctuary. The ward ends if the warded creature attacks an enemy.
- **Mask of Terror:** a creature that attacks or casts a spell at the target saves; a failure makes it frightened 2
  (a critical failure also wastes the action), and it's then immune until the end of its next turn.
- **Mirror Image:** an attack that would hit rolls to see whether it hits you or an image (1 in 4 with three images,
  1 in 3 with two, 1 in 2 with one). A hit on an image destroys it; a near miss destroys one; a critical hit on an
  image destroys it and becomes a normal hit on you. The images count down on the effect.
- **Guidance:** once the bonus is used or runs out, the creature is temporarily immune for 1 hour; a new guidance on an
  immune creature is removed.
- **Bane and Malediction:** enemies who come into the aura save; leaving ends the penalty; Sustain grows it 10 feet.
- **Repulsion** (its own setting, from 2.15.0):
  - The caster picks the radius (5 to 40 feet) before the area goes down, so only creatures inside it save.
  - The aura then lives on the caster as a ring that follows them. The card's fixed circle is removed.
  - Each creature, allies included, keeps its result for the casting. A creature that comes in later saves then;
    one that leaves and comes back uses the same result.
  - **Critical success:** unaffected. **Success:** an effect saying the area is difficult terrain when moving closer to
    the caster. **Failure or critical failure:** an effect saying it can't move closer.
  - General Automation stops a player's move closer after a failure (the GM can still move the token, for forced
    movement) and reminds a creature that succeeded.
  - Everything the spell gave ends with it. The effects name the caster as their source, so hovering them or the
    Alt-hover lines show whose Repulsion it is.
- **Spirit Link:** Hit Points move from you to the target when cast and at the start of each of your turns.
- **Life Link:** the first damage each round to the target is reduced (3, 5, 10 or 15 by rank) and you lose that much;
  the initial healing is rolled.
- **Share Life:** you take half the damage dealt to the target; it ends past 30 feet.
- **Gravity Weapon:** the bonus is on for your first Strike each round, then off until your next turn.
- **Nettleskin and Vibrant Thorns:** an adjacent creature that hits you with a melee or unarmed attack takes the
  piercing damage back (Vibrant Thorns' d6 version after you cast a vitality spell); Nettleskin loses a round each time.
- **Agitate:** at the end of the target's turn, if it didn't move, it takes the mental damage.

General Automation also covers Dehydrate (water and plant creatures one degree worse) and Synesthesia (a DC 5 flat
check for concentrate actions).

Spell Automation now uses General Automation's copies of the shared helpers (targets, saves on the card, PF2e Target
Helper data) instead of keeping its own.

## Summon spells

When someone casts a summon spell (Summon Animal, Summon Undead, Summon Elemental, Summon Fey, Summon Dragon, Summon Lesser Servitor…):

1. **Choose:** the caster gets a searchable list of every creature they can summon at that rank (rare and unique ones included and tagged; a setting limits the rarities), with the right trait and level (rank 1 → level –1, rank 2 → 1, rank 3 → 2, rank 4 → 3, rank 5 → 5, and so on up to rank 10 → 15). Highest level first. Summon Dragon also follows its tradition rule. Spells that summon one specific creature, like Phantasmal Minion, skip the list.
2. **Place:** they click the map where the creature should appear, and a preview of the token follows the cursor. Right-click or Escape cancels.
3. **Created by the GM's client:** the creature goes into a "Summoned Creatures" actor folder, and the caster's player gets ownership so they can move and control it. The token gets the **minion** and **summoned** traits, plus a "Summoned" effect lasting the spell's duration. When that effect ends or is deleted, the token is removed.

Creatures come from Monster Core, Monster Core 2, Howl of the Wild, Rage of Elements, Bestiary 1–3 and Book of the Dead. You can change the list in the settings, and the first compendium wins when names repeat, so the remastered versions are used. If you also use PF2e Summons Assistant, turn on **Summon spells: let PF2e Summons Assistant handle it if active**, so only one of them asks (it's off by default, so this module handles summons even with Summons Assistant enabled).

## Thralls

Create Thrall and the other thrall spells moved to **Nuroch's Class Automation** (Necromancer) in version 2.7.0. Install that module to keep them.

## Moved to Nuroch's General Automation (2.8.0)

Saves, areas and rerolls now work for everything, not just spells, so they live in **Nuroch's General Automation**,
which this module needs:

- NPC saves rolled for you, player save prompts, and all saves on one card (the Saves list).
- Placing areas, and who's inside them.
- Hero Point rerolls and the GM's Adjust button.
- Stunned and Frightened going down each turn, and persistent damage each turn with its flat check.

Their settings moved with them (Nuroch's General Automation's settings window) and start at their defaults.
Spell damage, conditions and effects from the spell text, Lucky Number's cast and summons stay here.

## Lucky Number

Casting rolls the d10 (whispered to the GM and the caster) and puts the spell effect on with the number on its badge
(shown once; the badge can't be clicked up or down by accident). The effect grants That's My Number. Using the
reaction (offered when your d20 shows the number) is done by **Nuroch's Reaction Automation** since 2.8.0.

## Works with your other modules

- **Nuroch's Reaction Automation.** Automatically applied damage still offers Shield Block. If the player blocks after the damage has landed, it's undone and re-applied with the block. It also runs That's My Number.
- **PF2e Toolbelt Target Helper.** Saves rolled from the Target Helper rows are used too, and targets whose damage was applied are marked as done there. Don't also click Toolbelt's "Roll NPC Saves" button, because this module already rolls them.
  - With "Let Target Helper show the damage" on (it starts off), no second, doubled copy of the damage is posted.
  - NPC saves and player save prompts go into the spell card's save section instead of their own chat cards.
- **PF2e Target Helper (Reyzor's module).** Treated like Toolbelt's Target Helper:
  - With "Let Target Helper show the damage" on (it starts off), no second, doubled copy of the damage is posted.
  - Results in its save rows are used, and NPC saves this module rolls, and players' prompted saves, are written into those rows.
  - If it's set to auto-roll saves itself, this module leaves those creatures to it (no double rolls).
  - Areas placed by this module give it their creatures for its save rows.
  - It can also apply damage automatically. This module and Class Automation already apply spell and impulse damage, so
    each hit would land twice: the first time the GM loads the world with both on, you're asked whether to turn off its
    automatic damage (its rows and buttons stay).
- **PF2e Workbench.** If Workbench is set to auto-roll spell attack damage, this module leaves the rolling to Workbench and only applies the damage.
- **PF2e Automations.** If it also applies conditions for the same spells, set "Apply conditions and effects from the spell text" to Off here.
- **Nuroch's Class Automation (Necromancer).** Grave spells that use a thrall place their area from the thrall's space (emanations on it, cones and lines from it), and the used thrall is never a target. Bony Barrage's bone armor keeps you and your allies out of the area's targets.

## Installing

Install Nuroch's General Automation too (this module needs it). Install it the same way as the Shield Block module: Import Wizard → Zip File on The Forge, or unzip into `Data/modules/` on a self-hosted Foundry. Then enable it in the world.

## Settings

**Where to find them:** Configure Settings shows only the master switch and an **Open settings** button. The button opens one window with a tab for each category, a search box across every category, a dot beside any setting changed from its default, and **All on**, **All off** and **Reset to defaults** buttons for each category. Changes apply when you press **Save changes**. Players open the same window to change their own (per-user) settings; world settings there are GM-only.

| Setting | Default |
|---|---|
| Roll damage on spell attack hits | on |
| Apply spell attack damage | on |
| Apply basic save damage | on |
| Apply conditions and effects from the spell text | every degree of success (can be set to critical failures only, or off) |
| Show critical doubling in the roll | on |
| Summon spells: choose and place the creature | on |
| Summon spells: include uncommon creatures | off |
| Summon spells: let PF2e Summons Assistant handle it if active | off |
| Let Target Helper show the damage | off |
| Post a GM summary | off |
| Ongoing spell effects (needs a reload) | on |
| Roll a save spell's damage once every save is in | everyone |
| Terrain from spells | on |

## Limits

- A GM has to be logged in. The GM's client does the applying.
- Each target is processed once per cast. A Hero Point reroll or a GM adjustment takes back what the old result applied and applies the new one (see above).
- Movement, teleporting and other narrative effects are not automated. Afflictions and saves at the end of each turn are handled by Nuroch's General Automation.
- A condition with a duration that isn't a simple time ("until it Escapes", "for as long as it's immobilized") is applied without an end time, so remove it when it ends.
- Fixed numbers in a spell's Heightened entries aren't used for damage written into the text. Formulas that scale with the spell's rank are.
- The text reading is English-based. Spell descriptions translated by another module may be read only partly.
- Targets are read when the spell is cast or its damage is rolled. If you forgot some, the GM or the caster can add them afterwards with the card's **Set targets** button (General Automation).
- Sanctuary and Mask of Terror saves come after the attack roll (the roll can't be stopped first): the card says when
  the attack is wasted, so ignore its damage.
- Not automated: Dutiful Challenge, Entropic Wheel, Manifest Will, Blazing Armory, Protection's heightened emanation,
  and amped psychic cantrips' extra effects.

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

## Interface

Everything this module shows follows [UI-GUIDELINES.md](UI-GUIDELINES.md), shared by all four of Nuroch's modules: readable text sizes, one look for lists of creatures, result tags, one button size, and players seeing only what their characters would know.

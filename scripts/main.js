/**
 * Nuroch's Spell Automation
 *
 * - Spell attacks: rolls damage automatically on a hit, applies it to the target, doubled on a critical hit.
 * - Basic saves: applies spell damage to each target from its save (crit success 0, success half,
 *   failure full, critical failure double), whichever arrives first, the save or the damage roll.
 * - Degree effects: reads the spell's "Critical Success / Success / Failure / Critical Failure" text and
 *   applies the conditions and spell effects it links (e.g. Frightened 3, Fleeing for 1 round) to the target.
 * - Rolls NPC saves automatically when a save spell is cast at them.
 *
 * Works from the PF2e system's own chat messages. If PF2e Toolbelt's Target Helper is on, saves rolled
 * there are used too, and targets are marked as applied so the damage isn't applied twice.
 */

const MOD = "pf2e-spell-auto-apply";
const TOOLBELT = "pf2e-toolbelt";
const CLASS_MOD = "pf2e-nuroch-class-automation";
/** Nuroch's General Automation: rolls and prompts the saves, keeps them on the card, places areas */
const ENGINE = "nurochs-general-automations";

/** Saves kept on the card that asked for them (General Automation's, older cards of this module's, Class Automation's) */
function storedSaves(...args) {
    return shared().storedSaves(...args);
}

/** General Automation's engine, for the helpers both modules use (it's required, so it's always there) */
function shared() {
    return globalThis.NurochEngine ?? game.modules.get(ENGINE)?.api?.engine;
}

/** The engine's API (General Automation), if it's there */
function engine() {
    return game.modules.get(ENGINE)?.active ? game.modules.get(ENGINE)?.api?.engine ?? globalThis.NurochEngine ?? null : null;
}
const WORKBENCH = "xdy-pf2e-workbench";
const SHIELD_HINT = "pf2e-shield-block-prompt-message";

const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];
const SAVE_MULTIPLIER = { criticalSuccess: 0, success: 0.5, failure: 1, criticalFailure: 2 };
const ENGLISH_LABELS = {
    criticalSuccess: "Critical Success",
    success: "Success",
    failure: "Failure",
    criticalFailure: "Critical Failure",
};
const NUMBER_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10 };

/* -------------------------------------------- */
/*  Helpers                                     */
/* -------------------------------------------- */

const setting = (key) => game.settings.get(MOD, key);
const t = (key, data) => (data ? game.i18n.format(`${MOD}.${key}`, data) : game.i18n.localize(`${MOD}.${key}`));
const log = (...args) => console.log(`${MOD} |`, ...args);
const warn = (...args) => console.warn(`${MOD} |`, ...args);
const isActiveGM = () => !!game.users.activeGM?.isSelf;

function esc(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function stripTags(html) {
    return String(html ?? "")
        .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1")
        .replace(/@\w+\[([^\]]*)\]/g, (_, inner) => inner.split(".").pop())
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function degreeLabel(...args) {
    return shared().degreeLabel(...args);
}

const ctxOf = (message) => message?.flags?.pf2e?.context ?? null;
const originOf = (message) => message?.flags?.pf2e?.origin ?? null;

function spellOf(...args) {
    return shared().spellOf(...args);
}

/**
 * A spell card from actually casting a spell. The system only adds context { type: "spell-cast" } when the spell has
 * a defense (a save or AC); spells like Summon Animal have none, so also accept the "cast a spell" roll option.
 */
const CAST_A_SPELL = "origin:action:slug:cast-a-spell";
function isSpellCastMessage(...args) {
    return shared().isSpellCastMessage(...args);
}

function isSpellMessage(...args) {
    return shared().isSpellMessage(...args);
}

function sameSpell(...args) {
    return shared().sameSpell(...args);
}

function messagesAround(...args) {
    return shared().messagesAround(...args);
}

/** The spell card (cast) message a save/damage/attack message belongs to; the message itself if none */
function groupOf(...args) {
    return shared().groupOf(...args);
}

/** Index just past the last message that belongs to this cast (stops at the next cast of the same spell) */
function groupEnd(...args) {
    return shared().groupEnd(...args);
}

function toolbeltData(...args) {
    return shared().toolbeltData(...args);
}

function resolveTokens(...args) {
    return shared().resolveTokens(...args);
}

/** Targets of a spell message: ours (recorded at roll time), Toolbelt's, then the roll's own target */
function targetsFor(...args) {
    return shared().targetsFor(...args);
}

/**
 * The creature that rolled a save. The system stores its token as a plain id in the roll's context
 * (context.token = token.id), so resolve it through the message's speaker/scene rather than as a UUID.
 */
function tokenOfSaveMessage(...args) {
    return shared().tokenOfSaveMessage(...args);
}

/** The save result of a target for this cast: system save messages first, then PF2e Toolbelt */
function saveFor(...args) {
    return shared().saveFor(...args);
}

function latestDamageFor(group) {
    const { list, index } = messagesAround(group);
    const end = groupEnd(group, list, index);
    let found = null;
    for (let i = index; i < end; i++) {
        const m = list[i];
        if (ctxOf(m)?.type !== "damage-roll" || !sameSpell(m, group)) continue;
        if (m.rolls?.[0]?.options?.evaluatePersistent) continue;
        found = m;
    }
    return found;
}

/* -------------------------------------------- */
/*  "Done" bookkeeping (per cast)               */
/* -------------------------------------------- */

const doneLocal = new Set();

function isDone(group, key) {
    return doneLocal.has(`${group.id}|${key}`) || !!group.flags?.[MOD]?.done?.[key];
}

async function markDone(group, key) {
    doneLocal.add(`${group.id}|${key}`);
    try {
        await group.update({ [`flags.${MOD}.done.${key}`]: true });
    } catch (err) {
        log("Could not store progress on the chat message:", err?.message);
    }
}

function toolbeltApplied(damageMessage, token, rollIndex = 0) {
    return !!toolbeltData(damageMessage)?.applied?.[token.id]?.[rollIndex];
}

async function markToolbeltApplied(damageMessage, token, rollIndex = 0) {
    if (!toolbeltData(damageMessage)) return;
    try {
        await damageMessage.update({ [`flags.${TOOLBELT}.targetHelper.applied.${token.id}.${rollIndex}`]: true });
    } catch (err) {
        log("Could not mark the Toolbelt row as applied:", err?.message);
    }
}

/* -------------------------------------------- */
/*  Damage                                      */
/* -------------------------------------------- */

function damageRollClass(fallbackRoll = null) {
    return globalThis.CONFIG?.Dice?.rolls?.find((r) => r.name === "DamageRoll") ?? fallbackRoll?.constructor ?? null;
}

/** Mirrors the system's "apply damage" button for one token */
function applyRoll(...args) {
    return shared().applyRoll(...args);
}

/** Show a roll the module applied itself (e.g. a doubled critical), marked so nobody applies it again */
async function postAppliedRoll(roll, { actor = null, speakerToken = null, flavor = "", token = null, whisper = [] } = {}) {
    const flags = { [MOD]: { display: true } };
    if (token && game.modules.get(TOOLBELT)?.active) {
        flags[TOOLBELT] = { targetHelper: { type: "damage", targets: [token.uuid], applied: { [token.id]: { 0: true } } } };
    }
    try {
        await roll.toMessage({
            speaker: ChatMessage.getSpeaker({ actor, token: speakerToken }),
            flavor: `<div class="psaa-flavor">${flavor}</div>`,
            flags,
            whisper: whisper ?? [],
        });
    } catch (err) {
        log("Could not post the roll:", err?.message);
    }
}

/**
 * Build a roll with separate multipliers for regular and persistent damage (e.g. "half damage and no
 * persistent damage"), using the same instance-cloning approach as DamageRoll#alter.
 */
function splitAlter(roll, mainMult, persMult, onlyTypes = null) {
    if (onlyTypes?.length) {
        roll = filterTypes(roll, onlyTypes);
        if (!roll) return null;
    }
    const instances = roll?.instances ?? [];
    const regular = instances.filter((i) => !i.persistent);
    const persistent = instances.filter((i) => i.persistent);
    const effectiveMain = regular.length ? mainMult : persMult;
    const effectivePers = persistent.length ? persMult : mainMult;
    if (effectiveMain === effectivePers) return effectiveMain > 0 ? roll.alter(effectiveMain, 0) : null;

    const Pool = roll.terms?.[0]?.constructor;
    const Instance = instances[0]?.constructor;
    const RollClass = roll.constructor;
    if (!Pool?.fromRolls || !Instance?.fromData || !RollClass?.fromTerms) {
        // Can't split: fall back to the regular multiplier for everything
        return mainMult > 0 ? roll.alter(mainMult, 0) : null;
    }
    const build = (list, mult) => {
        if (!list.length || mult <= 0) return [];
        const sub = RollClass.fromTerms([Pool.fromRolls(list.map((i) => Instance.fromData(i.toJSON())))]);
        return (mult === 1 ? sub : sub.alter(mult, 0)).instances;
    };
    const kept = [...build(regular, mainMult), ...build(persistent, persMult)];
    return kept.length ? RollClass.fromTerms([Pool.fromRolls(kept)]) : null;
}

/** A copy of the roll with only some damage types (Live Wire on a miss: "the electricity damage, but not the slashing") */
function filterTypes(roll, types) {
    const instances = roll?.instances ?? [];
    const kept = instances.filter((i) => types.includes(String(i.type).toLowerCase()));
    if (kept.length === instances.length) return roll;
    if (!kept.length) return null;
    const Pool = roll.terms?.[0]?.constructor;
    const Instance = instances[0]?.constructor;
    if (!Pool?.fromRolls || !Instance?.fromData || !roll.constructor?.fromTerms) return null;
    return roll.constructor.fromTerms([Pool.fromRolls(kept.map((i) => Instance.fromData(i.toJSON())))]);
}

/* -------------------------------------------- */
/*  Reading the spell text                      */
/* -------------------------------------------- */

function rawDescription(...args) {
    return shared().rawDescription(...args);
}

function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function degreeHeaderRegex() {
    const labels = new Set();
    for (const degree of DEGREES) {
        labels.add(ENGLISH_LABELS[degree].toLowerCase());
        labels.add(degreeLabel(degree).toLowerCase());
    }
    const sorted = [...labels].sort((a, b) => b.length - a.length).map(escapeRegex);
    return new RegExp(`<p>\\s*<strong>\\s*(${sorted.join("|")})\\s*:?\\s*</strong>`, "gi");
}

function labelToDegree(label) {
    const lower = label.toLowerCase();
    return DEGREES.find((d) => ENGLISH_LABELS[d].toLowerCase() === lower || degreeLabel(d).toLowerCase() === lower);
}

/** Main text of the spell: everything before the first divider or degree header */
function introOf(html) {
    const header = html.search(degreeHeaderRegex());
    const hr = html.search(/<hr/i);
    const ends = [header, hr].filter((n) => n >= 0);
    return html.slice(0, ends.length ? Math.min(...ends) : html.length);
}

/** Split a spell description into its degree-of-success sections */
function parseSections(html) {
    const matches = [...html.matchAll(degreeHeaderRegex())];
    const sections = {};
    for (let i = 0; i < matches.length; i++) {
        const match = matches[i];
        const degree = labelToDegree(match[1]);
        const start = match.index + match[0].length;
        const nextHeader = matches[i + 1]?.index ?? html.length;
        const stops = [nextHeader, html.indexOf("<hr", start), html.search(/<strong>\s*Heightened/i)].filter((n) => n >= start);
        const end = Math.min(...stops, html.length);
        if (degree && !sections[degree]) sections[degree] = html.slice(start, end);
    }
    const introSentences = introOf(html).split(/(?<=[.!?])\s+|<\/p>/i);
    if (!sections.criticalFailure) {
        // e.g. Daze: "If the target critically fails the save, it is also Stunned 1."
        const sentences = introSentences.filter((s) => /critically fail|critical failure/i.test(s));
        if (sentences.length) sections.criticalFailure = sentences.join(" ");
    }
    if (!sections.criticalSuccess) {
        // e.g. Acid Splash: "On a critical success, the target also takes 1 persistent acid damage."
        const sentences = introSentences.filter((s) => /critical success|critically succeed|critical hit/i.test(s));
        if (sentences.length) sections.criticalSuccess = sentences.join(" ");
    }
    return sections;
}

const DEGREE_PHRASE = /critical(?:ly)?\s+(?:success|succeed|succeeds|hit|failure|fail|fails)|on a (?:success|failure|hit|miss)\b/i;
const CONDITIONAL_START = /^(?:if|when|whenever|each time|every time|the first time|at the (?:start|end)|while|until|as long as|on a)\b/i;

/**
 * Pull @Damage[...] inline rolls out of some HTML.
 * Returns the text without them (and without the word "damage" right after) plus the formulas found,
 * each flagged as persistent or not, and as conditional when its sentence starts with "If…", "When…", etc.
 */
function extractInline(html) {
    const formulas = [];
    let text = "";
    let i = 0;
    while (true) {
        const start = html.indexOf("@Damage[", i);
        if (start < 0) {
            text += html.slice(i);
            break;
        }
        text += html.slice(i, start);
        let depth = 0;
        let j = start + "@Damage".length;
        for (; j < html.length; j++) {
            if (html[j] === "[") depth++;
            else if (html[j] === "]" && --depth === 0) break;
        }
        const inner = html.slice(start + "@Damage[".length, j);
        let end = j + 1;
        const label = html.slice(end).match(/^\{[^}]*\}/);
        if (label) end += label[0].length;
        const tail = html.slice(end).match(/^\s*damage\b/i);
        if (tail) end += tail[0].length;
        const sentence = stripTags(html.slice(Math.max(0, start - 300), start)).split(/[.!?]\s/).pop() ?? "";
        const formula = inner.split("|")[0].replace(/^formula:/, "").trim();
        if (formula) {
            formulas.push({
                formula,
                persistent: /\bpersistent\b|\bbleed\b/i.test(formula),
                conditional:
                    (CONDITIONAL_START.test(sentence.trim()) || /\bif\b/i.test(sentence)) && !DEGREE_PHRASE.test(sentence),
                label: label ? label[0].slice(1, -1) : "",
                key: formula.replace(/^[^[]*/, "").toLowerCase(),
            });
        }
        text += " ";
        i = end;
    }
    return { text, formulas };
}

const AS_FAILURE = /\bas (?:a |the |on a )?failure|effects? of (?:a |the )?failure/i;
const AS_SUCCESS = /\bas (?:a |the |on a )?success\b/i;

/** "half damage", "double the persistent fire damage", "full initial and persistent damage", "unaffected"… */
const CONDITIONAL_SENTENCE = /\bif\b|\bwho (?:is|are|was|were)\b|\balready\b|\bwhen(?:ever)?\b|\beach time\b|\bonce per\b/;

function analyzeDamageText(text) {
    const sentences = ` ${String(text).toLowerCase()} `.split(/(?<=[.;!?])\s+/);
    const lower = ` ${sentences.filter((s) => !CONDITIONAL_SENTENCE.test(s)).join(" ")} `;
    if (/\bunaffected\b/.test(lower)) return { main: 0, pers: 0 };
    let main = null;
    let pers = null;
    const qualified = /\b(double|half|full|no)\b((?:\s+(?!damage\b)[\w'’-]+){0,4}?)\s+damage\b/g;
    for (const m of lower.matchAll(qualified)) {
        const mult = { double: 2, half: 0.5, full: 1, no: 0 }[m[1]];
        const words = m[2];
        if (/persistent|bleed/.test(words)) {
            pers ??= mult;
            if (/\binitial\b|\band\b/.test(words)) main ??= mult;
        } else {
            main ??= mult;
        }
    }
    if (pers === null && /\bpersistent\b/.test(lower)) pers = /\bno (?:[\w-]+ )?persistent\b/.test(lower) ? 0 : 1;
    if (main === null) {
        const withoutPersistent = lower.replace(/[^.;]*persistent[^.;]*/g, " ");
        if (/\b(?:takes?|deals?|suffers?)\b[^.;]*?\bdamage\b/.test(withoutPersistent)) main = 1;
    }
    return { main, pers };
}

/** How the target's damage works out for one degree of success */
function damagePlan(spell, degree) {
    const html = rawDescription(spell);
    const sections = parseSections(html);
    const basic = !!spell?.system?.defense?.save?.basic;
    const own = extractInline(sections[degree] ?? "");
    const ownText = stripTags(own.text);
    const inherit =
        degree === "criticalFailure" && AS_FAILURE.test(ownText)
            ? extractInline(sections.failure ?? "")
            : degree === "criticalSuccess" && AS_SUCCESS.test(ownText)
              ? extractInline(sections.success ?? "")
              : null;

    let main;
    let pers;
    let known = true;
    if (basic) {
        main = pers = SAVE_MULTIPLIER[degree] ?? 1;
    } else {
        const a = analyzeDamageText(ownText);
        const b = inherit ? analyzeDamageText(stripTags(inherit.text)) : { main: null, pers: null };
        if (!sections[degree] && !inherit) known = false;
        main = a.main ?? b.main ?? 0;
        pers = a.pers ?? b.pers ?? (degree === "failure" || degree === "criticalFailure" ? 1 : 0);
        if (degree === "criticalSuccess" && a.main === null && !inherit) {
            main = 0;
            pers = a.pers ?? 0;
        }
    }

    // Damage written into the text
    const rollTypes = new Set(
        Object.values(spell?.system?.damage ?? {})
            .filter((p) => p?.category === "persistent" || p?.type === "bleed")
            .map((p) => String(p.type).toLowerCase()),
    );
    const intro = extractInline(introOf(html)).formulas.filter(
        (f) => f.persistent && ![...rollTypes].some((type) => f.key.includes(type)),
    );
    const sectionFormulas = [...own.formulas];
    for (const f of inherit?.formulas ?? []) {
        if (!sectionFormulas.some((g) => g.key === f.key)) sectionFormulas.push(f);
    }
    const inline = [
        ...intro.map((f) => ({ ...f, mult: pers })),
        ...sectionFormulas.map((f) => ({ ...f, mult: 1 })),
    ];
    if (/\bafflict/i.test(ownText) || (inherit && /\bafflict/i.test(stripTags(inherit.text)))) known = false;
    return { main, pers, inline, known, basic };
}

/**
 * Spell attacks: how the damage roll is multiplied for this attack result, and what extra damage the text adds.
 * Defaults follow the attack rules (critical hit ×2, hit ×1, miss nothing); the text can change that,
 * e.g. Live Wire's "the electricity damage, but not the slashing damage" on a miss.
 */
function hasSave(spell) {
    return !!spell?.system?.defense?.save?.statistic;
}

function attackPlan(spell, outcome) {
    const html = rawDescription(spell);
    const sections = parseSections(html);
    const section = sections[outcome] ?? "";
    const own = extractInline(section);
    const text = stripTags(own.text).toLowerCase();
    let main = { criticalSuccess: 2, success: 1, failure: 0, criticalFailure: 0 }[outcome] ?? 0;
    let onlyTypes = null;
    if (/\bunaffected\b/.test(text)) main = 0;
    else if (outcome === "criticalSuccess" || outcome === "success") {
        if (/\bhalf (?:the )?damage\b/.test(text)) main = 0.5;
        else if (outcome === "criticalSuccess" && /\bfull damage\b/.test(text) && !/\bdouble\b/.test(text)) main = 1;
    } else if (outcome === "failure") {
        const takes = [...text.matchAll(/\btakes? (?:the |only the )?([\w-]+) damage\b/g)].map((m) => m[1]);
        const not = [...text.matchAll(/\bnot the ([\w-]+) damage\b/g)].map((m) => m[1]);
        const types = takes.filter((t) => !not.includes(t) && !["full", "half", "double", "no", "any"].includes(t));
        if (types.length) {
            main = 1;
            onlyTypes = types;
        }
    }

    // Extra damage written for this result
    const all = extractInline(html).formulas;
    const extras = own.formulas.filter((f) => !f.conditional).map((f) => ({ ...f, mult: 1 }));
    // Plain "1d4 persistent fire damage" (Ignition): use the description's scaling formula for that type if it has one
    const typesWithFormula = new Set(extras.filter((f) => f.persistent).map((f) => f.key));
    for (const m of text.matchAll(/\b(\d+d\d+|\d+) (?:additional )?persistent ([\w-]+) damage\b/g)) {
        const type = m[2];
        if ([...typesWithFormula].some((k) => k.includes(type))) continue;
        const scaling = all.filter((f) => f.persistent && f.key.includes(type));
        const melee = !!spell.isMelee;
        const pick =
            scaling.find((f) => /melee/i.test(f.label) === melee) ?? scaling.find((f) => !/melee/i.test(f.label)) ?? scaling[0];
        extras.push({
            formula: pick?.formula ?? `${m[1]}[persistent,${type}]`,
            persistent: true,
            conditional: false,
            key: `[persistent,${type}]`,
            mult: 1,
        });
        typesWithFormula.add(`[persistent,${type}]`);
    }
    return { main, pers: main, onlyTypes, extras };
}

/* -------------------------------------------- */
/*  Conditions in the spell text                */
/* -------------------------------------------- */

function parseDuration(textAfter) {
    const plain = stripTags(textAfter).slice(0, 90);
    let m = plain.match(/^(?:\s|,)*(?:for|lasting) (\d+|a|an|one|two|three|four|five|six|ten) (round|minute|hour)s?\b/i);
    if (m) {
        const value = Number(m[1]) || NUMBER_WORDS[m[1].toLowerCase()] || 1;
        const unit = { round: "rounds", minute: "minutes", hour: "hours" }[m[2].toLowerCase()];
        return { value, unit, expiry: "turn-start", sustained: false };
    }
    m = plain.match(/^(?:\s|,)*until the (start|end) of (its|their|the target's|the creature's|your) (?:next )?turn/i);
    if (m) {
        const expiry = m[1].toLowerCase() === "start" ? "turn-start" : "turn-end";
        const yours = m[2].toLowerCase() === "your";
        return { value: yours ? 1 : 0, unit: "rounds", expiry, sustained: false, casterTurn: yours, targetTurn: !yours };
    }
    m = plain.match(/^(?:\s|,)*for (?:the )?(?:spell's duration|duration of the spell|the spell's duration|its duration|as long as the spell lasts)/i);
    if (m) return { value: 0, unit: "rounds", expiry: "turn-start", sustained: false, spellDuration: true };
    return null;
}

/** All @UUID links in a section, with the condition value from the label and any duration right after */
function extractLinks(sectionHtml) {
    const links = [];
    const regex = /@UUID\[([^\]]+)\](?:\{([^}]*)\})?/g;
    for (const match of sectionHtml.matchAll(regex)) {
        const label = match[2] ?? "";
        const valueMatch = label.match(/(\d+)\s*$/);
        const after = sectionHtml.slice(match.index + match[0].length, match.index + match[0].length + 200);
        links.push({
            uuid: match[1],
            label,
            value: valueMatch ? Number(valueMatch[1]) : null,
            duration: parseDuration(after.split(/@UUID/)[0]),
        });
    }
    return links;
}

const PLAIN_CONDITIONS = [
    "blinded", "clumsy", "confused", "controlled", "dazzled", "deafened", "doomed", "drained", "enfeebled",
    "fascinated", "fatigued", "fleeing", "frightened", "grabbed", "immobilized", "off-guard", "paralyzed",
    "petrified", "prone", "restrained", "sickened", "slowed", "stunned", "stupefied", "unconscious",
];
const VALUED = new Set(["clumsy", "doomed", "drained", "enfeebled", "frightened", "sickened", "slowed", "stunned", "stupefied"]);
const NEGATED =
    /\b(?:no longer|not|isn't|aren't|wasn't|can't be|cannot be|immune|immunity|instead of|removes?|removed|reduces?|reduced|ends?|while|unless|except|already|prevents?|suppress(?:es)?|rather than|would be|as if|treated as|counteract|as long as|for as long as|becomes? (?:\w+ )?for the duration|any creature (?:that|who))\b[^.;]*$/i;

let conditionNameMap = null;
function conditionNames() {
    if (conditionNameMap) return conditionNameMap;
    conditionNameMap = new Map();
    for (const slug of PLAIN_CONDITIONS) {
        conditionNameMap.set(slug.replace(/-/g, "[- ]"), slug);
        const key = globalThis.CONFIG?.PF2E?.conditionTypes?.[slug];
        const label = key ? game.i18n.localize(key) : null;
        if (label && label !== key) conditionNameMap.set(escapeRegex(label.toLowerCase()), slug);
    }
    conditionNameMap.set("flat[- ]footed", "off-guard");
    return conditionNameMap;
}

/** Conditions named in plain text (not linked), e.g. "is blinded for 1 minute", "becomes stunned 1" */
function plainConditions(sectionHtml) {
    const cleaned = extractInline(sectionHtml).text.replace(/@\w+\[[^\]]*\](?:\{[^}]*\})?/g, " ¤ ");
    const text = stripTags(cleaned);
    const names = conditionNames();
    const pattern = [...names.keys()].sort((a, b) => b.length - a.length).join("|");
    const regex = new RegExp(`\\b(${pattern})\\b(?:\\s+(\\d+))?`, "gi");
    const found = [];
    for (const m of text.matchAll(regex)) {
        const word = m[1].toLowerCase();
        const slug = [...names.entries()].find(([re]) => new RegExp(`^${re}$`, "i").test(word))?.[1];
        if (!slug) continue;
        const before = text.slice(Math.max(0, m.index - 120), m.index).split(/[.;!?]/).pop();
        const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 160).split(/[.;!?]/)[0];
        const sentence = `${before} ${m[0]} ${rest}`.toLowerCase();
        if (NEGATED.test(before)) continue;
        // "the slowed condition increases", "its frightened value", "a maximum of slowed 4"
        if (/^\s*(?:condition|value)\b/i.test(rest)) continue;
        if (/\b(?:the|its|their|this|that|maximum of|minimum of|up to)\s*$/i.test(before)) continue;
        // "If the target is in contact with the ground, they fall prone" — but keep "If it critically fails…"
        if (CONDITIONAL_SENTENCE.test(sentence) && !/critically fail/.test(sentence)) continue;
        const value = VALUED.has(slug) && m[2] ? Number(m[2]) : null;
        const after = text.slice(m.index + m[0].length, m.index + m[0].length + 90);
        const existing = found.find((c) => c.slug === slug);
        const duration = parseDuration(after);
        if (existing) {
            existing.value = Math.max(existing.value ?? 0, value ?? 0) || null;
            existing.duration ??= duration;
        } else {
            found.push({ slug, value, duration });
        }
    }
    return found;
}

/** "1 minute", "sustained up to 1 minute", "10 minutes", "1 round"… → an effect duration */
function spellDurationOf(spell) {
    const text = String(spell?.system?.duration?.value ?? "").toLowerCase();
    const m = text.match(/(\d+)\s*(round|minute|hour|day)s?/);
    if (!m) return null;
    const unit = { round: "rounds", minute: "minutes", hour: "hours", day: "days" }[m[2]];
    return { value: Number(m[1]), unit, expiry: "turn-start", sustained: false };
}

/**
 * How an effect is timed:
 * - "for 1 round", "for 1 minute", "until your next turn": measured from the caster's turn (origin = caster)
 * - "until the start/end of its next turn": measured from the target's own turn (origin = target),
 *   ending this round if the target hasn't acted yet, otherwise next round
 */
function effectTiming(duration, { caster, casterToken, spell, actor, token }) {
    let { casterTurn: _c, targetTurn, spellDuration, ...effectDuration } = duration;
    if (spellDuration) {
        const fromSpell = spellDurationOf(spell);
        if (!fromSpell) return null;
        effectDuration = fromSpell;
    }
    if (targetTurn) {
        const combat = game.combat;
        const combatant = actor.combatant ?? combat?.combatants?.find?.((c) => c.actor === actor || c.tokenId === token?.id);
        if (combat?.started && combatant) {
            const index = combat.turns.indexOf(combatant);
            effectDuration.value = index > combat.turn ? 0 : 1;
        }
        return { duration: effectDuration, context: effectContext(actor, token, spell, actor, token) };
    }
    return { duration: effectDuration, context: effectContext(caster, casterToken, spell, actor, token) };
}

function durationLabel(duration) {
    if (duration.spellDuration) return t("Duration.spell");
    if (duration.value === 0 || duration.casterTurn || duration.targetTurn) {
        return t(duration.expiry === "turn-end" ? "Duration.untilEnd" : "Duration.untilStart");
    }
    return `${duration.value} ${t(`Duration.${duration.unit}`)}`;
}

function mergeLinks(base, extra) {
    const merged = [...base];
    for (const link of extra) {
        const existing = merged.find((l) => l.uuid === link.uuid);
        if (!existing) merged.push(link);
        else {
            existing.value = Math.max(existing.value ?? 0, link.value ?? 0) || null;
            existing.duration = link.duration ?? existing.duration;
        }
    }
    return merged;
}

function mergePlain(base, extra) {
    const merged = base.map((c) => ({ ...c }));
    for (const c of extra) {
        const existing = merged.find((m) => m.slug === c.slug);
        if (!existing) merged.push({ ...c });
        else {
            existing.value = Math.max(existing.value ?? 0, c.value ?? 0) || null;
            existing.duration = c.duration ?? existing.duration;
        }
    }
    return merged;
}

function linksForDegree(spell, degree) {
    const sections = parseSections(rawDescription(spell));
    const text = sections[degree] ?? "";
    let links = extractLinks(text);
    let plain = plainConditions(text);
    const plainText = stripTags(text);
    const inheritFrom =
        degree === "criticalFailure" && AS_FAILURE.test(plainText)
            ? "failure"
            : degree === "criticalSuccess" && AS_SUCCESS.test(plainText)
              ? "success"
              : null;
    if (inheritFrom) {
        links = mergeLinks(extractLinks(sections[inheritFrom] ?? ""), links);
        plain = mergePlain(plainConditions(sections[inheritFrom] ?? ""), plain);
    }
    return { links, plain, text: plainText };
}

async function setConditionAtLeast(actor, slug, value) {
    const existing = actor.itemTypes?.condition?.find((c) => c.slug === slug && !c.isLocked);
    if (existing) {
        const current = existing._source?.system?.value?.value;
        if (typeof current === "number" && value && current < value) {
            await game.pf2e.ConditionManager.updateConditionValue(existing.id, actor, value);
        }
        return;
    }
    await actor.increaseCondition(slug, value ? { value } : {});
}

function conditionUuid(slug) {
    const condition = game.pf2e?.ConditionManager?.getCondition?.(slug);
    const fromDoc = condition?.sourceId || (condition?.uuid?.startsWith?.("Compendium.") ? condition.uuid : null);
    if (fromDoc) return fromDoc;
    const pack = game.packs?.get?.("pf2e.conditionitems");
    const entry = pack?.index?.find?.((e) => game.pf2e?.system?.sluggify?.(e.name) === slug);
    return entry ? `Compendium.pf2e.conditionitems.Item.${entry._id}` : null;
}

function effectContext(caster, casterToken, spell, actor, token) {
    if (!caster?.uuid) return null;
    return {
        origin: { actor: caster.uuid, token: casterToken?.uuid ?? null, item: spell?.uuid ?? null, spellcasting: null, rollOptions: [] },
        target: { actor: actor.uuid, token: token?.uuid ?? null },
        roll: null,
    };
}

async function addCondition({ actor, token, spell, degree, caster, casterToken, slug, uuid, name, img, value, duration }) {
    const label = value ? `${name} ${value}` : name;
    const timing = duration && uuid ? effectTiming(duration, { caster, casterToken, spell, actor, token }) : null;
    if (timing) {
        const effectDuration = timing.duration;
        const rule = { key: "GrantItem", uuid };
        if (value) rule.alterations = [{ mode: "override", property: "badge-value", value }];
        await actor.createEmbeddedDocuments("Item", [
            {
                type: "effect",
                name: `${spell.name}: ${label}`,
                img,
                system: {
                    slug: `${MOD}-${slug}`,
                    description: { value: `<p>${esc(spell.name)} (${esc(degreeLabel(degree))}): ${esc(label)}.</p>` },
                    duration: effectDuration,
                    tokenIcon: { show: false },
                    rules: [rule],
                    context: timing.context,
                },
                flags: { [MOD]: { spell: spell.name } },
            },
        ]);
        return `${label} (${durationLabel(duration)})`;
    }
    await setConditionAtLeast(actor, slug, value);
    return label;
}

/** Apply what the spell text says for this degree to the target; returns readable labels */
async function applyDegreeEffects({ spell, degree, token, caster, casterToken }) {
    const actor = token.actor;
    if (!actor) return [];
    const { links, plain } = linksForDegree(spell, degree);
    const applied = [];
    const linkedSlugs = new Set();
    for (const link of links) {
        let doc = null;
        try {
            doc = await fromUuid(link.uuid);
        } catch {
            doc = null;
        }
        if (!doc) continue;
        try {
            if (doc.type === "condition") {
                linkedSlugs.add(doc.slug);
                applied.push(
                    await addCondition({
                        actor, token, spell, degree, caster, casterToken,
                        slug: doc.slug, uuid: doc.uuid, name: doc.name, img: doc.img, value: link.value, duration: link.duration,
                    }),
                );
            } else if (doc.type === "effect") {
                if (actor.itemTypes?.effect?.some((e) => e.sourceId === doc.uuid)) continue;
                const source = doc.toObject();
                source.system.context = effectContext(caster, casterToken, spell, actor, token);
                foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
                await actor.createEmbeddedDocuments("Item", [source]);
                applied.push(doc.name);
            }
        } catch (err) {
            warn(`Could not apply ${doc.name} to ${actor.name}`, err);
        }
    }
    if (setting("plainTextConditions")) {
        for (const c of plain) {
            if (linkedSlugs.has(c.slug)) continue;
            try {
                const condition = game.pf2e?.ConditionManager?.getCondition?.(c.slug);
                applied.push(
                    await addCondition({
                        actor, token, spell, degree, caster, casterToken,
                        slug: c.slug, uuid: conditionUuid(c.slug), name: condition?.name ?? c.slug, img: condition?.img,
                        value: c.value, duration: c.duration,
                    }),
                );
            } catch (err) {
                warn(`Could not apply ${c.slug} to ${actor.name}`, err);
            }
        }
    }
    // Nothing this module reads: General Automation's reader (penalties, bonuses, timed conditions, pushes and pulls).
    // Damage is left out: this module rolls that itself.
    // aura spells keep their own results while creatures are inside (spell-auras.js, repulsion.js)
    const auraSpell = ["repulsion", "overflowing-sorrow", "reapers-lantern", "nymphs-grace", "destructive-aura", "divine-aura", "bane", "malediction"].includes(spellSlug(spell));
    const special = await specialDegreeEffects({ spell, degree, token, caster, casterToken }).catch((err) => warn(spell.name, err));
    if (special) return [...applied, ...special];
    if (!links.length && !plain.length && !auraSpell && setting("resultsFallback") !== false) {
        const more = await fallbackResults({ spell, degree, token, caster, casterToken }).catch((err) => warn(`Results of ${spell.name}`, err));
        if (more?.length) applied.push(...more);
        else {
            const tracked = await trackingEffect({ spell, degree, token, caster, casterToken }).catch((err) => warn(`Effect of ${spell.name}`, err));
            if (tracked) applied.push(tracked);
        }
    }
    return applied;
}

/** The centre of the area this spell's card placed, as a one-square token-like spot (for "toward the center") */
function areaCentreFor(spell, caster) {
    const recent = (game.messages?.contents ?? []).slice(-20).reverse();
    const message = recent.find((m) => m.actor?.uuid === caster?.uuid && m.item?.name === spell?.name);
    const region = message ? (canvas?.scene?.regions ?? []).find((r) => r.flags?.pf2e?.messageId === message.id) : null;
    const shape = region?.shapes?.[0] ?? region?._source?.shapes?.[0] ?? null;
    if (!shape) return null;
    const size = canvas?.grid?.size ?? 100;
    const cx = shape.x + (shape.type === "rectangle" ? (shape.width ?? 0) / 2 : 0);
    const cy = shape.y + (shape.type === "rectangle" ? (shape.height ?? 0) / 2 : 0);
    return { x: cx - size / 2, y: cy - size / 2, width: 1, height: 1, parent: canvas?.scene };
}

/** GM: General Automation's results reader, for what this module's own reader doesn't find */
async function fallbackResults({ spell, degree, token, caster, casterToken }) {
    const api = game.modules.get(ENGINE)?.api?.results;
    if (!api?.apply || !caster || !token?.actor) return [];
    let html = rawDescription(spell);
    let moveAnchor = null;
    // "The creature moves 15 feet toward the center" (Gravity Well): a pull toward the area's centre
    if (/\bmoves? \d+ feet toward the center\b/i.test(html)) {
        moveAnchor = areaCentreFor(spell, caster);
        html = html.replace(/\bmoves? (\d+) feet toward the center\b/gi, "is pulled $1 feet");
        if (!moveAnchor) return [];
    }
    // damage this module doesn't roll (written as plain text: "takes 1d6 bludgeoning damage") is rolled by the reader
    const ownDamage = Object.keys(spell.system?.damage ?? {}).length > 0 || /@Damage\[/.test(html);
    const record = await api.apply({ item: spell, degree, side: "save", self: caster, selfToken: casterToken, other: token.actor, otherToken: token, html, record: { steps: [], summary: [] }, noDamage: ownDamage, moveAnchor });
    return (record?.summary ?? []).map((line) => stripTags(line));
}

/**
 * GM: a spell whose results only say how long it lasts ("affected for 1 round", "the duration is 1 minute",
 * "the effect lasts its normal duration"): an effect with the spell's own text, lasting that long, so the table can
 * see who is affected and until when. Nothing on an "unaffected" result.
 */
function trackedDuration(spell, degree) {
    const sections = parseSections(rawDescription(spell));
    let text = stripTags(sections[degree] ?? "").trim();
    if (!text) return null;
    if (/\bunaffected\b/i.test(text) && !/\bbut\b/i.test(text)) return null;
    if (/^as (?:a )?(?:success|failure)\b/i.test(text)) {
        const from = /^as (?:a )?success/i.test(text) ? "success" : "failure";
        const base = trackedDuration(spell, from);
        const own = durationIn(text);
        return own ?? base;
    }
    const own = durationIn(text);
    if (own) return own;
    if (/\b(?:normal|full) duration\b|\beffects? as described\b|\bthe spell has its normal effect\b/i.test(text)) return spellDurationOf(spell) ?? { value: -1, unit: "unlimited", expiry: null, sustained: false };
    return null;
}
function durationIn(text) {
    const m = text.match(/\b(?:affected for|duration is|lasts?(?: for)?|spell lasts|effect lasts|for)\s+(?:an?\s+|one\s+)?(\d+)?\s*(round|minute|hour|day|week)s?\b/i)
    const dice = text.match(/\b(?:affected for|duration is|lasts)\s+\[\[\/\w+ (\d+)d(\d+)[^\]]*\]\](?:\{[^}]*\})?\s*(round|minute|hour|day)?/i)
        ?? text.match(/\b(?:affected for|duration is|lasts)\s+(\d+)d(\d+)\s*(round|minute|hour|day)/i);
    if (!m && dice) {
        const unit = (dice[3] ?? text.slice(dice.index).match(/round|minute|hour|day/i)?.[0] ?? "round").toLowerCase();
        let total = 0;
        for (let i = 0; i < Number(dice[1]); i++) total += 1 + Math.floor(Math.random() * Number(dice[2]));
        return { value: total || 1, unit: `${unit}s`, expiry: "turn-start", sustained: false };
    }
    if (m) return { value: Number(m[1]) || 1, unit: `${m[2].toLowerCase()}s`, expiry: "turn-start", sustained: false };
    if (/\b(?:unlimited|permanent)(?: duration)?\b/i.test(text)) return { value: -1, unit: "unlimited", expiry: null, sustained: false };
    return null;
}

async function trackingEffect({ spell, degree, token, caster, casterToken }) {
    if (setting("trackingEffects") === false) return null;
    if (!spell?.system?.defense?.save) return null;
    const duration = trackedDuration(spell, degree);
    if (!duration) return null;
    const actor = token.actor;
    const old = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.tracking === spellSlug(spell) && e.system?.context?.origin?.actor === caster?.uuid);
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id)).catch(() => null);
    const intro = introOf(rawDescription(spell));
    await actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name: t("Tracking.Name", { name: spell.name }),
        img: spell.img,
        system: {
            slug: `nsa-tracking-${spellSlug(spell)}`,
            description: { value: `<p><em>${esc(t(`Tracking.Degree.${degree}`))}</em></p>${intro}` },
            duration: duration.unit === "unlimited" ? duration : { ...duration, expiry: "turn-start" },
            tokenIcon: { show: true },
            rules: [],
            context: effectContext(caster, casterToken, spell, actor, token),
        },
        flags: { [MOD]: { tracking: spellSlug(spell) } },
    }]);
    return t("Tracking.Name", { name: spell.name });
}

/** Roll and apply damage written into the spell text (persistent damage, "takes 1d6 poison damage"…) */
async function applyInlineDamage({ spell, plan, token, caster, casterToken }) {
    const RollClass = damageRollClass();
    const results = { applied: [], skipped: [] };
    if (!RollClass) return results;
    const rollData = spell.getRollData?.() ?? {};
    for (const f of plan.inline) {
        if (f.mult <= 0) continue;
        if (f.conditional) {
            results.skipped.push(f.formula);
            continue;
        }
        try {
            const roll = await new RollClass(f.formula, rollData).evaluate();
            const final = f.mult === 1 ? roll : roll.alter(f.mult, 0);
            // Persistent damage just becomes a condition (the damage message says so); anything else gets a card
            if (!(final.instances ?? []).every((i) => i.persistent)) {
                await postAppliedRoll(final, {
                    actor: caster,
                    speakerToken: casterToken,
                    flavor: t("Chat.InlineFlavor", { spell: esc(spell.name), target: esc(token.name) }),
                    token,
                });
            }
            await applyRoll(final, token, { item: spell, origin: caster });
            results.applied.push(`${final.formula ?? f.formula} = ${final.total}`);
        } catch (err) {
            warn(`Could not roll ${f.formula}`, err);
            results.skipped.push(f.formula);
        }
    }
    return results;
}

/* -------------------------------------------- */
/*  GM summary                                  */
/* -------------------------------------------- */

async function summarize({ spell, token, degree, damage, multiplier, persMultiplier, effects, inline, text, manual }) {
    if (!setting("gmSummaryOn")) return;
    const title = `${esc(spell.name)} → ${esc(token.name)}: ${esc(degreeLabel(degree))}`;
    const parts = [];
    if (damage != null) {
        const mult = persMultiplier != null && persMultiplier !== multiplier ? `${multiplier}, persistent ×${persMultiplier}` : multiplier;
        parts.push(t("Chat.Damage", { total: damage, multiplier: mult }));
    }
    if (inline?.applied?.length) parts.push(t("Chat.Inline", { list: inline.applied.map(esc).join(", ") }));
    if (inline?.skipped?.length) parts.push(t("Chat.InlineSkipped", { list: inline.skipped.map(esc).join(", ") }));
    if (effects?.length) parts.push(t("Chat.Effects", { list: effects.map(esc).join(", ") }));
    if (manual) parts.push(t("Chat.Manual"));
    if (text) parts.push(t("Chat.Text", { text: esc(text.slice(0, 300)) }));
    try {
        await ChatMessage.create({
            content: `<div class="psaa-chat nga-note"><div class="nga-note-title">${title}</div>${parts.length ? `<ul class="nga-lines">${parts.map((p) => `<li>${p}</li>`).join("")}</ul>` : ""}</div>`,
            whisper: game.users.filter((u) => u.isGM).map((u) => u.id),
            speaker: { alias: t("Chat.Speaker") },
            flags: { [MOD]: { summary: true } },
        });
    } catch (err) {
        warn("Could not post the summary", err);
    }
}

/* -------------------------------------------- */
/*  Saves                                       */
/* -------------------------------------------- */

function wantsEffects(degree) {
    const mode = setting("conditions");
    if (mode === "off") return false;
    if (mode === "criticalFailure") return degree === "criticalFailure";
    return true;
}

const busy = new Set();

/** Apply whatever is ready for one target of a save spell: effects, damage in the text, and the damage roll */
/* -------------------------------------------- */
/*  When a result changes: undo, then redo       */
/* -------------------------------------------- */

const itemsOf = (actor) => actor?.items?.contents ?? [...(actor?.items ?? [])];

/** What a creature has before something is applied to it */
function takeSnapshot(actor) {
    const hp = actor?.system?.attributes?.hp ?? {};
    const conds = {};
    for (const c of actor?.itemTypes?.condition ?? []) conds[c.id] = c.value ?? c.system?.value?.value ?? null;
    return { ids: new Set(itemsOf(actor).map((i) => i.id)), conds, hp: Number(hp.value) || 0, temp: Number(hp.temp) || 0 };
}

/** What changed since the snapshot: new effects and conditions, raised conditions, HP lost */
function snapshotDiff(actor, before) {
    const hp = actor?.system?.attributes?.hp ?? {};
    const created = itemsOf(actor).filter((i) => !before.ids.has(i.id) && ["effect", "condition"].includes(i.type)).map((i) => i.id);
    const raised = {};
    for (const c of actor?.itemTypes?.condition ?? []) {
        if (!before.ids.has(c.id)) continue;
        const now = c.value ?? c.system?.value?.value ?? null;
        if (now !== before.conds[c.id]) raised[c.id] = before.conds[c.id];
    }
    return {
        created,
        raised,
        hpLost: Math.max(0, before.hp - (Number(hp.value) || 0)),
        tempLost: Math.max(0, before.temp - (Number(hp.temp) || 0)),
    };
}

/** Add what was just applied for this result to the card's record */
async function recordApplied(group, ledgerKey, actor, outcome, before, keys) {
    const diff = snapshotDiff(actor, before);
    const old = group.flags?.[MOD]?.ledger?.[ledgerKey];
    const entry = old && old.outcome === outcome
        ? foundry.utils.deepClone(old)
        : { outcome, actor: actor.uuid, created: [], raised: {}, hpLost: 0, tempLost: 0, keys: [] };
    entry.created = [...new Set([...entry.created, ...diff.created])];
    for (const [id, value] of Object.entries(diff.raised)) if (!(id in entry.raised)) entry.raised[id] = value;
    entry.hpLost += diff.hpLost;
    entry.tempLost += diff.tempLost;
    entry.keys = [...new Set([...entry.keys, ...keys])];
    try {
        await group.update({ [`flags.${MOD}.ledger.${ledgerKey}`]: entry });
    } catch (err) {
        log("Could not record what was applied:", err?.message);
    }
}

/** The result changed: take back what the old one applied, so the new one can be applied */
async function undoApplied(group, ledgerKey, entry, { name, to, actor = null }) {
    if (!actor) {
        try {
            actor = fromUuidSync(entry.actor);
        } catch {
            actor = null;
        }
    }
    if (actor) {
        const live = new Set(itemsOf(actor).map((i) => i.id));
        const gone = entry.created.filter((id) => live.has(id));
        if (gone.length) await actor.deleteEmbeddedDocuments("Item", gone).catch((err) => warn("Undo", err));
        for (const [id, value] of Object.entries(entry.raised ?? {})) {
            const condition = actor.items?.get?.(id);
            if (condition && typeof value === "number") await condition.update({ "system.value.value": value }).catch(() => null);
        }
        if (entry.hpLost || entry.tempLost) {
            const hp = actor.system?.attributes?.hp ?? {};
            await actor.update({
                "system.attributes.hp.value": Math.min(Number(hp.max) || Infinity, (Number(hp.value) || 0) + entry.hpLost),
                "system.attributes.hp.temp": (Number(hp.temp) || 0) + entry.tempLost,
            }).catch((err) => warn("Undo", err));
        }
    }
    const update = { [`flags.${MOD}.ledger.${ledgerKey}`]: null };
    for (const key of entry.keys ?? []) {
        doneLocal.delete(`${group.id}|${key}`);
        update[`flags.${MOD}.done.${key}`] = false;
    }
    await group.update(update).catch(() => null);
    await ChatMessage.create({
        content: `<p>${t("Chat.ResultChanged", { target: esc(name), from: esc(degreeLabel(entry.outcome)), to: esc(degreeLabel(to)) })}</p>`,
        whisper: game.users.filter((u) => u.isGM).map((u) => u.id),
        flags: { [MOD]: { display: true } },
    }).catch(() => null);
}

async function processSaveTarget(group, token) {
    const lock = `${group.id}|${token.id}`;
    if (busy.has(lock)) return;
    busy.add(lock);
    try {
        const spell = spellOf(group) ?? spellOf(latestDamageFor(group));
        const defense = spell?.system?.defense?.save;
        if (!spell || !defense?.statistic) return;
        const save = saveFor(group, token);
        if (!save) return;

        // A rerolled or adjusted result: take back what the old one did first
        const ledger = group.flags?.[MOD]?.ledger?.[token.id];
        if (ledger && ledger.outcome !== save.outcome) await undoApplied(group, token.id, ledger, { name: token.name, to: save.outcome, actor: token.actor });

        const caster = group.actor ?? null;
        const casterToken = group.token ?? null;
        const plan = damagePlan(spell, save.outcome);
        const summary = { spell, token, degree: save.outcome, damage: null, multiplier: null, effects: null, inline: null };
        let acted = false;
        const before = token.actor ? takeSnapshot(token.actor) : null;
        const keys = [];

        if (wantsEffects(save.outcome) && !isDone(group, `fx-${token.id}`)) {
            await markDone(group, `fx-${token.id}`);
            keys.push(`fx-${token.id}`);
            summary.effects = await applyDegreeEffects({ spell, degree: save.outcome, token, caster, casterToken });
            acted = true;
        }

        if (setting("inlineDamage") && plan.inline.length && !isDone(group, `inl-${token.id}`)) {
            await markDone(group, `inl-${token.id}`);
            keys.push(`inl-${token.id}`);
            summary.inline = await applyInlineDamage({ spell, plan, token, caster, casterToken });
            acted = true;
        }

        const damageMessage = setting("applySaveDamage") ? latestDamageFor(group) : null;
        if (damageMessage && !isDone(group, `dmg-${damageMessage.id}-${token.id}`) && !toolbeltApplied(damageMessage, token)) {
            await markDone(group, `dmg-${damageMessage.id}-${token.id}`);
            keys.push(`dmg-${damageMessage.id}-${token.id}`);
            const roll = splitAlter(damageMessage.rolls[0], plan.main, plan.pers);
            if (roll && plan.main === 2 && setting("showDoubledRolls") && !deferDamageCards()) {
                await postAppliedRoll(roll, {
                    actor: damageMessage.actor,
                    speakerToken: damageMessage.token,
                    flavor: t("Chat.DoubledFlavor", { spell: esc(spell.name), target: esc(token.name), result: esc(degreeLabel(save.outcome)) }),
                    token,
                    whisper: damageMessage.whisper,
                });
            }
            summary.damage = roll ? await applyRoll(roll, token, { message: damageMessage }) : 0;
            summary.multiplier = plan.main;
            summary.persMultiplier = (damageMessage.rolls[0]?.instances ?? []).some((i) => i.persistent) ? plan.pers : null;
            summary.manual = !plan.known;
            await markToolbeltApplied(damageMessage, token);
            acted = true;
        }

        if (acted) {
            if (before) await recordApplied(group, token.id, token.actor, save.outcome, before, keys);
            summary.text = linksForDegree(spell, save.outcome).text;
            await summarize(summary);
        }
    } catch (err) {
        warn("Error while applying a save spell", err);
    } finally {
        busy.delete(lock);
    }
}

/* -------------------------------------------- */
/*  Spell attacks                               */
/* -------------------------------------------- */

function findAttackFor(damageMessage, token) {
    const { list, index } = messagesAround(damageMessage);
    for (let i = index - 1; i >= 0 && i >= index - 40; i--) {
        const m = list[i];
        const ctx = ctxOf(m);
        if (ctx?.type !== "attack-roll" || !sameSpell(m, damageMessage)) continue;
        const target = ctx.target?.token;
        if (!target || target === token.uuid) return m;
    }
    return null;
}

async function processAttackDamage(damageMessage) {
    if (!setting("applyAttackDamage")) return;
    const tokenUuid = ctxOf(damageMessage)?.target?.token;
    const token = tokenUuid ? fromUuidSync(tokenUuid) : null;
    if (!token?.actor) return;
    const attack = findAttackFor(damageMessage, token);
    const outcome = ctxOf(attack)?.outcome;
    if (!outcome) return;
    const group = groupOf(damageMessage);
    const key = `dmg-${damageMessage.id}-${token.id}`;
    if (isDone(group, key) || toolbeltApplied(damageMessage, token)) return;
    await markDone(group, key);
    const spell = spellOf(damageMessage) ?? spellOf(attack);
    const plan = spell ? attackPlan(spell, outcome) : { main: outcome === "criticalSuccess" ? 2 : outcome === "success" ? 1 : 0, pers: null, onlyTypes: null, extras: [] };
    // Damage rolled as a critical (doubling already in the roll) isn't doubled again
    const preDoubled = !!damageMessage.flags?.[MOD]?.critRolled && outcome === "criticalSuccess";
    const mainMult = preDoubled ? plan.main / 2 : plan.main;
    const persMult = preDoubled ? (plan.pers ?? plan.main) / 2 : (plan.pers ?? plan.main);
    const roll = splitAlter(damageMessage.rolls[0], mainMult, persMult, plan.onlyTypes);
    if (roll && !preDoubled && mainMult === 2 && setting("showDoubledRolls") && !deferDamageCards()) {
        await postAppliedRoll(roll, {
            actor: damageMessage.actor,
            speakerToken: damageMessage.token,
            flavor: t("Chat.DoubledFlavor", { spell: esc(spell?.name ?? ""), target: esc(token.name), result: esc(degreeLabel(outcome)) }),
            token,
            whisper: damageMessage.whisper,
        });
    }
    const damage = roll ? await applyRoll(roll, token, { message: damageMessage }) : 0;
    await markToolbeltApplied(damageMessage, token);

    // Extra damage for this result (Ignition / Acid Splash / Live Wire persistent damage on a critical hit)
    let inline = null;
    if (spell && setting("inlineDamage") && plan.extras.length && !isDone(group, `ainl-${attack.id}-${token.id}`)) {
        await markDone(group, `ainl-${attack.id}-${token.id}`);
        inline = await applyInlineDamage({
            spell,
            plan: { inline: plan.extras },
            token,
            caster: attack.actor ?? damageMessage.actor,
            casterToken: attack.token ?? damageMessage.token,
        });
    }
    if (spell) {
        await summarize({
            spell, token, degree: outcome, damage, multiplier: preDoubled ? `${plan.main} (in the roll)` : plan.main, effects: null, inline,
            text: stripTags(parseSections(rawDescription(spell))[outcome] ?? ""),
        });
    }
}

async function processAttackEffects(attackMessage, { changed = false } = {}) {
    // Attack + save spells (Ray of Corruption): the degree text is about the save, handled when it's rolled
    if (hasSave(spellOf(attackMessage))) return;
    const ctx = ctxOf(attackMessage);
    const outcome = ctx?.outcome;
    const tokenUuid = ctx?.target?.token;
    let token = null;
    try {
        token = tokenUuid ? fromUuidSync(tokenUuid) : null;
    } catch {
        token = null;
    }
    const spell = spellOf(attackMessage);
    if (!token?.actor || !spell || !outcome) return;
    const group = groupOf(attackMessage);
    const ledgerKey = `atk-${token.id}`;
    // A rerolled (or GM-adjusted) attack replaces the earlier one: take back what that one did
    const ledger = group.flags?.[MOD]?.ledger?.[ledgerKey];
    if (ledger && (ctx.isReroll || changed) && ledger.outcome !== outcome) await undoApplied(group, ledgerKey, ledger, { name: token.name, to: outcome, actor: token.actor });
    else if (ledger && (ctx.isReroll || changed)) return; // same result: nothing to change
    if (!wantsAttackEffects(outcome)) return;
    const key = `afx-${attackMessage.id}`;
    if (isDone(group, key) && !changed) return;
    await markDone(group, key);
    const before = takeSnapshot(token.actor);
    const effects = await applyDegreeEffects({
        spell,
        degree: outcome,
        token,
        caster: attackMessage.actor,
        casterToken: attackMessage.token,
    });
    await recordApplied(group, ledgerKey, token.actor, outcome, before, [key]);
    if (effects.length) await summarize({ spell, token, degree: outcome, damage: null, effects });
}

function wantsAttackEffects(outcome) {
    const mode = setting("conditions");
    if (mode === "off") return false;
    if (mode === "criticalFailure") return outcome === "criticalSuccess"; // the attacker's critical = the target's worst case
    return outcome === "success" || outcome === "criticalSuccess";
}

function workbenchRollsSpellAttackDamage() {
    if (!game.modules.get(WORKBENCH)?.active) return false;
    try {
        const allow = game.settings.get(WORKBENCH, "autoRollDamageAllow");
        const forSpells = game.settings.get(WORKBENCH, "autoRollDamageForSpellAttack");
        if (!forSpells || allow === "none") return false;
        if (allow === "gm") return game.user.isGM;
        if (allow === "players") return !game.user.isGM;
        return true;
    } catch {
        return false;
    }
}

/**
 * Roll a spell attack's damage as a critical hit: the doubling is part of the roll and the card says
 * "Critical Hit", like a Strike's critical damage (the system itself always rolls spell damage as a hit).
 */
async function rollCriticalSpellDamage(spell, attackMessage) {
    const ctx = ctxOf(attackMessage);
    const target =
        (ctx?.target?.token ? fromUuidSync(ctx.target.token) : null) ??
        [...(game.user.targets ?? [])][0]?.document ??
        null;
    const result = await spell.getDamage?.({ target, skipDialog: true });
    if (!result?.template?.damage?.roll) return false;
    const { template, context } = result;
    const base = template.damage.roll;
    const critRule = game.settings.get("pf2e", "critRule");
    const roll = critRule === "doubledice" ? await base.alter(2, 0).evaluate() : (await base.evaluate()).alter(2, 0);
    roll.options = { ...(base.options ?? {}), ...(roll.options ?? {}), degreeOfSuccess: 3, critRule: critRule === "doubledice" ? "double-dice" : "double-damage" };

    const subtitle = game.i18n.localize("PF2E.Check.Result.Degree.Attack.criticalSuccess");
    let flavor = `<h4 class="action"><strong>${esc(spell.name)}</strong> <span class="subtitle">(${esc(subtitle)})</span></h4>`;
    try {
        flavor = await foundry.applications.handlebars.renderTemplate("systems/pf2e/templates/chat/action/header.hbs", {
            title: spell.name,
            outcome: "criticalSuccess",
            subtitle,
        });
    } catch {
        /* keep the simple header */
    }
    if (setting("applyAttackDamage")) flavor += `<div class="psaa-flavor"><em>${esc(t("Chat.AppliedNote"))}</em></div>`;
    const targetFlag = target?.actor ? { actor: target.actor.uuid, token: target.uuid } : null;
    const contextFlag = {
        type: "damage-roll",
        sourceType: "attack",
        actor: spell.actor?.id ?? null,
        token: attackMessage.token?.id ?? null,
        target: targetFlag,
        domains: context?.domains ?? [],
        options: Array.from(context?.options ?? []).sort(),
        contextualOptions: {},
        notes: [],
        secret: false,
        traits: context?.traits ?? [],
        skipDialog: true,
        outcome: "criticalSuccess",
        unadjustedOutcome: null,
    };
    await roll.toMessage(
        {
            speaker: ChatMessage.getSpeaker({ actor: spell.actor, token: attackMessage.token }),
            flavor,
            flags: {
                pf2e: { context: contextFlag, target: targetFlag, origin: spell.getOriginData(), modifiers: [], dice: [] },
                [MOD]: { critRolled: true },
            },
        },
        { messageMode: context?.messageMode },
    );
    return true;
}

/** Runs on the attacker's own client, so the roll uses their targets */
async function autoRollSpellDamage(message) {
    if (!setting("autoRollAttackDamage") || workbenchRollsSpellAttackDamage()) return;
    const ctx = ctxOf(message);
    if (ctx?.type !== "attack-roll") return;
    const spell = spellOf(message);
    if (!spell || Object.keys(spell.system?.damage ?? {}).length === 0) return;
    const hits = ["success", "criticalSuccess"].includes(ctx.outcome);
    if (!hits) {
        if (ctx.outcome !== "failure" || hasSave(spell)) return;
        const miss = attackPlan(spell, "failure");
        if (miss.main <= 0 && !miss.extras.length) return;
    }
    if (ctx.outcome === "criticalSuccess" && setting("showDoubledRolls")) {
        try {
            if (await rollCriticalSpellDamage(spell, message)) return;
        } catch (err) {
            warn("Could not roll the critical damage; rolling normal damage instead", err);
        }
    }
    await rollSpellDamageAt(spell, originOf(message)?.castRank ?? spell.rank);
}

/** Roll a spell's damage at a rank, as its card's damage button does */
async function rollSpellDamageAt(spell, castRank) {
    const el = document.createElement("div");
    el.dataset.castRank = String(castRank);
    await new Promise((resolve) => {
        el.addEventListener(
            "click",
            (event) => {
                Promise.resolve(spell.rollDamage(event)).then(resolve, (err) => {
                    warn("Could not roll spell damage", err);
                    resolve(null);
                });
            },
            { once: true },
        );
        el.dispatchEvent(new MouseEvent("click"));
    });
}

const saveDamageRolled = new Set();

/** The caster's client: every target of a save spell has its result, so its damage is rolled (by the setting) */
async function autoRollSaveDamage(group) {
    const mode = setting("autoRollSaveDamage");
    if (!mode || mode === "off" || !group?.isAuthor || !isSpellCastMessage(group)) return;
    const spell = spellOf(group);
    if (!spell || !hasSave(spell) || Object.keys(spell.system?.damage ?? {}).length === 0) return;
    const npc = !group.actor?.hasPlayerOwner;
    if (mode === "npc" && !npc) return;
    if (saveDamageRolled.has(group.id) || latestDamageFor(group)) return;
    if (group.flags?.[ENGINE]?.awaitingArea) return;
    const targets = targetsFor(group, group).filter((tok) => !shared().exemptFromSave?.(spell, tok.actor));
    if (!targets.length || !targets.every((tok) => saveFor(group, tok))) return;
    if (mode === "notPc" && targets.some((tok) => shared().isPlayerCreature?.(tok.actor) ?? tok.actor?.hasPlayerOwner)) return;
    saveDamageRolled.add(group.id);
    if (mode === "npcAsk" && !npc) {
        const yes = await foundry.applications.api.DialogV2.confirm({
            window: { title: t("SaveDamage.Title") },
            content: `<p>${esc(t("SaveDamage.Prompt", { spell: spell.name }))}</p>`,
            rejectClose: false,
            modal: false,
        }).catch(() => false);
        if (!yes) return;
    }
    await rollSpellDamageAt(spell, originOf(group)?.castRank ?? spell.rank);
}

/* -------------------------------------------- */
/*  Summoning                                   */
/* -------------------------------------------- */

const Q_SUMMON = `${MOD}.summon`;
const SUMMON_FOLDER = "Summoned Creatures";
const SUMMONS_ASSISTANT = "pf2e-summons-assistant";
/** The summon trait: highest creature level by spell rank */
const SUMMON_LEVELS = { 1: -1, 2: 1, 3: 2, 4: 3, 5: 5, 6: 7, 7: 9, 8: 11, 9: 13, 10: 15 };
const TRADITIONS = ["arcane", "divine", "occult", "primal"];
const SIZE_SQUARES = { tiny: 1, sm: 1, med: 1, lg: 2, huge: 3, grg: 4 };

function isSummonSpell(spell) {
    const traits = spell?.system?.traits?.value ?? [];
    return traits.includes("summon");
}

/** What a summon spell can bring in at this rank: required traits and level, or one specific creature */
function summonSpec(spell) {
    if (!isSummonSpell(spell)) return null;
    const html = rawDescription(spell);
    const intro = introOf(html);
    const introText = stripTags(intro);
    const rank = Math.clamp?.(spell.rank ?? 1, 1, 10) ?? Math.min(10, Math.max(1, spell.rank ?? 1));
    const maxLevel = SUMMON_LEVELS[rank] ?? -1;

    // "You summon a Phantasmal Minion": one specific creature
    const linked = intro.match(/@UUID\[(Compendium\.[^\]]+?\.Actor\.[^\]]+)\]/);
    let traits = [];
    const has = introText.match(/creatures? that (?:has|have) the ([\w\s,'-]+?) traits?\b/i);
    if (has) traits = has[1].split(/,|\bor\b|\band\b/i).map((s) => s.trim().toLowerCase()).filter(Boolean);
    const servitor = introText.match(/common ([\w\s,'-]+?) of level/i);
    if (!traits.length && servitor) {
        traits = servitor[1].split(/,|\bor\b/i).map((s) => s.trim().toLowerCase()).filter(Boolean);
    }
    if (!traits.length && linked) return { specific: linked[1], maxLevel, traits: [], rank };
    if (!traits.length) return null;
    return {
        traits,
        maxLevel,
        rank,
        traditionRestricted: /magical tradition trait/i.test(introText),
        tradition: spell.spellcasting?.tradition ?? null,
    };
}

let summonIndexCache = null;

function summonPackIds() {
    return String(setting("summonPacks") ?? "")
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
}

/** Creatures from the chosen compendiums (index only), earlier compendiums win when names repeat */
async function summonCandidates(spec) {
    if (!summonIndexCache) {
        const entries = [];
        for (const id of summonPackIds()) {
            const pack = game.packs.get(id);
            if (!pack || pack.documentName !== "Actor") continue;
            try {
                const index = await pack.getIndex({
                    fields: ["system.details.level.value", "system.traits.value", "system.traits.rarity", "system.traits.size.value"],
                });
                for (const e of index) {
                    if (e.type !== "npc") continue;
                    entries.push({
                        uuid: e.uuid ?? `Compendium.${pack.collection}.Actor.${e._id}`,
                        name: e.name,
                        img: e.img,
                        level: Number(e.system?.details?.level?.value ?? 0),
                        traits: e.system?.traits?.value ?? [],
                        rarity: e.system?.traits?.rarity ?? "common",
                        size: e.system?.traits?.size?.value ?? "med",
                        source: pack.metadata?.label ?? pack.title ?? id,
                    });
                }
            } catch (err) {
                warn(`Could not read ${id}`, err);
            }
        }
        summonIndexCache = entries;
    }
    const RARITIES = ["common", "uncommon", "rare", "unique"];
    const maxRarity = RARITIES.indexOf(setting("summonRarity") ?? "unique");
    const seen = new Set();
    const list = [];
    for (const c of summonIndexCache) {
        if (c.level > spec.maxLevel) continue;
        if (!spec.traits.some((t) => c.traits.includes(t))) continue;
        const rarityIndex = RARITIES.indexOf(c.rarity);
        if (rarityIndex < 0 || rarityIndex > maxRarity) continue;
        if (spec.traditionRestricted && spec.tradition) {
            const own = c.traits.filter((t) => TRADITIONS.includes(t));
            if (own.length && !own.includes(spec.tradition)) continue;
        }
        const key = c.name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        list.push(c);
    }
    return list.sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));
}

/** The caster picks a creature: a searchable list, highest level first */
async function pickCreature(spell, spec, candidates) {
    const rows = candidates
        .map(
            (c, i) => `<label class="psaa-summon-row" data-search="${esc(`${c.name} ${c.rarity} ${c.traits.join(" ")}`.toLowerCase())}">
                <input type="radio" name="creature" value="${esc(c.uuid)}" ${i === 0 ? "checked" : ""}>
                <img src="${esc(c.img)}" alt="">
                <span class="psaa-summon-name">${esc(c.name)}${c.rarity !== "common" ? ` <span class="psaa-rarity psaa-rarity-${esc(c.rarity)}">${esc(game.i18n.localize(CONFIG.PF2E?.rarityTraits?.[c.rarity] ?? c.rarity))}</span>` : ""}</span>
                <span class="psaa-summon-level">${esc(t("Summon.Level", { level: c.level }))}</span>
                <span class="psaa-summon-source">${esc(c.source)}</span>
            </label>`,
        )
        .join("");
    const content = `<div class="psaa-summon">
        <p>${t("Summon.Intro", { spell: esc(spell.name), traits: esc(spec.traits.join(", ")), level: spec.maxLevel })}</p>
        <input type="search" name="filter" placeholder="${esc(t("Summon.Search"))}" autocomplete="off">
        <div class="psaa-summon-list">${rows}</div>
    </div>`;
    const result = await foundry.applications.api.DialogV2.wait({
        window: { title: t("Summon.Title", { spell: spell.name }), icon: "fa-solid fa-paw" },
        classes: ["psaa-summon-dialog"],
        position: { width: 480 },
        content,
        buttons: [
            {
                action: "summon",
                label: t("Summon.Choose"),
                icon: "fa-solid fa-hand-sparkles",
                default: true,
                callback: (_event, button) => button.form?.elements?.creature?.value ?? null,
            },
            { action: "cancel", label: t("Summon.Cancel"), icon: "fa-solid fa-xmark", callback: () => null },
        ],
        rejectClose: false,
        render: (event, dialog) => {
            const root = (dialog ?? event?.target)?.element;
            const input = root?.querySelector?.('input[name="filter"]');
            input?.addEventListener("input", () => {
                const q = input.value.trim().toLowerCase();
                for (const row of root.querySelectorAll(".psaa-summon-row")) {
                    row.hidden = !!q && !row.dataset.search.includes(q);
                }
            });
        },
    });
    return typeof result === "string" && result ? result : null;
}

/** The caster clicks the map where the creature should appear (Escape or right-click cancels) */
function pickLocation({ img, squares = 1 }) {
    if (!canvas?.ready) return Promise.resolve(null);
    ui.notifications.info(t("Summon.Place"));
    return new Promise((resolve) => {
        const size = canvas.grid.size * squares;
        let preview = null;
        try {
            preview = globalThis.PIXI?.Sprite?.from?.(img) ?? null;
            if (preview) {
                preview.width = size;
                preview.height = size;
                preview.alpha = 0.6;
                (canvas.interface ?? canvas.stage).addChild(preview);
            }
        } catch {
            preview = null;
        }
        const snap = () => {
            const p = canvas.mousePosition ?? { x: 0, y: 0 };
            const topLeft = { x: p.x - size / 2, y: p.y - size / 2 };
            try {
                return canvas.grid.getSnappedPoint(topLeft, { mode: CONST.GRID_SNAPPING_MODES.TOP_LEFT_VERTEX });
            } catch {
                return topLeft;
            }
        };
        const move = () => {
            if (!preview) return;
            const p = snap();
            preview.position.set(p.x, p.y);
        };
        const finish = (value) => {
            canvas.stage.off("pointermove", move);
            canvas.stage.off("pointerdown", down);
            document.removeEventListener("keydown", key, true);
            try {
                preview?.destroy?.();
            } catch {
                /* ignore */
            }
            resolve(value);
        };
        const down = (event) => {
            if (event?.button === 2) finish(null);
            else finish(snap());
        };
        const key = (event) => {
            if (event.key === "Escape") finish(null);
        };
        canvas.stage.on("pointermove", move);
        canvas.stage.on("pointerdown", down);
        document.addEventListener("keydown", key, true);
    });
}

/** Caster's client: after casting a summon spell, pick the creature, place it, ask the GM to create it */
async function onSummonCast(message) {
    if (!setting("summonAutomation")) return;
    if (setting("summonDefer") && game.modules.get(SUMMONS_ASSISTANT)?.active) return;
    const spell = spellOf(message);
    const spec = summonSpec(spell);
    if (!spec) return;

    let uuid = spec.specific ?? null;
    let img = null;
    let squares = 1;
    if (!uuid) {
        const candidates = await summonCandidates(spec);
        if (!candidates.length) {
            ui.notifications.warn(t("Summon.None", { spell: spell.name }));
            return;
        }
        uuid = await pickCreature(spell, spec, candidates);
        if (!uuid) return;
        const chosen = candidates.find((c) => c.uuid === uuid);
        img = chosen?.img;
        squares = SIZE_SQUARES[chosen?.size] ?? 1;
    } else {
        const doc = fromUuidSync(uuid);
        img = doc?.img ?? null;
        squares = SIZE_SQUARES[doc?.system?.traits?.size?.value] ?? 1;
    }

    const point = await pickLocation({ img, squares });
    if (!point) return;
    const data = {
        uuid,
        sceneId: canvas.scene?.id,
        x: point.x,
        y: point.y,
        casterUuid: message.actor?.uuid ?? spell.actor?.uuid,
        casterTokenUuid: message.token?.uuid ?? null,
        userId: game.user.id,
        spellUuid: spell.uuid,
        spellName: spell.name,
        spellImg: spell.img,
        duration: spellDurationOf(spell),
    };
    const gm = game.users.activeGM;
    if (!gm) {
        ui.notifications.warn(t("Summon.NeedGM"));
        return;
    }
    try {
        if (gm.isSelf) await handleSummonQuery(data);
        else await gm.query(Q_SUMMON, data, { timeout: 30_000 });
    } catch (err) {
        warn("Summoning failed", err);
        ui.notifications.error(t("Summon.Failed"));
    }
}

async function summonFolder() {
    const existing = game.folders.find((f) => f.type === "Actor" && f.name === SUMMON_FOLDER);
    if (existing) return existing;
    return foundry.documents.Folder.implementation.create({ name: SUMMON_FOLDER, type: "Actor" });
}

/** GM's client: create (or reuse) the actor, give the player ownership, place the token, mark it as summoned */
async function handleSummonQuery(data) {
    if (!game.user.isGM) return false;
    const caster = data.casterUuid ? await fromUuid(data.casterUuid) : null;
    const user = game.users.get(data.userId);
    if (!caster || !user || !caster.testUserPermission(user, "OWNER")) return false;
    const scene = game.scenes.get(data.sceneId);
    if (!scene) return false;
    const source = await fromUuid(data.uuid);
    if (!source || source.documentName !== "Actor") return false;

    const folder = await summonFolder();
    let actor = game.actors.find((a) => a._stats?.compendiumSource === data.uuid && a.folder?.id === folder?.id);
    if (!actor) {
        const pack = game.packs.get(source.pack);
        actor = pack
            ? await game.actors.importFromCompendium(pack, source.id, { folder: folder?.id })
            : await Actor.implementation.create({ ...source.toObject(), folder: folder?.id });
    }
    if (!actor) return false;

    const owners = game.users.filter((u) => !u.isGM && caster.testUserPermission(u, "OWNER")).map((u) => u.id);
    const ownership = { ...(actor.ownership ?? {}) };
    let changed = false;
    for (const id of owners) {
        if (ownership[id] !== 3) {
            ownership[id] = 3;
            changed = true;
        }
    }
    if (changed) await actor.update({ ownership });

    const casterToken = data.casterTokenUuid ? await fromUuid(data.casterTokenUuid) : null;
    const tokenDoc = await actor.getTokenDocument({
        x: data.x,
        y: data.y,
        actorLink: false,
        disposition: casterToken?.disposition ?? CONST.TOKEN_DISPOSITIONS?.FRIENDLY ?? 1,
    });
    const [token] = await scene.createEmbeddedDocuments("Token", [tokenDoc.toObject()]);
    if (!token) return false;

    const summoned = token.actor;
    if (summoned) {
        const traits = new Set(summoned.system?.traits?.value ?? []);
        traits.add("minion");
        traits.add("summoned");
        try {
            await summoned.update({ "system.traits.value": [...traits] });
        } catch (err) {
            log("Could not add the minion trait:", err?.message);
        }
        await summoned.createEmbeddedDocuments("Item", [
            {
                type: "effect",
                name: t("Summon.EffectName", { spell: data.spellName }),
                img: data.spellImg || "icons/svg/aura.svg",
                system: {
                    slug: `${MOD}-summoned`,
                    description: { value: `<p>${esc(t("Summon.EffectText", { spell: data.spellName, caster: caster.name }))}</p>` },
                    duration: data.duration ?? { value: 1, unit: "minutes", expiry: "turn-start", sustained: false },
                    tokenIcon: { show: true },
                    rules: [],
                    context: {
                        origin: { actor: caster.uuid, token: casterToken?.uuid ?? null, item: data.spellUuid ?? null, spellcasting: null, rollOptions: [] },
                        target: { actor: summoned.uuid, token: token.uuid },
                        roll: null,
                    },
                },
                flags: { [MOD]: { summon: { tokenUuid: token.uuid } } },
            },
        ]);
    }
    try {
        await ChatMessage.create({
            speaker: ChatMessage.getSpeaker({ actor: caster, token: casterToken }),
            content: `<div class="psaa-chat"><p>${t("Chat.Summoned", { caster: esc(caster.name), creature: esc(token.name), spell: esc(data.spellName) })}</p></div>`,
        });
    } catch {
        /* ignore */
    }
    return true;
}

/** When the "summoned" effect ends (expires or is deleted), the creature goes away */
async function onSummonEffectDeleted(item) {
    const tokenUuid = item?.flags?.[MOD]?.summon?.tokenUuid;
    if (!tokenUuid || !isActiveGM()) return;
    const token = fromUuidSync(tokenUuid);
    if (token && token.parent?.tokens?.has?.(token.id)) {
        try {
            await token.delete({ [MOD]: { expired: true } });
        } catch (err) {
            log("Could not remove the summoned creature:", err?.message);
        }
    }
}

/* -------------------------------------------- */
/*  Lucky Number                                */
/* -------------------------------------------- */

const LUCKY = {
    spell: "rDDYGY2ekZ1yVv7q",
    effect: "Compendium.pf2e.spell-effects.Item.fvIlSZPwojixVvyZ",
    action: "kUME7DMhhHH6eIiH",
};

function isLuckyNumber(spell) {
    const slug = spell?.slug ?? game.pf2e?.system?.sluggify?.(spell?.name ?? "");
    return slug === "lucky-number" || (spell?.sourceId ?? "").endsWith(LUCKY.spell);
}

function luckyEffect(actor) {
    return (actor?.itemTypes?.effect ?? []).find((e) => typeof e.flags?.[MOD]?.luckyNumber === "number") ??
        (actor?.itemTypes?.effect ?? []).find((e) => e.sourceId === LUCKY.effect) ?? null;
}

/** Caster's client: roll the lucky number and put the spell effect on with it */
async function onLuckyNumberCast(message) {
    const spell = spellOf(message);
    const actor = message.actor ?? spell?.actor;
    if (!setting("luckyNumber") || !isLuckyNumber(spell) || !actor?.isOwner) return;
    if ((actor.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.luckyImmune)) {
        ui.notifications?.warn(t("Lucky.Immune", { name: actor.name }));
        return;
    }
    const roll = await new Roll("1d10").evaluate();
    const number = roll.total;
    await roll.toMessage(
        { speaker: ChatMessage.getSpeaker({ actor }), flavor: t("Lucky.Rolled", { name: esc(actor.name) }), flags: { [MOD]: { display: true } } },
        { messageMode: "gm", rollMode: "gmroll" },
    );
    const old = (actor.itemTypes?.effect ?? []).filter((e) => e.sourceId === LUCKY.effect || typeof e.flags?.[MOD]?.luckyNumber === "number");
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
    const doc = await fromUuid(LUCKY.effect).catch(() => null);
    const source = doc?.toObject?.() ?? { type: "effect", name: "Spell Effect: Lucky Number", img: spell.img, system: { rules: [], duration: { value: -1, unit: "unlimited", expiry: null, sustained: false } } };
    // The number shows once, as the effect's badge (the name stays the spell effect's own)
    source.system.badge = { type: "counter", value: number, min: number, max: number, labels: null };
    source.system.context = { origin: { actor: actor.uuid, token: message.token?.uuid ?? null, item: spell.uuid, spellcasting: null, rollOptions: [] }, target: { actor: actor.uuid, token: message.token?.uuid ?? null }, roll: null };
    source.flags = { ...(source.flags ?? {}), [MOD]: { luckyNumber: number } };
    foundry.utils.setProperty(source, "_stats.compendiumSource", LUCKY.effect);
    await actor.createEmbeddedDocuments("Item", [source]);
}

/* -------------------------------------------- */
/*  Target Helpers (read only: General Automation writes the saves) */
/* -------------------------------------------- */

function targetHelperOn(...args) {
    return shared().targetHelperOn(...args);
}

/* Reyzor's PF2e Target Helper (a separate module from Toolbelt's) */
const RTH = "pf2e-target-helper";

function rthOn(...args) {
    return shared().rthOn(...args);
}

function rthSetting(...args) {
    return shared().rthSetting(...args);
}

/** Its save rows on a card: { tokenId: { outcome, isNPC, … } } */
function rthRows(...args) {
    return shared().rthRows(...args);
}

/** Its outcome as one of DEGREES */
function rthOutcome(...args) {
    return shared().rthOutcome(...args);
}

/** Either Target Helper (Toolbelt's or Reyzor's) is on */
function anyTargetHelper() {
    return targetHelperOn() || rthOn();
}

/** Target Helper already shows the damage on its card, per target: don't post a second copy */
function deferDamageCards() {
    return setting("deferToTargetHelper") && anyTargetHelper();
}

async function warnTargetHelperDamage() {
    if (!game.user.isGM || !rthOn() || setting("rthWarned")) return;
    const mode = rthSetting("autoApplyDamage");
    if (!mode || mode === "no") return;
    const DialogV2 = foundry.applications?.api?.DialogV2;
    const turnOff = await DialogV2?.confirm({
        window: { title: t("Rth.Title") },
        content: `<p>${t("Rth.Content")}</p>`,
        yes: { label: t("Rth.TurnOff"), default: true },
        no: { label: t("Rth.Leave") },
        rejectClose: false,
    }).catch(() => false);
    if (turnOff) await game.settings.set(RTH, "autoApplyDamage", "no").catch((err) => warn("Could not change PF2e Target Helper's setting", err));
    await game.settings.set(MOD, "rthWarned", true).catch(() => null);
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

/* -------------------------------------------- */
/*  Spells without a save or attack (Haste…)    */
/* -------------------------------------------- */

/**
 * The spell effects a spell's text links (Haste → "Spell Effect: Haste"), outside its Heightened entries.
 * Only effects: conditions named in such text describe what the effect does (Haste's quickened comes from its effect).
 */
function linkedSpellEffects(spell) {
    const html = rawDescription(spell);
    const paragraphs = html.split(/(?=<p>|<hr\s*\/?>)/i).filter((p) => !/^<p>\s*<strong>\s*Heightened/i.test(p));
    const uuids = [];
    for (const m of paragraphs.join("").matchAll(/@UUID\[([^\]]+)\]/g)) {
        if (/conditionitems/i.test(m[1])) continue;
        if (!uuids.includes(m[1])) uuids.push(m[1]);
    }
    return uuids;
}

/** No save, no attack, and no check of its own (those wait for their roll) */
function hasNoDefense(spell) {
    const defense = spell?.system?.defense;
    if (defense?.save?.statistic || defense?.passive?.statistic) return false;
    if ((spell.system?.traits?.value ?? []).includes("attack")) return false;
    const text = rawDescription(spell);
    if (/\bspell attack\b/i.test(text)) return false;
    // a save the target rolls from the text, or a check of the caster's that decides the effect: they wait for their roll
    if (inlineTargetRolls(spell)) return false;
    if (ownCheckOf(spell)?.gated) return false;
    return true;
}

/** Inline checks in a spell's main text (not its Heightened entries) */
function inlineChecks(spell) {
    const html = rawDescription(spell).split(/(?=<p>|<hr\s*\/?>)/i).filter((p) => !/^<p>\s*<strong>\s*Heightened/i.test(p)).join("");
    return [...html.matchAll(/@Check\[([^\]]+)\]/g)].map((m) => {
        const parts = m[1].split("|");
        const opts = Object.fromEntries(parts.slice(1).map((p) => p.split(":")).map(([k, ...v]) => [k, v.join(":")]));
        return { statistic: parts[0].replace(/^type:/, ""), ...opts };
    }).filter((c) => c.statistic !== "flat");
}

/** A save or check the spell's targets roll from its text (Swarm Form, Web…) */
function inlineTargetRolls(spell) {
    return inlineChecks(spell).some((c) => ["fortitude", "reflex", "will"].includes(c.statistic) || c.rollerRole === "target");
}

/**
 * A check the caster makes as part of the spell (Ki Cutting Sight's Perception check, Fortissimo Composition's
 * Performance check). "Gated" when the spell's effect depends on it: a result section, or "if you succeed".
 * Not gated (Flashy Disappearance's Hide, Wind Jump's Acrobatics): the effect comes with the cast.
 */
function ownCheckOf(spell) {
    const check = inlineChecks(spell).find((c) => !["fortitude", "reflex", "will"].includes(c.statistic) && c.rollerRole !== "target");
    if (!check) return null;
    const text = stripTags(rawDescription(spell));
    const sections = parseSections(rawDescription(spell));
    const hasResults = !!(sections.success || sections.criticalSuccess) && /<strong>\s*(?:Critical Success|Success)\b/i.test(rawDescription(spell));
    const gated = hasResults || /\b(?:if you succeed|on a success|if the check succeeds|if you critically succeed)\b/i.test(text);
    return { ...check, gated };
}

/** "You" spells (no target line, or "you"): the effect is always the caster's */
function targetsOnlyCaster(spell, castRank = null) {
    let target = String(spell?.system?.target?.value ?? "").trim();
    // a heightened version can have targets (Darkvision at 3rd rank: 1 willing creature)
    const levels = spell?.system?.heightening?.levels ?? {};
    for (const [rank, data] of Object.entries(levels)) {
        if (castRank && Number(rank) <= castRank && data?.target?.value) target = String(data.target.value).trim();
    }
    return !target || /^you\b/i.test(target);
}

/**
 * A condition the spell gives its target, when it links no spell effect: "It becomes concealed" (Blur), "rendering
 * it invisible" (Invisibility), "the target is quickened" (Time Skip). Only targeted spells, only the first condition
 * the target is said to get, and not when the sentence only describes something ("while…", "if…", "no longer…").
 */
const GRANT_BEFORE = /\b(?:becomes?|gains?(?:\s+the)?|is|are|rendering\s+(?:it|them)|renders?\s+(?:it|them)|making\s+(?:it|them)|makes?\s+(?:it|them))\s+(?:now\s+)?$/i;
const GRANT_NEGATED = /\b(?:no longer|not|n't|remove|reduc\w*|ends?|instead|counteract|attempt|cannot|while|if|when|unless|immune|until|would|as if|treated|lower|whenever|each time|any|loses?|adjacent|creatures)\b/i;
const GRANT_SUBJECT = /\b(?:target|targets|it|they|them)\b/i;
function grantedCondition(spell) {
    const target = String(spell?.system?.target?.value ?? "").trim();
    if (!target || /^you\b/i.test(target) || /\b(?:object|item|container|weapon|armor|corpse|portal|wall|dead)\b/i.test(target)) return null;
    const time = String(spell.system?.time?.value ?? "").toLowerCase();
    if (/reaction|free/.test(time) || /varies/i.test(String(spell.system?.duration?.value ?? ""))) return null;
    const html = rawDescription(spell);
    if (/<strong>\s*(?:Critical Success|Success|Failure|Critical Failure)/i.test(html)) return null;
    // options to choose from (The Four Hunters): which one isn't known
    if (/\bchoose\b/i.test(html.replace(/<[^>]+>/g, " "))) return null;
    const main = html.split(/(?=<p>|<hr\s*\/?>)/i).filter((p) => !/^<p>\s*<strong>\s*Heightened/i.test(p)).join("");
    const text = main.replace(/<[^>]+>/g, " ");
    for (const m of text.matchAll(/@UUID\[([^\]]*conditionitems\.Item\.[^\]]+)\](?:\{([^}]*)\})?/g)) {
        const before = text.slice(0, m.index).split(/(?<=[.!?])\s/).pop();
        const after = text.slice(m.index + m[0].length).split(/[.!?;](?:\s|$)/)[0];
        if (!GRANT_BEFORE.test(before) || !GRANT_SUBJECT.test(before)) continue;
        if (GRANT_NEGATED.test(before) || GRANT_NEGATED.test(after)) continue;
        const value = Number((m[2] ?? "").match(/(\d+)\s*$/)?.[1]) || null;
        return { uuid: m[1], value };
    }
    return null;
}

function spellSlug(spell) {
    return spell?.slug ?? spell?.system?.slug ?? String(spell?.name ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** How long a spell's own effect lasts */
function ownEffectDuration(spell) {
    const text = String(spell?.system?.duration?.value ?? "").toLowerCase();
    if (/until the end of your next turn/.test(text)) return { value: 1, unit: "rounds", expiry: "turn-end", sustained: false };
    if (/until the start of your next turn/.test(text)) return { value: 1, unit: "rounds", expiry: "turn-start", sustained: false };
    const fromSpell = spellDurationOf(spell);
    if (fromSpell) return { ...fromSpell, sustained: !!spell.system?.duration?.sustained };
    return { value: -1, unit: "unlimited", expiry: null, sustained: !!spell.system?.duration?.sustained };
}

/** An effect for the spell that grants its condition (it goes when the spell's duration is up) */
async function conditionEffectFor(spell, granted) {
    let condition = null;
    try {
        condition = await fromUuid(granted.uuid);
    } catch {
        condition = null;
    }
    if (condition?.type !== "condition") return null;
    const rule = { key: "GrantItem", uuid: condition.uuid };
    if (granted.value) rule.alterations = [{ mode: "override", property: "badge-value", value: granted.value }];
    const label = granted.value ? `${condition.name} ${granted.value}` : condition.name;
    const source = {
        type: "effect",
        name: t("Chat.SpellEffectName", { spell: spell.name }),
        img: spell.img,
        system: {
            slug: `${MOD}-spell-${spellSlug(spell)}`,
            description: { value: `<p>${esc(spell.name)}: ${esc(label)}.</p>` },
            duration: ownEffectDuration(spell),
            tokenIcon: { show: true },
            rules: [rule],
        },
        flags: { [MOD]: { spellCondition: spellSlug(spell) } },
    };
    return { uuid: null, name: source.name, toObject: () => foundry.utils.deepClone(source), matches: (e) => e.flags?.[MOD]?.spellCondition === spellSlug(spell) };
}

/** An effect that spreads itself (an Aura rule on the caster: Bless, Benediction, Protective Wards) */
function isAuraEffect(doc) {
    const rules = doc?.system?.rules ?? doc?.toObject?.()?.system?.rules ?? [];
    return /^Aura:/i.test(doc?.name ?? "") || rules.some((r) => r?.key === "Aura");
}

/** "You and your allies…", "Your allies in the area…": which creatures in an area a buff is for */
function allyWording(spell) {
    const text = stripTags(rawDescription(spell));
    const self = /\b(?:you and (?:your |all )?allies|yourself and (?:your )?allies|you and each ally|you and all allies|you and your allies|safeguarding you and your allies)\b/i.test(text);
    const allies = self || /\b(?:your allies|allies in the area|allies within|each ally|all allies|nearby allies|allies who)\b/i.test(text);
    return { allies, self };
}

function isAllyOfCaster(caster, actor) {
    if (!caster || !actor) return false;
    if (actor === caster) return true;
    if (typeof caster.isAllyOf === "function") return caster.isAllyOf(actor);
    return !!caster.alliance && caster.alliance === actor.alliance;
}

const Q_BUFF = `${MOD}.buffChoice`;

/** The caster's player (the GM without one): which of the spell's effects? */
async function chooseEffect(caster, spell, effects) {
    const user = game.users.find((u) => u.active && !u.isGM && caster?.testUserPermission?.(u, "OWNER")) ?? game.user;
    const data = { spell: spell.name, options: effects.map((e) => e.name) };
    try {
        const answer = user.isSelf ? await handleBuffChoice(data) : await user.query(Q_BUFF, data, { timeout: 120_000 });
        return Number.isInteger(answer) ? effects[answer] ?? null : null;
    } catch {
        return null;
    }
}

async function handleBuffChoice({ spell, options, question = null }) {
    const buttons = options.map((label, i) => ({ action: `e${i}`, label, default: i === 0, callback: () => i }));
    buttons.push({ action: "none", label: t(question ? "Buff.Cancel" : "Buff.None"), callback: () => null });
    return foundry.applications.api.DialogV2.wait({
        window: { title: t("Buff.Title", { spell }) },
        content: `<p>${esc(question ?? t("Buff.Ask", { spell }))}</p>`,
        buttons,
        rejectClose: false,
        modal: false,
    }).catch(() => null);
}

/**
 * GM: a spell with no save and no attack was cast (or its area was placed): its effects go where they belong.
 * - Targeted spells: the linked spell effect (or the condition it gives) goes on the targets; on the caster with none.
 * - Effects that spread themselves (Bless, Benediction…): on the caster.
 * - Area buffs for allies (Courageous Anthem, Triple Time…): on the allies in the area (and you, when it says so).
 * - A spell that links several effects to choose from (Dinosaur Form, Darkvision's 24-hour version): the caster picks.
 */
async function onBuffCast(message) {
    if (!setting("buffEffects") || setting("conditions") === "off") return;
    const spell = spellOf(message);
    if (!spell || !hasNoDefense(spell) || isSummonSpell(spell) || isLuckyNumber(spell) || spell.system?.ritual) return;
    // handled by their own code: the effect only for the right kind of target
    if (setting("touchSpells") !== false && ["lay-on-hands", "touch-of-the-void"].includes(spellSlug(spell))) return;
    if (message.flags?.[MOD]?.buffDone) return;
    const area = spell.system?.area?.type ? spell.system.area : null;
    let effects = [];
    for (const uuid of linkedSpellEffects(spell)) {
        let doc = null;
        try {
            doc = await fromUuid(uuid);
        } catch {
            doc = null;
        }
        // "Effect: Shield Immunity" and the like come later, from using the spell's benefit
        if (doc?.type === "effect" && !/\bimmunity\b/i.test(doc.name ?? "")) effects.push(doc);
    }
    // No spell effect to give: the condition it gives its target (Blur, Invisibility)
    if (!effects.length && !area) {
        const granted = grantedCondition(spell);
        const made = granted ? await conditionEffectFor(spell, granted) : null;
        if (made) effects.push(made);
    }
    if (!effects.length) return;

    const caster = message.actor ?? spell.actor ?? null;
    const casterToken = message.token ?? caster?.getActiveTokens?.(false, true)?.[0]?.document ?? caster?.getActiveTokens?.(false, true)?.[0] ?? null;
    let recipients = [];
    let onCaster = false;
    const auras = effects.filter(isAuraEffect);
    if (area) {
        if (auras.length) {
            // spreads itself from the caster
            effects = auras;
            recipients = casterToken ? [casterToken] : [];
        } else {
            const wording = allyWording(spell);
            if (!wording.allies) return; // an area that isn't a buff for allies: left to the table
            if (message.flags?.[ENGINE]?.awaitingArea) return; // wait for it to be placed
            recipients = targetsFor(message, message).filter((tok) => tok.actor && isAllyOfCaster(caster, tok.actor) && (wording.self || tok.actor !== caster));
            if (wording.self && casterToken && !recipients.some((tok) => tok.actor === caster)) recipients.unshift(casterToken);
        }
    } else {
        const rank = Number(originOf(message)?.castRank ?? spell.rank ?? 1) || 1;
        recipients = targetsOnlyCaster(spell, rank) ? [] : targetsFor(message, message);
        if (!recipients.length && casterToken?.actor) {
            recipients = [casterToken];
            onCaster = !targetsOnlyCaster(spell, rank);
        }
    }
    if (!recipients.length) return;
    await message.update({ [`flags.${MOD}.buffDone`]: true }).catch(() => {});
    // several to choose from: the caster picks one
    if (effects.length > 1 && !auras.length) {
        const picked = await chooseEffect(caster, spell, effects);
        if (!picked) return;
        effects = [picked];
    }
    // An effect that marks its target (Vision of Weakness, Celestial Brand, True Target) is the caster's own:
    // it goes on the caster, marking the creature targeted
    const marks = (doc) => (doc.system?.rules ?? doc.toObject?.()?.system?.rules ?? []).some((r) => r?.key === "TokenMark");
    let markTarget = null;
    if (!area && effects.some(marks) && casterToken?.actor) {
        markTarget = recipients.find((tok) => tok.actor !== caster) ?? null;
        recipients = [casterToken];
        onCaster = false;
    }
    const castRank = Number(originOf(message)?.castRank ?? spell.rank ?? 1) || 1;
    const extras = {};
    const { duration: compositionDuration } = await compositionExtras(spell, caster, effects, recipients, extras);
    const names = [];
    for (const token of recipients) {
        const actor = token.actor;
        if (!actor) continue;
        for (const doc of effects) {
            try {
                // casting it again refreshes it
                const same = (e) => (doc.matches ? doc.matches(e) : e.sourceId === doc.uuid);
                const old = (actor.itemTypes?.effect ?? []).filter((e) => same(e) && (!caster || e.system?.context?.origin?.actor === caster.uuid));
                if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
                const source = doc.toObject();
                source.system.context = effectContext(caster, casterToken, spell, actor, token);
                if (source.system.context) {
                    source.system.context.origin.castRank = castRank;
                    source.system.context.origin.rollOptions = [`origin:item:rank:${castRank}`];
                }
                // heightened effects read the rank from the effect's level
                foundry.utils.setProperty(source, "system.level.value", castRank);
                if (markTarget) for (const rule of source.system?.rules ?? []) if (rule.key === "TokenMark") rule.uuid = markTarget.uuid;
                if (compositionDuration) source.system.duration = { ...compositionDuration };
                if (doc.uuid) foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
                await actor.createEmbeddedDocuments("Item", [source]);
            } catch (err) {
                warn(`Could not apply ${doc.name} to ${actor.name}`, err);
            }
        }
        if (extras.extra) {
            await giveSpellEffect(extras.extra.doc, { actor, token, caster, casterToken, spell, castRank, selections: extras.extra.selections }).catch((err) => warn("Fortissimo Composition", err));
        }
        names.push(token.name ?? actor.name);
    }
    if (!names.length) return;
    if (extras.extra) effects = [...effects, extras.extra.doc];
    try {
        await ChatMessage.create({
            speaker: message.speaker,
            content: `<div class="psaa-chat"><p>${t(onCaster ? "Chat.BuffSelf" : "Chat.Buff", { spell: esc(spell.name), effects: effects.map((e) => esc(e.name)).join(", "), targets: names.map(esc).join(", ") })}</p></div>`,
            whisper: onCaster ? game.users.filter((u) => u.isGM || caster?.testUserPermission?.(u, "OWNER")).map((u) => u.id) : [],
            flags: { [MOD]: { display: true } },
        });
    } catch (err) {
        log("Could not post the note:", err?.message);
    }
}

/* -------------------------------------------- */
/*  Healing spells (Heal, Harm, Soothe…)        */
/* -------------------------------------------- */

/**
 * Does this spell heal this creature (rather than harm it)? Heal's vitality heals the living and harms undead (and
 * creatures with void healing); Harm's void is the other way round; plain healing (Soothe) heals anyone.
 * Constructs are neither healed nor harmed by vitality or void.
 */
function healingOf(spell, actor) {
    const parts = Object.values(spell?.system?.damage ?? {});
    // kinds is a Set on a prepared spell (an array in its source)
    const kindsOf = (p) => new Set(p?.kinds ?? []);
    const healing = parts.filter((p) => kindsOf(p).has("healing"));
    if (!healing.length || !actor) return null;
    if (!parts.some((p) => kindsOf(p).has("damage"))) return "heal";
    const mode = actor.modeOfBeing ?? (actor.traits?.has?.("undead") ? "undead" : actor.traits?.has?.("construct") ? "construct" : "living");
    const voidHealing = mode === "undead" || !!(actor.system?.attributes?.hp?.negativeHealing ?? actor.attributes?.hp?.negativeHealing);
    const types = healing.map((p) => p.type);
    if (types.includes("vitality")) return voidHealing ? "harm" : mode === "construct" || mode === "object" ? "none" : "heal";
    if (types.includes("void")) return voidHealing ? "heal" : mode === "construct" || mode === "object" ? "none" : "harm";
    return "heal";
}

/** GM: a healing spell's roll heals the targets it heals (the others make their save as usual) */
async function applySpellHealing(damageMessage, group, token) {
    const spell = spellOf(group) ?? spellOf(damageMessage);
    if (!setting("applySaveDamage") || healingOf(spell, token.actor) !== "heal") return false;
    if (isDone(group, `heal-${damageMessage.id}-${token.id}`) || toolbeltApplied(damageMessage, token)) return true;
    await markDone(group, `heal-${damageMessage.id}-${token.id}`);
    const amount = Number(damageMessage.rolls?.[0]?.total) || 0;
    if (amount > 0) await token.actor.applyDamage({ damage: -amount, token, rollOptions: new Set(["item:trait:healing", ...(spell?.system?.traits?.value ?? []).map((tr) => `item:trait:${tr}`)]) });
    await markToolbeltApplied(damageMessage, token);
    return true;
}

/* -------------------------------------------- */
/*  Spells whose effect waits for a check        */
/* -------------------------------------------- */

const GEN_API = () => (game.modules.get(ENGINE)?.active ? game.modules.get(ENGINE)?.api ?? null : null);
const checkLedger = new Map();
const DEGREE_KEYS = ["criticalFailure", "failure", "success", "criticalSuccess"];

/** Ask the caster's player (the GM without one) to pick one of some options; resolves to the index or null */
async function askCaster(caster, title, question, options) {
    const user = game.users.find((u) => u.active && !u.isGM && caster?.testUserPermission?.(u, "OWNER")) ?? game.user;
    const data = { spell: title, question, options };
    try {
        const answer = user.isSelf ? await handleBuffChoice(data) : await user.query(Q_BUFF, data, { timeout: 120_000 });
        return Number.isInteger(answer) ? answer : null;
    } catch {
        return null;
    }
}

async function refundFocus(caster) {
    const focus = caster?.system?.resources?.focus;
    if (!focus || (focus.value ?? 0) >= (focus.max ?? 0)) return false;
    await caster.update({ "system.resources.focus.value": focus.value + 1 });
    return true;
}

async function linkedEffectDocs(spell) {
    const out = [];
    for (const uuid of linkedSpellEffects(spell)) {
        let doc = null;
        try {
            doc = await fromUuid(uuid);
        } catch {
            doc = null;
        }
        if (doc?.type === "effect" && !/\bimmunity\b/i.test(doc.name ?? "")) out.push(doc);
    }
    return out;
}

/** Put an effect on a creature for a spell (with the caster, rank and any choices already made) */
async function giveSpellEffect(doc, { actor, token, caster, casterToken, spell, castRank, selections = {} }) {
    const old = (actor.itemTypes?.effect ?? []).filter((e) => e.sourceId === doc.uuid && (!caster || e.system?.context?.origin?.actor === caster.uuid));
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
    const source = doc.toObject();
    source.system.context = effectContext(caster, casterToken, spell, actor, token);
    if (source.system.context) {
        source.system.context.origin.castRank = castRank;
        source.system.context.origin.rollOptions = [`origin:item:rank:${castRank}`];
    }
    foundry.utils.setProperty(source, "system.level.value", castRank);
    for (const rule of source.system?.rules ?? []) if (rule.key === "ChoiceSet" && rule.flag && rule.flag in selections) rule.selection = selections[rule.flag];
    if (doc.uuid) foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
    const [created] = (await actor.createEmbeddedDocuments("Item", [source])) ?? [];
    return created ?? null;
}

/* -------------------------------------------- */
/*  Special spells (from the spell audit)       */
/* -------------------------------------------- */

const castRankOf = (message, spell) => Number(originOf(message)?.castRank ?? spell?.rank ?? spell?.system?.level?.value ?? 1) || 1;
const isUndeadActor = (actor) => (actor?.modeOfBeing ?? null) === "undead" || !!actor?.traits?.has?.("undead") || (actor?.system?.traits?.value ?? []).includes("undead");
const spellDC = (spell, caster) => spell?.spellcasting?.statistic?.dc?.value ?? caster?.system?.attributes?.spellDC?.value ?? caster?.attributes?.spellDC?.value ?? caster?.system?.attributes?.classDC?.value ?? null;
const BASIC = { criticalSuccess: 0, success: 0.5, failure: 1, criticalFailure: 2 };

/** A damage card for a spell whose damage is only in its text, tied to the cast so the save pipeline applies it */
async function postSpellDamage(message, spell, caster, formula, label = null) {
    const RollClass = damageRollClass();
    if (!RollClass) return null;
    const roll = await new RollClass(formula, spell.getRollData?.() ?? {}).evaluate();
    const flags = {
        pf2e: {
            origin: originOf(message) ?? null,
            context: { type: "damage-roll", sourceType: "save", actor: caster?.id ?? null, token: message.speaker?.token ?? null, target: null, domains: [], options: [], traits: spell.system?.traits?.value ?? [], skipDialog: true },
        },
        [MOD]: { textDamage: true },
    };
    return roll.toMessage({ speaker: message.speaker, flavor: `<h4 class="action"><strong>${esc(spell.name)}</strong>${label ? ` <span class="subtitle">(${esc(label)})</span>` : ""}</h4>`, flags }).catch((err) => warn(`${spell.name} damage`, err));
}

/** Ask the GM (local) to pick from options; null when no GM client or no choice */
async function askGM(title, question, options) {
    if (!game.user.isGM) return null;
    try {
        const answer = await handleBuffChoice({ spell: title, question, options });
        return Number.isInteger(answer) ? answer : null;
    } catch {
        return null;
    }
}

/** The weapon a caster swings for Weapon Storm: its die (two-hand die when held in two hands) and damage type */
function weaponForStorm(caster) {
    const held = (caster?.itemTypes?.weapon ?? []).filter((w) => (w.system?.equipped?.handsHeld ?? 0) > 0);
    return held.map((w) => {
        const hands = w.system?.equipped?.handsHeld ?? 1;
        const twoHand = (w.system?.traits?.value ?? []).find((tr) => /^two-hand-d\d+$/.test(tr));
        const die = hands >= 2 && twoHand ? twoHand.replace("two-hand-", "") : w.system?.damage?.die ?? "d6";
        return { name: w.name, die, type: w.system?.damage?.damageType ?? "bludgeoning" };
    });
}

/** GM: spells whose damage is written only in their text (Telekinetic Rend, Sacred Beasts, Weapon Storm, Retributive Pain) */
async function onTextDamageCast(message) {
    if (setting("textDamage") === false) return;
    const spell = spellOf(message);
    const slug = spellSlug(spell);
    if (!["telekinetic-rend", "sacred-beasts", "weapon-storm", "retributive-pain"].includes(slug) || message.flags?.[MOD]?.textDamageDone) return;
    if (Object.keys(spell.system?.damage ?? {}).length) return; // the system's own data now has it
    await message.update({ [`flags.${MOD}.textDamageDone`]: true }).catch(() => {});
    const caster = message.actor ?? spell.actor;
    const rank = castRankOf(message, spell);
    if (slug === "telekinetic-rend") {
        const types = ["bludgeoning", "slashing"];
        const pick = await askCaster(caster, spell.name, t("Special.DamageType"), types.map((ty) => game.i18n.localize(CONFIG.PF2E?.damageTypes?.[ty] ?? ty)));
        const dice = 1 + Math.floor((rank - 1) / 2);
        return postSpellDamage(message, spell, caster, `{${dice}d6[${types[pick ?? 0]}]}`);
    }
    if (slug === "sacred-beasts") {
        const types = ["bludgeoning", "piercing", "slashing"];
        const pick = await askGM(spell.name, t("Special.BeastType"), types.map((ty) => game.i18n.localize(CONFIG.PF2E?.damageTypes?.[ty] ?? ty)));
        return postSpellDamage(message, spell, caster, `{${2 * rank}d6[${types[pick ?? 1]}]}`);
    }
    if (slug === "weapon-storm") {
        const weapons = weaponForStorm(caster);
        if (!weapons.length) return spellNote(message, esc(t("Special.NoWeapon", { name: caster?.name ?? "" })));
        const pick = weapons.length === 1 ? 0 : await askCaster(caster, spell.name, t("Special.WhichWeapon"), weapons.map((w) => w.name));
        const w = weapons[pick ?? 0];
        return postSpellDamage(message, spell, caster, `{${4 + Math.max(0, rank - 4)}${w.die}[${w.type}]}`, w.name);
    }
    if (slug === "retributive-pain") {
        const DialogV2 = foundry.applications?.api?.DialogV2;
        if (!game.user.isGM || !DialogV2) return;
        const taken = await DialogV2.prompt({
            window: { title: spell.name },
            classes: ["nga-prompt"],
            content: `<p>${esc(t("Special.TriggerDamage"))}</p><input type="number" name="n" min="0" autofocus>`,
            ok: { label: t("Special.Roll"), callback: (_e, button) => Number(button.form.elements.n.value) || 0 },
            rejectClose: false,
            modal: false,
        }).catch(() => null);
        if (!taken) return;
        return postSpellDamage(message, spell, caster, `{${Math.floor(taken / 2)}[mental]}`);
    }
}

/** GM: Lay on Hands and Touch of the Void heal one kind of creature and harm the other */
async function onTouchCast(message) {
    if (setting("touchSpells") === false) return;
    const spell = spellOf(message);
    const slug = spellSlug(spell);
    if (!["lay-on-hands", "touch-of-the-void"].includes(slug) || message.flags?.[MOD]?.touchDone) return;
    await message.update({ [`flags.${MOD}.touchDone`]: true }).catch(() => {});
    const caster = message.actor ?? spell.actor;
    const casterToken = message.token ?? caster?.getActiveTokens?.(false, true)?.[0]?.document ?? null;
    const rank = castRankOf(message, spell);
    const vitality = slug === "lay-on-hands";
    const targets = targetsFor(message, message);
    const list = targets.length ? targets : casterToken ? [casterToken] : [];
    const api = game.modules.get(ENGINE)?.api;
    for (const token of list) {
        const actor = token.actor;
        if (!actor) continue;
        const undead = isUndeadActor(actor);
        const heals = vitality ? !undead : undead;
        if (heals) {
            const amount = 6 * rank;
            const hp = actor.system?.attributes?.hp;
            if (hp) {
                const value = Math.min(hp.max, hp.value + amount);
                if (value > hp.value) await actor.update({ "system.attributes.hp.value": value });
            }
            // +2 status bonus to AC for 1 round when the target isn't the caster: the spell's own effect
            if (actor !== caster) {
                for (const uuid of linkedSpellEffects(spell)) {
                    const doc = await fromUuid(uuid).catch(() => null);
                    if (doc?.type !== "effect") continue;
                    const source = doc.toObject();
                    source.system.context = effectContext(caster, casterToken, spell, actor, token);
                    foundry.utils.setProperty(source, "_stats.compendiumSource", doc.uuid);
                    await actor.createEmbeddedDocuments("Item", [source]);
                }
            }
            await spellNote(message, esc(t("Special.Healed", { target: token.name, amount })));
            continue;
        }
        // the other kind: a basic Fortitude save against the damage, and −2 AC for 1 round on a failure
        const dc = spellDC(spell, caster);
        const degreeIndex = api?.rollSave ? await api.rollSave(token, { statistic: "fortitude", dc, label: spell.name, traits: spell.system?.traits?.value ?? [] }) : null;
        if (degreeIndex === null || degreeIndex === undefined) continue;
        const degree = DEGREES[degreeIndex];
        const mult = BASIC[degree];
        const RollClass = damageRollClass();
        if (mult > 0 && RollClass) {
            const roll = await new RollClass(`{${rank}d6[${vitality ? "vitality" : "void"}]}`).evaluate();
            const final = mult === 1 ? roll : roll.alter(mult, 0);
            await postAppliedRoll(final, { actor: caster, speakerToken: casterToken, flavor: t("Chat.InlineFlavor", { spell: esc(spell.name), target: esc(token.name) }), token });
            await applyRoll(final, token, { item: spell, origin: caster });
        }
        if ((degree === "failure" || degree === "criticalFailure") && api?.results?.apply) {
            await api.results.apply({ item: { name: spell.name, img: spell.img }, degree: "success", side: "check", self: caster, selfToken: casterToken, other: actor, otherToken: token, html: "<p><strong>Success</strong> The target takes a –2 status penalty to AC for 1 round.</p>", record: { steps: [], summary: [] } });
        }
    }
}

/* -------------------------------------------- */
/*  Individual spells (from the spell audit)    */
/* -------------------------------------------- */

const COND = {
    stunned: "Compendium.pf2e.conditionitems.Item.dfCMdR4wnpbYNTix",
    blinded: "Compendium.pf2e.conditionitems.Item.XgEqL1kFApUbl5Z2",
    dazzled: "Compendium.pf2e.conditionitems.Item.TkIyaNPgTZFBCCuh",
    concealed: "Compendium.pf2e.conditionitems.Item.DmAIPqOBomZ7H95W",
    enfeebled: "Compendium.pf2e.conditionitems.Item.MIRkyAjyBeXivMa7",
    clumsy: "Compendium.pf2e.conditionitems.Item.i3OJZU2nk64Df3xm",
    drained: "Compendium.pf2e.conditionitems.Item.4D2KBtexWXa6oUMR",
    stupefied: "Compendium.pf2e.conditionitems.Item.e1XGnhKNSQIm5IXg",
    frightened: "Compendium.pf2e.conditionitems.Item.TBSHQspnbcqxsmjL",
};
const rollDice = (n, size) => Array.from({ length: n }, () => 1 + Math.floor(Math.random() * size)).reduce((a, b) => a + b, 0);

/** An effect from a spell on a creature: a name, a duration, rule elements and a line of text */
async function spellEffectOn(actor, { spell, caster, casterToken, token, name, duration, rules = [], text = "", flag = null }) {
    const [made] = (await actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name,
        img: spell?.img ?? "icons/svg/aura.svg",
        system: {
            slug: `nsa-${spellSlug(spell)}-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
            description: { value: text ? `<p>${esc(text)}</p>` : "" },
            duration: duration ?? { value: -1, unit: "unlimited", expiry: null, sustained: false },
            tokenIcon: { show: true },
            rules,
            context: effectContext(caster, casterToken, spell, actor, token),
        },
        flags: { [MOD]: { special: flag ?? spellSlug(spell) } },
    }])) ?? [];
    return made ?? null;
}
const grant = (slug, value = null) => ({ key: "GrantItem", uuid: COND[slug], ...(value ? { alterations: [{ mode: "override", property: "badge-value", value }] } : {}) });

/** Jealous Hex: the condition goes with the target's highest attribute (value 1 on a failure, 2 on a critical failure) */
function jealousCondition(actor) {
    const abilities = actor?.system?.abilities ?? actor?.abilities ?? {};
    const mod = (k) => Number(abilities?.[k]?.mod ?? abilities?.[k]?.value ?? -99);
    const order = [["str", "enfeebled"], ["dex", "clumsy"], ["con", "drained"], ["int", "stupefied"], ["wis", "stupefied"], ["cha", "stupefied"]];
    let best = order[0];
    for (const o of order) if (mod(o[0]) > mod(best[0])) best = o;
    return best[1];
}
async function specialDegreeEffects({ spell, degree, token, caster, casterToken }) {
    if (setting("individualSpells") === false) return null;
    const slug = spellSlug(spell);
    if (slug === "jealous-hex") {
        if (degree !== "failure" && degree !== "criticalFailure") return [];
        const condition = jealousCondition(token.actor);
        const value = degree === "criticalFailure" ? 2 : 1;
        await spellEffectOn(token.actor, { spell, caster, casterToken, token, name: `${spell.name}: ${condition} ${value}`, duration: spellDurationOf(spell), rules: [grant(condition, value)], text: t("Individual.JealousHex", { condition, value }) });
        return [`${condition} ${value}`];
    }
    return null;
}

/** Power Word Stun / Blind: the result by the target's level, then 10 minutes' immunity */
function powerWordOutcome(slug, level, rank) {
    const shift = 2 * Math.max(0, rank - (slug === "power-word-stun" ? 8 : 7));
    if (slug === "power-word-stun") {
        if (level <= 13 + shift) return { rules: [grant("stunned")], duration: { value: rollDice(1, 6), unit: "rounds", expiry: "turn-start", sustained: false }, label: "stunned" };
        if (level <= 15 + shift) return { rules: [grant("stunned")], duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, label: "stunned" };
        return { condition: "stunned", value: 1, label: "stunned 1" };
    }
    if (level <= 11 + shift) return { condition: "blinded", label: "blinded" };
    if (level <= 13 + shift) return { rules: [grant("blinded")], duration: { value: rollDice(1, 4), unit: "minutes", expiry: "turn-start", sustained: false }, label: "blinded" };
    return { rules: [grant("dazzled")], duration: { value: 1, unit: "minutes", expiry: "turn-start", sustained: false }, label: "dazzled" };
}

/** GM: spells cast with no save that do something specific */
async function onIndividualCast(message) {
    if (setting("individualSpells") === false) return;
    const spell = spellOf(message);
    const slug = spellSlug(spell);
    const handled = ["stabilize", "power-word-stun", "power-word-blind", "qi-rush", "rallying-banner", "restoration", "belittling-boast"];
    if (!handled.includes(slug) || message.flags?.[MOD]?.individualDone) return;
    await message.update({ [`flags.${MOD}.individualDone`]: true }).catch(() => {});
    const caster = message.actor ?? spell.actor;
    const casterToken = message.token ?? caster?.getActiveTokens?.(false, true)?.[0]?.document ?? null;
    const rank = castRankOf(message, spell);
    const targets = targetsFor(message, message);

    if (slug === "stabilize") {
        for (const token of targets) {
            const dying = token.actor?.itemTypes?.condition?.find((c) => c.slug === "dying");
            if (!dying) continue;
            await token.actor.decreaseCondition("dying", { forceRemove: true });
            await spellNote(message, esc(t("Individual.Stabilized", { target: token.name })));
        }
        return;
    }
    if (slug === "power-word-stun" || slug === "power-word-blind") {
        for (const token of targets) {
            const actor = token.actor;
            if (!actor) continue;
            const immune = (actor.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.special === `${slug}-immunity`);
            if (immune) {
                await spellNote(message, esc(t("Individual.Immune", { target: token.name, spell: spell.name })));
                continue;
            }
            const level = Number(actor.level ?? actor.system?.details?.level?.value ?? 0);
            const out = powerWordOutcome(slug, level, rank);
            if (out.condition) await actor.increaseCondition(out.condition, out.value ? { value: out.value } : {});
            else await spellEffectOn(actor, { spell, caster, casterToken, token, name: `${spell.name}: ${out.label}`, duration: out.duration, rules: out.rules });
            await spellEffectOn(actor, { spell, caster, casterToken, token, name: t("Individual.ImmunityName", { spell: spell.name }), duration: { value: 10, unit: "minutes", expiry: "turn-start", sustained: false }, flag: `${slug}-immunity` });
            await spellNote(message, esc(t("Individual.PowerWord", { target: token.name, result: out.label + (out.duration ? ` (${out.duration.value} ${out.duration.unit})` : "") })));
        }
        return;
    }
    if (slug === "qi-rush") {
        if (caster) await spellEffectOn(caster, { spell, caster, casterToken, token: casterToken, name: `${spell.name}: concealed`, duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, rules: [grant("concealed")], text: t("Individual.QiRush") });
        return;
    }
    if (slug === "rallying-banner") {
        // the caster's allies (and the caster): +1 status to attack rolls; the saves bonus is conditional, so it's text
        const party = (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && (tk.actor === caster || isAllyOfCaster(caster, tk.actor)));
        for (const token of party) {
            await spellEffectOn(token.actor, { spell, caster, casterToken, token, name: spell.name, duration: spellDurationOf(spell), rules: [{ key: "FlatModifier", selector: ["attack-roll"], type: "status", value: 1, label: spell.name }], text: t("Individual.Banner") });
        }
        return;
    }
    if (slug === "restoration") {
        const token = targets[0] ?? casterToken;
        const actor = token?.actor;
        if (!actor) return;
        const list = ["clumsy", "enfeebled", "stupefied", ...(rank >= 4 ? ["drained", "doomed"] : [])];
        const present = (actor.itemTypes?.condition ?? []).filter((c) => list.includes(c.slug));
        if (!present.length) return spellNote(message, esc(t("Individual.NothingToRestore", { target: token.name })));
        const options = present.map((c) => t("Individual.RestoreOne", { condition: c.name, by: c.slug === "doomed" || c.slug === "drained" ? 1 : 2 }));
        if (present.length >= 2) options.push(t("Individual.RestoreTwo", { a: present[0].name, b: present[1].name }));
        const pick = options.length === 1 ? 0 : await askCaster(caster, spell.name, t("Individual.RestoreAsk", { target: token.name }), options);
        if (pick === null) return;
        const steps = pick < present.length ? [[present[pick], present[pick].slug === "doomed" || present[pick].slug === "drained" ? 1 : 2]] : [[present[0], 1], [present[1], 1]];
        for (const [cond, by] of steps) for (let i = 0; i < by; i++) await actor.decreaseCondition(cond.slug);
        return spellNote(message, esc(t("Individual.Restored", { target: token.name, what: options[pick] })));
    }
    if (slug === "belittling-boast") {
        const choices = ["melee", "ranged", "spell"];
        const pick = await askCaster(caster, spell.name, t("Individual.BoastAsk"), choices.map((c) => t(`Individual.Boast.${c}`)));
        const kind = choices[pick ?? 0];
        const selector = kind === "melee" ? "melee-attack-roll" : kind === "ranged" ? "ranged-attack-roll" : "spell-attack-roll";
        const stat = caster?.skills?.intimidation;
        if (!stat?.roll) return;
        let roll = null;
        await stat.roll({ extraRollOptions: ["action:demoralize"], skipDialog: true, callback: (r) => { roll = r; } }).then((r) => { roll ??= r; }).catch(() => null);
        if (!roll) return;
        const die = roll.dice?.[0]?.total ?? roll.terms?.[0]?.total ?? null;
        const size = rank >= 8 ? 2 : 1;
        const enemies = (canvas?.scene?.tokens ?? []).filter((tk) => tk.actor && !isAllyOfCaster(caster, tk.actor) && tk.actor !== caster && casterToken && distanceBetweenTokens(casterToken, tk) <= 30);
        let any = false;
        for (const token of enemies) {
            const dc = token.actor.saves?.will?.dc?.value ?? token.actor.system?.saves?.will?.dc?.value;
            if (!dc) continue;
            const degree = degreeAgainst(roll.total, dc, die);
            const value = degree === "criticalSuccess" ? 2 : degree === "success" ? 1 : 0;
            if (!value) continue;
            any = true;
            await token.actor.increaseCondition("frightened", { value });
            await spellEffectOn(token.actor, { spell, caster, casterToken, token, name: `${spell.name}: −${size} ${t(`Individual.Boast.${kind}`)}`, duration: spellDurationOf(spell), rules: [{ key: "FlatModifier", selector: [selector], type: "circumstance", value: -size, label: spell.name }] });
        }
        if (any && caster) await spellEffectOn(caster, { spell, caster, casterToken, token: casterToken, name: `${spell.name}: +${size} ${t(`Individual.Boast.${kind}`)}`, duration: spellDurationOf(spell), rules: [{ key: "FlatModifier", selector: [selector], type: "status", value: size, label: spell.name }] });
    }
}

/** Feet between two tokens (grid squares, 5 feet each) */
function distanceBetweenTokens(a, b) {
    try {
        if (a.object?.distanceTo && b.object) return a.object.distanceTo(b.object);
    } catch {
        /* grid count */
    }
    const size = canvas?.grid?.size ?? 100;
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / size * (canvas?.scene?.grid?.distance ?? 5);
}

/** GM: Faerie Fire, once its area is placed: every creature in it is limned for 5 minutes */
async function onFaerieFire(message) {
    if (setting("individualSpells") === false) return;
    const spell = spellOf(message);
    if (spellSlug(spell) !== "faerie-fire" || message.flags?.[MOD]?.faerieDone) return;
    const targets = targetsFor(message, message);
    if (!targets.length) return;
    await message.update({ [`flags.${MOD}.faerieDone`]: true }).catch(() => {});
    const caster = message.actor ?? spell.actor;
    const casterToken = message.token ?? null;
    for (const token of targets) {
        if (!token.actor) continue;
        await spellEffectOn(token.actor, { spell, caster, casterToken, token, name: spell.name, duration: spellDurationOf(spell), text: t("Individual.FaerieFire") });
    }
}

async function spellNote(message, html) {
    try {
        await ChatMessage.create({ speaker: message.speaker, content: `<div class="psaa-chat"><p>${html}</p></div>`, flags: { [MOD]: { display: true } } });
    } catch (err) {
        log("Could not post the note:", err?.message);
    }
}

/** GM: the caster's check for a spell whose effect depends on it */
async function onSpellCheck(message, { changed = false } = {}) {
    if (!setting("buffEffects")) return;
    const ctx = ctxOf(message);
    const spell = spellOf(message);
    const caster = message.actor;
    if (!spell || !caster || !ownCheckOf(spell)?.gated) return;
    // someone else rolling a check the spell's text offers (climbing Pillars of Sand) isn't the caster's check
    if (spell.actor && spell.actor !== caster && spell.actor.uuid !== caster.uuid) return;
    const outcome = ctx?.outcome;
    if (!DEGREE_KEYS.includes(outcome)) return;
    const key = `${caster.uuid}|${spell.uuid ?? spell.name}`;
    const prev = checkLedger.get(key);
    if (prev) {
        const same = prev.messageId === message.id;
        if (same && !changed) return;
        if (!same && !ctx.isReroll) checkLedger.delete(key);
        else {
            if (same && prev.outcome === outcome) return;
            // a Hero Point reroll or the GM's adjustment: take back what the old result did
            for (const { actor, id } of prev.created) {
                const doc = fromUuidSync(actor);
                if (doc?.items?.get?.(id) ?? (doc?.itemTypes?.effect ?? []).find((e) => e.id === id)) await doc.deleteEmbeddedDocuments("Item", [id]).catch(() => {});
            }
            if (prev.refunded) {
                const focus = caster.system?.resources?.focus;
                if (focus?.value > 0) await caster.update({ "system.resources.focus.value": focus.value - 1 }).catch(() => {});
            }
            if (prev.flag) await caster.unsetFlag?.(MOD, prev.flag).catch?.(() => {});
        }
    }
    const record = { messageId: message.id, outcome, created: [], refunded: false, flag: null };
    checkLedger.set(key, record);
    const success = outcome === "success" || outcome === "criticalSuccess";
    const castRank = Number(originOf(message)?.castRank ?? spell.rank ?? 1) || 1;
    const casterToken = message.token ?? caster.getActiveTokens?.(false, true)?.[0]?.document ?? null;
    const slug = spellSlug(spell);
    const sections = parseSections(rawDescription(spell));
    const failureText = stripTags(sections.failure ?? "");
    const parts = [];
    if (!success && /don't spend the Focus Point/i.test(failureText)) {
        record.refunded = await refundFocus(caster);
        if (record.refunded) parts.push(t("Check.Refunded"));
    }
    if (slug === "lingering-composition" && success) {
        // the next composition lasts 3 rounds (4 on a critical success)
        record.flag = "lingering";
        await caster.setFlag(MOD, "lingering", { rounds: outcome === "criticalSuccess" ? 4 : 3, at: game.time?.worldTime ?? 0 });
        parts.push(t("Check.Lingering", { rounds: outcome === "criticalSuccess" ? 4 : 3 }));
    } else if (slug === "fortissimo-composition" && success) {
        // the next anthem's bonus becomes +2 (+3 on a critical success), on everyone it reaches
        const value = outcome === "criticalSuccess" ? 3 : 2;
        record.flag = "fortissimo";
        await caster.setFlag(MOD, "fortissimo", { value, at: game.time?.worldTime ?? 0 });
        parts.push(t("Check.Fortissimo", { value }));
    } else if (success && !(sections.success || sections.criticalSuccess)) {
        // "If you succeed…": the spell's effect (Ki Cutting Sight), on the caster
        for (const doc of await linkedEffectDocs(spell)) {
            const created = await giveSpellEffect(doc, { actor: caster, token: casterToken, caster, casterToken, spell, castRank });
            if (created) {
                record.created.push({ actor: caster.uuid, id: created.id });
                parts.push(esc(created.name));
            }
        }
    }
    const result = game.i18n.localize(`PF2E.Check.Result.Degree.Check.${outcome}`);
    await spellNote(message, t(parts.length ? "Check.Done" : "Check.Nothing", { spell: esc(spell.name), result: esc(result.startsWith("PF2E.") ? outcome : result), what: parts.join("; ") }));
}

/** GM, when a composition is cast: Lingering Composition's rounds and Fortissimo Composition's bonus */
async function compositionExtras(spell, caster, effects, recipients, ctx) {
    const traits = spell.system?.traits?.value ?? [];
    if (!traits.includes("composition") || !caster) return { duration: null };
    let duration = null;
    const lingering = caster.getFlag?.(MOD, "lingering");
    if (lingering && traits.includes("cantrip") && /\b1 round\b/i.test(String(spell.system?.duration?.value ?? ""))) {
        duration = { value: lingering.rounds, unit: "rounds", expiry: "turn-start", sustained: false };
        await caster.unsetFlag(MOD, "lingering").catch(() => {});
    }
    const fortissimo = caster.getFlag?.(MOD, "fortissimo");
    if (fortissimo && ["courageous-anthem", "rallying-anthem", "song-of-strength"].includes(spellSlug(spell))) {
        await caster.unsetFlag(MOD, "fortissimo").catch(() => {});
        const uuid = "Compendium.pf2e.spell-effects.Item.Spell Effect: Fortissimo Composition";
        let doc = null;
        try {
            doc = (await fromUuid(uuid)) ?? game.packs?.get?.("pf2e.spell-effects")?.index?.find?.((e) => e.name === "Spell Effect: Fortissimo Composition") ?? null;
            if (doc && !doc.toObject && doc.uuid) doc = await fromUuid(doc.uuid);
        } catch {
            doc = null;
        }
        if (doc?.type === "effect") ctx.extra = { doc, selections: { fortissimoBonus: fortissimo.value } };
    }
    void effects; void recipients;
    return { duration };
}

/* -------------------------------------------- */
/*  Telekinetic Maneuver                        */
/* -------------------------------------------- */

const TK_ACTIONS = ["disarm", "shove", "trip", "reposition"];
const tkChoice = new Map();

/** The degree of a roll total against a DC (natural 20 and 1 move it a step) */
function degreeAgainst(total, dc, die) {
    let degree = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1;
    if (die === 20) degree = Math.min(3, degree + 1);
    if (die === 1) degree = Math.max(0, degree - 1);
    return DEGREE_KEYS[degree];
}

/** GM: Telekinetic Maneuver's spell attack, against the target's Fortitude DC, as a Disarm, Shove, Trip or Reposition */
async function onTelekineticManeuver(message, { changed = false } = {}) {
    const api = GEN_API()?.maneuvers;
    const ctx = ctxOf(message);
    const caster = message.actor;
    const targetDoc = ctx?.target?.token ? fromUuidSync(ctx.target.token) : null;
    if (!caster) return;
    if (!api?.resolve) {
        await spellNote(message, t("Check.NeedsGeneral", { spell: esc(spellOf(message)?.name ?? "") }));
        return;
    }
    const target = targetDoc?.actor ? targetDoc : null;
    const roll = message.rolls?.[0];
    const die = (roll?.dice ?? []).find((d) => d.faces === 20)?.total ?? null;
    const dc = target?.actor?.saves?.fortitude?.dc?.value ?? target?.actor?.getStatistic?.("fortitude")?.dc?.value ?? null;
    if (!target || typeof dc !== "number" || typeof roll?.total !== "number") return;
    const outcome = degreeAgainst(roll.total, dc, die);
    const key = `${caster.uuid}|${target.uuid}`;
    let action = null;
    const last = tkChoice.get(key);
    if ((ctx.isReroll || changed) && last && Date.now() - last.at < 120_000) action = last.action;
    else {
        const pick = await askCaster(caster, spellOf(message)?.name ?? "Telekinetic Maneuver", t("Check.WhichManeuver", { target: target.name }), TK_ACTIONS.map((a) => t(`Check.Maneuver.${a}`)));
        action = TK_ACTIONS[pick] ?? null;
    }
    if (!action) return;
    tkChoice.set(key, { action, at: Date.now() });
    const result = game.i18n.localize(`PF2E.Check.Result.Degree.Check.${outcome}`);
    await spellNote(message, t("Check.AgainstFort", { spell: esc(spellOf(message)?.name ?? ""), action: esc(t(`Check.Maneuver.${action}`)), total: roll.total, dc, result: esc(result.startsWith("PF2E.") ? outcome : result) }));
    if (action === "reposition") {
        if (outcome === "success" || outcome === "criticalSuccess") await spellNote(message, t("Check.Reposition", { target: esc(target.name), feet: outcome === "criticalSuccess" ? 10 : 5 }));
        return;
    }
    // the spell attack roll stands in for the Athletics check, so every result of the action applies
    await api.resolve({ action, outcome, messageId: message.id, actor: caster, token: message.token ?? null, target, isReroll: !!ctx.isReroll, changed });
}

/* -------------------------------------------- */
/*  Counteracting: Dispel Magic, Cleanse Affliction */
/* -------------------------------------------- */

const Q_COUNTER = `${MOD}.counteract`;
const DC_BY_LEVEL = [14, 15, 16, 18, 19, 20, 22, 23, 24, 26, 27, 28, 30, 31, 32, 34, 35, 36, 38, 39, 40, 42, 44, 46, 48, 50];

/** Counteracting: does a counteract check of this degree beat something of this rank? */
function counteracts(degree, myRank, theirRank) {
    return { criticalSuccess: theirRank <= myRank + 3, success: theirRank <= myRank + 1, failure: theirRank <= myRank - 1, criticalFailure: false }[degree] ?? false;
}

/** The caster's client: roll the counteract check (their spellcasting modifier) against a DC */
async function handleCounteractRoll({ casterUuid, entryId, spellUuid, dc, label }) {
    const caster = await fromUuid(casterUuid);
    if (!caster) return null;
    const entry = (entryId && caster.items?.get?.(entryId)) || (await fromUuid(spellUuid).catch(() => null))?.spellcasting || caster.spellcasting?.find?.((e) => e.statistic);
    const statistic = entry?.statistic ?? caster.getStatistic?.("spell-attack") ?? null;
    if (!statistic?.check?.roll) return null;
    let degree = null;
    const roll = await statistic.check.roll({
        dc: { value: dc },
        label,
        extraRollOptions: ["action:counteract", "counteract-check"],
        callback: (_r, outcome) => {
            degree = outcome;
        },
    }).catch(() => null);
    if (!degree && typeof roll?.degreeOfSuccess === "number") degree = DEGREE_KEYS[roll.degreeOfSuccess];
    return DEGREE_KEYS.includes(degree) ? degree : null;
}

async function rollCounteract(message, spell, caster, dc, label) {
    const user = game.users.find((u) => u.active && !u.isGM && caster?.testUserPermission?.(u, "OWNER")) ?? game.user;
    const data = { casterUuid: caster.uuid, entryId: message.flags?.pf2e?.casting?.id ?? null, spellUuid: spell.uuid, dc, label };
    try {
        return user.isSelf ? await handleCounteractRoll(data) : await user.query(Q_COUNTER, data, { timeout: 300_000 });
    } catch {
        return null;
    }
}

/** A spell effect's maker's spell DC (or the standard DC for its level) */
function effectDC(effect) {
    const origin = effect?.system?.context?.origin?.actor ? fromUuidSync(effect.system.context.origin.actor) : null;
    const dc = origin?.attributes?.classOrSpellDC?.value ?? origin?.system?.attributes?.classOrSpellDC?.value ?? origin?.system?.attributes?.spellDC?.value;
    if (typeof dc === "number") return dc;
    const rank = Number(effect?.system?.level?.value) || 1;
    return DC_BY_LEVEL[Math.min(DC_BY_LEVEL.length - 1, rank * 2 - 1)];
}

function isSpellEffectOn(effect) {
    if (effect.flags?.[MOD]?.spellCondition) return true;
    if (/^Spell Effect:/i.test(effect.name ?? "")) return true;
    const item = effect.system?.context?.origin?.item ? fromUuidSync(effect.system.context.origin.item) : null;
    return item?.type === "spell";
}

/** GM: Dispel Magic or Cleanse Affliction was cast on a creature */
async function onCounteractCast(message) {
    if (!setting("buffEffects")) return;
    const spell = spellOf(message);
    const slug = spellSlug(spell);
    if (!["dispel-magic", "cleanse-affliction"].includes(slug) || message.flags?.[MOD]?.counterDone) return;
    const caster = message.actor;
    const target = targetsFor(message, message)[0] ?? null;
    if (!caster || !target?.actor) return;
    await message.update({ [`flags.${MOD}.counterDone`]: true }).catch(() => {});
    const castRank = Number(originOf(message)?.castRank ?? spell.rank ?? 1) || 1;

    if (slug === "dispel-magic") {
        const effects = (target.actor.itemTypes?.effect ?? []).filter(isSpellEffectOn);
        if (!effects.length) return spellNote(message, t("Counter.NoSpell", { target: esc(target.name) }));
        const pick = effects.length === 1 ? 0 : await askCaster(caster, spell.name, t("Counter.WhichSpell", { target: target.name }), effects.map((e) => e.name));
        const effect = effects[pick];
        if (!effect) return;
        const dc = effectDC(effect);
        const degree = await rollCounteract(message, spell, caster, dc, t("Counter.Label", { spell: spell.name, what: effect.name }));
        if (!degree) return;
        const theirRank = Number(effect.system?.level?.value) || 1;
        const done = counteracts(degree, castRank, theirRank);
        if (done) await effect.delete().catch(() => {});
        return spellNote(message, t(done ? "Counter.Removed" : "Counter.Kept", { what: esc(effect.name), target: esc(target.name), rank: theirRank }));
    }

    // Cleanse Affliction
    const api = GEN_API()?.afflictions;
    if (!api) return spellNote(message, t("Check.NeedsGeneral", { spell: esc(spell.name) }));
    const afflictions = api.list(target.actor);
    if (!afflictions.length) return spellNote(message, t("Counter.NoAffliction", { target: esc(target.name) }));
    const pick = afflictions.length === 1 ? 0 : await askCaster(caster, spell.name, t("Counter.WhichAffliction", { target: target.name }), afflictions.map((e) => e.flags[ENGINE].affliction.name));
    const effect = afflictions[pick];
    if (!effect) return;
    const state = effect.flags[ENGINE].affliction;
    if (!state.cleansed && state.stage > 1) {
        await api.reduceStage(target, effect, { reason: t("Counter.ReasonCleanse", { spell: spell.name }), mark: "cleansed" });
    } else if (!state.cleansed) {
        await effect.update({ [`flags.${ENGINE}.affliction.cleansed`]: true }).catch(() => {});
    }
    const kinds = castRank >= 4 ? ["curse", "disease", "poison"] : castRank >= 3 ? ["disease", "poison"] : [];
    if (!kinds.includes(state.kind)) return;
    const live = api.list(target.actor).find((e) => e.flags[ENGINE].affliction.slug === state.slug);
    if (!live) return;
    const level = api.levelOf(live) ?? Math.max(1, (Number(state.stage) || 1) * 2);
    const degree = await rollCounteract(message, spell, caster, state.dc, t("Counter.Label", { spell: spell.name, what: state.name }));
    if (!degree) return;
    const theirRank = Math.ceil(level / 2);
    if (counteracts(degree, castRank, theirRank)) await api.cure(target, live, { reason: t("Counter.ReasonCleanse", { spell: spell.name }) });
    else await spellNote(message, t("Counter.Kept", { what: esc(state.name), target: esc(target.name), rank: theirRank }));
}

/**
 * The GM's per-character panel (General Automation) switched spells off for the caster: their spells aren't
 * automated, though a creature saving against someone else's spell still counts (that's the caster's switch).
 */
function casterOff(message) {
    const group = ctxOf(message)?.type === "saving-throw" ? groupOf(message) : message;
    const caster = group?.actor ?? spellOf(group)?.actor ?? null;
    return globalThis.NurochAutomation?.on?.(caster, "spell") === false;
}

async function onCreateChatMessage(message, _options, userId) {
    if (!setting("enabled") || !isSpellMessage(message)) return;
    if (message.flags?.[MOD]?.display || message.flags?.[ENGINE]?.display) return;
    if (casterOff(message)) return;
    // Summon spells have no save or attack, so their cards carry no roll context: check them first
    if (userId === game.user.id && isSpellCastMessage(message)) {
        onSummonCast(message).catch((err) => warn("Summon", err));
        onLuckyNumberCast(message).catch((err) => warn("Lucky Number", err));
    }
    if (isActiveGM() && isSpellCastMessage(message)) {
        onBuffCast(message).catch((err) => warn("Spell effect", err));
        onCounteractCast(message).catch((err) => warn("Counteract", err));
        onTextDamageCast(message).catch((err) => warn("Spell damage", err));
        onTouchCast(message).catch((err) => warn("Lay on Hands", err));
        onIndividualCast(message).catch((err) => warn("Spell", err));
        onFaerieFire(message).catch((err) => warn("Faerie Fire", err));
    }
    const ctx = ctxOf(message);
    if (!ctx) return;

    if (userId === game.user.id && ctx.type === "attack-roll") {
        autoRollSpellDamage(message).catch((err) => warn(err));
    }
    if (ctx.type === "saving-throw") {
        const group = groupOf(message);
        if (group?.isAuthor) setTimeout(() => autoRollSaveDamage(group).catch((err) => warn(err)), 300);
    }

    if (!isActiveGM()) return;

    try {
        switch (ctx.type) {
            case "saving-throw": {
                const token = tokenOfSaveMessage(message);
                if (token) await processSaveTarget(groupOf(message), token);
                break;
            }
            case "damage-roll": {
                if (message.rolls?.[0]?.options?.evaluatePersistent) break;
                if (ctx.sourceType === "attack" && !hasSave(spellOf(message))) {
                    await processAttackDamage(message);
                } else {
                    const group = groupOf(message);
                    for (const token of targetsFor(message, group)) {
                        if (healingOf(spellOf(group) ?? spellOf(message), token.actor) === "heal") {
                            await applySpellHealing(message, group, token);
                            continue;
                        }
                        await processSaveTarget(group, token);
                    }
                }
                break;
            }
            case "attack-roll":
                if (spellSlug(spellOf(message)) === "telekinetic-maneuver") await onTelekineticManeuver(message);
                else await processAttackEffects(message);
                break;
            case "skill-check":
            case "perception-check":
            case "check":
                await onSpellCheck(message);
                break;
        }
    } catch (err) {
        warn("Error while handling a spell message", err);
    }
}

async function onUpdateChatMessage(message, changes) {
    if (!setting("enabled") || !isActiveGM() || !isSpellMessage(message) || casterOff(message)) return;
    // A buff's area was placed
    if ((changes?.flags?.[ENGINE]?.awaitingArea === false || changes?.flags?.[ENGINE]?.targets) && isSpellCastMessage(message)) {
        onBuffCast(message).catch((err) => warn("Spell effect", err));
        onFaerieFire(message).catch((err) => warn("Faerie Fire", err));
    }
    // A save or attack card whose result the GM adjusted
    const ctx = ctxOf(message);
    if (changes?.flags?.pf2e?.context?.outcome) {
        if (ctx?.type === "saving-throw") {
            const token = tokenOfSaveMessage(message);
            if (token) await processSaveTarget(groupOf(message), token);
        } else if (ctx?.type === "attack-roll") {
            if (spellSlug(spellOf(message)) === "telekinetic-maneuver") await onTelekineticManeuver(message, { changed: true });
            else await processAttackEffects(message, { changed: true });
        } else if (["skill-check", "perception-check", "check"].includes(ctx?.type)) {
            await onSpellCheck(message, { changed: true });
        }
        return;
    }
    const rthChanged = !!changes?.flags?.[RTH]?.saves?.targets;
    const storedChanged = !!(changes?.flags?.[ENGINE]?.saves || changes?.flags?.[MOD]?.saves || changes?.flags?.[CLASS_MOD]?.saves) || rthChanged;
    if (!changes?.flags?.[TOOLBELT]?.targetHelper && !storedChanged) return;
    const group = groupOf(message);
    const data = toolbeltData(message);
    const ids = new Set([...Object.keys(storedSaves(message)), ...Object.keys(rthRows(message) ?? {})]);
    for (const variant of Object.values(data?.saveVariants ?? {})) for (const id of Object.keys(variant?.saves ?? {})) ids.add(id);
    const tokens = [...targetsFor(message, group), ...targetsFor(group, group)].filter((tok) => ids.has(tok.id));
    const seen = new Set();
    for (const token of tokens) {
        if (seen.has(token.uuid)) continue;
        seen.add(token.uuid);
        await processSaveTarget(group, token);
    }
}

function registerSettings() {
    const reg = (key, data) =>
        game.settings.register(MOD, key, {
            name: `${MOD}.Settings.${key}.name`,
            hint: `${MOD}.Settings.${key}.hint`,
            scope: "world",
            config: true,
            ...data,
        });
    reg("enabled", { type: Boolean, default: true });
    reg("spellRules", { type: Boolean, default: true, requiresReload: true });
    reg("spellTerrain", { type: Boolean, default: true });
    reg("repulsion", { type: Boolean, default: true });
    reg("resultsFallback", { type: Boolean, default: true });
    reg("trackingEffects", { type: Boolean, default: true });
    reg("textDamage", { type: Boolean, default: true });
    reg("touchSpells", { type: Boolean, default: true });
    reg("spellAuras", { type: Boolean, default: true });
    reg("individualSpells", { type: Boolean, default: true });
    reg("lastingAreas", { type: Boolean, default: true });
    reg("autoRollAttackDamage", { type: Boolean, default: true });
    reg("autoRollSaveDamage", { type: String, default: "all", choices: { off: `${MOD}.Settings.autoRollSaveDamage.off`, npc: `${MOD}.Settings.autoRollSaveDamage.npc`, npcAsk: `${MOD}.Settings.autoRollSaveDamage.npcAsk`, notPc: `${MOD}.Settings.autoRollSaveDamage.notPc`, all: `${MOD}.Settings.autoRollSaveDamage.all` } });
    reg("applyAttackDamage", { type: Boolean, default: true });
    reg("applySaveDamage", { type: Boolean, default: true });
    reg("inlineDamage", { type: Boolean, default: true });
    reg("plainTextConditions", { type: Boolean, default: true });
    reg("buffEffects", { type: Boolean, default: true });
    reg("conditions", {
        type: String,
        default: "all",
        choices: {
            all: `${MOD}.Settings.conditions.all`,
            criticalFailure: `${MOD}.Settings.conditions.criticalFailure`,
            off: `${MOD}.Settings.conditions.off`,
        },
    });
    reg("showDoubledRolls", { type: Boolean, default: true });
    reg("deferToTargetHelper", { type: Boolean, default: false });
    game.settings.register(MOD, "rthWarned", { scope: "world", config: false, type: Boolean, default: false });
    reg("luckyNumber", { type: Boolean, default: true });
    reg("summonAutomation", { type: Boolean, default: true });
    reg("summonPacks", {
        type: String,
        default:
            "pf2e.pathfinder-monster-core, pf2e.pathfinder-monster-core-2, pf2e.howl-of-the-wild-bestiary, pf2e.rage-of-elements-bestiary, pf2e.pathfinder-bestiary, pf2e.pathfinder-bestiary-2, pf2e.pathfinder-bestiary-3, pf2e.book-of-the-dead-bestiary",
        onChange: () => {
            summonIndexCache = null;
        },
    });
    reg("summonRarity", {
        type: String,
        default: "unique",
        choices: {
            common: `${MOD}.Settings.summonRarity.common`,
            uncommon: `${MOD}.Settings.summonRarity.uncommon`,
            rare: `${MOD}.Settings.summonRarity.rare`,
            unique: `${MOD}.Settings.summonRarity.unique`,
        },
    });
    reg("summonDefer", { type: Boolean, default: false });
    reg("gmSummaryOn", { type: Boolean, default: false });
}

Hooks.once("init", () => {
    registerSettings();
    globalThis.NurochSettingsWindow?.install({
        module: MOD,
        title: `${MOD}.SettingsWindow.title`,
        restricted: true,
        categories: [
            { id: "damage", label: `${MOD}.SettingsWindow.Cat.damage`, keys: ["autoRollAttackDamage", "applyAttackDamage", "autoRollSaveDamage", "applySaveDamage", "inlineDamage", "showDoubledRolls", "deferToTargetHelper", "textDamage"] },
            { id: "effects", label: `${MOD}.SettingsWindow.Cat.effects`, keys: ["conditions", "plainTextConditions", "buffEffects", "spellRules", "spellTerrain", "lastingAreas", "repulsion", "resultsFallback", "trackingEffects", "touchSpells", "spellAuras", "individualSpells", "luckyNumber", "gmSummaryOn"] },
            { id: "summons", label: `${MOD}.SettingsWindow.Cat.summons`, match: /^summon/ },
            { id: "compositions", label: `${MOD}.SettingsWindow.Cat.compositions`, match: /^comp[A-Z]/ },
        ],
    });
    CONFIG.queries ??= {};
    CONFIG.queries[Q_SUMMON] = handleSummonQuery;
    CONFIG.queries[Q_BUFF] = handleBuffChoice;
    CONFIG.queries[Q_COUNTER] = handleCounteractRoll;
});
Hooks.once("setup", () => {
    if (game.system.id !== "pf2e") return;
    Hooks.on("createChatMessage", onCreateChatMessage);
    Hooks.on("updateChatMessage", onUpdateChatMessage);
    // Saves kept on the card (the engine's list): the caster's client rolls the damage once they're all in
    Hooks.on("updateChatMessage", (message, changes) => {
        if (!setting("enabled") || !message.isAuthor || casterOff(message)) return;
        if (!(changes?.flags?.[ENGINE]?.saves || changes?.flags?.[MOD]?.saves)) return;
        setTimeout(() => autoRollSaveDamage(message).catch((err) => warn(err)), 300);
    });
    Hooks.once("ready", () => {
        warnTargetHelperDamage().catch((err) => warn("PF2e Target Helper", err));
        if (!game.modules.get(ENGINE)?.active) ui.notifications?.warn(t("NeedsEngine"), { permanent: true });
    });
    Hooks.on("deleteItem", (item) => {
        onSummonEffectDeleted(item).catch((err) => warn(err));
    });
    const module = game.modules.get(MOD);
    if (module) {
        module.api = {
            parseSections, linksForDegree, damagePlan, attackPlan, processSaveTarget, groupOf, summonSpec, summonCandidates, rthOutcome,
            luckyEffect,
            // these live in General Automation now; kept here so older callers still work
            placeAreaShape: (...args) => engine()?.placeAreaShape?.(...args) ?? null,
            tokensInShape: (...args) => engine()?.tokensInShape?.(...args) ?? [],
            shapeContains: (...args) => engine()?.shapeContains?.(...args) ?? false,
        };
    }
});

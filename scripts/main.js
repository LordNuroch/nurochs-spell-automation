/**
 * PF2e Spell Auto-Apply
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

/** Saves kept on the card that asked for them (this module's and the Class Automation module's) */
function storedSaves(message) {
    return { ...(message?.flags?.[CLASS_MOD]?.saves ?? {}), ...(message?.flags?.[MOD]?.saves ?? {}) };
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

function degreeLabel(degree) {
    const key = `PF2E.Check.Result.Degree.Check.${degree}`;
    const localized = game.i18n.localize(key);
    return localized === key ? ENGLISH_LABELS[degree] : localized;
}

const ctxOf = (message) => message?.flags?.pf2e?.context ?? null;
const originOf = (message) => message?.flags?.pf2e?.origin ?? null;

function spellOf(message) {
    const item = message?.item;
    if (item?.isOfType?.("spell")) return item;
    if (item?.isOfType?.("consumable")) return item.embeddedSpell ?? null;
    return null;
}

/**
 * A spell card from actually casting a spell. The system only adds context { type: "spell-cast" } when the spell has
 * a defense (a save or AC); spells like Summon Animal have none, so also accept the "cast a spell" roll option.
 */
const CAST_A_SPELL = "origin:action:slug:cast-a-spell";
function isSpellCastMessage(message) {
    const ctx = ctxOf(message);
    if (ctx?.type === "spell-cast") return true;
    if (ctx || (message?.rolls?.length ?? 0) > 0) return false;
    const origin = originOf(message);
    return origin?.type === "spell" && (origin.rollOptions ?? []).includes(CAST_A_SPELL);
}

function isSpellMessage(message) {
    return originOf(message)?.type === "spell" || !!spellOf(message);
}

function sameSpell(a, b) {
    const ua = originOf(a)?.uuid;
    return !!ua && ua === originOf(b)?.uuid;
}

function messagesAround(message) {
    const list = game.messages.contents;
    let index = list.indexOf(message);
    if (index < 0) index = list.findIndex((m) => m.id === message.id);
    return { list, index: index < 0 ? list.length - 1 : index };
}

/** The spell card (cast) message a save/damage/attack message belongs to; the message itself if none */
function groupOf(message) {
    if (isSpellCastMessage(message)) return message;
    const { list, index } = messagesAround(message);
    for (let i = index; i >= 0 && i >= index - 100; i--) {
        const candidate = list[i];
        if (isSpellCastMessage(candidate) && sameSpell(candidate, message)) return candidate;
    }
    return message;
}

/** Index just past the last message that belongs to this cast (stops at the next cast of the same spell) */
function groupEnd(group, list, index) {
    if (!isSpellCastMessage(group)) return list.length;
    for (let i = index + 1; i < list.length; i++) {
        const m = list[i];
        if (isSpellCastMessage(m) && sameSpell(m, group)) return i;
    }
    return list.length;
}

function toolbeltData(message) {
    return message?.flags?.[TOOLBELT]?.targetHelper ?? null;
}

function resolveTokens(uuids) {
    const tokens = [];
    for (const uuid of uuids ?? []) {
        if (typeof uuid !== "string") continue;
        const doc = fromUuidSync(uuid);
        if (doc?.actor && !tokens.some((t) => t.uuid === doc.uuid)) tokens.push(doc);
    }
    return tokens;
}

/** Targets of a spell message: ours (recorded at roll time), Toolbelt's, then the roll's own target */
function targetsFor(message, group) {
    const sources = [
        message.flags?.[MOD]?.targets,
        toolbeltData(message)?.targets,
        group?.flags?.[MOD]?.targets,
        toolbeltData(group)?.targets,
        ctxOf(message)?.target?.token ? [ctxOf(message).target.token] : null,
    ];
    for (const source of sources) {
        const tokens = resolveTokens(source);
        if (tokens.length) return tokens;
    }
    return [];
}

/**
 * The creature that rolled a save. The system stores its token as a plain id in the roll's context
 * (context.token = token.id), so resolve it through the message's speaker/scene rather than as a UUID.
 */
function tokenOfSaveMessage(message) {
    if (message.token) return message.token;
    const ctx = ctxOf(message);
    const id = ctx?.token ?? message.speaker?.token ?? null;
    const sceneId = message.speaker?.scene ?? null;
    const scene = (sceneId && game.scenes?.get?.(sceneId)) || canvas?.scene || null;
    const fromScene = id && scene?.tokens?.get?.(id);
    if (fromScene) return fromScene;
    return message.actor?.getActiveTokens?.(true, true)?.[0] ?? null;
}

/** The save result of a target for this cast: system save messages first, then PF2e Toolbelt */
function saveFor(group, token) {
    const { list, index } = messagesAround(group);
    const end = groupEnd(group, list, index);
    let found = null;
    for (let i = index; i < end; i++) {
        const m = list[i];
        const ctx = ctxOf(m);
        if (ctx?.type !== "saving-throw" || !sameSpell(m, group) || !ctx.outcome) continue;
        const saver = tokenOfSaveMessage(m);
        if (!(saver?.uuid === token.uuid || m.speaker?.token === token.id)) continue;
        // The first save counts; only a reroll (Hero Point, fortune effect) replaces it, not a second roll by mistake
        if (!found || ctx.isReroll) found = { outcome: ctx.outcome, messageId: m.id };
    }
    if (found) return found;

    const holders = [group, ...list.slice(index + 1, end).filter((m) => sameSpell(m, group) && toolbeltData(m))];
    for (const holder of holders.reverse()) {
        const variants = toolbeltData(holder)?.saveVariants ?? {};
        for (const variant of Object.values(variants)) {
            const save = variant?.saves?.[token.id];
            if (save?.success) return { outcome: save.success, messageId: holder.id, toolbelt: true };
        }
    }
    const stored = storedSaves(group)[token.id];
    if (stored?.success) return { outcome: stored.success, messageId: group.id, stored: true };
    const row = rthOutcome(rthRows(group)?.[token.id]?.outcome);
    if (row) return { outcome: row, messageId: group.id, rth: true };
    return null;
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
async function applyRoll(damage, token, { message = null, item = null, origin = null } = {}) {
    const actor = token.actor;
    // Persistent damage counts as 0 in a roll's total until it's rolled at the end of a turn,
    // so a roll that only adds persistent damage (Ignition's critical) still has to be applied
    const addsPersistent = (damage?.instances ?? []).some((i) => i.persistent);
    if (!damage || !actor || (!(damage.total > 0) && !addsPersistent)) return null;
    const ctx = ctxOf(message);
    const options = [...(ctx?.options ?? [])];
    const originOptions = options.filter((o) => o.startsWith("self:")).map((o) => o.replace(/^self/, "origin"));
    const originActor = message?.actor ?? origin;
    if (actor.alliance && originActor) {
        options.push(`origin:${actor.alliance === originActor.alliance ? "ally" : "enemy"}`);
    }
    if (!options.some((o) => o.startsWith("target"))) options.push(...actor.getSelfRollOptions("target"));
    const clone = actor.getContextualClone(originOptions, []);
    const rollOptions = new Set([
        ...options.filter((o) => !/^(?:self|target)(?::|$)/.test(o)),
        ...originOptions,
        ...clone.getSelfRollOptions(),
    ]);
    const params = {
        damage,
        token,
        item: message?.item ?? item,
        skipIWR: false,
        rollOptions,
        shieldBlockRequest: false,
        outcome: ctx?.outcome,
    };
    if (message) params[SHIELD_HINT] = message.id;
    await clone.applyDamage(params);
    return damage.total;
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

function rawDescription(spell) {
    return spell?._source?.system?.description?.value ?? spell?.system?.description?.value ?? "";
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
    return applied;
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
    const parts = [`<strong>${esc(spell.name)}</strong> → <strong>${esc(token.name)}</strong>: ${esc(degreeLabel(degree))}`];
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
            content: `<div class="psaa-chat">${parts.map((p) => `<p>${p}</p>`).join("")}</div>`,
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

/** Impulses are the Class Automation module's: it rolls their NPC saves itself */
function classModuleRolls(message) {
    if (isSpellMessage(message) || !game.modules.get(CLASS_MOD)?.active) return false;
    const item = saveRequestOf(message)?.item ?? message.item;
    return (item?.system?.traits?.value ?? []).includes("impulse");
}

const npcRolled = new Set();

/** GM: roll the save a card asks for, for every targeted creature no player owns (spells, actions, feats, items) */
async function rollNpcSaves(castMessage) {
    if (!setting("rollNpcSaves") || !isActiveGM()) return;
    if (castMessage.flags?.[MOD]?.awaitingArea) return;
    if (!isSpellCastMessage(castMessage) && !isUseMessage(castMessage)) return;
    if (classModuleRolls(castMessage)) return;
    const request = saveRequestOf(castMessage);
    if (!request || !SAVE_STATS.includes(request.statistic)) return;
    const spell = request.item ?? spellOf(castMessage) ?? castMessage.item;
    const defense = { statistic: request.statistic };
    const dc = request.dc;
    const user = castMessage.actor ?? spell?.actor ?? null;
    for (const token of targetsFor(castMessage, castMessage)) {
        const actor = token.actor;
        if (!actor || isPlayerCreature(actor) || actor === user) continue;
        if (saveFor(castMessage, token)) continue;
        if (rthAutoRolls(castMessage, token.id, true)) continue; // Reyzor's Target Helper rolls it
        const rolledKey = `${castMessage.id}|${token.id}`;
        if (npcRolled.has(rolledKey)) continue;
        npcRolled.add(rolledKey);
        const statistic = actor.saves?.[defense.statistic];
        if (!statistic) continue;
        if (setting("hideSaveCards")) {
            const variantId = targetHelperOn() ? thVariantFor(castMessage, defense.statistic) : null;
            try {
                const save = await rollSaveQuietly({ token, statistic: defense.statistic, dc, item: spell, origin: castMessage.actor ?? spell?.actor, secret: setting("privateNpcSaves") });
                if (save) await writeTargetHelperSave(castMessage, variantId, token.id, variantId ? save : { ...save, dc, token: token.uuid });
            } catch (err) {
                warn(`Could not roll ${actor.name}'s save`, err);
            }
            continue;
        }
        try {
            await statistic.roll({
                dc: { value: dc },
                item: spell,
                origin: castMessage.actor ?? spell?.actor,
                skipDialog: true,
                messageMode: setting("privateNpcSaves") ? "blind" : "public",
                rollMode: setting("privateNpcSaves") ? "blindroll" : "publicroll",
            });
        } catch (err) {
            warn(`Could not roll ${actor.name}'s save`, err);
        }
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
    const castRank = originOf(message)?.castRank ?? spell.rank;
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

/* -------------------------------------------- */
/*  Persistent damage each turn                 */
/* -------------------------------------------- */

function workbenchAppliesPersistent() {
    if (!game.modules.get(WORKBENCH)?.active) return false;
    try {
        return !!game.settings.get(WORKBENCH, "applyPersistentDamage");
    } catch {
        return false;
    }
}

/** The system posts persistent damage at the end of a creature's turn; apply it and roll the flat check */
async function applyPersistentDamage(message) {
    if (!setting("applyPersistentEachTurn") || !isActiveGM() || workbenchAppliesPersistent()) return;
    if (message.flags?.[MOD]?.persistentApplied || message.flags?.[MOD]?.display) return;
    const roll = message.rolls?.[0];
    const isPersistentRoll =
        !!roll?.options?.evaluatePersistent ||
        (roll?.instances ?? []).some((i) => i.persistent && i.options?.evaluatePersistent);
    if (!isPersistentRoll) return;
    const originUuid = originOf(message)?.uuid;
    const condition = originUuid ? fromUuidSync(originUuid) : null;
    if (condition?.type !== "condition" || !condition.system?.persistent) return;
    const actor = condition.actor;
    const token = message.token ?? actor?.getActiveTokens?.(true, true)?.[0] ?? actor?.token ?? null;
    if (!actor || !token) return;
    try {
        await message.update({ [`flags.${MOD}.persistentApplied`]: true });
    } catch {
        /* still apply */
    }
    await applyRoll(roll, token, { message });
    if (setting("persistentRecovery") && typeof condition.rollRecovery === "function") {
        await condition.rollRecovery();
    }
}

/* -------------------------------------------- */
/*  Stunned and Frightened each turn            */
/* -------------------------------------------- */

const DOUBLE_FRIGHTENED_REDUCTION = ["dwarven-doughtiness", "calm-and-centered"];

function workbenchSetting(key) {
    if (!game.modules.get(WORKBENCH)?.active) return false;
    try {
        return !!game.settings.get(WORKBENCH, key);
    } catch {
        return false;
    }
}

/** A condition this module may change: stored on the actor, not granted by an effect (those end with the effect) */
function adjustableCondition(actor, slug) {
    const condition = actor?.itemTypes?.condition?.find((c) => c.slug === slug && c.active !== false);
    if (!condition || condition.isLocked) return null;
    const value = condition._source?.system?.value?.value ?? condition.value;
    return typeof value === "number" && value > 0 ? { condition, value } : null;
}

async function setConditionValue(actor, condition, value) {
    if (value <= 0) await actor.decreaseCondition(condition, { forceRemove: true });
    else await game.pf2e.ConditionManager.updateConditionValue(condition.id, actor, value);
}

/**
 * Stunned: "Each time you regain actions, reduce the number you regain by your stunned value, then reduce your
 * stunned value by the number of actions you lost." (3 actions, 4 if quickened; stunned overrides slowed)
 */
async function reduceStunned(actor) {
    const found = adjustableCondition(actor, "stunned");
    if (!found) return;
    const regained = 3 + (actor.hasCondition?.("quickened") ? 1 : 0);
    const lost = Math.min(found.value, regained);
    const remaining = found.value - lost;
    await setConditionValue(actor, found.condition, remaining);
    await postConditionNote(actor, t(remaining > 0 ? "Chat.StunnedLeft" : "Chat.StunnedEnds", { actor: esc(actor.name), lost, remaining }));
}

/** Frightened: "At the end of each of your turns, the value of your frightened condition decreases by 1." */
async function reduceFrightened(actor) {
    const found = adjustableCondition(actor, "frightened");
    if (!found) return;
    const by = actor.items.some((i) => DOUBLE_FRIGHTENED_REDUCTION.includes(i.slug)) ? 2 : 1;
    await setConditionValue(actor, found.condition, found.value - by);
}

async function postConditionNote(actor, html) {
    try {
        await ChatMessage.create({
            speaker: ChatMessage.getSpeaker({ actor }),
            content: `<div class="psaa-chat"><p>${html}</p></div>`,
            flags: { [MOD]: { conditionNote: true } },
        });
    } catch (err) {
        log("Could not post the condition note:", err?.message);
    }
}

function onStartTurnConditions(combatant) {
    if (!setting("enabled") || !setting("reduceConditions") || !isActiveGM()) return;
    if (workbenchSetting("autoReduceStunned")) return;
    const actor = combatant?.actor;
    if (actor) reduceStunned(actor).catch((err) => warn("Stunned", err));
}

function onEndTurnConditions(combatant) {
    if (!setting("enabled") || !setting("reduceConditions") || !isActiveGM()) return;
    if (workbenchSetting("decreaseFrightenedConditionEachTurn")) return;
    const actor = combatant?.actor;
    if (actor) reduceFrightened(actor).catch((err) => warn("Frightened", err));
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
/*  Hooks                                       */
/* -------------------------------------------- */

function onPreCreateChatMessage(message, _data, _options, userId) {
    if (userId === game.user.id && pendingLucky) onLuckyReroll(message);
    const ctx = ctxOf(message);
    const useCard = USE_ITEM_TYPES.includes(message.item?.type) && !(message.rolls?.length > 0) && (!ctx || ctx.type === "self-effect") && isItemCardHtml(message);
    if (userId !== game.user.id || !setting("enabled") || !(isSpellMessage(message) || useCard)) return;
    if (willPlaceArea(message)) {
        // The area decides who's affected: don't use whatever was targeted before, and hold saves until it's placed
        message.updateSource({ [`flags.${MOD}.awaitingArea`]: true });
    } else {
        const targets = [...(game.user.targets ?? [])].map((t) => t.document?.uuid).filter(Boolean);
        if (targets.length) message.updateSource({ [`flags.${MOD}.targets`]: targets });
    }
    // Remember what saves the card asks for while the item still exists (a consumable is gone once used)
    if (useCard) {
        const requests = saveRequestsOf(message).map(({ item, ...r }) => ({ ...r, itemUuid: item?.uuid ?? null, itemName: item?.name ?? null }));
        if (requests.length) message.updateSource({ [`flags.${MOD}.saveRequests`]: requests });
    }
}

async function onCreateChatMessage(message, _options, userId) {
    if (!setting("enabled")) return;
    if (userId === game.user.id && LUCKY_TYPES.includes(ctxOf(message)?.type)) {
        onLuckyCheck(message).catch((err) => warn("Lucky Number", err));
    }
    if (isActiveGM() && !message.flags?.[MOD]?.display) promptPlayerSaves(message).catch((err) => warn("Save prompt", err));
    if (userId === game.user.id && isUseMessage(message) && !message.flags?.[MOD]?.display) {
        placeAreaFor(message).catch((err) => warn("Area", err));
    }
    if (isActiveGM() && ["saving-throw", "damage-roll"].includes(ctxOf(message)?.type)) {
        const group = isSpellMessage(message) ? message : groupOfAny(message);
        if (group) checkInstantResolved(group).catch((err) => warn("Areas", err));
    }
    if (!isSpellMessage(message)) {
        if (isActiveGM() && isUseMessage(message) && !message.flags?.[MOD]?.display) await rollNpcSaves(message).catch((err) => warn("NPC saves", err));
        await applyPersistentDamage(message).catch((err) => warn("Persistent damage", err));
        return;
    }
    if (message.flags?.[MOD]?.display) return;
    // Summon spells have no save or attack, so their cards carry no roll context: check them first
    if (userId === game.user.id && isSpellCastMessage(message)) {
        onSummonCast(message).catch((err) => warn("Summon", err));
        onLuckyNumberCast(message).catch((err) => warn("Lucky Number", err));
    }
    const ctx = ctxOf(message);
    if (!ctx) return;

    if (userId === game.user.id && ctx.type === "attack-roll") {
        autoRollSpellDamage(message).catch((err) => warn(err));
    }

    if (!isActiveGM()) return;

    try {
        switch (ctx.type) {
            case "spell-cast":
                await rollNpcSaves(message);
                break;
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
                    for (const token of targetsFor(message, group)) await processSaveTarget(group, token);
                }
                break;
            }
            case "attack-roll":
                await processAttackEffects(message);
                break;
        }
    } catch (err) {
        warn("Error while handling a spell message", err);
    }
}

async function onUpdateChatMessage(message, changes) {
    if (!setting("enabled") || !isActiveGM()) return;
    if (changes?.flags?.[TOOLBELT]?.targetHelper?.targets || changes?.flags?.[MOD]?.targets || changes?.flags?.[MOD]?.awaitingArea === false) {
        promptPlayerSaves(message).catch((err) => warn("Save prompt", err));
        rollNpcSaves(message).catch((err) => warn(err));
    }
    // A save or attack card whose result the GM adjusted
    const ctx = ctxOf(message);
    if (changes?.flags?.pf2e?.context?.outcome && isSpellMessage(message)) {
        if (ctx?.type === "saving-throw") {
            const token = tokenOfSaveMessage(message);
            if (token) await processSaveTarget(groupOf(message), token);
        } else if (ctx?.type === "attack-roll") {
            await processAttackEffects(message, { changed: true });
        }
        return;
    }
    const rthChanged = !!changes?.flags?.[RTH]?.saves?.targets;
    const storedChanged = !!(changes?.flags?.[MOD]?.saves || changes?.flags?.[CLASS_MOD]?.saves) || rthChanged;
    if (changes?.flags?.[TOOLBELT]?.targetHelper?.saveVariants || storedChanged) checkInstantResolved(message).catch((err) => warn("Areas", err));
    if ((!changes?.flags?.[TOOLBELT]?.targetHelper && !storedChanged) || !isSpellMessage(message)) return;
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


/* -------------------------------------------- */
/*  PF2e Toolbelt's Target Helper               */
/* -------------------------------------------- */

const Q_TH_SAVE = `${MOD}.thSave`;
const Q_SAVE_PROMPT = `${MOD}.savePrompt`;

function targetHelperOn() {
    if (!game.modules.get(TOOLBELT)?.active) return false;
    try {
        return !!game.settings.get(TOOLBELT, "targetHelper.enabled");
    } catch {
        return false;
    }
}

/* Reyzor's PF2e Target Helper (a separate module from Toolbelt's) */
const RTH = "pf2e-target-helper";

function rthOn() {
    return !!game.modules.get(RTH)?.active;
}

function rthSetting(key) {
    try {
        return game.settings.get(RTH, key);
    } catch {
        return undefined;
    }
}

/** Its save rows on a card: { tokenId: { outcome, isNPC, … } } */
function rthRows(message) {
    return message?.flags?.[RTH]?.saves?.targets ?? null;
}

/** Its outcome as one of DEGREES */
function rthOutcome(value) {
    if (typeof value === "number") return DEGREES[value] ?? null;
    if (typeof value !== "string" || !value) return null;
    if (DEGREES.includes(value)) return value;
    const camel = value.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return DEGREES.includes(camel) ? camel : null;
}

/** Does it auto-roll this creature's save itself? */
function rthAutoRolls(message, tokenId, npc) {
    if (!rthOn() || !rthRows(message)?.[tokenId]) return false;
    const mode = rthSetting("multipleTargetAutoRoll");
    if (!mode || mode === "no") return false;
    return mode === "npc" ? npc : true;
}

/** Either Target Helper (Toolbelt's or Reyzor's) is on */
function anyTargetHelper() {
    return targetHelperOn() || rthOn();
}

/** Target Helper already shows the damage on its card, per target: don't post a second copy */
function deferDamageCards() {
    return setting("deferToTargetHelper") && anyTargetHelper();
}

/** The Target Helper save section on a message that matches this save, if there is one */
function thVariantFor(message, statistic) {
    const variants = toolbeltData(message)?.saveVariants ?? {};
    for (const [id, variant] of Object.entries(variants)) {
        if (variant?.statistic === statistic) return id;
    }
    return null;
}

/** Roll a save without a chat card; resolves to what Target Helper stores for a save */
async function rollSaveQuietly({ token, statistic, dc, item, origin, secret, skipDialog = true }) {
    const stat = token.actor?.saves?.[statistic] ?? token.actor?.getStatistic?.(statistic);
    if (!stat) return null;
    let captured = null;
    const roll = await stat.roll({
        dc: { value: dc },
        item,
        origin,
        skipDialog,
        createMessage: false,
        callback: (r, success, rollMessage) => {
            captured = { roll: r, success, flags: rollMessage?.flags?.pf2e ?? {} };
        },
    });
    const r = captured?.roll ?? roll;
    if (!r) return null;
    const ctx = captured?.flags?.context ?? {};
    const success = captured?.success ?? ctx.outcome;
    if (!success) return null;
    const die = r.dice?.[0]?.total ?? r.terms?.[0]?.total ?? 10;
    return {
        die: Math.min(20, Math.max(1, die)),
        dosAdjustments: ctx.dosAdjustments ?? {},
        modifiers: (captured?.flags?.modifiers ?? [])
            .filter((m) => m.enabled)
            .map((m) => ({ excluded: false, label: m.label, modifier: m.modifier, slug: m.slug ?? "unknown" })),
        notes: ctx.notes ?? [],
        private: !!secret,
        roll: JSON.stringify(r.toJSON()),
        significantModifiers: [],
        statistic,
        success,
        unadjustedOutcome: ctx.unadjustedOutcome ?? null,
        value: r.total,
    };
}

/** Store a save in Target Helper's section of a message (the GM does the update) */
async function writeTargetHelperSave(message, variantId, tokenId, data, extra = null, { replace = false } = {}) {
    // A row in Reyzor's Target Helper takes the result there
    const rth = !extra && !variantId && rthOn() && !!rthRows(message)?.[tokenId];
    const payload = { messageId: message.id, variantId, tokenId, data, extra, rth, replace };
    if (isActiveGM()) return handleTargetHelperSave(payload);
    const gm = game.users.activeGM;
    if (!gm) return null;
    try {
        return await gm.query(Q_TH_SAVE, payload, { timeout: 30_000 });
    } catch (err) {
        warn("The GM couldn't record the save", err);
        return null;
    }
}

async function handleTargetHelperSave({ messageId, variantId, tokenId, data, extra = null, rth = false, replace = false }) {
    if (!isActiveGM()) return false;
    const message = game.messages.get(messageId);
    if (!message) return false;
    if (rth) {
        // Reyzor's Target Helper row: it reads the outcome
        if (!replace && rthOutcome(rthRows(message)?.[tokenId]?.outcome)) return false;
        await message.update({ [`flags.${RTH}.saves.targets.${tokenId}.outcome`]: data.success });
        return true;
    }
    if (extra) {
        // A second save the card asks for (only on its own Saves list)
        if (!replace && storedSaves(message)[tokenId]?.extra?.[extra]) return false;
        const update = { [`flags.${MOD}.saves.${tokenId}.extra.${extra}`]: data };
        if (!message.flags?.[MOD]?.saves?.[tokenId]?.token && data.token) update[`flags.${MOD}.saves.${tokenId}.token`] = data.token;
        await message.update(update);
        return true;
    }
    if (!variantId) {
        // No Target Helper section for this save: keep it in the card's own Saves list
        if (!replace && storedSaves(message)[tokenId]?.success) return false;
        await message.update({ [`flags.${MOD}.saves.${tokenId}`]: data });
        return true;
    }
    if (!replace && toolbeltData(message)?.saveVariants?.[variantId]?.saves?.[tokenId]) return false;
    await message.update({ [`flags.${TOOLBELT}.targetHelper.saveVariants.${variantId}.saves.${tokenId}`]: data });
    return true;
}

/* -------------------------------------------- */
/*  Asking players to roll their saves          */
/* -------------------------------------------- */

const SAVE_STATS = ["fortitude", "reflex", "will"];

/** Item types whose chat card can ask creatures for a save (spells are handled on their own) */
const USE_ITEM_TYPES = ["action", "feat", "consumable", "equipment", "weapon", "shield", "armor"];

function useItemType(message) {
    return message?.item?.type ?? originOf(message)?.type ?? null;
}

/** Every save an item's text asks for, in order, one per save type: [{ statistic, basic, dc }] */
function savesInText(item, fallbackDC = null) {
    const html = rawDescription(item);
    const owner = item?.actor;
    const out = [];
    for (const m of html.matchAll(/@Check\[((?:fortitude|reflex|will)[^\]]*)\]/gi)) {
        const parts = m[1].split("|");
        const statistic = parts[0].trim().toLowerCase();
        if (out.some((o) => o.statistic === statistic)) continue;
        const params = Object.fromEntries(parts.slice(1).map((p) => { const [k, ...v] = p.split(":"); return [k.trim(), v.join(":").trim() || true]; }));
        // A save the user rolls on themselves isn't asked of the targets
        if (params.roller === "self" || params.rollerRole === "origin") continue;
        const statDC = (slug) => {
            try {
                return owner?.getStatistic?.(slug, { item })?.dc?.value ?? null;
            } catch {
                return null;
            }
        };
        const physical = !["action", "feat", "spell"].includes(item?.type);
        let dc = Number(params.dc);
        if (Number.isFinite(dc)) {
            // A fixed DC moves with an elite or weak creature, as the system's own link does
            if (owner?.isElite) dc += 2;
            else if (owner?.isWeak) dc -= 2;
        } else if (typeof params.dc === "string" && /^resolve\(/.test(params.dc)) {
            dc = statDC("class-spell") ?? fallbackDC;
        } else if (typeof params.against === "string") {
            dc = statDC(params.against);
        } else {
            // No DC written: a spell's own DC, else (actions and feats only) the creature's class DC
            dc = fallbackDC ?? (physical ? null : statDC("class") ?? owner?.system?.attributes?.classDC?.value ?? null);
        }
        if (!Number.isFinite(dc)) continue;
        dc += Number(params.adjustment) || 0;
        out.push({ statistic, basic: params.basic === true || params.basic === "true", dc });
    }
    return out;
}

function fromUuidQuiet(uuid) {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
}

/**
 * Every save a card asks for, the first one first: a spell's defense (plus any other save its text asks for), or the
 * saves written in an action's, feat's or item's text. Kept on the card when it's made, so a used-up consumable
 * still knows.
 */
function saveRequestsOf(message) {
    const kept = message?.flags?.[MOD]?.saveRequests;
    if (Array.isArray(kept)) {
        const item = fromUuidQuiet(kept[0]?.itemUuid) ?? message.item ?? null;
        return kept.map((r) => ({ ...r, item }));
    }
    const spell = spellOf(message);
    if (spell) {
        const defense = spell.system?.defense?.save;
        const dc = spell.spellcasting?.statistic?.dc?.value;
        if (typeof dc !== "number") return [];
        const out = defense?.statistic ? [{ statistic: defense.statistic, basic: !!defense.basic, dc, item: spell }] : [];
        for (const extra of savesInText(spell, dc)) if (!out.some((o) => o.statistic === extra.statistic)) out.push({ ...extra, item: spell });
        // A spell with no listed defense asks for a save only if its text has one
        return out;
    }
    const item = message?.item;
    if (!item || !USE_ITEM_TYPES.includes(item.type)) return [];
    return savesInText(item).map((r) => ({ ...r, item, itemUuid: item.uuid }));
}

/** What save a card asks for first */
function saveRequestOf(message) {
    return saveRequestsOf(message)[0] ?? null;
}

/** Is a card the one that starts the effect (a cast, or an action/feat card), not a roll? */
/** Is a message the system's own item or action card (not a damage-taken, note or other message naming the item)? */
function isItemCardHtml(message) {
    const html = message?.content;
    if (typeof html !== "string" || !html.length) return true; // nothing to tell from (before it's rendered)
    return /\bchat-card\b/.test(html) && /\b(?:item|action)-card\b/.test(html);
}

function isUseMessage(message) {
    if (isSpellCastMessage(message)) return true;
    if ((message.rolls?.length ?? 0) > 0) return false;
    const ctx = ctxOf(message);
    if (ctx && ctx.type !== "self-effect") return false;
    if (message.flags?.pf2e?.appliedDamage || message.flags?.[MOD]?.display) return false;
    if (!isItemCardHtml(message)) return false;
    return USE_ITEM_TYPES.includes(useItemType(message));
}

function playerResponder(actor) {
    const users = game.users.filter((u) => u.active && !u.isGM && actor?.testUserPermission?.(u, "OWNER"));
    return users.find((u) => u.character?.id === actor?.id) ?? users[0] ?? null;
}

/**
 * A creature on the players' side rolls its own saves: anything a player owns, and every player character or
 * familiar, even one only the GM owns
 */
function isPlayerCreature(actor) {
    if (!actor) return false;
    if (actor.hasPlayerOwner) return true;
    return ["character", "familiar"].includes(actor.type);
}

/** Who rolls a player creature's save: its player if they're logged in, otherwise the GM */
function saveResponder(actor) {
    return playerResponder(actor) ?? (setting("savePromptGM") ? game.users.activeGM : null) ?? null;
}

const promptedSaves = new Set();

/** GM: ask the players whose creatures are targeted to roll their saves */
async function promptPlayerSaves(message) {
    if (!setting("promptPlayerSaves") || !isActiveGM() || !isUseMessage(message)) return;
    if (message.flags?.[MOD]?.awaitingArea) return;
    const request = saveRequestOf(message);
    if (!request || !SAVE_STATS.includes(request.statistic)) return;
    const tokens = targetsFor(message, message);
    for (const token of tokens) {
        const actor = token.actor;
        if (!isPlayerCreature(actor)) continue;
        const key = `${message.id}|${token.id}`;
        if (promptedSaves.has(key)) continue;
        if (saveFor(message, token)) continue;
        if (rthAutoRolls(message, token.id, false)) continue; // Reyzor's Target Helper rolls it
        const user = saveResponder(actor);
        if (!user) continue;
        promptedSaves.add(key);
        const data = {
            messageId: message.id,
            tokenUuid: token.uuid,
            statistic: request.statistic,
            basic: request.basic,
            dc: request.dc,
            itemUuid: request.item?.uuid ?? null,
            originUuid: message.actor?.uuid ?? request.item?.actor?.uuid ?? null,
            variantId: thVariantFor(message, request.statistic),
        };
        if (user.isSelf) handleSavePrompt(data).catch((err) => log("Save prompt:", err?.message));
        else user.query(Q_SAVE_PROMPT, data, { timeout: 600_000 }).catch((err) => log("Save prompt:", err?.message));
    }
}

/** Player's client: the save prompt */
async function handleSavePrompt(data) {
    const message = game.messages.get(data.messageId);
    const token = await fromUuid(data.tokenUuid);
    const actor = token?.actor;
    if (!message || !actor) return false;
    let item = null;
    let origin = null;
    try {
        item = data.itemUuid ? await fromUuid(data.itemUuid) : null;
        origin = data.originUuid ? await fromUuid(data.originUuid) : null;
    } catch {
        /* not visible to this player */
    }
    item ??= spellOf(message) ?? message.item ?? null;
    origin ??= message.actor ?? null;
    const saveLabel = game.i18n.localize(CONFIG.PF2E?.saves?.[data.statistic] ?? data.statistic);
    const showDC = (() => {
        try {
            return !!game.pf2e?.settings?.metagame?.dcs;
        } catch {
            return false;
        }
    })();
    const content = t("Prompt.Content", {
        origin: esc(origin?.name ?? message.actor?.name ?? "?"),
        item: esc(item?.name ?? message.item?.name ?? ""),
        target: esc(token.name),
        save: esc(`${data.basic ? `${t("Prompt.Basic")} ` : ""}${saveLabel}`),
        dc: showDC ? ` (DC ${data.dc})` : "",
    });
    const roll = await foundry.applications.api.DialogV2.confirm({
        window: { title: t("Prompt.Title", { save: saveLabel }), icon: "fa-solid fa-shield-halved" },
        content: `<p>${content}</p>`,
        yes: { label: t("Prompt.Roll"), icon: "fa-solid fa-dice-d20", default: true },
        no: { label: t("Prompt.Later") },
        rejectClose: false,
        modal: false,
    }).catch(() => false);
    if (!roll) return false;
    // Rolled already some other way while the prompt was open?
    const live = game.messages.get(data.messageId);
    if (data.variantId && toolbeltData(live)?.saveVariants?.[data.variantId]?.saves?.[token.id]) return false;
    if (storedSaves(live)[token.id]) return false;
    if (setting("hideSaveCards")) {
        const roll = (skipDialog) => rollSaveQuietly({ token, statistic: data.statistic, dc: data.dc, item, origin, skipDialog });
        let save = await roll(false);
        if (save) save = await luckyQuietSave(actor, save, () => roll(true));
        if (save) await writeTargetHelperSave(message, data.variantId, token.id, data.variantId ? save : { ...save, dc: data.dc, token: token.uuid });
        return !!save;
    }
    const statistic = actor.saves?.[data.statistic] ?? actor.getStatistic?.(data.statistic);
    await statistic?.roll({ dc: { value: data.dc }, item, origin });
    return true;
}

/* -------------------------------------------- */
/*  Lucky Number                                */
/* -------------------------------------------- */

const LUCKY = {
    spell: "rDDYGY2ekZ1yVv7q",
    effect: "Compendium.pf2e.spell-effects.Item.fvIlSZPwojixVvyZ",
    action: "kUME7DMhhHH6eIiH",
};
const SHIELD_MOD = "pf2e-shield-block-prompt";
let pendingLucky = null;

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

function reactionAvailable(actor) {
    const api = game.modules.get(SHIELD_MOD)?.active ? game.modules.get(SHIELD_MOD)?.api : null;
    return api?.isReactionAvailable ? !!api.isReactionAvailable(actor, "general") : true;
}

async function spendReaction(actor, what) {
    const api = game.modules.get(SHIELD_MOD)?.active ? game.modules.get(SHIELD_MOD)?.api : null;
    if (api?.markReactionUsed) await api.markReactionUsed(actor, "general", what);
}

function naturalD20(roll) {
    const die = (roll?.dice ?? []).find((d) => d.faces === 20);
    return die?.total ?? null;
}

const LUCKY_TYPES = ["attack-roll", "saving-throw", "skill-check"];

/** Roller's client: their d20 came up as their lucky number → offer That's My Number */
async function onLuckyCheck(message) {
    if (!setting("luckyNumber")) return;
    const ctx = ctxOf(message);
    if (!LUCKY_TYPES.includes(ctx?.type) || ctx.isReroll) return;
    const actor = message.actor;
    const effect = luckyEffect(actor);
    const number = effect?.flags?.[MOD]?.luckyNumber ?? effect?.system?.badge?.value;
    if (!effect || typeof number !== "number") return;
    if (message.blind || ctx.secret || (ctx.options ?? []).includes("secret")) return;
    if (naturalD20(message.rolls?.[0]) !== number) return;
    if (!reactionAvailable(actor)) return;
    const reroll = await foundry.applications.api.DialogV2.confirm({
        window: { title: t("Lucky.Title"), icon: "fa-solid fa-clover" },
        content: `<p>${t("Lucky.Content", { number })}</p>`,
        yes: { label: t("Lucky.Reroll"), icon: "fa-solid fa-dice", default: true },
        no: { label: t("Lucky.Keep") },
        rejectClose: false,
        modal: false,
    }).catch(() => false);
    if (!reroll) return;
    pendingLucky = { actorUuid: actor.uuid, number, at: Date.now() };
    await spendReaction(actor, t("Lucky.Action"));
    try {
        await game.pf2e.Check.rerollFromMessage(message, { keep: "new" });
    } catch (err) {
        warn("Could not reroll", err);
        pendingLucky = null;
        return;
    }
    await endLuckyNumber(actor);
}

/** The spell ends and the caster is immune until their next daily preparations */
async function endLuckyNumber(actor) {
    const live = luckyEffect(actor);
    if (live) await live.delete();
    await actor.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name: t("Lucky.Immunity"),
            img: "icons/magic/control/buff-luck-fortune-green.webp",
            system: {
                slug: `${MOD}-lucky-number-immunity`,
                description: { value: `<p>${t("Lucky.ImmunityText")}</p>` },
                duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
                tokenIcon: { show: false },
                rules: [],
            },
            flags: { [MOD]: { luckyImmune: true } },
        },
    ]);
}

/** A save rolled without a chat card (it goes on the spell's card): That's My Number works the same way */
async function luckyQuietSave(actor, save, rerollFn) {
    if (!setting("luckyNumber") || save.private) return save;
    const effect = luckyEffect(actor);
    const number = effect?.flags?.[MOD]?.luckyNumber ?? effect?.system?.badge?.value;
    if (!effect || typeof number !== "number" || save.die !== number || !reactionAvailable(actor)) return save;
    const reroll = await foundry.applications.api.DialogV2.confirm({
        window: { title: t("Lucky.Title"), icon: "fa-solid fa-clover" },
        content: `<p>${t("Lucky.Content", { number })}</p>`,
        yes: { label: t("Lucky.Reroll"), icon: "fa-solid fa-dice", default: true },
        no: { label: t("Lucky.Keep") },
        rejectClose: false,
        modal: false,
    }).catch(() => false);
    if (!reroll) return save;
    await spendReaction(actor, t("Lucky.Action"));
    const again = await rerollFn().catch(() => null);
    if (!again) return save;
    if (again.die === number) again.success = "criticalFailure";
    again.lucky = again.die === number ? "again" : "rerolled";
    await endLuckyNumber(actor);
    return again;
}

/** Same client, while the reroll's message is created: the same number again is a critical failure */
function onLuckyReroll(message) {
    if (!pendingLucky) return;
    const ctx = ctxOf(message);
    if (!ctx?.isReroll || message.actor?.uuid !== pendingLucky.actorUuid) return;
    const { number } = pendingLucky;
    pendingLucky = null;
    const roll = message.rolls?.[0];
    if (naturalD20(roll) !== number) return;
    const rolls = message.rolls.map((r, i) => {
        const json = r.toJSON();
        if (i === 0) json.options = { ...(json.options ?? {}), degreeOfSuccess: 0 };
        return json;
    });
    message.updateSource({
        rolls,
        "flags.pf2e.context.outcome": "criticalFailure",
        flavor: `${message.flavor ?? ""}<div class="psaa-flavor"><strong>${esc(t("Lucky.Action"))}:</strong> ${esc(t("Lucky.Again", { number }))}</div>`,
    });
}

/* -------------------------------------------- */
/*  Placing and cleaning up areas               */
/* -------------------------------------------- */

const Q_AREA = `${MOD}.area`;
const AREA_TYPES = ["burst", "cone", "cube", "cylinder", "emanation", "line", "ring", "square"];

function paragraphLabel(html) {
    return html.match(/^\s*<strong>\s*([^<]+?)\s*<\/strong>/i)?.[1]?.replace(/:$/, "").trim() ?? null;
}

/** The areas an item can make: a spell's area, or the @Template links in an action's text (with their option) */
function areaSpecs(item) {
    if (!item) return [];
    if (item.type === "spell") {
        const area = item.system?.area;
        if (!area?.type || !AREA_TYPES.includes(area.type)) return [];
        const rangeText = String(item.system?.range?.value ?? "");
        const range = Number(rangeText.match(/(\d+)\s*(?:feet|foot|ft)/i)?.[1]) || null;
        return [{ type: area.type, distance: Number(area.value) || 5, width: 5, range, variant: null }];
    }
    const html = rawDescription(item);
    const specs = [];
    for (const m of html.matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
        const body = m[2];
        const label = paragraphLabel(body);
        const variant = label && !/^(?:level|heightened|trigger|requirements?|frequency|critical|success|failure)/i.test(label) ? label : null;
        for (const t of body.matchAll(/@Template\[([^\]]+)\]/g)) {
            const parts = t[1].split("|");
            const params = Object.fromEntries(parts.map((p) => { const [k, ...v] = p.split(":"); return [k.trim(), v.join(":").trim()]; }));
            const type = (params.type ?? parts[0]).trim();
            if (!AREA_TYPES.includes(type)) continue;
            const sentence = stripTags(body.slice(Math.max(0, t.index - 200), t.index + 300));
            const range = Number(sentence.match(/within (\d+) feet/i)?.[1]) || null;
            specs.push({ type, distance: Number(params.distance) || 5, width: Number(params.width) || 5, range, variant });
        }
    }
    return specs;
}

/** How long an area stays: instant, or a number of the caster's turn ends (Sustain resets it) */
function areaLifetime(item) {
    const text = item?.type === "spell"
        ? `${item.system?.duration?.value ?? ""} ${item.system?.duration?.sustained ? "sustain" : ""}`
        : stripTags(rawDescription(item));
    const lower = text.toLowerCase();
    const sustainable = /\bsustain/.test(lower);
    const minutes = Number(lower.match(/(\d+)\s*minutes?/)?.[1]) || null;
    const rounds = Number(lower.match(/(\d+)\s*rounds?/)?.[1]) || null;
    const maxRounds = minutes ? minutes * 10 : rounds ?? null;
    if (/until the end of your next turn/.test(lower) || (sustainable && maxRounds)) {
        return { mode: "timed", turns: 2, sustainable, maxRounds };
    }
    if (maxRounds) return { mode: "timed", turns: maxRounds, sustainable: false, maxRounds };
    if (item?.type === "spell" && String(item.system?.duration?.value ?? "").trim()) return { mode: "timed", turns: 10, sustainable, maxRounds: 10 };
    return { mode: "instant", turns: 0, sustainable: false, maxRounds: null };
}

function tokenRect(doc) {
    const size = canvas.grid.size;
    return { x: doc.x, y: doc.y, w: (doc.width ?? 1) * size, h: (doc.height ?? 1) * size };
}

/** Feet from a token's space to a point (PF2e counting: 5-10-5 diagonals) */
function feetFromToken(doc, point) {
    const r = tokenRect(doc);
    const size = canvas.grid.size;
    const dx = Math.max(0, r.x - point.x, point.x - (r.x + r.w)) / size;
    const dy = Math.max(0, r.y - point.y, point.y - (r.y + r.h)) / size;
    const diag = Math.min(dx, dy);
    const straight = Math.max(dx, dy) - diag;
    return Math.round((straight + diag + Math.floor(diag / 2)) * (canvas.scene?.grid?.distance ?? 5));
}

/** Where a cone or line starts on the caster's space, and its direction, for a mouse position */
function anchorFor(doc, mouse, free) {
    const r = tokenRect(doc);
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    let angle = Math.atan2(mouse.y - cy, mouse.x - cx);
    if (!free) angle = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    // ray from the center to the edge of the space
    const tx = Math.abs(dx) < 1e-6 ? Infinity : r.w / 2 / Math.abs(dx);
    const ty = Math.abs(dy) < 1e-6 ? Infinity : r.h / 2 / Math.abs(dy);
    const k = Math.min(tx, ty);
    return { x: cx + dx * k, y: cy + dy * k, angle };
}

/** Is a point inside the shape we're about to place? (for the preview) */
function shapeContains(shape, point) {
    const dx = point.x - shape.x;
    const dy = point.y - shape.y;
    switch (shape.type) {
        case "circle":
            return Math.hypot(dx, dy) <= shape.radius + 1;
        case "rectangle":
            return point.x >= shape.x && point.x <= shape.x + shape.width && point.y >= shape.y && point.y <= shape.y + shape.height;
        case "cone": {
            const dist = Math.hypot(dx, dy);
            if (dist > shape.radius + 1 || dist < 1) return false;
            const dir = (shape.rotation * Math.PI) / 180;
            let diff = Math.atan2(dy, dx) - dir;
            diff = Math.atan2(Math.sin(diff), Math.cos(diff));
            return Math.abs(diff) <= Math.PI / 4 + 0.01;
        }
        case "line": {
            const dir = (shape.rotation * Math.PI) / 180;
            const along = dx * Math.cos(dir) + dy * Math.sin(dir);
            const across = -dx * Math.sin(dir) + dy * Math.cos(dir);
            return along >= 0 && along <= shape.length && Math.abs(across) <= shape.width / 2;
        }
        case "emanation": {
            const b = shape.base;
            const size = canvas.grid.size;
            const ex = Math.max(0, b.x - point.x, point.x - (b.x + b.width * size));
            const ey = Math.max(0, b.y - point.y, point.y - (b.y + b.height * size));
            return Math.hypot(ex, ey) <= shape.radius + 1;
        }
    }
    return false;
}

function drawShape(g, shape, { color, valid }) {
    g.clear();
    const fill = valid ? color : 0xcc2222;
    g.lineStyle(3, fill, 0.9);
    g.beginFill(fill, 0.25);
    switch (shape.type) {
        case "circle":
            g.drawCircle(shape.x, shape.y, shape.radius);
            break;
        case "rectangle":
            g.drawRect(shape.x, shape.y, shape.width, shape.height);
            break;
        case "cone": {
            const dir = (shape.rotation * Math.PI) / 180;
            g.moveTo(shape.x, shape.y);
            g.arc(shape.x, shape.y, shape.radius, dir - Math.PI / 4, dir + Math.PI / 4);
            g.lineTo(shape.x, shape.y);
            break;
        }
        case "line": {
            const dir = (shape.rotation * Math.PI) / 180;
            const ux = Math.cos(dir), uy = Math.sin(dir), px = -uy * (shape.width / 2), py = ux * (shape.width / 2);
            g.drawPolygon([
                shape.x + px, shape.y + py,
                shape.x + ux * shape.length + px, shape.y + uy * shape.length + py,
                shape.x + ux * shape.length - px, shape.y + uy * shape.length - py,
                shape.x - px, shape.y - py,
            ]);
            break;
        }
        case "emanation": {
            const b = shape.base;
            const size = canvas.grid.size;
            g.drawRoundedRect(b.x - shape.radius, b.y - shape.radius, b.width * size + 2 * shape.radius, b.height * size + 2 * shape.radius, shape.radius);
            break;
        }
    }
    g.endFill();
}

/** Build the region shape for a mouse position (null = nothing to show yet) */
function shapeAt(spec, casterDoc, mouse, free) {
    const size = canvas.grid.size;
    const px = (feet) => (feet / (canvas.scene?.grid?.distance ?? 5)) * size;
    const radius = px(spec.distance);
    switch (spec.type) {
        case "cone":
        case "line": {
            if (!casterDoc) return null;
            const a = anchorFor(casterDoc, mouse, free);
            const rotation = (a.angle * 180) / Math.PI;
            return spec.type === "cone"
                ? { type: "cone", x: a.x, y: a.y, radius, angle: 90, rotation }
                : { type: "line", x: a.x, y: a.y, length: radius, width: px(spec.width ?? 5), rotation };
        }
        case "cube":
        case "square": {
            const tl = snapVertex({ x: mouse.x - radius / 2, y: mouse.y - radius / 2 });
            return { type: "rectangle", x: tl.x, y: tl.y, width: radius, height: radius, rotation: 0 };
        }
        case "emanation": {
            if (!casterDoc) return null;
            return { type: "emanation", radius, x: casterDoc.x, y: casterDoc.y, base: { type: "token", x: casterDoc.x, y: casterDoc.y, width: casterDoc.width ?? 1, height: casterDoc.height ?? 1, shape: casterDoc._source?.shape ?? casterDoc.shape ?? 0 } };
        }
        default: {
            const c = snapVertex(mouse);
            return { type: "circle", x: c.x, y: c.y, radius };
        }
    }
}

function snapVertex(p) {
    try {
        return canvas.grid.getSnappedPoint(p, { mode: CONST.GRID_SNAPPING_MODES.VERTEX });
    } catch {
        const size = canvas.grid.size;
        return { x: Math.round(p.x / size) * size, y: Math.round(p.y / size) * size };
    }
}

function shapeCenter(shape) {
    switch (shape.type) {
        case "rectangle":
            return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
        default:
            return { x: shape.x, y: shape.y };
    }
}

function tokensInShape(shape, exclude = null) {
    const size = canvas.grid.size;
    return (canvas.scene?.tokens ?? []).filter((tok) => {
        if (!tok.actor || tok.hidden || tok === exclude) return false;
        const c = tok.object?.center ?? { x: tok.x + ((tok.width ?? 1) * size) / 2, y: tok.y + ((tok.height ?? 1) * size) / 2 };
        return shapeContains(shape, c);
    });
}

/**
 * Let the user place an area: cones and lines swing around the caster (8 directions, hold Shift to aim freely),
 * bursts follow the cursor inside the range, emanations go straight on the caster. Creatures inside are highlighted.
 * Resolves to the shape, or null if cancelled.
 */
function placeAreaInteractively(spec, casterDoc, name) {
    if (!canvas?.ready || !globalThis.PIXI) return Promise.resolve(null);
    if (spec.type === "emanation") return Promise.resolve(shapeAt(spec, casterDoc, { x: 0, y: 0 }, false));
    ui.notifications?.info(t("Area.Place", { name }));
    const color = Number(String(game.user.color?.css ?? game.user.color ?? "#3388ff").replace("#", "0x")) || 0x3388ff;
    return new Promise((resolve) => {
        const layer = canvas.interface ?? canvas.stage;
        const g = new PIXI.Graphics();
        const marks = new PIXI.Graphics();
        const label = new PIXI.Text("", { fontSize: 22, fill: 0xffffff, stroke: 0x000000, strokeThickness: 4 });
        layer.addChild(g, marks, label);
        let shift = false;
        let current = null;
        let valid = true;
        const update = () => {
            const mouse = canvas.mousePosition ?? { x: 0, y: 0 };
            current = shapeAt(spec, casterDoc, mouse, shift);
            if (!current) return;
            valid = !spec.range || !casterDoc || ["cone", "line", "emanation"].includes(spec.type) || feetFromToken(casterDoc, shapeCenter(current)) <= spec.range;
            drawShape(g, current, { color, valid });
            marks.clear();
            const inside = tokensInShape(current, casterDoc);
            marks.lineStyle(4, 0xffcc00, 0.9);
            for (const tok of inside) {
                const c = tok.object?.center;
                if (c) marks.drawCircle(c.x, c.y, (canvas.grid.size * (tok.width ?? 1)) / 2);
            }
            label.text = valid ? t("Area.Count", { count: inside.length }) : t("Area.OutOfRange", { range: spec.range });
            label.position.set(mouse.x + 20, mouse.y + 20);
        };
        const finish = (value) => {
            canvas.stage.off("pointermove", update);
            canvas.stage.off("pointerdown", down);
            document.removeEventListener("keydown", keydown, true);
            document.removeEventListener("keyup", keyup, true);
            for (const obj of [g, marks, label]) {
                try {
                    obj.destroy();
                } catch {
                    /* ignore */
                }
            }
            resolve(value);
        };
        const down = (event) => {
            if (event?.button === 2) return finish(null);
            update();
            if (!current) return;
            if (!valid) {
                ui.notifications?.warn(t("Area.OutOfRange", { range: spec.range }));
                return;
            }
            finish(current);
        };
        const keydown = (event) => {
            if (event.key === "Escape") finish(null);
            if (event.key === "Shift") {
                shift = true;
                update();
            }
        };
        const keyup = (event) => {
            if (event.key === "Shift") {
                shift = false;
                update();
            }
        };
        canvas.stage.on("pointermove", update);
        canvas.stage.on("pointerdown", down);
        document.addEventListener("keydown", keydown, true);
        document.addEventListener("keyup", keyup, true);
        update();
    });
}

/** Create the region the way the system does, plus our bookkeeping */
async function createAreaRegion({ shape, spec, message, item, actor }) {
    const life = areaLifetime(item);
    const combat = game.combat?.started ? game.combat : null;
    const casterTurn = !!combat && combat.combatant?.actor?.id === actor?.id;
    const data = {
        name: item?.name ?? t("Area.Name"),
        shapes: [shape],
        color: game.user.color?.css ?? String(game.user.color ?? "#3388ff"),
        highlightMode: "coverage",
        displayMeasurements: true,
        visibility: CONST.REGION_VISIBILITY?.ALWAYS ?? 2,
        flags: {
            pf2e: { areaShape: spec.type, messageId: message?.id ?? null, origin: item?.getOriginData?.() ?? null },
            [TOOLBELT]: { targetHelper: { skip: true } },
            [MOD]: {
                placed: {
                    message: message?.id ?? null,
                    caster: actor?.uuid ?? null,
                    user: game.user.id,
                    mode: life.mode,
                    turnsLeft: life.mode === "timed" ? Math.max(1, life.turns - (casterTurn ? 0 : 1)) : 0,
                    sustainable: life.sustainable,
                    maxRound: combat && life.maxRounds ? combat.round + life.maxRounds : null,
                    damage: item?.type === "spell" ? Object.keys(item.system?.damage ?? {}).length > 0 : /@Damage\[/.test(rawDescription(item)),
                },
            },
        },
    };
    let region = null;
    try {
        [region] = await canvas.scene.createEmbeddedDocuments("Region", [data]);
    } catch (err) {
        log("Creating the area as the GM:", err?.message);
        const gm = game.users.activeGM;
        const id = gm ? await gm.query(Q_AREA, { action: "create", scene: canvas.scene.id, data }, { timeout: 30_000 }).catch(() => null) : null;
        region = id ? canvas.scene.regions.get(id) : null;
    }
    return region;
}

/** Record the creatures inside as the targets (ours, the user's and Target Helper's) */
async function targetCreaturesIn(shape, message, casterDoc) {
    let tokens = tokensInShape(shape, casterDoc);
    // Class Automation (Necromancer): the thrall the spell used is gone, and Bony Barrage's bone armor spares you and your allies
    const classFlags = message?.flags?.[CLASS_MOD] ?? {};
    const usedThrall = classFlags.thrallUse?.tokenUuid;
    if (usedThrall) tokens = tokens.filter((tok) => tok.uuid !== usedThrall);
    if (classFlags.spareAllies) {
        const caster = message.actor;
        tokens = tokens.filter((tok) => tok.actor && tok.actor !== caster && tok.actor.id !== caster?.id && isEnemyOfCaster(caster, tok.actor));
    }
    const uuids = tokens.map((tok) => tok.uuid);
    try {
        for (const tok of canvas.tokens?.placeables ?? []) if (tok.isTargeted) tok.setTarget(false, { releaseOthers: false, groupSelection: true });
        for (const tok of tokens) tok.object?.setTarget(true, { releaseOthers: false, groupSelection: true });
    } catch {
        /* targeting is a convenience */
    }
    if (!message?.isAuthor && !game.user.isGM) return tokens;
    const update = { [`flags.${MOD}.targets`]: uuids, [`flags.${MOD}.awaitingArea`]: false };
    try {
        const api = game.modules.get(TOOLBELT)?.api?.targetHelper;
        if (targetHelperOn() && api?.setMessageFlagTargets) Object.assign(update, api.setMessageFlagTargets({}, uuids));
    } catch {
        /* Toolbelt's own targeting still works */
    }
    try {
        await message.update(update);
    } catch (err) {
        log("Could not record the area's creatures:", err?.message);
    }
    // Reyzor's Target Helper: its save rows follow the area too
    if (rthOn()) {
        try {
            Hooks.call("setTargetsToSaveMessage", message.id, tokens.map((tok) => tok.id));
        } catch (err) {
            log("Could not give the area's creatures to PF2e Target Helper:", err?.message);
        }
    }
    return tokens;
}

/** Which of the item's areas to place (waits for the option chosen on the card when the areas differ) */
async function chooseAreaSpec(message, item) {
    const specs = areaSpecs(item);
    if (!specs.length) return null;
    const distinct = new Set(specs.map((s) => `${s.type}:${s.distance}`));
    if (distinct.size === 1 || !specs.some((s) => s.variant)) return specs[0];
    const variantOf = () => message.flags?.["pf2e-nuroch-class-automation"]?.variant ?? null;
    let variant = variantOf();
    for (let i = 0; !variant && i < 120; i++) {
        await new Promise((r) => setTimeout(r, 500));
        variant = variantOf();
    }
    return specs.find((s) => s.variant === variant) ?? specs[0];
}

/** Author's client: place the area of a spell or action that was just used */
/** Will this client be asked to place the card's area as soon as it's posted? (decided before it's created) */
function willPlaceArea(message) {
    if (!setting("autoPlaceAreas") || !canvas?.ready) return false;
    const item = isSpellMessage(message) ? spellOf(message) : message.item;
    if (!item || !areaSpecs(item).length) return false;
    const actor = message.actor ?? item.actor;
    const casterDoc = message.token ?? actor?.getActiveTokens?.(true, true)?.[0] ?? null;
    return !(casterDoc && casterDoc.parent?.id !== canvas.scene?.id);
}

/** The area wasn't placed (cancelled, or it couldn't be): fall back to what this user has targeted */
async function releaseArea(message) {
    const live = game.messages.get(message.id) ?? message;
    if (!live.flags?.[MOD]?.awaitingArea) return;
    const targets = [...(game.user.targets ?? [])].map((t) => t.document?.uuid).filter(Boolean);
    const update = { [`flags.${MOD}.awaitingArea`]: false };
    if (targets.length) update[`flags.${MOD}.targets`] = targets;
    try {
        await live.update(update);
    } catch (err) {
        log("Could not release the card's area:", err?.message);
    }
}

/** Enemies only (for areas that spare the caster's side) */
function isEnemyOfCaster(caster, actor) {
    if (!caster || !actor) return true;
    if (typeof actor.isEnemyOf === "function") return actor.isEnemyOf(caster);
    return !!caster.alliance && !!actor.alliance && caster.alliance !== actor.alliance;
}

/**
 * Class Automation (Necromancer) can say the area comes from somewhere else: a thrall's space for grave spells, Reach
 * of the Dead and Beckoning Dirge. Returns a token-like origin, and the range for a burst measured from it.
 */
function areaOriginOf(message) {
    const use = message?.flags?.[CLASS_MOD]?.thrallUse;
    const o = use?.origin;
    if (!o || typeof o.x !== "number") return null;
    return { doc: { x: o.x, y: o.y, width: o.width ?? 1, height: o.height ?? 1, shape: o.shape ?? 0, _source: { shape: o.shape ?? 0 } }, burstRange: use.burstRange ?? null };
}

async function placeAreaFor(message, { manual = false } = {}) {
    if (!manual && !setting("autoPlaceAreas")) return releaseArea(message);
    const item = isSpellMessage(message) ? spellOf(message) : message.item;
    if (!item || !canvas?.ready) return releaseArea(message);
    const actor = message.actor ?? item.actor;
    const casterDoc = message.token ?? actor?.getActiveTokens?.(true, true)?.[0] ?? null;
    if (casterDoc && casterDoc.parent?.id !== canvas.scene?.id) return releaseArea(message);
    const spec = await chooseAreaSpec(message, item);
    if (!spec) return releaseArea(message);
    if (!manual && (canvas.scene?.regions ?? []).some((r) => r.flags?.pf2e?.messageId === message.id)) return;
    const origin = areaOriginOf(message);
    const fromDoc = origin?.doc ?? casterDoc;
    const placeSpec = origin && spec.type === "burst" && origin.burstRange !== null ? { ...spec, range: origin.burstRange } : spec;
    const shape = await placeAreaInteractively(placeSpec, fromDoc, item.name);
    if (!shape) return releaseArea(message);
    const region = await createAreaRegion({ shape, spec, message, item, actor });
    if (region) await targetCreaturesIn(shape, message, origin ? null : casterDoc);
    else await releaseArea(message);
}

async function removeArea(region) {
    if (!region) return;
    try {
        await region.delete();
    } catch {
        const gm = game.users.activeGM;
        await gm?.query(Q_AREA, { action: "delete", scene: region.parent?.id, id: region.id }, { timeout: 30_000 }).catch(() => null);
    }
}

async function handleAreaQuery(data) {
    if (!isActiveGM()) return null;
    const scene = game.scenes.get(data.scene);
    if (!scene) return null;
    if (data.action === "create") {
        const [region] = await scene.createEmbeddedDocuments("Region", [data.data]);
        return region?.id ?? null;
    }
    if (data.action === "delete") {
        await scene.regions.get(data.id)?.delete();
        return true;
    }
    if (data.action === "sustain") {
        const region = scene.regions.get(data.id);
        if (region) await sustainArea(region);
        return true;
    }
    return null;
}

function areasOf(message) {
    return (canvas?.scene?.regions ?? []).filter((r) => r.flags?.pf2e?.messageId === message.id && r.flags?.[MOD]?.placed);
}

async function sustainArea(region) {
    const placed = region.flags?.[MOD]?.placed;
    if (!placed?.sustainable) return;
    const combat = game.combat?.started ? game.combat : null;
    const actorId = placed.caster ? fromUuidSync(placed.caster)?.id : null;
    const casterTurn = !!combat && combat.combatant?.actor?.id === actorId;
    if (!isActiveGM()) {
        await game.users.activeGM?.query(Q_AREA, { action: "sustain", scene: region.parent?.id, id: region.id }, { timeout: 30_000 }).catch(() => null);
        return;
    }
    await region.update({ [`flags.${MOD}.placed.turnsLeft`]: casterTurn ? 2 : 1 });
}

/** GM: end of a creature's turn — its instant areas go, its timed areas count down */
async function onEndTurnAreas(combatant) {
    if (!isActiveGM() || !setting("cleanupAreas")) return;
    const actor = combatant?.actor;
    if (!actor) return;
    const round = game.combat?.round ?? 0;
    const scenes = game.scenes?.contents ?? (canvas?.scene ? [canvas.scene] : []);
    for (const scene of scenes) {
        for (const region of [...(scene.regions ?? [])]) {
            const placed = region.flags?.[MOD]?.placed;
            if (!placed || placed.caster !== actor.uuid) continue;
            if (placed.mode === "instant") {
                await region.delete().catch(() => {});
                continue;
            }
            const left = (placed.turnsLeft ?? 1) - 1;
            if (left <= 0 || (placed.maxRound && round >= placed.maxRound)) await region.delete().catch(() => {});
            else await region.update({ [`flags.${MOD}.placed.turnsLeft`]: left }).catch(() => {});
        }
    }
}

/** GM: an instant area is resolved once every creature inside has its save, and the damage (if any) was rolled */
async function checkInstantResolved(message) {
    if (!isActiveGM() || !setting("cleanupAreas")) return;
    const group = isSpellMessage(message) ? groupOf(message) : message;
    const uuid = originOf(group)?.uuid ?? group.item?.uuid;
    if (!uuid) return;
    const regions = (canvas?.scene?.regions ?? []).filter((r) => {
        const placed = r.flags?.[MOD]?.placed;
        if (placed?.mode !== "instant") return false;
        const card = game.messages.get(placed.message);
        return card && (originOf(card)?.uuid ?? card.item?.uuid) === uuid;
    });
    for (const region of regions) {
        const placed = region.flags[MOD].placed;
        const card = game.messages.get(placed.message);
        const targets = resolveTokens(card?.flags?.[MOD]?.targets ?? toolbeltData(card)?.targets ?? []);
        if (!targets.length) continue;
        const list = game.messages.contents;
        const start = list.indexOf(card);
        const after = list.slice(start);
        const sameItem = (m) => (originOf(m)?.uuid ?? m.item?.uuid) === uuid;
        const saved = (tok) =>
            after.some((m) => sameItem(m) && ctxOf(m)?.type === "saving-throw" && (tokenOfSaveMessage(m)?.id === tok.id)) ||
            Object.values(toolbeltData(card)?.saveVariants ?? {}).some((v) => v?.saves?.[tok.id]) ||
            !!storedSaves(card)[tok.id]?.success;
        const needsSave = !!saveRequestOf(card);
        if (needsSave && !targets.every(saved)) continue;
        if (placed.damage && !after.some((m) => sameItem(m) && ctxOf(m)?.type === "damage-roll")) continue;
        // give the automation a moment to finish applying, then tidy up
        setTimeout(() => region.delete().catch(() => {}), 4000);
    }
}

/** Buttons on the card: place the area again, Sustain it, remove it */
/* -------------------------------------------- */
/*  Hero Points and the GM's adjustments         */
/* -------------------------------------------- */

const CHECK_TYPES = ["attack-roll", "saving-throw", "skill-check", "perception-check", "check", "flat-check", "counteract-check"];

/** Hero Points of whoever would spend them (a familiar's master) */
function heroPointsOf(actor) {
    const who = actor?.isOfType?.("familiar") ? actor.master : actor;
    const resource = who?.getResource?.("hero-points");
    return { actor: who, value: Number(resource?.value ?? who?.system?.resources?.heroPoints?.value) || 0 };
}

async function spendHeroPoint(actor) {
    const { actor: who, value } = heroPointsOf(actor);
    if (!who || value <= 0) return false;
    if (typeof who.updateResource === "function") await who.updateResource("hero-points", value - 1);
    else await who.update({ "system.resources.heroPoints.value": value - 1 });
    return true;
}

function degreeFromTotal(total, dc, die) {
    let degree = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1;
    if (die === 20) degree = Math.min(3, degree + 1);
    else if (die === 1) degree = Math.max(0, degree - 1);
    return degree;
}

/** GM: ask how to adjust a result. Resolves to { delta, degree } (degree null = work it out from the total) */
async function askAdjustment({ title, outcome, total, dc }) {
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return null;
    const options = [`<option value="">${t("Adjust.FromTotal")}</option>`, ...DEGREES.map((d) => `<option value="${d}">${esc(degreeLabel(d))}</option>`)].join("");
    const content = `<p>${t("Adjust.Current", { result: esc(degreeLabel(outcome)), total: total ?? "?", dc: typeof dc === "number" ? dc : "?" })}</p>
        <div class="form-group"><label>${t("Adjust.Delta")}</label><input type="number" name="delta" value="0" step="1"></div>
        <div class="form-group"><label>${t("Adjust.Result")}</label><select name="degree">${options}</select></div>`;
    return DialogV2.wait({
        window: { title, icon: "fa-solid fa-scale-balanced" },
        content,
        buttons: [
            {
                action: "ok", label: t("Adjust.Apply"), icon: "fa-solid fa-check", default: true,
                callback: (_e, button) => ({ delta: Number(button.form?.elements?.delta?.value) || 0, degree: button.form?.elements?.degree?.value || null }),
            },
            { action: "cancel", label: t("Adjust.Cancel"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
}

/** The adjusted result: an explicit choice wins, otherwise the total against the DC */
function adjustedResult({ outcome, total, dc, die }, { delta = 0, degree = null }) {
    const newTotal = typeof total === "number" ? total + delta : total;
    let index = DEGREES.indexOf(outcome);
    if (degree && DEGREES.includes(degree)) index = DEGREES.indexOf(degree);
    else if (delta && typeof dc === "number" && typeof newTotal === "number") index = degreeFromTotal(newTotal, dc, die);
    return { total: newTotal, outcome: DEGREES[index] ?? outcome };
}

/** GM: change a check card's result (a forgotten bonus, a ruling) */
async function adjustCheckMessage(message, choice) {
    if (!game.user.isGM || !choice) return false;
    const ctx = ctxOf(message);
    const roll = message.rolls?.[0];
    if (!roll || !ctx) return false;
    const die = (roll.dice ?? []).find((d) => d.faces === 20)?.total ?? null;
    const result = adjustedResult({ outcome: ctx.outcome, total: roll.total, dc: ctx.dc?.value, die }, choice);
    const rolls = message.rolls.map((r, i) => {
        const json = r.toJSON();
        if (i === 0) {
            json.options = { ...(json.options ?? {}), degreeOfSuccess: DEGREES.indexOf(result.outcome) };
            if (typeof result.total === "number") json.total = result.total;
        }
        return json;
    });
    const what = [choice.delta ? `${choice.delta > 0 ? "+" : ""}${choice.delta}` : null, degreeLabel(result.outcome)].filter(Boolean).join(", ");
    await message.update({
        rolls,
        "flags.pf2e.context.outcome": result.outcome,
        flavor: `${message.flavor ?? ""}<div class="psaa-adjusted"><i class="fa-solid fa-scale-balanced"></i> ${esc(t("Adjust.Note", { what }))}</div>`,
    });
    return true;
}

/** Hero Point and Adjust buttons on check cards */
function renderRollTools(message, html) {
    if (!setting("rollTools")) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const ctx = ctxOf(message);
    if (!root || !CHECK_TYPES.includes(ctx?.type) || !message.rolls?.[0]) return;
    const buttons = [];
    if (message.isRerollable && heroPointsOf(message.actor).value > 0) {
        buttons.push(`<button type="button" data-psaa-tool="hero" data-tooltip="${esc(t("Hero.Tooltip"))}"><i class="fa-solid fa-circle-h"></i> ${esc(t("Hero.Button"))}</button>`);
    }
    if (game.user.isGM) buttons.push(`<button type="button" data-psaa-tool="adjust" data-tooltip="${esc(t("Adjust.Tooltip"))}"><i class="fa-solid fa-scale-balanced"></i> ${esc(t("Adjust.Button"))}</button>`);
    if (!buttons.length) return;
    const bar = document.createElement("div");
    bar.className = "psaa-roll-tools";
    bar.innerHTML = buttons.join("");
    bar.querySelector('[data-psaa-tool="hero"]')?.addEventListener("click", (event) => {
        event.preventDefault();
        game.pf2e?.Check?.rerollFromMessage?.(message, { resource: "hero-points", keep: "new" });
    });
    bar.querySelector('[data-psaa-tool="adjust"]')?.addEventListener("click", async (event) => {
        event.preventDefault();
        const roll = message.rolls[0];
        const choice = await askAdjustment({ title: t("Adjust.Title", { name: message.actor?.name ?? "" }), outcome: ctx.outcome, total: roll.total, dc: ctx.dc?.value });
        if (choice) await adjustCheckMessage(message, choice);
    });
    (root.querySelector(".message-content") ?? root).append(bar);
}

/** A line of the Saves list: reroll with a Hero Point (its owner) */
async function rerollStoredSave(message, tokenUuid, extra = null) {
    const token = await fromUuid(tokenUuid);
    const entry = storedSaves(message)[token?.id];
    const data = extra ? entry?.extra?.[extra] : entry;
    if (!token?.actor || !data?.success || data.rerolled) return false;
    if (heroPointsOf(token.actor).value <= 0) {
        ui.notifications?.warn(t("Hero.None", { name: token.actor.name }));
        return false;
    }
    const statistic = extra ?? data.statistic;
    const dc = data.dc;
    const request = saveRequestsOf(message).find((r) => r.statistic === statistic);
    const again = await rollSaveQuietly({ token, statistic, dc, item: request?.item ?? message.item ?? null, origin: message.actor ?? null, secret: !!data.private, skipDialog: true });
    if (!again) return false;
    await spendHeroPoint(token.actor);
    await writeTargetHelperSave(message, null, token.id, { ...again, dc, token: token.uuid, rerolled: "hero-points", previous: data.success }, extra, { replace: true });
    return true;
}

/** A line of the Saves list: the GM adjusts it */
async function adjustStoredSave(message, tokenUuid, extra = null) {
    if (!game.user.isGM) return false;
    const token = await fromUuid(tokenUuid);
    const entry = storedSaves(message)[token?.id];
    const data = extra ? entry?.extra?.[extra] : entry;
    if (!data?.success) return false;
    const choice = await askAdjustment({ title: t("Adjust.Title", { name: token.name }), outcome: data.success, total: data.value, dc: data.dc });
    if (!choice) return false;
    const result = adjustedResult({ outcome: data.success, total: data.value, dc: data.dc, die: data.die }, choice);
    await writeTargetHelperSave(message, null, token.id, { ...data, value: result.total, success: result.outcome, adjusted: true }, extra, { replace: true });
    return true;
}

/** GM, once: Reyzor's PF2e Target Helper applying damage as well would apply every hit twice */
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

/** The card's own Saves list: a line per creature, its result, and buttons for any other save the card asks for */
function renderStoredSaves(message, html) {
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root) return;
    const saves = storedSaves(message);
    const requests = setting("hideSaveCards") ? saveRequestsOf(message) : [];
    const primary = requests[0] ?? null;
    // Saves Target Helper shows in its own section are left to it
    const extras = requests.slice(1).filter((r) => SAVE_STATS.includes(r.statistic) && !thVariantFor(message, r.statistic));
    const targets = targetsFor(message, message);
    const hasPrimary = Object.values(saves).some((d) => d?.success);
    if (!hasPrimary && !(extras.length && targets.length)) return;
    const showPrimary = hasPrimary || (primary && !thVariantFor(message, primary.statistic));
    const scene = game.scenes?.get?.(message.speaker?.scene) ?? canvas?.scene;
    const tokenOf = (id, data) => fromUuidQuiet(data?.token) ?? targets.find((t) => t.id === id) ?? scene?.tokens?.get?.(id) ?? null;
    const statLabel = (stat) => game.i18n.localize(CONFIG.PF2E?.saves?.[stat] ?? stat ?? "");
    const resultHtml = (d) => {
        const hidden = d.private && !game.user.isGM;
        const roll = hidden ? "" : ` <span class="psaa-save-roll">${Number(d.value) || ""}${d.die === 20 ? " ★" : d.die === 1 ? " ✗" : ""}</span>`;
        const lucky = d.lucky ? ` <i class="fa-solid fa-clover" title="${esc(t("Lucky.Action"))}"></i>` : "";
        const tags = d.rerolled ? ` <i class="fa-solid fa-circle-h" data-tooltip="${esc(t("Hero.Rerolled"))}"></i>` : d.adjusted ? ` <i class="fa-solid fa-scale-balanced" data-tooltip="${esc(t("Adjust.Adjusted"))}"></i>` : "";
        return `<span class="psaa-save-result ${hidden ? "" : `psaa-degree-${d.success}`}">${esc(hidden ? "?" : degreeLabel(d.success))}${roll}${lucky}${tags}</span>`;
    };
    // Hero Point (the creature's owner, once) and Adjust (GM) for one result
    const tools = (token, d, extra = "") => {
        if (!token || !d?.success || !setting("rollTools")) return "";
        const out = [];
        if (!d.rerolled && token.actor?.isOwner && heroPointsOf(token.actor).value > 0) {
            out.push(`<a class="psaa-save-tool" data-psaa-reroll data-token="${esc(token.uuid)}" data-extra="${esc(extra)}" data-tooltip="${esc(t("Hero.Tooltip"))}"><i class="fa-solid fa-circle-h"></i></a>`);
        }
        if (game.user.isGM) out.push(`<a class="psaa-save-tool" data-psaa-adjust data-token="${esc(token.uuid)}" data-extra="${esc(extra)}" data-tooltip="${esc(t("Adjust.Tooltip"))}"><i class="fa-solid fa-scale-balanced"></i></a>`);
        return out.join("");
    };
    const ids = [...new Set([...Object.keys(saves), ...targets.map((t) => t.id)])];
    const rows = [];
    for (const id of ids) {
        const d = saves[id] ?? {};
        const token = tokenOf(id, d);
        if (!token && !d.success) continue;
        const canRoll = game.user.isGM || !!token?.actor?.isOwner;
        const cells = [];
        if (showPrimary) {
            cells.push(d.success
                ? `<span class="psaa-save-stat">${esc(statLabel(d.statistic))}</span>${resultHtml(d)}${tools(token, d)}`
                : `<span class="psaa-save-stat">${esc(statLabel(primary?.statistic))}</span><span class="psaa-save-result psaa-save-wait">${esc(t("Saves.Waiting"))}</span>`);
        }
        for (const r of extras) {
            const e = d.extra?.[r.statistic];
            if (e?.success) cells.push(`<span class="psaa-save-stat">${esc(statLabel(r.statistic))}</span>${resultHtml(e)}${tools(token, e, r.statistic)}`);
            else if (canRoll && token) cells.push(`<button type="button" class="psaa-save-extra" data-token="${esc(token.uuid)}" data-statistic="${esc(r.statistic)}" data-dc="${r.dc}"><i class="fa-solid fa-dice-d20"></i> ${esc(statLabel(r.statistic))}</button>`);
            else cells.push(`<span class="psaa-save-stat">${esc(statLabel(r.statistic))}</span><span class="psaa-save-result psaa-save-wait">—</span>`);
        }
        rows.push(`<li class="psaa-save"><span class="psaa-save-name">${esc(token?.name ?? "?")}</span><span class="psaa-save-cells">${cells.join("")}</span></li>`);
    }
    if (!rows.length) return;
    const section = document.createElement("section");
    section.className = "psaa-saves";
    const note = extras.length ? `<p class="psaa-saves-note">${esc(t("Saves.ExtraNote"))}</p>` : "";
    section.innerHTML = `<header>${esc(t("Saves.Title"))}</header><ul>${rows.join("")}</ul>${note}`;
    for (const link of section.querySelectorAll("[data-psaa-reroll], [data-psaa-adjust]")) {
        link.addEventListener("click", (event) => {
            event.preventDefault();
            const extra = link.dataset.extra || null;
            const run = link.hasAttribute("data-psaa-reroll") ? rerollStoredSave : adjustStoredSave;
            run(message, link.dataset.token, extra).catch((err) => warn("Save", err));
        });
    }
    for (const button of section.querySelectorAll("button.psaa-save-extra")) {
        button.addEventListener("click", (event) => {
            event.preventDefault();
            button.disabled = true;
            rollExtraSave(message, button.dataset.token, button.dataset.statistic, Number(button.dataset.dc))
                .catch((err) => warn("Save", err))
                .finally(() => (button.disabled = false));
        });
    }
    (root.querySelector(".message-content") ?? root).append(section);
}

/** Roll one of a card's other saves for a creature, onto the card */
async function rollExtraSave(message, tokenUuid, statistic, dc) {
    const token = await fromUuid(tokenUuid);
    if (!token?.actor || !Number.isFinite(dc)) return;
    const request = saveRequestsOf(message).find((r) => r.statistic === statistic);
    const npc = !isPlayerCreature(token.actor);
    const save = await rollSaveQuietly({
        token, statistic, dc, item: request?.item ?? message.item ?? null, origin: message.actor ?? null,
        secret: npc && setting("privateNpcSaves"), skipDialog: npc && game.user.isGM,
    });
    if (save) await writeTargetHelperSave(message, null, token.id, { ...save, dc, token: token.uuid }, statistic);
}

function onRenderChatMessageAreas(message, html) {
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root || !canvas?.ready) return;
    const item = isSpellMessage(message) ? spellOf(message) : message.item;
    if (!isUseMessage(message) || !item) return;
    const canAct = message.isAuthor || game.user.isGM || message.actor?.isOwner;
    if (!canAct) return;
    const regions = areasOf(message);
    const specs = areaSpecs(item);
    if (!specs.length && !regions.length) return;
    const bar = document.createElement("div");
    bar.className = "psaa-area-buttons";
    const add = (action, icon, label) => {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.psaaArea = action;
        b.innerHTML = `<i class="fa-solid ${icon}"></i> ${esc(label)}`;
        bar.append(b);
    };
    if (specs.length) add("place", "fa-bullseye", regions.length ? t("Area.PlaceAgain") : t("Area.PlaceButton"));
    if (regions.some((r) => r.flags[MOD].placed.sustainable)) add("sustain", "fa-hourglass-half", t("Area.Sustain"));
    if (regions.length) add("remove", "fa-trash", t("Area.Remove"));
    bar.addEventListener("click", async (event) => {
        const button = event.target.closest("[data-psaa-area]");
        if (!button) return;
        event.preventDefault();
        const action = button.dataset.psaaArea;
        if (action === "place") await placeAreaFor(message, { manual: true });
        else if (action === "remove") for (const r of areasOf(message)) await removeArea(r);
        else if (action === "sustain") for (const r of areasOf(message)) await sustainArea(r);
    });
    (root.querySelector(".message-content") ?? root).append(bar);
}

function rerenderCardOf(region) {
    const id = region?.flags?.pf2e?.messageId;
    const message = id ? game.messages.get(id) : null;
    if (!message) return;
    try {
        ui.chat?.updateMessage?.(message);
    } catch {
        /* the buttons update on the next render */
    }
}

/** The use card a roll belongs to, for actions too (spells use groupOf) */
function groupOfAny(message) {
    const uuid = originOf(message)?.uuid;
    if (!uuid) return null;
    const list = game.messages.contents;
    for (let i = list.indexOf(message); i >= 0 && i >= list.length - 200; i--) {
        const m = list[i];
        if (m && isUseMessage(m) && (originOf(m)?.uuid ?? m.item?.uuid) === uuid) return m;
    }
    return null;
}

/** Keybinding: remove the last area this user placed */
async function removeLastArea() {
    const mine = (canvas?.scene?.regions ?? []).filter((r) => r.flags?.[MOD]?.placed?.user === game.user.id);
    const last = mine.at(-1);
    if (last) await removeArea(last);
    return true;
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
    reg("autoRollAttackDamage", { type: Boolean, default: true });
    reg("applyAttackDamage", { type: Boolean, default: true });
    reg("applySaveDamage", { type: Boolean, default: true });
    reg("inlineDamage", { type: Boolean, default: true });
    reg("plainTextConditions", { type: Boolean, default: true });
    reg("rollNpcSaves", { type: Boolean, default: true });
    reg("privateNpcSaves", { type: Boolean, default: true });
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
    reg("deferToTargetHelper", { type: Boolean, default: true });
    reg("hideSaveCards", { type: Boolean, default: true });
    reg("savePromptGM", { type: Boolean, default: true });
    reg("rollTools", { type: Boolean, default: true });
    game.settings.register(MOD, "rthWarned", { scope: "world", config: false, type: Boolean, default: false });
    reg("promptPlayerSaves", { type: Boolean, default: true });
    reg("luckyNumber", { type: Boolean, default: true });
    reg("autoPlaceAreas", { type: Boolean, default: true });
    reg("cleanupAreas", { type: Boolean, default: true });
    reg("applyPersistentEachTurn", { type: Boolean, default: true });
    reg("persistentRecovery", { type: Boolean, default: true });
    // New key so a value saved by an older version doesn't turn it back on
    reg("reduceConditions", { type: Boolean, default: true });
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
    reg("summonDefer", { type: Boolean, default: true });
    reg("gmSummaryOn", { type: Boolean, default: false });
}

Hooks.once("init", () => {
    registerSettings();
    CONFIG.queries ??= {};
    CONFIG.queries[Q_SUMMON] = handleSummonQuery;
    CONFIG.queries[Q_TH_SAVE] = handleTargetHelperSave;
    CONFIG.queries[Q_SAVE_PROMPT] = handleSavePrompt;
    CONFIG.queries[Q_AREA] = handleAreaQuery;
    try {
        game.keybindings.register(MOD, "removeArea", {
            name: `${MOD}.Keys.removeArea.name`,
            hint: `${MOD}.Keys.removeArea.hint`,
            editable: [{ key: "Delete", modifiers: ["Shift"] }],
            onDown: () => {
                removeLastArea();
                return true;
            },
        });
    } catch (err) {
        warn("Could not register the keybinding", err);
    }
});
Hooks.once("setup", () => {
    if (game.system.id !== "pf2e") return;
    Hooks.on("preCreateChatMessage", onPreCreateChatMessage);
    Hooks.on("createChatMessage", onCreateChatMessage);
    Hooks.on("updateChatMessage", onUpdateChatMessage);
    Hooks.on("pf2e.startTurn", onStartTurnConditions);
    Hooks.on("pf2e.endTurn", onEndTurnConditions);
    Hooks.on("pf2e.endTurn", (combatant) => onEndTurnAreas(combatant).catch((err) => warn("Areas", err)));
    Hooks.on("renderChatMessageHTML", (message, html) => {
        if (!setting("enabled")) return;
        onRenderChatMessageAreas(message, html);
        renderStoredSaves(message, html);
        renderRollTools(message, html);
    });
    Hooks.on("createRegion", rerenderCardOf);
    Hooks.on("deleteRegion", rerenderCardOf);
    Hooks.once("ready", () => warnTargetHelperDamage().catch((err) => warn("PF2e Target Helper", err)));
    Hooks.on("deleteItem", (item) => {
        onSummonEffectDeleted(item).catch((err) => warn(err));
    });
    const module = game.modules.get(MOD);
    if (module) module.api = { parseSections, linksForDegree, damagePlan, attackPlan, processSaveTarget, groupOf, summonSpec, summonCandidates, saveRequestsOf, rollExtraSave, isUseMessage, adjustCheckMessage, adjustedResult, rerollStoredSave, adjustStoredSave, rthOutcome, placeAreaShape: (spec, originDoc, name) => placeAreaInteractively(spec, originDoc, name), tokensInShape, shapeContains };
});

/**
 * Lasting areas: spells whose area keeps working after the cast.
 *
 * - Zones: "a creature that starts its turn in / enters / ends its turn in the area takes X damage (basic save)" and
 *   "… regains X Hit Points". The placed area gets General Automation's terrain behaviour doing that (with the save,
 *   once a round or turn when it says so, only living / undead / breathing creatures or only enemies when it says so).
 *   An emanation around the caster follows them.
 *   A spell that does nothing when it's cast (Acid Storm, Toxic Cloud, Petal Storm…) asks no saves then; one that also
 *   hits when cast (Visions of Danger, Sepulchral Mask…) keeps its cast saves.
 *   Tree of Life and Death: the caster places two trees; the first is the Tree of Death (void damage to living
 *   creatures, basic Fortitude), the second the Tree of Life (healing), each a 10-foot emanation.
 *   Field of Life heals living creatures and harms undead; Life's Fresh Bloom heals living creatures.
 * - Damage again on Sustain: "the first time each round you Sustain the spell, … take X damage (basic save)". Sustaining
 *   its area (the card's Sustain button), or the "Sustained: damage again" button on a spell card with no area, rolls it
 *   for the creatures in the area (or the spell's target), each with its save, once a round. Sanguine Mist also gives
 *   the caster temporary Hit Points.
 *
 * Off with the "Lasting areas" setting.
 */

const MOD = "pf2e-spell-auto-apply";
const GEN = "nurochs-general-automations";
const gen = () => game.modules.get(GEN)?.api ?? null;
const engine = () => globalThis.NurochEngine ?? gen()?.engine ?? null;
const t = (key, data) => (data ? game.i18n.format(`${MOD}.Zones.${key}`, data) : game.i18n.localize(`${MOD}.Zones.${key}`));
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const warn = (...args) => console.warn("Nuroch's Spell Automation |", ...args);
const slugOf = (item) => item?.slug ?? item?.system?.slug ?? String(item?.name ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const Q_SUSTAIN = `${MOD}.zoneSustain`;
const BASIC = [2, 1, 0.5, 0];

const on = () => {
    try {
        return game.settings.get(MOD, "enabled") !== false && game.settings.get(MOD, "lastingAreas") !== false;
    } catch {
        return false;
    }
};

/* -------------------------------------------- */
/*  Reading the text                            */
/* -------------------------------------------- */

const mainText = (spell) => String(spell?.system?.description?.value ?? "").split(/<strong>\s*Heightened/i)[0];
const plainOf = (html) => html
    .replace(/\[\[\/(?:r|gmr|br) ([^\]\s]+)[^\]]*\]\](?:\{[^}]*\})?/g, (_, f) => ` ⟦${f}⟧ `)
    .replace(/@Damage\[((?:[^[\]]|\[[^\]]*\])*)\](?:\{[^}]*\})?/g, (_, f) => ` ⟦${f.split("|")[0]}⟧ `)
    .replace(/@\w+\[[^\]]*\](?:\{([^}]*)\})?/g, (_, label) => label ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
const sentencesOf = (spell) => plainOf(mainText(spell)).split(/(?<=[.;])\s+/);

/** The spell's own damage at a rank (its first damage part, with heightening) */
export function damageAtRank(spell, rank, key = null) {
    const parts = spell?.system?.damage ?? {};
    const k = key ?? Object.keys(parts)[0];
    const part = parts[k];
    if (!part) return null;
    let formula = String(part.formula ?? "");
    const type = part.type ?? "untyped";
    const base = Number(spell.system?.level?.value ?? 1);
    const h = spell.system?.heightening;
    if (h?.type === "interval" && h.damage?.[k] && rank > base) {
        const steps = Math.floor((rank - base) / (Number(h.interval) || 1));
        const add = String(h.damage[k]);
        const m = formula.match(/^(\d+)d(\d+)(.*)$/);
        const a = add.match(/^(\d+)d(\d+)$/);
        if (m && a && m[2] === a[2]) formula = `${Number(m[1]) + steps * Number(a[1])}d${m[2]}${m[3]}`;
        else if (steps > 0) formula = `${formula}+${Array(steps).fill(add).join("+")}`;
    } else if (h?.type === "fixed") {
        for (const [lvl, data] of Object.entries(h.levels ?? {}).sort((x, y) => Number(x[0]) - Number(y[0]))) {
            if (Number(lvl) <= rank && data?.damage?.[k]?.formula) formula = data.damage[k].formula;
        }
    }
    return { formula, type };
}

/** A formula from the text, at the cast rank ("(@item.rank)d4", "(floor(@item.level/2))d10") */
function textFormula(raw, rank) {
    const f = raw.replace(/\[[^\]]*\]\s*$/, "").replace(/\[([a-z,]+)\]/g, "");
    try {
        return Roll.replaceFormulaData(f, { item: { rank, level: rank } }, { missing: "0" });
    } catch {
        return f;
    }
}
const typeOfRaw = (raw) => raw.match(/\[([a-z,]+)\]\s*\)?\s*$/i)?.[1]?.split(",").filter((x) => !["persistent", "healing"].includes(x)).at(-1) ?? null;

/** The damage a sentence deals, at the rank: an inline roll, or the spell's own damage when the dice match */
function damageIn(sentence, spell, rank) {
    const inline = sentence.match(/⟦([^⟧]+)⟧/)?.[1];
    if (inline) {
        const type = typeOfRaw(inline) ?? damageAtRank(spell, rank)?.type ?? "untyped";
        // "take 3d6 slashing damage and ⟦…bleed⟧": both parts
        const before = sentence.split("⟦")[0].match(/\b(\d+d\d+)\s+([a-z]+)\s+damage and\s*$/i);
        if (before && CONFIG.PF2E?.damageTypes?.[before[2].toLowerCase()]) {
            const second = /persistent/i.test(inline) ? `(${textFormula(inline, rank)})[persistent,${type}]` : `(${textFormula(inline, rank)})[${type}]`;
            return { formula: `${before[1]}[${before[2].toLowerCase()}],${second}`, type: "untyped" };
        }
        if (/persistent/i.test(inline)) return { formula: `(${textFormula(inline, rank)})[persistent,${type}]`, type: "untyped" };
        return { formula: textFormula(inline, rank), type };
    }
    const persistent = sentence.match(/\b(\d+d\d+|\d+)\s+persistent\s+([a-z]+)\s+damage\b/i);
    if (persistent) return { formula: `(${persistent[1]})[persistent,${persistent[2].toLowerCase()}]`, type: "untyped" };
    const plain = sentence.match(/\b(\d+d\d+|\d+)\s+(?:([a-z]+)\s+)?damage\b/i);
    const own = damageAtRank(spell, rank);
    // "2d6 bludgeoning damage and 2d6 void damage": every part of the spell's damage the sentence names
    const keys = Object.keys(spell.system?.damage ?? {});
    if (plain && keys.length > 1) {
        const named = keys.filter((k) => new RegExp(`\\b${spell.system.damage[k].formula}\\s+${spell.system.damage[k].type}\\b`, "i").test(sentence));
        if (named.length > 1) return { formula: named.map((k) => { const d = damageAtRank(spell, rank, k); return `${d.formula}[${d.type}]`; }).join(","), type: "untyped" };
    }
    if (plain) {
        const base = spell.system?.damage ? Object.values(spell.system.damage)[0]?.formula : null;
        if (own && base && plain[1] === base) return own;
        return { formula: plain[1], type: plain[2] && CONFIG.PF2E?.damageTypes?.[plain[2].toLowerCase()] ? plain[2].toLowerCase() : own?.type ?? "untyped" };
    }
    if (/\bdamage\b/i.test(sentence) && own) return own;
    return null;
}

const saveOf = (sentence, spell) => {
    const basic = sentence.match(/\bbasic (Reflex|Fortitude|Will)\b/i);
    if (basic) return { save: basic[1].toLowerCase(), basic: true };
    // "must succeed at a Fortitude save or take …": no damage on a success
    const orTake = sentence.match(/\bsucceed at an? (Reflex|Fortitude|Will) save or\b/i);
    if (orTake) return { save: orTake[1].toLowerCase(), basic: false };
    const m = sentence.match(/\b(Reflex|Fortitude|Will) sav/i);
    if (m) return { save: m[1].toLowerCase(), basic: true };
    if (/\bno sav/i.test(sentence)) return { save: "none", basic: false };
    const d = spell.system?.defense?.save;
    return d?.statistic ? { save: d.statistic, basic: true } : { save: "none", basic: false };
};
const creaturesOf = (s) => (/\bliving\b/i.test(s) ? "living" : /\bbreathing\b/i.test(s) ? "breathing" : /\b(?:each|any|an|every) undead\b/i.test(s) ? "undead" : "all");
const audienceOf = (s) => (/\benem(?:y|ies)\b/i.test(s) ? "enemies" : /\bother than you\b|\baside from you\b/i.test(s) ? "others" : "all");

// Sustain damage that only some creatures take, or that lands somewhere other than the area or the targets
const SUSTAIN_LEFT = ["grasping-earth", "palm-held-sun", "rouse-skeletons", "metal-reverberation", "overload-connection"];

// walls, trails, lines, mines, bulbs, grabbing tentacles, moving whirlwinds, things that ignite later: not one plain area
const LEFT_ALONE = ["asterism", "burning-trail", "blade-barrier", "wall-of-flesh", "fire-seeds", "dragon-turret", "dread-mosquito-storm", "black-tentacles", "ravenous-darkness", "natures-enmity", "gluttonous-growth", "stars-of-another-sky", "control-sand", "pollen-pods", "instant-minefield", "explosive-dust", "cyclone-rondo", "weapon-tide", "inner-radiance-torrent", "astral-rain", "incendiary-fog"];
const TRIGGER = /\benter(?:s|ing)?\b|\bmoves? into\b|\b(?:starts?|begins?) (?:its|their) turn\b|\bat the start of (?:its|their) turn\b|\bends? (?:its|their) turn\b/i;

/**
 * The lasting zones a spell's text describes, and whether it also does something when cast.
 * Each zone: a terrain hazard spec ({ damage, damageType, onEnter, onTurnStart, onTurnEnd, save, basic, once, audience,
 * creatures, heal }) and which of the spell's areas it goes on (`area`: 0, 1).
 */
export function zonesOf(spell, rank = null) {
    if (!spell) return { zones: [], atCast: true };
    rank ??= Number(spell.rank ?? spell.system?.level?.value ?? 1) || 1;
    const slug = slugOf(spell);
    const onceAll = (text) => (/once per round/i.test(text) ? "round" : /once per turn/i.test(text) ? "turn" : "none");
    if (slug === "tree-of-life-and-death") {
        const both = { onEnter: true, onTurnStart: true, onTurnEnd: false, once: "round", audience: "all", creatures: "living" };
        return {
            atCast: false, twoAreas: true,
            zones: [
                { area: 0, name: t("TreeOfDeath"), hazard: { ...both, damage: `${rank}d4`, damageType: "void", save: "fortitude", basic: true, heal: false } },
                { area: 1, name: t("TreeOfLife"), hazard: { ...both, damage: `${rank}d4`, damageType: "untyped", save: "none", basic: false, heal: true } },
            ],
        };
    }
    if (slug === "field-of-life") {
        const d = damageAtRank(spell, rank) ?? { formula: "1d8" };
        const start = { onEnter: false, onTurnStart: true, onTurnEnd: false, once: "none", audience: "all", save: "none", basic: false };
        return {
            atCast: false,
            zones: [
                { area: 0, hazard: { ...start, damage: d.formula, damageType: "untyped", creatures: "living", heal: true } },
                { area: 0, hazard: { ...start, damage: d.formula, damageType: "vitality", creatures: "undead", heal: false } },
            ],
        };
    }
    if (slug === "lifes-fresh-bloom") {
        const d = damageAtRank(spell, rank) ?? { formula: "1d6" };
        return { atCast: false, zones: [{ area: 0, hazard: { onEnter: false, onTurnStart: true, onTurnEnd: false, once: "none", audience: "all", save: "none", basic: false, damage: d.formula, damageType: "untyped", creatures: "living", heal: true } }] };
    }
    const text = plainOf(mainText(spell));
    const zones = [];
    // walls, trails, lines and things thrown later don't fit one placed area; afflictions run their own stages
    const hasArea = !!spell.system?.area?.type || /@Template\[/i.test(mainText(spell));
    const traits = spell.system?.traits?.value ?? [];
    const lasts = !!String(spell.system?.duration?.value ?? "").trim() || !!spell.system?.duration?.sustained;
    if (!hasArea || !lasts || LEFT_ALONE.includes(slug) || /\bafflicted\b/i.test(text) || traits.some((tr) => ["incarnate", "summon", "composition"].includes(tr))) return { zones: [], atCast: true };
    const list = sentencesOf(spell);
    for (const [i, first] of list.entries()) {
        if (!TRIGGER.test(first)) continue;
        // "A creature that enters the storm … is sliced. It takes 2d10 slashing damage": the damage can be in the next sentence
        const s = /\bdamage\b|\bHit Points\b/i.test(first) ? first : `${first} ${list[i + 1] ?? ""}`;
        if (/\bSustain\b/.test(s) && !/\benter|turn\b/i.test(s)) continue;
        const heal = /\bregains?\b[^.]*Hit Points|\brecovers?\b[^.]*Hit Points/i.test(s);
        if (!heal && !/\bdamage\b/i.test(s)) continue;
        // "moving through the wall", "if an attack roll fails", a Strike: not an area zone
        if (/\bStrike\b|\battack roll\b|\bthrough the wall\b|\bwithin 5 feet of the wall\b/i.test(s)) continue;
        const dmg = heal ? { formula: (s.match(/⟦([^⟧]+)⟧/)?.[1] && textFormula(s.match(/⟦([^⟧]+)⟧/)[1], rank)) ?? s.match(/\b(\d+d\d+)\b/)?.[1] ?? null, type: "untyped" } : damageIn(s, spell, rank);
        if (!dmg?.formula) continue;
        const sv = heal ? { save: "none", basic: false } : saveOf(s, spell);
        zones.push({
            area: 0,
            hazard: {
                damage: dmg.formula, damageType: dmg.type ?? "untyped", heal,
                onEnter: /\benter(?:s|ing)?\b|\bmoves? into\b/i.test(s),
                onTurnStart: /\b(?:starts?|begins?) (?:its|their) turn\b|\bat the start of (?:its|their) turn\b/i.test(s),
                onTurnEnd: /\bends? (?:its|their) turn\b/i.test(s),
                save: sv.save, basic: sv.basic, once: /once per round/i.test(s) ? "round" : /once per turn/i.test(s) ? "turn" : onceAll(text),
                audience: audienceOf(s), creatures: creaturesOf(s),
            },
        });
        break;
    }
    // Does it also do something when cast? Yes unless every sentence that deals damage or asks a save is about creatures
    // entering or starting/ending a turn there (later events — "If a flame…", "When a metal creature takes damage…",
    // a Sustain, the degrees of success, riders on a failed save — don't count)
    const castPhrase = /\bwhen you Cast\b|\bwhen (?:the spell is|it's|it is) (?:cast|created)\b|\bin the area when\b|\binside the burst when\b|\bin the (?:wall's )?space when it is created\b|\bimmediately\b|\bwhen (?:it|the \w+) appears\b/i;
    const hits = (x) => ((/⟦|\b\d+d\d+\b/.test(x) && /\bdamage\b/i.test(x)) || /\bmust (?:attempt|succeed)\b[^.]*\b(?:save|saving throw)\b|\bspell attack rolls?\b/i.test(x));
    const later = (x, prev) => /^(?:If|Once)\b/.test(x) || (/^When\b/.test(x) && !castPhrase.test(x)) || /\bSustain\b/.test(x) || /^(?:Critical )?(?:Success|Failure)\b/.test(x)
        || /\b(?:critically )?fails? (?:its|their|the|this)? ?sav/i.test(x) || /\btakes? damage from\b/i.test(x)
        || (/^(?:It|They|The creature|The target)\b/.test(x) && TRIGGER.test(prev ?? ""));
    const atCast = list.some((x, i) => hits(x) && !later(x, list[i - 1]) && (!TRIGGER.test(x) || castPhrase.test(x)));
    return { zones, atCast };
}

/** Damage again when the spell is Sustained: { formula, type, save, living, area, tempHp } or null */
export function sustainOf(spell, rank = null) {
    if (!spell?.system?.duration?.sustained || LEFT_ALONE.includes(slugOf(spell)) || SUSTAIN_LEFT.includes(slugOf(spell))) return null;
    rank ??= Number(spell.rank ?? spell.system?.level?.value ?? 1) || 1;
    for (const s of sentencesOf(spell)) {
        if (!/\bsustain/i.test(s) || !/\bdamage\b/i.test(s)) continue;
        if (/\bchange the damage type\b|\bfly off\b|\bnew target\b|\bchoose a new\b|\bdisplays?\b/i.test(s)) continue;
        if (!/\bfirst time (?:each round )?you sustain|\bfirst time each round (?:you sustain|it's sustained)|\bwhen you cast or sustain|\bonce per round when you sustain|\bwhen you cast the spell and the first time/i.test(s)) continue;
        const dmg = damageIn(s, spell, rank);
        if (!dmg?.formula) continue;
        const sv = saveOf(s, spell);
        return {
            formula: dmg.formula, type: dmg.type ?? "untyped", save: sv.save, basic: sv.basic,
            living: /\bliving\b/i.test(s),
            area: !!spell.system?.area?.type,
            tempHp: /temporary Hit Points equal to half the damage/i.test(plainOf(mainText(spell))),
        };
    }
    return null;
}

/* -------------------------------------------- */
/*  Casting                                     */
/* -------------------------------------------- */

const spellOfMessage = (message) => (message?.item?.type === "spell" ? message.item : null);
const isCast = (message) => message?.flags?.pf2e?.context?.type === "spell-cast" || (message?.flags?.pf2e?.origin?.type === "spell" && !message?.rolls?.length);
const rankOfMessage = (message, spell) => Number(message?.flags?.pf2e?.origin?.castRank ?? spell?.rank ?? spell?.system?.level?.value ?? 1) || 1;

/** The caster's client, before the card: a zone-only spell asks no saves when cast; Tree of Life and Death waits to be placed */
export function onPreCreate(message) {
    if (!on() || !isCast(message)) return;
    const spell = spellOfMessage(message);
    const zones = zonesOf(spell, rankOfMessage(message, spell));
    if (!zones.zones.length) return;
    const update = {};
    if (!zones.atCast) update[`flags.${MOD}.noTargets`] = true;
    if (zones.twoAreas) update[`flags.${MOD}.areaPending`] = true;
    if (Object.keys(update).length) message.updateSource(update);
}

/** The caster's client: Tree of Life and Death's two trees (a 10-foot emanation each, placed like bursts) */
export async function placeTrees(message) {
    if (!message?.isAuthor || !message.flags?.[MOD]?.areaPending || message.flags?.[MOD]?.areaShape) return;
    const spell = spellOfMessage(message);
    if (slugOf(spell) !== "tree-of-life-and-death") return;
    ui.notifications?.info(t("PlaceDeath"));
    await message.update({ [`flags.${MOD}.areaShape`]: { type: "burst", distance: 10, decided: true } }).catch((err) => warn("Tree", err));
    // wait for the first tree's area, then place the second
    for (let i = 0; i < 240; i++) {
        if ((canvas?.scene?.regions ?? []).some((r) => r.flags?.pf2e?.messageId === message.id)) break;
        await new Promise((r) => setTimeout(r, 250));
    }
    const api = engine();
    const caster = message.actor ?? spell.actor;
    const casterDoc = message.token ?? caster?.getActiveTokens?.(true, true)?.[0] ?? null;
    if (!api?.placeAreaShape || !api?.createArea) return;
    ui.notifications?.info(t("PlaceLife"));
    const range = Number(String(spell.system?.range?.value ?? "").match(/\d+/)?.[0]) || null;
    const spec = { type: "burst", distance: 10, range };
    const shape = await api.placeAreaShape(spec, casterDoc, t("TreeOfLife"));
    if (shape) await api.createArea({ shape, spec, message, item: spell, actor: caster });
}

/** GM: a spell's area was placed: its zones (and it follows the caster when it's an emanation around them) */
export async function onCreateRegion(region) {
    if (!on() || !game.users.activeGM?.isSelf) return false;
    const placed = region.flags?.[GEN]?.placed;
    const message = placed?.message ? game.messages.get(placed.message) : null;
    const spell = spellOfMessage(message);
    if (!spell) return false;
    const rank = rankOfMessage(message, spell);
    const { zones } = zonesOf(spell, rank);
    if (!zones.length) return false;
    const api = gen()?.terrain;
    if (!api?.attachTerrain) return false;
    const caster = message.actor ?? spell.actor;
    const dc = spell.spellcasting?.statistic?.dc?.value ?? caster?.system?.attributes?.spellDC?.value ?? null;
    // which of the spell's areas this is (Tree of Life and Death: the first placed is the Tree of Death)
    const siblings = (region.parent?.regions ?? []).filter((r) => r.flags?.[GEN]?.placed?.message === message.id).sort((a, b) => (a._stats?.createdTime ?? 0) - (b._stats?.createdTime ?? 0));
    const index = Math.max(0, siblings.indexOf(region));
    const mine = zones.filter((z) => z.area === (zones.some((z2) => z2.area === index) ? index : 0));
    let first = true;
    for (const zone of mine) {
        const name = zone.name ?? spell.name;
        await api.attachTerrain(region, { difficulty: 1, hazard: zone.hazard, rounds: null }, { name, creator: caster?.uuid ?? null, dc, another: !first });
        first = false;
        if (zone.name && region.name !== zone.name) await region.update({ name: zone.name }).catch(() => null);
    }
    // an emanation around the caster moves with them
    const casterToken = message.token ?? caster?.getActiveTokens?.(false, true)?.[0]?.document ?? caster?.getActiveTokens?.(false, true)?.[0] ?? null;
    if (spell.system?.area?.type === "emanation" && !String(spell.system?.target?.value ?? "").trim() && casterToken?.id && !region.attachment?.token) {
        await region.update({ "attachment.token": casterToken.id }).catch((err) => warn("Attaching the area", err));
    }
    return true;
}

/* -------------------------------------------- */
/*  Sustained                                   */
/* -------------------------------------------- */

const sustainedThisRound = new Set();
const roundKey = () => (game.combat?.started ? `${game.combat.id}:${game.combat.round}` : `t${Math.floor((game.time?.worldTime ?? 0) / 6)}`);
const isLiving = (actor) => (actor?.modeOfBeing ?? "living") === "living" && !actor?.traits?.has?.("undead") && !actor?.traits?.has?.("construct");

/** The creatures a Sustain hits: those in the spell's area (not the caster), or the spell's targets */
function sustainTargets(message, region, spec) {
    const api = engine();
    const caster = message.actor;
    let tokens = [];
    if (region && api?.tokensInShape) {
        for (const shape of region.shapes ?? []) for (const tk of api.tokensInShape(shape)) if (!tokens.includes(tk)) tokens.push(tk);
        tokens = tokens.filter((tk) => tk.actor && tk.actor !== caster);
    } else if (api?.targetsFor) tokens = api.targetsFor(message, message);
    if (spec.living) tokens = tokens.filter((tk) => isLiving(tk.actor));
    return tokens;
}

/** GM: the spell was Sustained: its damage again, each creature with its save, once a round */
export async function sustainRound(message, region = null) {
    if (!on() || !game.users.activeGM?.isSelf || !message) return null;
    const spell = spellOfMessage(message);
    const rank = rankOfMessage(message, spell);
    const spec = sustainOf(spell, rank);
    if (!spec) return null;
    const key = `${message.id}|${roundKey()}`;
    if (sustainedThisRound.has(key)) return null;
    sustainedThisRound.add(key);
    const caster = message.actor ?? spell.actor;
    const dc = spell.spellcasting?.statistic?.dc?.value ?? caster?.system?.attributes?.spellDC?.value ?? null;
    const tokens = sustainTargets(message, region, spec);
    if (!tokens.length) return [];
    const RollClass = globalThis.CONFIG?.Dice?.rolls?.find((r) => r.name === "DamageRoll");
    if (!RollClass) return null;
    const roll = await new RollClass(`{(${spec.formula})[${spec.type}]}`).evaluate();
    await roll.toMessage({ speaker: message.speaker, flavor: `<div class="nga-note"><div class="nga-note-title">${esc(t("SustainTitle", { spell: spell.name }))}</div></div>`, flags: { [MOD]: { display: true }, [GEN]: { display: true } } }).catch(() => null);
    const results = [];
    let most = 0;
    for (const token of tokens) {
        let mult = 1;
        if (spec.save !== "none" && Number.isFinite(dc)) {
            const degree = await gen()?.rollSave?.(token, { statistic: spec.save, dc, label: spell.name, traits: spell.system?.traits?.value ?? [] });
            if (degree === null || degree === undefined) continue;
            mult = spec.basic ? BASIC[degree] : degree >= 2 ? 0 : 1;
        }
        if (mult <= 0) {
            results.push({ token: token.name, amount: 0 });
            continue;
        }
        const damage = mult === 1 ? roll : roll.alter(mult, 0);
        const before = token.actor.system?.attributes?.hp?.value ?? 0;
        await token.actor.applyDamage({ damage, token, rollOptions: new Set([`origin:item:${slugOf(spell)}`]), shieldBlockRequest: false }).catch((err) => warn(spell.name, err));
        const dealt = Math.max(0, before - (token.actor.system?.attributes?.hp?.value ?? before)) || Math.floor(roll.total * mult);
        most = Math.max(most, dealt);
        results.push({ token: token.name, amount: dealt });
    }
    // Sanguine Mist: temporary Hit Points equal to half the most damage one creature took
    if (spec.tempHp && most > 0 && caster?.system?.attributes?.hp) {
        const temp = Math.floor(most / 2);
        if (temp > (caster.system.attributes.hp.temp ?? 0)) await caster.update({ "system.attributes.hp.temp": temp }).catch(() => null);
    }
    return results;
}

/** A "Sustained: damage again" button on the card of a spell with no area (Interstellar Void, Blood in the Water) */
export function onRenderMessage(message, html) {
    if (!on() || !isCast(message)) return;
    const spell = spellOfMessage(message);
    const spec = sustainOf(spell, rankOfMessage(message, spell));
    if (!spec || spec.area) return;
    if (!game.user.isGM && !message.actor?.isOwner) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const content = root?.querySelector?.(".message-content");
    if (!content || content.querySelector(".psaa-sustain-again")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "nga-save-button psaa-sustain-again";
    button.textContent = t("SustainButton");
    button.addEventListener("click", async (event) => {
        event.preventDefault();
        button.disabled = true;
        try {
            if (game.users.activeGM?.isSelf) await sustainRound(message);
            else await game.users.activeGM?.query(Q_SUSTAIN, { message: message.id }, { timeout: 60_000 });
        } finally {
            button.disabled = false;
        }
    });
    content.append(button);
}

Hooks.once("init", () => {
    CONFIG.queries ??= {};
    CONFIG.queries[Q_SUSTAIN] = async ({ message }) => {
        const m = game.messages.get(message);
        return m ? (await sustainRound(m)) !== null : false;
    };
});

Hooks.once("ready", () => {
    try {
        if (game.system?.id !== "pf2e") return;
        Hooks.on("preCreateChatMessage", (message) => {
            try {
                onPreCreate(message);
            } catch (err) {
                warn("Lasting areas", err);
            }
        });
        Hooks.on("createChatMessage", (message) => {
            if (message.flags?.[MOD]?.areaPending) placeTrees(message).catch((err) => warn("Tree of Life and Death", err));
        });
        Hooks.on("ngaAreaSustained", (region, message) => {
            if (game.users.activeGM?.isSelf) sustainRound(message, region).catch((err) => warn("Sustain", err));
        });
        Hooks.on("renderChatMessageHTML", (message, html) => onRenderMessage(message, html));
    } catch (err) {
        warn("Lasting areas", err);
    }
});

export const _test = { zonesOf, sustainOf, damageAtRank, sustainRound, onCreateRegion, onPreCreate };

/**
 * Spells whose effects keep going after the cast, as built-in rules run by General Automations' rule engine (they're
 * listed in its rule editor, where each can be turned off). Each rule says when it runs; the work is done here.
 *
 * - Sanctuary: a creature that attacks the warded creature saves first; the ward ends if the warded creature attacks.
 * - Mask of Terror: a creature that attacks or casts at the target saves (frightened 2), then is immune until the end
 *   of its next turn.
 * - Mirror Image: an attack that would hit may hit an image instead (rolled), and a near miss destroys one.
 * - Guidance: the 1-hour immunity once the bonus is used or ends; a second guidance on an immune creature is removed.
 * - Bane and Malediction: enemies entering the aura save; leaving ends the penalty; Sustain grows it by 10 feet.
 * - Spirit Link, Life Link and Share Life: the Hit Points move between caster and target.
 * - Gravity Weapon: the bonus is on for the first Strike each round.
 * - Nettleskin and Vibrant Thorns: damage back to adjacent creatures that hit you with melee or unarmed attacks.
 * - Agitate: mental damage at the end of the target's turn if it didn't move.
 */

const MOD = "pf2e-spell-auto-apply";
const GEN = "nurochs-general-automations";
const gen = () => game.modules.get(GEN)?.api ?? null;
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const t = (key, data) => (data ? game.i18n.format(`${MOD}.Rules.${key}`, data) : game.i18n.localize(`${MOD}.Rules.${key}`));
const tokenOf = (actor) => actor?.getActiveTokens?.(false, true)?.[0] ?? null;
const warn = (...args) => console.warn("Nuroch's Spell Automation |", ...args);
const slugify = (s) => String(s ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const EFFECTS = {
    guidanceImmunity: "Compendium.pf2e.spell-effects.Item.3LyOkV25p7wA181H",
    bane: "Compendium.pf2e.spell-effects.Item.UTLp7omqsiC36bso",
    malediction: "Compendium.pf2e.spell-effects.Item.1jX8W0eyMPJ0MFKY",
};

const rankOf = (spell) => Number(spell?.rank ?? spell?.system?.location?.heightenedLevel ?? spell?.system?.level?.value ?? 1) || 1;
function dcOf(spell, caster) {
    return spell?.spellcasting?.statistic?.dc?.value ?? caster?.attributes?.classOrSpellDC?.value ?? caster?.system?.attributes?.spellDC?.value ?? caster?.system?.attributes?.classDC?.value ?? null;
}
function distance(a, b) {
    try {
        return a?.object?.distanceTo?.(b?.object) ?? Infinity;
    } catch {
        return Infinity;
    }
}
const enemies = (a, b) => (a?.isAllyOf && b ? !a.isAllyOf(b) && a !== b : true);
const turnKey = () => (game.combat?.started ? `${game.combat.id}:${game.combat.round}:${game.combat.turn}` : `t${Math.floor((game.time?.worldTime ?? 0) / 6)}`);
const roundKey = () => (game.combat?.started ? `${game.combat.id}:${game.combat.round}` : `t${Math.floor((game.time?.worldTime ?? 0) / 6)}`);

function say(actor, title, lines) {
    const record = { steps: [], summary: [].concat(lines) };
    return gen()?.announce?.(record, { actor, title });
}

/** A marker effect (the spell's own state) */
async function marker(actor, { name, img, spell, caster, data, duration, show = true }) {
    const old = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.spellRule?.kind === data.kind && (!data.caster || e.flags[MOD].spellRule.caster === data.caster));
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id)).catch(() => null);
    const [made] = (await actor.createEmbeddedDocuments("Item", [{
        type: "effect", name, img: img ?? spell?.img ?? "icons/svg/aura.svg",
        system: {
            slug: `nsa-${slugify(name)}`, tokenIcon: { show }, rules: [],
            duration: duration ?? { value: 1, unit: "minutes", expiry: "turn-start", sustained: false },
            context: caster ? { origin: { actor: caster.uuid, token: tokenOf(caster)?.uuid ?? null, item: spell?.uuid ?? null, spellcasting: null, rollOptions: [] }, target: null, roll: null } : null,
        },
        flags: { [MOD]: { spellRule: data } },
    }]).catch((err) => warn("Effect", err))) ?? [];
    return made ?? null;
}
const markersOf = (actor, kind) => (actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.spellRule?.kind === kind);

/** The spell's duration as an effect duration (falls back to 1 minute) */
function durationOf(spell) {
    const text = String(spell?.system?.duration?.value ?? "").toLowerCase();
    const m = text.match(/(\d+)\s*(round|minute|hour|day)/);
    if (!m) return { value: 1, unit: "minutes", expiry: "turn-start", sustained: false };
    return { value: Number(m[1]), unit: `${m[2]}s`, expiry: "turn-start", sustained: !!spell?.system?.duration?.sustained };
}

async function changeHP(actor, by) {
    const hp = actor?.system?.attributes?.hp;
    if (!hp || !by) return 0;
    const value = Math.max(0, Math.min(hp.max, hp.value + by));
    const moved = value - hp.value;
    if (moved) await actor.update({ "system.attributes.hp.value": value });
    return moved;
}

/* -------------------------------------------- */
/*  Sanctuary and Mask of Terror                */
/* -------------------------------------------- */

async function wardTarget({ item, self, other }) {
    if (!other) return;
    const kind = /mask of terror/i.test(item.name) ? "mask" : "sanctuary";
    await marker(other, { name: item.name, spell: item, caster: self, duration: durationOf(item), data: { kind, caster: self.uuid, dc: dcOf(item, self), passed: {}, barred: {}, immune: {} } });
}

/** A hostile act by `self` against `other`: the warded creature's ward asks for a save */
async function wardCheck({ self, selfToken, other, item }) {
    if (!self || !other || self === other) return;
    // the warded creature acting with hostility ends its own Sanctuary
    for (const own of markersOf(self, "sanctuary")) {
        if (enemies(self, other)) {
            await own.delete();
            await say(self, own.name, t("SanctuaryEnds", { name: esc(selfToken?.name ?? self.name) }));
        }
    }
    const token = selfToken ?? tokenOf(self);
    for (const ward of [...markersOf(other, "sanctuary"), ...markersOf(other, "mask")]) {
        const data = ward.flags[MOD].spellRule;
        const who = slugify(self.uuid);
        const key = turnKey();
        const name = esc(token?.name ?? self.name);
        const warded = esc(tokenOf(other)?.name ?? other.name);
        if (data.kind === "sanctuary") {
            if (data.passed?.[who] === key) continue;
            if (data.barred?.[who] === "spell" || data.barred?.[who] === key) {
                await say(self, ward.name, t("SanctuaryBarred", { name, warded }));
                continue;
            }
        } else if (data.immune?.[who] && data.immune[who] >= (game.combat?.round ?? 0) && game.combat?.started) continue;
        if (!token || !data.dc) continue;
        const degree = await gen()?.rollSave?.(token, { statistic: "will", dc: data.dc, label: ward.name, traits: data.kind === "mask" ? ["emotion", "fear", "mental", "visual"] : [] });
        if (degree === null || degree === undefined) continue;
        const update = {};
        if (data.kind === "sanctuary") {
            if (degree === 3) {
                await ward.delete();
                await say(self, ward.name, t("SanctuaryCritSuccess", { name, warded }));
                continue;
            }
            if (degree === 2) update[`flags.${MOD}.spellRule.passed.${who}`] = key;
            else update[`flags.${MOD}.spellRule.barred.${who}`] = degree === 0 ? "spell" : key;
            await say(self, ward.name, t(degree === 2 ? "SanctuarySuccess" : degree === 1 ? "SanctuaryFailure" : "SanctuaryCritFailure", { name, warded }));
        } else {
            update[`flags.${MOD}.spellRule.immune.${who}`] = (game.combat?.round ?? 0) + 1;
            if (degree <= 1) {
                const now = self.itemTypes?.condition?.find((c) => c.slug === "frightened")?.value ?? 0;
                if (now < 2) await self.increaseCondition?.("frightened", { value: 2 }).catch(() => null);
                const still = self.itemTypes?.condition?.find((c) => c.slug === "frightened");
                if (still && (still.value ?? 0) < 2) await still.update({ "system.value.value": 2 }).catch(() => null);
            }
            await say(self, ward.name, t(degree >= 2 ? "MaskSuccess" : degree === 1 ? "MaskFailure" : "MaskCritFailure", { name, warded }));
        }
        await ward.update(update).catch(() => null);
    }
}

/* -------------------------------------------- */
/*  Mirror Image                                */
/* -------------------------------------------- */

async function mirrorImage({ self, other, otherToken, degree }) {
    const effect = (other?.itemTypes?.effect ?? []).find((e) => (e.slug ?? slugify(e.name)) === "spell-effect-mirror-image");
    const images = effect?.system?.badge?.value ?? 0;
    if (!effect || images <= 0 || degree === "criticalFailure" || !degree) return;
    const name = esc(otherToken?.name ?? other.name);
    let destroyed = false;
    let line;
    if (degree === "failure") {
        destroyed = true;
        line = t("MirrorMiss", { name });
    } else {
        const die = images === 3 ? "1d4" : "1d6";
        const roll = await new Roll(die).evaluate();
        const hitsYou = images === 3 ? roll.total === 1 : images === 2 ? roll.total <= 2 : roll.total <= 3;
        if (hitsYou) line = t("MirrorYou", { name, roll: roll.total, die });
        else {
            destroyed = true;
            line = t(degree === "criticalSuccess" ? "MirrorCrit" : "MirrorImage", { name, roll: roll.total, die });
        }
    }
    if (destroyed) {
        if (images <= 1) await effect.delete();
        else await effect.update({ "system.badge.value": images - 1 });
        line += ` ${t("MirrorLeft", { n: Math.max(0, images - 1) })}`;
    }
    await say(self, effect.name, line);
}

/* -------------------------------------------- */
/*  Guidance                                    */
/* -------------------------------------------- */

const isGuidance = (item) => /^spell effect: guidance$/i.test(item?.name ?? "") || item?.slug === "spell-effect-guidance";
const hasImmunity = (actor) => (actor?.itemTypes?.effect ?? []).some((e) => /guidance immunity/i.test(e.name));

async function guidanceAdded({ item, actor }) {
    if (!isGuidance(item) || !hasImmunity(actor)) return;
    await item.delete().catch(() => null);
    await say(actor, item.name, t("GuidanceImmune", { name: esc(tokenOf(actor)?.name ?? actor.name) }));
}
async function guidanceGone({ item, actor }) {
    if (!isGuidance(item) || hasImmunity(actor)) return;
    const source = await fromUuid(EFFECTS.guidanceImmunity).catch(() => null);
    if (!source) return;
    const data = source.toObject();
    delete data._id;
    await actor.createEmbeddedDocuments("Item", [data]).catch((err) => warn("Guidance", err));
}

/* -------------------------------------------- */
/*  Bane and Malediction                        */
/* -------------------------------------------- */

async function startAura({ item, self }) {
    const api = gen()?.auras;
    if (!api?.start) return;
    const key = /malediction/i.test(item.name) ? "malediction" : "bane";
    const radius = Number(item.system?.area?.value) || 10;
    await api.start(self, { name: item.name, img: item.img, spellUuid: item.uuid ?? item.sourceId, effectUuid: EFFECTS[key], effectName: `Spell Effect: ${item.name}`, dc: dcOf(item, self), radius, statistic: "will", traits: item.system?.traits?.value ?? [], duration: durationOf(item) });
}
async function sustainAura({ self }) {
    const api = gen()?.auras;
    for (const effect of (self?.itemTypes?.effect ?? []).filter((e) => e.flags?.[GEN]?.spellAura)) {
        if (!/^(bane|malediction)$/i.test(effect.name)) continue;
        await api?.grow?.(effect, 10);
        await say(self, effect.name, t("AuraGrows", { name: esc(effect.name), radius: effect.flags[GEN].spellAura.radius }));
    }
}

/* -------------------------------------------- */
/*  Spirit Link, Life Link, Share Life          */
/* -------------------------------------------- */

async function spiritTransfer(effect) {
    const data = effect?.flags?.[MOD]?.spellRule;
    const caster = effect?.actor;
    const target = data?.target ? await fromUuid(data.target).catch(() => null) : null;
    const actor = target?.actor ?? target;
    if (!caster || !actor) return;
    if ((caster.system?.attributes?.hp?.value ?? 0) <= 0) {
        await effect.delete();
        return;
    }
    const hp = actor.system?.attributes?.hp;
    const missing = (hp?.max ?? 0) - (hp?.value ?? 0);
    const amount = Math.min(data.amount ?? 2, missing);
    if (amount <= 0) return;
    const gained = await changeHP(actor, amount);
    await changeHP(caster, -gained);
    await say(caster, effect.name, t("SpiritLink", { caster: esc(tokenOf(caster)?.name ?? caster.name), target: esc(tokenOf(actor)?.name ?? actor.name), n: gained }));
}

async function linkCast({ item, self, other }) {
    if (!other) return;
    const rank = rankOf(item);
    if (/spirit link/i.test(item.name)) {
        const effect = await marker(self, { name: item.name, spell: item, caster: self, duration: durationOf(item), data: { kind: "spirit", target: other.uuid, amount: 2 * rank } });
        await spiritTransfer(effect);
        return;
    }
    if (/life link/i.test(item.name)) {
        // 1d4 and 3 at 1st; 3d4 and 5 at 3rd; 6d4 and 10 at 6th; 9d4 and 15 at 9th
        const step = rank >= 9 ? 3 : rank >= 6 ? 2 : rank >= 3 ? 1 : 0;
        const reduce = [3, 5, 10, 15][step];
        await marker(other, { name: item.name, spell: item, caster: self, duration: durationOf(item), data: { kind: "life", caster: self.uuid, reduce } });
        const roll = await new Roll(`${[1, 3, 6, 9][step]}d4`).evaluate();
        const healed = await changeHP(other, roll.total);
        await say(self, item.name, t("LifeLinkHeal", { target: esc(tokenOf(other)?.name ?? other.name), n: healed }));
        return;
    }
    await marker(other, { name: item.name, spell: item, caster: self, duration: durationOf(item), data: { kind: "share", caster: self.uuid } });
}

async function linkDamage({ self, extra, amount: a }) {
    const amount = Number(a ?? extra?.amount ?? 0);
    if (!self || amount <= 0) return;
    for (const effect of [...markersOf(self, "life"), ...markersOf(self, "share")]) {
        const data = effect.flags[MOD].spellRule;
        const caster = await fromUuid(data.caster).catch(() => null);
        if (!caster) continue;
        const casterName = esc(tokenOf(caster)?.name ?? caster.name);
        const name = esc(tokenOf(self)?.name ?? self.name);
        if (data.kind === "life") {
            if (caster.hasCondition?.("unconscious") || (caster.system?.attributes?.hp?.value ?? 0) <= 0) {
                await effect.delete();
                continue;
            }
            if (data.round === roundKey()) continue;
            const n = Math.min(data.reduce ?? 3, amount);
            await effect.update({ [`flags.${MOD}.spellRule.round`]: roundKey() });
            await changeHP(self, n);
            await changeHP(caster, -n);
            await say(caster, effect.name, t("LifeLink", { target: name, caster: casterName, n }));
        } else {
            if (distance(tokenOf(self), tokenOf(caster)) > 30) {
                await effect.delete();
                await say(caster, effect.name, t("ShareLifeEnds", { target: name }));
                continue;
            }
            const back = amount - Math.floor(amount / 2);
            await changeHP(self, back);
            await changeHP(caster, -back);
            await say(caster, effect.name, t("ShareLife", { target: name, caster: casterName, n: back }));
        }
    }
}

/* -------------------------------------------- */
/*  Gravity Weapon                              */
/* -------------------------------------------- */

const gravityOf = (actor) => (actor?.itemTypes?.effect ?? []).find((e) => (e.slug ?? slugify(e.name)) === "spell-effect-gravity-weapon");
async function gravity(actor, on) {
    const effect = gravityOf(actor);
    if (!effect) return;
    const rule = (effect.system?.rules ?? []).find((r) => r.key === "RollOption" && r.option === "gravity-weapon");
    if (!rule || !!rule.value === on) return;
    await actor.toggleRollOption?.("damage", "gravity-weapon", effect.id, on).catch((err) => warn("Gravity Weapon", err));
}

/* -------------------------------------------- */
/*  Nettleskin and Vibrant Thorns               */
/* -------------------------------------------- */

async function thornsCast({ item, self }) {
    const kind = /vibrant thorns/i.test(item.name) ? "thorns" : "nettle";
    await marker(self, { name: item.name, spell: item, caster: self, duration: durationOf(item), data: { kind, rank: rankOf(item) } });
}
async function thornsBoost({ item, self }) {
    if (!(item?.system?.traits?.value ?? []).includes("vitality")) return;
    for (const effect of markersOf(self, "thorns")) await effect.update({ [`flags.${MOD}.spellRule.boost`]: game.combat?.round ?? 0 });
}
async function thornsHit({ self, selfToken, origin, item }) {
    if (!self || !origin || origin === self) return;
    const effects = [...markersOf(self, "nettle"), ...markersOf(self, "thorns")];
    if (!effects.length) return;
    const traits = item?.system?.traits?.value ?? [];
    const unarmed = traits.includes("unarmed") || item?.category === "unarmed" || item?.system?.category === "unarmed";
    const melee = unarmed || item?.isMelee || (item?.type === "melee" && !(item.system?.traits?.value ?? []).some((x) => /^range/.test(x))) || (item?.type === "weapon" && !item.isRanged);
    if (!melee) return;
    const attackerToken = tokenOf(origin);
    if (!unarmed && distance(selfToken ?? tokenOf(self), attackerToken) > 5) return;
    for (const effect of effects) {
        const data = effect.flags[MOD].spellRule;
        if (data.kind === "nettle" && !unarmed && distance(selfToken ?? tokenOf(self), attackerToken) > 5) continue;
        const boosted = data.kind === "thorns" && typeof data.boost === "number" && (game.combat?.round ?? 0) <= data.boost + 1;
        const formula = data.kind === "nettle" ? `${data.rank}d4` : boosted ? `${data.rank}d6` : `${data.rank}`;
        await gen()?.results?.apply?.({ item: { name: effect.name, img: effect.img }, degree: "success", side: "check", self, selfToken, other: origin, otherToken: attackerToken, html: `<p><strong>Success</strong> The target takes ${formula} piercing damage.</p>`, record: { steps: [], summary: [] } });
        if (data.kind === "nettle") {
            const left = (effect.system?.duration?.value ?? 10) - 1;
            if (effect.system?.duration?.unit === "minutes") await effect.update({ "system.duration": { ...effect.system.duration, value: 10 * (effect.system.duration.value ?? 1) - 1, unit: "rounds" } });
            else if (left <= 0) await effect.delete();
            else await effect.update({ "system.duration.value": left });
        }
    }
}

/* -------------------------------------------- */
/*  Agitate                                     */
/* -------------------------------------------- */

const moved = new Map();
export function onTokenMoved(doc, changes) {
    if (!("x" in changes || "y" in changes) || !doc.actor) return;
    if (game.combat?.started && game.combat.combatant?.tokenId === doc.id) moved.set(doc.actor.uuid, turnKey());
}
async function agitateCast({ item, self, other, degree }) {
    if (!other) return;
    // the duration comes from the target's save: the cast's own card already applied it, so only the marker here
    if (degree === "criticalSuccess") return;
    const rounds = degree === "success" ? 1 : degree === "criticalFailure" ? 4 : 2;
    await marker(other, { name: item.name, spell: item, caster: self, duration: { value: rounds, unit: "rounds", expiry: "turn-end", sustained: false }, data: { kind: "agitate", rank: rankOf(item), caster: self.uuid } });
}
async function agitateEnd({ self, selfToken }) {
    for (const effect of markersOf(self, "agitate")) {
        const data = effect.flags[MOD].spellRule;
        if (moved.get(self.uuid) && moved.get(self.uuid).startsWith(`${game.combat?.id}:${game.combat?.round}:`)) continue;
        const dice = 2 * (data.rank ?? 1);
        const caster = data.caster ? await fromUuid(data.caster).catch(() => null) : null;
        await gen()?.results?.apply?.({ item: { name: effect.name, img: effect.img }, degree: "success", side: "check", self: caster ?? self, selfToken: caster ? tokenOf(caster) : selfToken, other: self, otherToken: selfToken ?? tokenOf(self), html: `<p><strong>Success</strong> The target takes ${dice}d8 mental damage.</p>`, record: { steps: [], summary: [] } });
    }
}

/* -------------------------------------------- */
/*  The rules                                   */
/* -------------------------------------------- */

const RULES = [
    { slug: "sanctuary-cast", name: "Sanctuary / Mask of Terror", trigger: "spellCast", match: "Sanctuary|Mask of Terror", who: "target", action: "fn", fn: wardTarget, text: "The target is warded; attackers save first." },
    { slug: "ward-attack", name: "Sanctuary / Mask of Terror: attacks", trigger: "attack", match: "*", who: "self", action: "fn", fn: (ctx) => (ctx.other ? wardCheck(ctx) : null) },
    { slug: "ward-spell", name: "Sanctuary / Mask of Terror: spells", trigger: "spellCast", match: "*", who: "self", action: "fn", fn: (ctx) => (ctx.other && enemies(ctx.self, ctx.other) && !/^(sanctuary|mask of terror)$/i.test(ctx.item?.name ?? "") ? wardCheck(ctx) : null) },
    { slug: "mirror-image", name: "Mirror Image", trigger: "attack", match: "*", who: "self", action: "fn", fn: (ctx) => (ctx.other ? mirrorImage(ctx) : null) },
    { slug: "guidance-immune", name: "Guidance immunity", trigger: "itemRemoved", match: "Spell Effect: Guidance", who: "self", action: "fn", fn: ({ item, actor }) => guidanceGone({ item, actor }) },
    { slug: "guidance-check", name: "Guidance: already immune", trigger: "itemAdded", match: "Spell Effect: Guidance", who: "self", action: "fn", fn: ({ item, actor }) => guidanceAdded({ item, actor }) },
    { slug: "bane-aura", name: "Bane / Malediction aura", trigger: "spellCast", match: "Bane|Malediction", who: "self", action: "fn", fn: startAura },
    { slug: "bane-sustain", name: "Bane / Malediction: Sustain", trigger: "used", match: "Sustain|Sustain a Spell", who: "self", action: "fn", fn: sustainAura },
    { slug: "links-cast", name: "Spirit Link / Life Link / Share Life", trigger: "spellCast", match: "Spirit Link|Life Link|Share Life", who: "target", action: "fn", fn: linkCast },
    { slug: "spirit-link-turn", name: "Spirit Link: start of turn", trigger: "turnStart", match: "Spirit Link", who: "self", action: "fn", fn: ({ item }) => (item?.flags?.[MOD]?.spellRule?.kind === "spirit" ? spiritTransfer(item) : null) },
    { slug: "links-damage", name: "Life Link / Share Life: damage", trigger: "damageTaken", match: "Life Link|Share Life", who: "self", action: "fn", fn: linkDamage },
    { slug: "gravity-on", name: "Gravity Weapon: new round", trigger: "turnStart", match: "Spell Effect: Gravity Weapon", who: "self", action: "fn", fn: ({ actor }) => gravity(actor, true) },
    { slug: "gravity-off-hit", name: "Gravity Weapon: used", trigger: "hit", match: "*", who: "self", action: "fn", fn: ({ actor }) => gravity(actor, false) },
    { slug: "gravity-off-miss", name: "Gravity Weapon: missed", trigger: "attack", match: "*", results: ["failure", "criticalFailure"], who: "self", action: "fn", fn: ({ actor }) => gravity(actor, false) },
    { slug: "thorns-cast", name: "Nettleskin / Vibrant Thorns", trigger: "spellCast", match: "Nettleskin|Vibrant Thorns", who: "self", action: "fn", fn: thornsCast },
    { slug: "thorns-boost", name: "Vibrant Thorns: vitality spell", trigger: "spellCast", match: "trait:vitality", who: "self", action: "fn", fn: thornsBoost },
    { slug: "thorns-hit", name: "Nettleskin / Vibrant Thorns: hit", trigger: "damageTaken", match: "Nettleskin|Vibrant Thorns", who: "self", action: "fn", fn: thornsHit },
    { slug: "agitate-save", name: "Agitate", trigger: "save", match: "Agitate", who: "target", action: "fn", fn: agitateCast },
    { slug: "agitate-turn", name: "Agitate: end of turn", trigger: "turnEnd", match: "Agitate", who: "self", action: "fn", fn: agitateEnd },
];

export function register() {
    const api = gen()?.rules;
    if (!api?.register) return false;
    api.register(MOD, RULES);
    return true;
}

// Registered once General Automations is ready (it's required); off with the "Ongoing spell effects" setting
Hooks.once("ready", () => {
    try {
        if (game.system?.id !== "pf2e" || game.settings.get(MOD, "spellRules") === false) return;
        register();
        Hooks.on("updateToken", (doc, changes) => onTokenMoved(doc, changes));
    } catch (err) {
        warn("Spell rules", err);
    }
});

export const _test = { RULES, wardCheck, mirrorImage, linkDamage, spiritTransfer, thornsHit, dcOf, durationOf };

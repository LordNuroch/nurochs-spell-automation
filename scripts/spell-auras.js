/**
 * Aura spells on General Automation's spell-aura code (the aura follows the caster, and it's what enters or starts a
 * turn in it that counts):
 * - Overflowing Sorrow: every creature saves once (on the card, on entering, or at the start of its turn inside) and
 *   keeps its result; a success is −1 to skill checks and Perception while inside; a failure or critical failure
 *   gets an effect with its text (emotion effects suppressed, the flat check).
 * - Reaper's Lantern: living creatures and undead save once; a failed undead is enfeebled 1 while inside, a failed
 *   living creature gets half healing there (an effect with the text). Sustaining grows it 5 feet.
 * - Nymph's Grace: enemies save each round they enter or start their turn inside; a failure confuses them for 1 round.
 * - Destructive Aura: no save; you and every creature inside have resistances reduced by 2 (4 at 6th, and so on),
 *   as an effect with the number while inside.
 * - Divine Aura: no save; you and your allies inside have +1 status to AC and saves. Sustaining grows it 10 feet.
 *
 * Off with the "Aura spells" setting.
 */

const MOD = "pf2e-spell-auto-apply";
const GEN = "nurochs-general-automations";
const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];
const CONFUSED = "Compendium.pf2e.conditionitems.Item.yblD8fOR1J8rDwEQ";
const ENFEEBLED = "Compendium.pf2e.conditionitems.Item.MIRkyAjyBeXivMa7";
const gen = () => game.modules.get(GEN)?.api ?? null;
const t = (key, data) => (data ? game.i18n.format(`${MOD}.Auras.${key}`, data) : game.i18n.localize(`${MOD}.Auras.${key}`));
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const warn = (...args) => console.warn("Nuroch's Spell Automation |", ...args);
const slugOf = (item) => item?.slug ?? item?.system?.slug ?? String(item?.name ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const on = () => {
    try {
        return game.settings.get(MOD, "enabled") !== false && game.settings.get(MOD, "spellAuras") !== false;
    } catch {
        return false;
    }
};

/** The aura spells this file handles (Spell Automation's own results stay off them) */
export const AURA_SPELLS = ["overflowing-sorrow", "reapers-lantern", "nymphs-grace", "destructive-aura", "divine-aura"];

function dcOf(spell, caster) {
    return spell?.spellcasting?.statistic?.dc?.value ?? caster?.system?.attributes?.spellDC?.value ?? caster?.system?.attributes?.classDC?.value ?? null;
}
function durationOf(spell) {
    const text = String(spell?.system?.duration?.value ?? "").toLowerCase();
    const m = text.match(/(\d+)\s*(round|minute|hour|day)/);
    if (!m) return { value: 1, unit: "minutes", expiry: "turn-start", sustained: !!spell?.system?.duration?.sustained };
    return { value: Number(m[1]), unit: `${m[2]}s`, expiry: "turn-start", sustained: !!spell?.system?.duration?.sustained };
}
const rankOf = (spell) => Number(spell?.rank ?? spell?.system?.location?.heightenedLevel ?? spell?.system?.level?.value ?? 1) || 1;
const ONE_ROUND = { value: 1, unit: "rounds", expiry: "turn-start", sustained: false };

/** What each aura spell starts as */
export function auraDataFor(spell, caster) {
    const slug = slugOf(spell);
    const name = spell.name;
    const base = {
        name, img: spell.img, spellUuid: spell.uuid ?? spell.sourceId ?? null, dc: dcOf(spell, caster),
        radius: Number(spell.system?.area?.value) || 10, traits: spell.system?.traits?.value ?? [], duration: durationOf(spell), ring: true,
    };
    const text = (key, data = {}) => esc(t(key, { spell: name, ...data }));
    if (slug === "overflowing-sorrow") {
        const failure = { name: t("SorrowFailureName", { spell: name }), text: text("SorrowFailure") };
        return {
            ...base, statistic: "will", who: "all", onTurnStart: true,
            outcomes: {
                success: { name: t("SorrowSuccessName", { spell: name }), text: text("SorrowSuccess"), rules: [{ key: "FlatModifier", selector: ["skill-check", "perception"], type: "status", value: -1, label: name }] },
                failure,
                criticalFailure: { name: t("SorrowCritName", { spell: name }), text: text("SorrowCrit") },
            },
        };
    }
    if (slug === "reapers-lantern") {
        const living = { name: t("LanternLivingName", { spell: name }), text: text("LanternLiving") };
        const undead = { name: t("LanternUndeadName", { spell: name }), text: text("LanternUndead"), rules: [{ key: "GrantItem", uuid: ENFEEBLED, alterations: [{ mode: "override", property: "badge-value", value: 1 }] }] };
        return { ...base, statistic: "fortitude", who: "all", outcomes: { failure: living, criticalFailure: living }, outcomesUndead: { failure: undead, criticalFailure: undead } };
    }
    if (slug === "nymphs-grace") {
        const confused = { name: t("NymphName", { spell: name }), text: text("Nymph"), duration: ONE_ROUND, rules: [{ key: "GrantItem", uuid: CONFUSED }] };
        return { ...base, statistic: "will", who: "enemies", repeat: true, outcomes: { failure: confused, criticalFailure: confused } };
    }
    if (slug === "destructive-aura") {
        const by = 2 + 2 * Math.floor(Math.max(0, rankOf(spell) - 4) / 2);
        return { ...base, noSave: true, self: true, who: "all", outcomes: { failure: { name: t("DestructiveName", { spell: name, n: by }), text: text("Destructive", { n: by }) } } };
    }
    if (slug === "divine-aura") {
        return {
            ...base, noSave: true, self: true, who: "allies",
            outcomes: { failure: { name: t("DivineName", { spell: name }), text: text("Divine"), rules: [{ key: "FlatModifier", selector: ["ac", "saving-throw"], type: "status", value: 1, label: name }] } },
        };
    }
    return null;
}

/** GM: the spell was cast: its aura starts on the caster */
async function start({ item, self }) {
    if (!on() || !self || !AURA_SPELLS.includes(slugOf(item))) return;
    const api = gen()?.auras;
    const data = auraDataFor(item, self);
    if (!api?.start || !data) return;
    await api.start(self, data);
}

/** GM: a creature's save from the card: kept on the aura (Overflowing Sorrow, Reaper's Lantern) */
async function onSave({ item, self, other, otherToken, degree }) {
    if (!on() || !other || !["overflowing-sorrow", "reapers-lantern"].includes(slugOf(item))) return;
    const api = gen()?.auras;
    const target = otherToken ?? other.getActiveTokens?.(false, true)?.[0] ?? null;
    const index = typeof degree === "number" ? degree : DEGREES.indexOf(degree);
    if (!api?.record || !target || index < 0) return;
    await api.record({ caster: self, spell: item }, target, index);
}

/** GM: Sustaining grows Reaper's Lantern 5 feet and Divine Aura 10 feet */
async function onSustain({ self }) {
    if (!on()) return;
    const api = gen()?.auras;
    for (const effect of (self?.itemTypes?.effect ?? []).filter((e) => e.flags?.[GEN]?.spellAura)) {
        const slug = slugOf({ name: effect.flags[GEN].spellAura.name });
        const by = slug === "reapers-lantern" ? 5 : slug === "divine-aura" ? 10 : 0;
        if (by) await api?.grow?.(effect, by);
    }
}

export const RULES = [
    { slug: "aura-spells-cast", name: "Aura spells: the aura", trigger: "spellCast", match: "Overflowing Sorrow|Reaper's Lantern|Nymph's Grace|Destructive Aura|Divine Aura", who: "self", action: "fn", fn: (ctx) => start(ctx) },
    { slug: "aura-spells-save", name: "Aura spells: results", trigger: "save", match: "Overflowing Sorrow|Reaper's Lantern", who: "target", action: "fn", fn: (ctx) => onSave(ctx) },
    { slug: "aura-spells-sustain", name: "Aura spells: Sustain", trigger: "used", match: "Sustain|Sustain a Spell", who: "self", action: "fn", fn: (ctx) => onSustain(ctx) },
];

Hooks.once("ready", () => {
    try {
        if (game.system?.id !== "pf2e") return;
        gen()?.rules?.register?.(`${MOD}:auras`, RULES);
    } catch (err) {
        warn("Aura spells", err);
    }
});

export const _test = { start, onSave, onSustain };

/**
 * Repulsion: an aura on the caster, up to 40 feet, that keeps creatures from approaching.
 *
 * - Casting: the caster picks the radius (5 to 40 feet) before the area goes down, so the save card only asks the
 *   creatures inside it.
 * - The aura then lives on the caster (General Automation's spell auras): it follows them, shows as a ring, and asks a
 *   creature that comes in later for its Will save. Each creature's result is kept for the casting: one that leaves and
 *   comes back uses the same result, with no new save. The card's static area is removed once the aura takes over.
 * - Results: a critical success is unaffected; a success gets an effect saying the area is difficult terrain when it
 *   moves closer to the caster; a failure (or critical failure) gets an effect saying it can't move closer. General
 *   Automation stops a player from moving closer after a failure and reminds one who succeeded.
 * - When the spell ends, every effect it gave goes.
 *
 * Off with the "Repulsion" setting.
 */

const MOD = "pf2e-spell-auto-apply";
const GEN = "nurochs-general-automations";
const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];
const gen = () => game.modules.get(GEN)?.api ?? null;
const t = (key, data) => (data ? game.i18n.format(`${MOD}.Repulsion.${key}`, data) : game.i18n.localize(`${MOD}.Repulsion.${key}`));
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const warn = (...args) => console.warn("Nuroch's Spell Automation |", ...args);
const tokenOf = (actor) => actor?.getActiveTokens?.(false, true)?.[0] ?? null;

const on = () => {
    try {
        return game.settings.get(MOD, "enabled") !== false && game.settings.get(MOD, "repulsion") !== false;
    } catch {
        return false;
    }
};

export const isRepulsion = (spell) => !!spell && spell.type === "spell" && (spell.slug === "repulsion" || spell.system?.slug === "repulsion" || /^repulsion$/i.test(spell.name ?? ""));
const MAX = 40;

function spellOf(message) {
    const item = message?.item ?? null;
    if (item?.type === "spell") return item;
    return null;
}
const isCast = (message) => message?.flags?.pf2e?.context?.type === "spell-cast" || (message?.flags?.pf2e?.origin?.type === "spell" && !message?.rolls?.length);

/** The caster's client, before the card is posted: the area waits for the radius */
export function onPreCreate(message) {
    if (!on() || !isCast(message) || !isRepulsion(spellOf(message))) return;
    const caster = message.actor ?? spellOf(message)?.actor;
    if (!tokenOf(caster)) return;
    message.updateSource({ [`flags.${MOD}.areaPending`]: true });
}

/** The radius choices: 5 to 40 feet */
export const radii = () => Array.from({ length: MAX / 5 }, (_, i) => (i + 1) * 5);

/** The caster's client, once the card is posted: ask the radius */
export async function askRadius(message) {
    if (!message?.isAuthor || !message.flags?.[MOD]?.areaPending || message.flags?.[MOD]?.areaShape) return null;
    const spell = spellOf(message);
    const DialogV2 = foundry.applications?.api?.DialogV2;
    let radius = MAX;
    if (DialogV2) {
        const options = radii().map((r) => `<option value="${r}"${r === MAX ? " selected" : ""}>${esc(t("Feet", { n: r }))}</option>`).join("");
        const answer = await DialogV2.wait({
            window: { title: spell?.name ?? "Repulsion", icon: "fa-solid fa-hand" },
            classes: ["nga-prompt"],
            content: `<p>${esc(t("AskRadius"))}</p><div class="form-group"><label>${esc(t("Radius"))}</label><select name="radius">${options}</select></div>`,
            buttons: [{ action: "go", label: t("Place"), default: true, callback: (_e, button) => Number(button.form.elements.radius.value) || MAX }],
            rejectClose: false,
            modal: false,
        }).catch(() => null);
        if (typeof answer === "number") radius = answer;
    }
    await message.update({ [`flags.${MOD}.areaShape`]: { type: "emanation", distance: radius, decided: true }, [`flags.${MOD}.repulsionRadius`]: radius }).catch((err) => warn("Repulsion", err));
    return radius;
}

/** The effects for each result, worded for this caster */
export function outcomesFor(spell, casterName) {
    const spellName = spell?.name ?? "Repulsion";
    const failure = { name: t("FailureName", { spell: spellName, caster: casterName }), text: esc(t("FailureText", { caster: casterName })), move: "block" };
    return {
        success: { name: t("SuccessName", { spell: spellName, caster: casterName }), text: esc(t("SuccessText", { caster: casterName })), move: "difficult" },
        failure,
        criticalFailure: failure,
    };
}

function dcOf(spell, caster) {
    return spell?.spellcasting?.statistic?.dc?.value ?? caster?.attributes?.classOrSpellDC?.value ?? caster?.system?.attributes?.spellDC?.value ?? caster?.system?.attributes?.classDC?.value ?? null;
}
function durationOf(spell) {
    const text = String(spell?.system?.duration?.value ?? "").toLowerCase();
    const m = text.match(/(\d+)\s*(round|minute|hour|day)/);
    if (!m) return { value: 1, unit: "minutes", expiry: "turn-start", sustained: false };
    return { value: Number(m[1]), unit: `${m[2]}s`, expiry: "turn-start", sustained: false };
}

/** The card for this casting: the newest Repulsion cast by this caster */
function castMessageFor(caster, spell) {
    const recent = (game.messages?.contents ?? []).slice(-15).reverse();
    return recent.find((m) => isCast(m) && m.actor?.uuid === caster?.uuid && isRepulsion(spellOf(m)) && (!spell?.id || spellOf(m)?.id === spell.id)) ?? null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** GM: the spell was cast: start the aura once the radius is known, then take the card's static area away */
export async function start({ item, self }) {
    if (!on() || !isRepulsion(item) || !self) return;
    const api = gen()?.auras;
    if (!api?.start) return;
    const message = castMessageFor(self, item);
    let radius = null;
    if (message?.flags?.[MOD]?.areaPending) {
        for (let i = 0; i < 120 && !radius; i++) {
            radius = Number(game.messages.get(message.id)?.flags?.[MOD]?.repulsionRadius) || null;
            if (!radius) await sleep(500);
        }
    }
    radius ??= Number(item.system?.area?.value) || MAX;
    const token = tokenOf(self);
    await api.start(self, {
        name: item.name,
        img: item.img,
        spellUuid: item.uuid ?? item.sourceId ?? null,
        dc: dcOf(item, self),
        radius,
        statistic: "will",
        who: "all",
        ring: true,
        traits: item.system?.traits?.value ?? [],
        duration: durationOf(item),
        outcomes: outcomesFor(item, token?.name ?? self.name),
    });
    // the aura (which follows the caster) replaces the card's fixed circle
    if (message) {
        for (let i = 0; i < 40; i++) {
            const region = (canvas?.scene?.regions ?? []).find((r) => r.flags?.pf2e?.messageId === message.id);
            if (region) {
                await sleep(1500);
                await region.delete().catch(() => null);
                break;
            }
            await sleep(500);
        }
    }
}

/** GM: a creature's save from the card: keep its result on the aura */
export async function onSave({ item, self, other, otherToken, degree }) {
    if (!on() || !isRepulsion(item) || !other) return;
    const api = gen()?.auras;
    const target = otherToken ?? tokenOf(other);
    const index = typeof degree === "number" ? degree : DEGREES.indexOf(degree);
    if (!api?.record || !target || index < 0) return;
    await api.record({ caster: self, spell: item }, target, index);
}

export const RULES = [
    // not awaited: it waits for the caster's radius, and other automation for the card shouldn't wait with it
    { slug: "repulsion-cast", name: "Repulsion: the aura", trigger: "spellCast", match: "Repulsion", who: "self", action: "fn", fn: (ctx) => void start(ctx).catch((err) => warn("Repulsion", err)) },
    { slug: "repulsion-save", name: "Repulsion: results", trigger: "save", match: "Repulsion", who: "target", action: "fn", fn: (ctx) => onSave(ctx) },
];

Hooks.once("ready", () => {
    try {
        if (game.system?.id !== "pf2e") return;
        gen()?.rules?.register?.(`${MOD}:repulsion`, RULES);
        Hooks.on("preCreateChatMessage", (message) => {
            try {
                onPreCreate(message);
            } catch (err) {
                warn("Repulsion", err);
            }
        });
        Hooks.on("createChatMessage", (message) => {
            if (message.flags?.[MOD]?.areaPending) askRadius(message).catch((err) => warn("Repulsion", err));
        });
    } catch (err) {
        warn("Repulsion", err);
    }
});

export const _test = { castMessageFor, dcOf, durationOf };

/**
 * Spells that create difficult or hazardous terrain (Spike Stones, Entangling Flora, Bramble Bush, Ice Storm and the
 * rest): when the spell's area is placed, it gets General Automation's "Difficult or hazardous terrain" behaviour with
 * what the spell's text says (difficult or greater, on the ground or in the air, for everyone or only enemies; damage
 * for each square, on entering, or at the start or end of a turn, with its save at the spell DC and the cast rank).
 * The area stays as long as the terrain lasts. Off with the "Terrain from spells" setting.
 */

import * as Zones from "./spell-zones.js";

const MOD = "pf2e-spell-auto-apply";
const GEN = "nurochs-general-automations";
const warn = (...args) => console.warn("Nuroch's Spell Automation |", ...args);

function isSpellCard(message) {
    const ctx = message?.flags?.pf2e?.context;
    return ctx?.type === "spell-cast" || message?.flags?.pf2e?.origin?.type === "spell" || message?.item?.type === "spell";
}

export async function onCreateRegion(region) {
    const api = game.modules.get(GEN)?.api?.terrain;
    if (!api || !game.users.activeGM?.isSelf) return;
    if (game.settings.get(MOD, "enabled") === false || game.settings.get(MOD, "spellTerrain") === false) return;
    const placed = region.flags?.[GEN]?.placed;
    const message = placed?.message ? game.messages.get(placed.message) : null;
    if (!message || !isSpellCard(message)) return;
    const spell = message.item;
    if (spell?.type !== "spell") return;
    const rank = Number(message.flags?.pf2e?.origin?.castRank ?? spell.rank ?? spell.system?.level?.value) || 1;
    const spec = api.terrainFromText(spell, { rank, rollData: spell.getRollData?.() ?? {} });
    // not terrain: maybe a lasting area that hurts or heals creatures in it (spell-zones.js)
    if (!spec) return Zones.onCreateRegion(region);
    const caster = message.actor ?? spell.actor;
    const dc = spell.spellcasting?.statistic?.dc?.value ?? caster?.system?.attributes?.spellDC?.value ?? null;
    await api.attachTerrain(region, spec, { name: spell.name, creator: caster?.uuid ?? null, dc });
}

Hooks.once("ready", () => {
    Hooks.on("createRegion", (region) => {
        setTimeout(() => onCreateRegion(region).catch((err) => warn("Spell terrain", err)), 200);
    });
});

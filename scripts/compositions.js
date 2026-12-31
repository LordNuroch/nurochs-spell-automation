/**
 * Bard composition spells that need more than an effect (the GM's client runs them; choices go to the bard's player)
 *
 * - Dirge of Doom: enemies in the emanation are frightened 1 and can't go below 1 while they stay in it.
 * - Hymn of Healing: its temporary Hit Points come back the first time each round it's Sustained.
 * - Allegro: the ally is quickened until the start of the bard's next turn.
 * - Soothing Ballad: the bard picks the effect; fear or paralysis is counteracted on each target (healing is rolled).
 * - Symphony of the Unfettered Heart: Performance counteracts what grabs, immobilizes, paralyzes, restrains, slows or
 *   stuns the target.
 * - Fatal Aria: death or damage by the target's level and Hit Points, then a minute's immunity.
 * - Theatrical Throwdown: at the start of the target's turn, its player (or the GM) Performs against the spell DC.
 * - House of Imaginary Walls: a 10-foot wall that blocks movement goes up beside the bard and comes down with the spell.
 * - Songbird's Call: creatures that enter or end their turn in the birds take the damage (basic Reflex save).
 */

const MOD = "pf2e-spell-auto-apply";
const GEN = "nurochs-general-automations";
const Q = `${MOD}.composition`;
const QUICKENED = "Compendium.pf2e.conditionitems.Item.nlCjDvLMf2EkV2dl";
const DEG = ["criticalFailure", "failure", "success", "criticalSuccess"];

const t = (key, data) => (data ? game.i18n.format(`${MOD}.Comp.${key}`, data) : game.i18n.localize(`${MOD}.Comp.${key}`));
const warn = (...args) => console.warn(`${MOD} |`, ...args);
const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const isActiveGM = () => !!game.users?.activeGM?.isSelf;
const setting = (key) => {
    try {
        return game.settings.get(MOD, key);
    } catch {
        return true;
    }
};
const on = (key) => setting("enabled") !== false && setting(key) !== false;
const gen = () => game.modules.get(GEN)?.api ?? null;
const engine = () => globalThis.NurochEngine ?? gen()?.engine ?? null;
const slugOf = (i) => i?.slug ?? i?.system?.slug ?? String(i?.name ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const tokenOf = (actor) => actor?.token ?? actor?.getActiveTokens?.(false, true)?.[0]?.document ?? null;
const docOf = (tok) => tok?.document ?? tok ?? null;
const DamageRoll = () => CONFIG.Dice?.rolls?.find?.((r) => r.name === "DamageRoll") ?? null;

export function levelDC(level) {
    const table = [14, 15, 16, 18, 19, 20, 22, 23, 24, 26, 27, 28, 30, 31, 32, 34, 35, 36, 38, 39, 40, 42, 44, 46, 48, 50];
    return table[Math.max(0, Math.min(25, Math.floor(Number(level) || 0)))];
}
export const rankOfLevel = (level) => Math.max(0, Math.ceil((Number(level) || 0) / 2));
export function counteracts(degree, myRank, theirRank) {
    if (degree === 3) return theirRank <= myRank + 3;
    if (degree === 2) return theirRank <= myRank + 1;
    if (degree === 1) return theirRank < myRank;
    return false;
}
function degreeFor(total, dc, die) {
    let d = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1;
    if (die === 20) d = Math.min(3, d + 1);
    else if (die === 1) d = Math.max(0, d - 1);
    return d;
}

/** Feet between two tokens: adjacent is 5 */
export function feet(a, b) {
    const A = docOf(a);
    const B = docOf(b);
    if (!A || !B) return Infinity;
    const size = canvas?.grid?.size ?? A.parent?.grid?.size ?? 100;
    const dist = canvas?.grid?.distance ?? A.parent?.grid?.distance ?? 5;
    const ax2 = A.x + (A.width ?? 1) * size;
    const ay2 = A.y + (A.height ?? 1) * size;
    const bx2 = B.x + (B.width ?? 1) * size;
    const by2 = B.y + (B.height ?? 1) * size;
    const dx = Math.max(0, B.x - ax2, A.x - bx2) / size;
    const dy = Math.max(0, B.y - ay2, A.y - by2) / size;
    const diag = Math.min(dx, dy);
    const straight = Math.max(dx, dy) - diag;
    return (straight + diag + Math.floor(diag / 2)) * dist + dist;
}
const within = (a, b, radius) => feet(a, b) <= radius;

const enemyOf = (a, b) => (typeof a?.isEnemyOf === "function" ? a.isEnemyOf(b) : !!a?.alliance && !!b?.alliance && a.alliance !== b.alliance);

/** The spell's cast, and its rank */
function castOf(message) {
    const item = message?.item;
    const spell = item?.isOfType?.("spell") ? item : item?.isOfType?.("consumable") ? item.embeddedSpell ?? null : item?.type === "spell" ? item : null;
    if (!spell) return null;
    const ctx = message.flags?.pf2e?.context;
    const cast = ctx?.type === "spell-cast" || (!ctx && !(message.rolls?.length) && (message.flags?.pf2e?.origin?.rollOptions ?? []).includes("origin:action:slug:cast-a-spell"));
    if (!cast) return null;
    const rank = Number(message.flags?.pf2e?.casting?.rank ?? spell.rank ?? spell.system?.location?.heightenedLevel ?? spell.system?.level?.value ?? 1);
    return { spell, slug: slugOf(spell), rank, caster: message.actor ?? spell.actor, token: message.token ?? tokenOf(message.actor ?? spell.actor) };
}

/* -------------------------------------------- */
/*  Asking the bard's player                    */
/* -------------------------------------------- */

function answerer(actor) {
    const players = game.users.filter((u) => u.active && !u.isGM && actor?.testUserPermission?.(u, "OWNER"));
    return players.find((u) => u.character?.id === actor?.id) ?? players[0] ?? game.users.activeGM ?? null;
}
async function ask(actor, data, timeout = 120_000) {
    const user = answerer(actor);
    if (!user) return null;
    if (user.isSelf) return answer(data);
    try {
        return await user.query(Q, data, { timeout });
    } catch {
        return null;
    }
}
async function answer(data) {
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (data.kind === "choose") {
        return DialogV2?.wait({
            window: { title: data.title, icon: "fa-solid fa-music" },
            classes: ["nga-prompt"],
            content: `<p>${esc(data.question)}</p>`,
            buttons: data.options.map((o, i) => ({ action: `o${i}`, label: o.label, default: i === 0, callback: () => o.value })),
            rejectClose: false,
            modal: false,
        }).catch(() => null);
    }
    if (data.kind === "roll") {
        // A check on this player's screen; resolves to { total, die, degree }
        const actor = fromUuidSync(data.actor);
        const stat = data.entry ? actor?.spellcasting?.get?.(data.entry)?.statistic ?? null : actor?.skills?.[data.statistic] ?? actor?.getStatistic?.(data.statistic);
        const roll = await stat?.roll?.({ dc: data.dc ? { value: data.dc } : undefined, label: data.label, extraRollOptions: data.options ?? [], skipDialog: true }).catch(() => null);
        if (!roll) return null;
        const die = roll.dice?.[0]?.total ?? null;
        const d = typeof roll.degreeOfSuccess === "number" ? roll.degreeOfSuccess : roll.options?.degreeOfSuccess;
        return { total: roll.total, die, degree: typeof d === "number" ? d : data.dc ? degreeFor(roll.total, data.dc, die) : null };
    }
    return null;
}

async function note(title, lines, actor, { gmOnly = false } = {}) {
    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor }),
        content: `<div class="nga-note"><div class="nga-note-title">${esc(title)}</div><ul class="nga-lines">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`,
        whisper: gmOnly ? game.users.filter((u) => u.isGM).map((u) => u.id) : undefined,
        flags: { [MOD]: { note: true }, [GEN]: { display: true } },
    }).catch(() => {});
}

async function effectOn(actor, data) {
    const [made] = (await actor.createEmbeddedDocuments("Item", [{ type: "effect", img: "icons/svg/aura.svg", ...data, system: { tokenIcon: { show: true }, rules: [], ...(data.system ?? {}) } }]).catch((err) => warn("Effect", err))) ?? [];
    return made ?? null;
}
const context = (caster, casterToken, spell, actor, token) => ({
    origin: { actor: caster?.uuid ?? null, token: casterToken?.uuid ?? null, item: spell?.uuid ?? null, spellcasting: null, rollOptions: [] },
    target: actor ? { actor: actor.uuid, token: token?.uuid ?? null } : null,
    roll: null,
});

/* -------------------------------------------- */
/*  Dirge of Doom                               */
/* -------------------------------------------- */

const dirgeOf = (actor) => (actor?.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.dirge);

async function dirge(cast) {
    if (!on("compDirge")) return;
    const { caster, token, spell } = cast;
    const radius = Number(spell.system?.area?.value) || 30;
    const old = dirgeOf(caster);
    if (old) await old.delete().catch(() => {});
    await effectOn(caster, {
        name: t("Dirge.Effect"),
        img: spell.img,
        system: { description: { value: `<p>${esc(t("Dirge.Text", { n: radius }))}</p>` }, duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, context: context(caster, token, spell) },
        flags: { [MOD]: { dirge: { radius } } },
    });
    const names = [];
    for (const tk of token?.parent?.tokens ?? []) {
        if (!tk.actor || !enemyOf(caster, tk.actor) || tk.actor.isDead || !within(token, tk, radius)) continue;
        if (await atLeastFrightened(tk.actor, 1)) names.push(tk.name);
    }
    await note(spell.name, [names.length ? t("Dirge.Frightened", { names: names.join(", ") }) : t("Dirge.NoOne")], caster, { gmOnly: true });
}

async function atLeastFrightened(actor, value) {
    const now = actor.getCondition?.("frightened")?.value ?? 0;
    if (now >= value) return false;
    if (actor.hasCondition?.("frightened")) await actor.increaseCondition?.("frightened", { value }).catch(() => {});
    else await actor.increaseCondition?.("frightened", { value }).catch(() => {});
    return true;
}

/** A dirge whose area this creature is in */
function dirgeAround(actor) {
    const tk = tokenOf(actor);
    if (!tk) return null;
    for (const other of tk.parent?.tokens ?? []) {
        const d = dirgeOf(other.actor);
        if (d && enemyOf(other.actor, actor) && within(other, tk, d.flags[MOD].dirge.radius)) return d;
    }
    return null;
}

/** The GM: frightened went down (or away); in a dirge's area it stays at 1 */
async function dirgeFloor(item, deleted = false) {
    if (!on("compDirge") || !isActiveGM() || item.type !== "condition" || slugOf(item) !== "frightened") return;
    const actor = item.parent;
    const value = deleted ? 0 : item.system?.value?.value ?? item.value ?? 0;
    if (value >= 1 || !actor || !dirgeAround(actor)) return;
    await atLeastFrightened(actor, 1);
}

/* -------------------------------------------- */
/*  Hymn of Healing                             */
/* -------------------------------------------- */

const hymnRefreshed = new Set();

/** The GM: Hymn of Healing was Sustained (the Sustain card names it, or Effortless Concentration) */
async function hymnSustained(caster, round) {
    if (!on("compHymn") || !caster) return;
    const key = `${caster.uuid}|${game.combat?.id ?? "-"}|${round ?? game.combat?.round ?? game.time?.worldTime}`;
    if (hymnRefreshed.has(key)) return;
    hymnRefreshed.add(key);
    for (const tk of canvas?.scene?.tokens ?? []) {
        for (const e of tk.actor?.itemTypes?.effect ?? []) {
            if (!/hymn-of-healing/.test(slugOf(e)) || (e.system?.context?.origin?.actor ?? null) !== caster.uuid) continue;
            const amount = 2 * (Number(e.system?.level?.value ?? e.level) || 1);
            const temp = tk.actor.system?.attributes?.hp?.temp ?? 0;
            if (temp < amount) await tk.actor.update({ "system.attributes.hp.temp": amount }).catch(() => {});
        }
    }
}

function isSustainFor(message, name) {
    const slug = slugOf(message.item);
    if (!["sustain", "sustain-a-spell"].includes(slug)) return false;
    return `${message.content ?? ""} ${message.flavor ?? ""}`.includes(name);
}

/* -------------------------------------------- */
/*  Allegro                                     */
/* -------------------------------------------- */

async function allegro(cast, message) {
    if (!on("compAllegro")) return;
    const { caster, token, spell } = cast;
    const targets = targetsOf(message).filter((tk) => !enemyOf(caster, tk.actor));
    if (!targets.length) return;
    const tk = targets[0];
    await effectOn(tk.actor, {
        name: spell.name,
        img: spell.img,
        system: { description: { value: `<p>${esc(t("Allegro.Text"))}</p>` }, duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, rules: [{ key: "GrantItem", uuid: QUICKENED, onDeleteActions: { grantee: "restrict" } }], context: context(caster, token, spell, tk.actor, tk) },
        flags: { [MOD]: { allegro: true } },
    });
    await note(spell.name, [t("Allegro.Done", { name: tk.name })], caster);
}

/** Targets of the cast: the card's, else those the caster had targeted when it went out */
function targetsOf(message) {
    const lists = [message.flags?.[GEN]?.targets, message.flags?.[MOD]?.castTargets, message.flags?.pf2e?.context?.target?.token ? [message.flags.pf2e.context.target.token] : null];
    for (const list of lists) {
        const tokens = (list ?? []).map((u) => fromUuidSync(u)).filter((tk) => tk?.actor);
        if (tokens.length) return tokens;
    }
    return [];
}

/** The caster's client: remember who was targeted when the spell went out */
export function onPreCreate(message) {
    const cast = castOf(message);
    if (!cast || !["allegro", "soothing-ballad", "symphony-of-the-unfettered-heart", "fatal-aria", "theatrical-throwdown"].includes(cast.slug)) return;
    const targets = [...(game.user?.targets ?? [])].map((tk) => tk.document?.uuid).filter(Boolean);
    if (targets.length) message.updateSource({ [`flags.${MOD}.castTargets`]: targets });
}

/* -------------------------------------------- */
/*  Counteracting (Soothing Ballad, Symphony)   */
/* -------------------------------------------- */

const PARALYSIS = ["paralyzed"];
const SYMPHONY = ["grabbed", "immobilized", "paralyzed", "restrained", "slowed", "stunned"];

/** Effects on this creature a counteract could end: conditions by slug, and effects with the given trait */
export function counteractable(actor, { conditions = [], trait = null } = {}) {
    const out = [];
    for (const c of actor?.itemTypes?.condition ?? []) if (conditions.includes(slugOf(c))) out.push(c);
    if (trait) for (const e of [...(actor?.itemTypes?.effect ?? []), ...(actor?.itemTypes?.affliction ?? [])]) if ((e.system?.traits?.value ?? []).includes(trait)) out.push(e);
    return out;
}

/** A guess at the rank and DC from where the effect came from */
export function guess(item) {
    const granter = item?.flags?.pf2e?.grantedBy?.id ? item.actor?.items?.get?.(item.flags.pf2e.grantedBy.id) : null;
    if (granter && granter !== item) {
        const g = guess(granter);
        if (g.rank !== null) return g;
    }
    const originActor = item?.system?.context?.origin?.actor ? fromUuidSync(item.system.context.origin.actor) : null;
    const source = item?.system?.context?.origin?.item ? fromUuidSync(item.system.context.origin.item) : null;
    if (source?.type === "spell") return { rank: source.rank ?? source.system?.level?.value ?? null, dc: originActor?.spellcasting?.contents?.[0]?.statistic?.dc?.value ?? (originActor ? levelDC(originActor.level) : null) };
    if (originActor) {
        // Grabbed and the like: the Escape DC is the grabber's Athletics DC
        const athletics = ["grabbed", "restrained", "immobilized"].includes(slugOf(item)) ? originActor.skills?.athletics?.dc?.value : null;
        return { rank: rankOfLevel(originActor.level), dc: athletics ?? levelDC(originActor.level) };
    }
    const level = item?.system?.level?.value;
    return Number.isFinite(level) ? { rank: rankOfLevel(level), dc: levelDC(level) } : { rank: null, dc: null };
}

/** The GM checks ranks and DCs. Resolves to [{ item, rank, dc }] */
async function gmChecks(items, title) {
    const DialogV2 = foundry.applications?.api?.DialogV2;
    const g = items.map((item) => ({ item, ...guess(item) }));
    const rows = g.map((x, i) => `<li class="pnca-ct-row"><span class="pnca-ct-name">${esc(x.item.name)} <span class="nga-muted">${esc(x.item.actor?.name ?? "")}</span></span><label>${esc(t("Rank"))} <input type="number" name="r${i}" value="${x.rank ?? ""}" min="0" max="10"></label><label>${esc(t("DC"))} <input type="number" name="d${i}" value="${x.dc ?? ""}" min="1" max="60"></label></li>`).join("");
    const result = await DialogV2?.wait({
        window: { title, icon: "fa-solid fa-music" },
        content: `<p>${esc(t("GMIntro"))}</p><ul class="pnca-ct">${rows}</ul>`,
        buttons: [
            { action: "go", label: t("Roll"), default: true, callback: (_e, b) => g.map((_x, i) => ({ rank: Number(b.form.querySelector(`[name="r${i}"]`).value), dc: Number(b.form.querySelector(`[name="d${i}"]`).value) })) },
            { action: "no", label: t("Skip"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!result) return null;
    return g.map((x, i) => ({ item: x.item, rank: result[i].rank, dc: result[i].dc })).filter((x) => Number.isFinite(x.dc) && x.dc > 0 && Number.isFinite(x.rank));
}

async function removeWithGranter(item) {
    const actor = item.actor;
    const granter = item.flags?.pf2e?.grantedBy?.id ? actor?.items?.get?.(item.flags.pf2e.grantedBy.id) : null;
    await item.delete().catch(() => {});
    if (granter && ["effect", "affliction"].includes(granter.type)) await granter.delete().catch(() => {});
}

async function counteractAll({ caster, spell, rank, list, roll, title }) {
    const checked = await gmChecks(list, title);
    if (!checked?.length) return [];
    const lines = [];
    for (const c of checked) {
        const r = await ask(caster, { kind: "roll", actor: caster.uuid, ...roll, dc: c.dc, label: t("RollLabel", { name: c.item.name, holder: c.item.actor?.name ?? "" }), options: ["action:counteract"] }, 300_000);
        if (typeof r?.degree !== "number") {
            lines.push(t("NotRolled", { name: c.item.name, holder: c.item.actor?.name ?? "" }));
            continue;
        }
        if (counteracts(r.degree, rank, c.rank)) {
            lines.push(t("Ended", { name: c.item.name, holder: c.item.actor?.name ?? "" }));
            await removeWithGranter(c.item);
        } else lines.push(t("Stays", { name: c.item.name, holder: c.item.actor?.name ?? "" }));
    }
    await note(spell.name, lines, caster);
    return lines;
}

async function soothingBallad(cast, message) {
    if (!on("compSoothing")) return;
    const { caster, spell, rank } = cast;
    const mode = await ask(caster, { kind: "choose", title: spell.name, question: t("Soothing.Ask"), options: [{ label: t("Soothing.Fear"), value: "fear" }, { label: t("Soothing.Paralysis"), value: "paralysis" }, { label: t("Soothing.Heal"), value: "heal" }] });
    if (!mode || mode === "heal") {
        if (mode === "heal") await note(spell.name, [t("Soothing.HealNote")], caster);
        return;
    }
    const targets = targetsOf(message);
    const list = targets.flatMap((tk) => (mode === "fear" ? counteractable(tk.actor, { conditions: ["frightened", "fleeing"], trait: "fear" }) : counteractable(tk.actor, { conditions: PARALYSIS })));
    if (!list.length) {
        await note(spell.name, [t("Nothing")], caster);
        return;
    }
    const entry = spell.system?.location?.value ?? null;
    await counteractAll({ caster, spell, rank, list, roll: { entry }, title: spell.name });
}

async function symphony(cast, message) {
    if (!on("compSymphony")) return;
    const { caster, spell, rank } = cast;
    const targets = targetsOf(message).slice(0, rank >= 9 ? 4 : 1);
    const list = targets.flatMap((tk) => counteractable(tk.actor, { conditions: SYMPHONY }));
    if (!list.length) {
        await note(spell.name, [t("Nothing")], caster);
        return;
    }
    await counteractAll({ caster, spell, rank, list, roll: { statistic: "performance" }, title: spell.name });
}

/* -------------------------------------------- */
/*  Fatal Aria                                  */
/* -------------------------------------------- */

const ariaKey = (caster) => `fatal-aria-${caster.id}`;
async function fatalAria(cast, message) {
    if (!on("compFatal")) return;
    const { caster, spell, token } = cast;
    const tk = targetsOf(message)[0];
    if (!tk?.actor) return;
    const victim = tk.actor;
    if ((victim.itemTypes?.effect ?? []).some((e) => e.flags?.[MOD]?.immune === ariaKey(caster))) {
        await note(spell.name, [t("Aria.Immune", { name: tk.name })], caster);
        return;
    }
    const level = victim.level ?? 0;
    const hp = victim.system?.attributes?.hp?.value ?? 0;
    const lines = [];
    if (level <= 16 || (level === 17 && hp <= 50)) {
        await kill(victim, tk);
        lines.push(t("Aria.Dies", { name: tk.name }));
    } else if (level === 17) {
        await victim.update({ "system.attributes.hp.value": 0 }).catch(() => {});
        await victim.increaseCondition?.("dying", { value: 1 }).catch(() => {});
        lines.push(t("Aria.Dying", { name: tk.name }));
    } else {
        const R = DamageRoll();
        if (R) {
            const roll = await new R("{50[untyped]}").evaluate();
            await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: caster }), flavor: `<strong>${esc(spell.name)}</strong>`, flags: { [GEN]: { display: true } } }).catch(() => {});
            await engine()?.applyRoll?.(roll, tk, { origin: caster, item: spell });
        }
        if ((victim.system?.attributes?.hp?.value ?? 1) <= 0) {
            await kill(victim, tk);
            lines.push(t("Aria.DiesAt0", { name: tk.name }));
        } else lines.push(t("Aria.Damage", { name: tk.name }));
    }
    await effectOn(victim, { name: t("Aria.ImmuneEffect", { name: caster.name }), img: "icons/svg/padlock.svg", system: { duration: { value: 1, unit: "minutes", expiry: null, sustained: false }, tokenIcon: { show: false } }, flags: { [MOD]: { immune: ariaKey(caster) } } });
    await note(spell.name, lines, caster);
    void token;
}
async function kill(actor, token) {
    await actor.update({ "system.attributes.hp.value": 0 }).catch(() => {});
    await actor.toggleStatusEffect?.("dead", { active: true, overlay: true }).catch?.(() => {});
    const c = game.combat?.combatants?.find?.((x) => x.actor === actor || x.tokenId === token?.id);
    if (c && !c.defeated) await c.update({ defeated: true }).catch(() => {});
}

/* -------------------------------------------- */
/*  Theatrical Throwdown                        */
/* -------------------------------------------- */

const throwdownOf = (actor) => (actor?.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.throwdown);

async function throwdown(cast, message) {
    if (!on("compThrowdown")) return;
    const { caster, spell, token, rank } = cast;
    const tk = targetsOf(message)[0];
    if (!tk?.actor) return;
    const dc = (caster.spellcasting?.get?.(spell.system?.location?.value)?.statistic?.dc?.value) ?? caster.spellcasting?.contents?.find?.((e) => e.statistic?.dc)?.statistic?.dc?.value ?? null;
    await effectOn(tk.actor, {
        name: t("Throwdown.Pending"),
        img: spell.img,
        system: { description: { value: `<p>${esc(t("Throwdown.PendingText"))}</p>` }, duration: { value: 3, unit: "rounds", expiry: "turn-end", sustained: true }, context: context(caster, token, spell, tk.actor, tk) },
        flags: { [MOD]: { throwdown: { caster: caster.uuid, dc, rank, spell: spell.uuid, state: "pending" } } },
    });
    await note(spell.name, [t("Throwdown.Cast", { name: tk.name })], caster);
}

/** The GM: the target's turn starts. It Performs against the spell DC, or is affected as if it failed */
async function throwdownTurn(combatant) {
    if (!on("compThrowdown")) return;
    const actor = combatant?.actor;
    const e = throwdownOf(actor);
    const data = e?.flags?.[MOD]?.throwdown;
    if (!data || data.state !== "pending") return;
    const caster = fromUuidSync(data.caster);
    const spell = fromUuidSync(data.spell);
    const pick = await ask(actor, { kind: "choose", title: spell?.name ?? t("Throwdown.Title"), question: t("Throwdown.Ask", { dc: data.dc ?? "?" }), options: [{ label: t("Throwdown.Perform"), value: "perform" }, { label: t("Throwdown.Refuse"), value: "refuse" }] }, 180_000);
    let degree = 1;
    if (pick === "perform" && Number.isFinite(data.dc)) {
        const r = await ask(actor, { kind: "roll", actor: actor.uuid, statistic: "performance", dc: data.dc, label: t("Throwdown.Title"), options: ["action:perform"] }, 180_000);
        if (typeof r?.degree === "number") degree = r.degree;
    }
    await throwdownResult(actor, e, data, degree, caster, spell);
}
async function throwdownResult(actor, effect, data, degree, caster, spell) {
    const tk = tokenOf(actor);
    const lines = [];
    if (degree === 3) {
        await effect.delete().catch(() => {});
        lines.push(t("Throwdown.Ends", { name: actor.name }));
    } else {
        await effect.update({
            name: t("Throwdown.Effect"),
            [`flags.${MOD}.throwdown.state`]: "done",
            "system.rules": [{ key: "FlatModifier", selector: ["attack", "skill-check"], type: "status", value: -1, label: spell?.name ?? t("Throwdown.Title") }],
            "system.description.value": `<p>${esc(t("Throwdown.EffectText"))}</p>`,
        }).catch(() => {});
        lines.push(t("Throwdown.Penalty", { name: actor.name }));
        if (degree <= 1) {
            const dice = 4 + Math.max(0, (data.rank ?? 1) - 1);
            const R = DamageRoll();
            if (R) {
                const roll = await new R(degree === 0 ? `{(2*${dice}d6)[mental]}` : `{${dice}d6[mental]}`).evaluate();
                await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: caster }), flavor: `<strong>${esc(spell?.name ?? "")}</strong> (${esc(game.i18n.localize(`PF2E.Check.Result.Degree.Check.${DEG[degree]}`))})`, flags: { [GEN]: { display: true } } }).catch(() => {});
                if (tk) await engine()?.applyRoll?.(roll, tk, { origin: caster, item: spell });
                lines.push(t("Throwdown.Damage", { name: actor.name, n: roll.total }));
            }
        }
    }
    await note(spell?.name ?? t("Throwdown.Title"), lines, caster);
}

/* -------------------------------------------- */
/*  House of Imaginary Walls                    */
/* -------------------------------------------- */

async function house(cast) {
    if (!on("compHouse")) return;
    const { caster, spell, token, rank } = cast;
    if (!token?.parent) return;
    const side = await ask(caster, { kind: "choose", title: spell.name, question: t("House.Ask"), options: ["north", "east", "south", "west"].map((s) => ({ label: t(`House.${s}`), value: s })) }, 120_000);
    if (!side) return;
    const size = token.parent.grid?.size ?? canvas?.grid?.size ?? 100;
    const w = (token.width ?? 1) * size;
    const h = (token.height ?? 1) * size;
    const len = 2 * size;
    const { x, y } = token;
    const c = { north: [x, y, x + len, y], south: [x, y + h, x + len, y + h], west: [x, y, x, y + len], east: [x + w, y, x + w, y + len] }[side];
    const MOVE = CONST.WALL_MOVEMENT_TYPES?.NORMAL ?? 20;
    const NONE = CONST.WALL_SENSE_TYPES?.NONE ?? 0;
    const [wall] = (await token.parent.createEmbeddedDocuments("Wall", [{ c, move: MOVE, sight: NONE, light: NONE, sound: NONE, flags: { [MOD]: { house: caster.uuid } } }]).catch((err) => warn("House of Imaginary Walls", err))) ?? [];
    if (!wall) return;
    await effectOn(caster, {
        name: spell.name,
        img: spell.img,
        system: { description: { value: `<p>${esc(t("House.Text", { hardness: 2 * rank, hp: 4 * rank }))}</p>` }, duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false }, context: context(caster, token, spell) },
        flags: { [MOD]: { house: { wall: wall.uuid } } },
    });
    await note(spell.name, [t("House.Done", { hardness: 2 * rank, hp: 4 * rank })], caster);
}
async function houseDown(item) {
    const data = item.flags?.[MOD]?.house;
    if (!data?.wall || !isActiveGM()) return;
    const wall = fromUuidSync(data.wall);
    if (wall) await wall.delete().catch(() => {});
}

/* -------------------------------------------- */
/*  Songbird's Call                             */
/* -------------------------------------------- */

const songbirdOf = (actor) => (actor?.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.songbird);

async function songbird(cast) {
    if (!on("compSongbird")) return;
    const { caster, spell, token, rank } = cast;
    const old = songbirdOf(caster);
    if (old) await old.delete().catch(() => {});
    const dice = 1 + Math.floor(Math.max(0, rank - 4) / 2);
    const dc = caster.spellcasting?.get?.(spell.system?.location?.value)?.statistic?.dc?.value ?? null;
    await effectOn(caster, {
        name: spell.name,
        img: spell.img,
        system: { description: { value: `<p>${esc(t("Songbird.Text"))}</p>` }, duration: { value: 1, unit: "minutes", expiry: null, sustained: true }, context: context(caster, token, spell) },
        flags: { [MOD]: { songbird: { radius: Number(spell.system?.area?.value) || 15, dice, dc, spell: spell.uuid } } },
    });
}

async function peck(source, tk, why) {
    const e = songbirdOf(source);
    const data = e?.flags?.[MOD]?.songbird;
    if (!data || !tk?.actor || tk.actor === source) return;
    const spell = fromUuidSync(data.spell);
    let mult = 1;
    if (Number.isFinite(data.dc)) {
        const degree = await gen()?.rollSave?.(tk, { statistic: "reflex", dc: data.dc, label: spell?.name ?? "", traits: ["aura"] });
        mult = typeof degree === "number" ? [2, 1, 0.5, 0][degree] : 1;
    }
    if (!mult) return;
    const R = DamageRoll();
    if (!R) return;
    const roll = await new R(`{${data.dice}d6[piercing]}`).evaluate();
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: source }), flavor: `<strong>${esc(spell?.name ?? "")}</strong> (${esc(why)})`, flags: { [GEN]: { display: true } } }).catch(() => {});
    const applied = mult === 1 ? roll : roll.alter?.(mult, 0) ?? roll;
    await engine()?.applyRoll?.(applied, tk, { origin: source, item: spell });
}

/** The GM: a turn ends inside the birds */
async function songbirdEndTurn(combatant) {
    if (!on("compSongbird")) return;
    const tk = combatant?.token ?? tokenOf(combatant?.actor);
    if (!tk) return;
    for (const other of tk.parent?.tokens ?? []) {
        const data = songbirdOf(other.actor)?.flags?.[MOD]?.songbird;
        if (data && other !== tk && within(other, tk, data.radius)) await peck(other.actor, tk, t("Songbird.EndTurn"));
    }
}
/** The GM: a creature moved into the birds */
async function songbirdEnter(doc, changes, before) {
    if (!on("compSongbird") || !("x" in changes || "y" in changes) || !before) return;
    for (const other of doc.parent?.tokens ?? []) {
        if (other === doc) continue;
        const data = songbirdOf(other.actor)?.flags?.[MOD]?.songbird;
        if (!data) continue;
        const was = within(other, { ...before, width: doc.width, height: doc.height, parent: doc.parent }, data.radius);
        if (!was && within(other, doc, data.radius)) await peck(other.actor, doc, t("Songbird.Enter"));
    }
}

/* -------------------------------------------- */
/*  Wiring                                      */
/* -------------------------------------------- */

const ON_CAST = {
    "dirge-of-doom": (c) => dirge(c),
    allegro: (c, m) => allegro(c, m),
    "soothing-ballad": (c, m) => soothingBallad(c, m),
    "symphony-of-the-unfettered-heart": (c, m) => symphony(c, m),
    "fatal-aria": (c, m) => fatalAria(c, m),
    "theatrical-throwdown": (c, m) => throwdown(c, m),
    "house-of-imaginary-walls": (c) => house(c),
    "songbirds-call": (c) => songbird(c),
};

async function onMessage(message) {
    if (!isActiveGM()) return;
    const cast = castOf(message);
    // Spells switched off for this caster (the GM's per-character panel)
    if (cast && globalThis.NurochAutomation?.on?.(cast.caster, "spell") === false) return;
    if (message.actor && globalThis.NurochAutomation?.on?.(message.actor, "spell") === false) return;
    if (cast && ON_CAST[cast.slug] && cast.caster) {
        await ON_CAST[cast.slug](cast, message).catch((err) => warn(cast.spell.name, err));
        if (cast.slug === "hymn-of-healing") hymnRefreshed.add(`${cast.caster.uuid}|${game.combat?.id ?? "-"}|${game.combat?.round ?? game.time?.worldTime}`);
        return;
    }
    if (message.actor && message.item && isSustainFor(message, "Hymn of Healing")) await hymnSustained(message.actor);
}

/** Where each token was last (the GM's record, to tell who moved into an area) */
const before = new Map();
const remember = () => {
    for (const tk of canvas?.scene?.tokens ?? []) before.set(tk.uuid, { x: tk.x, y: tk.y });
};
Hooks.on("canvasReady", remember);
const SETTINGS = ["compDirge", "compHymn", "compAllegro", "compSoothing", "compSymphony", "compFatal", "compThrowdown", "compHouse", "compSongbird"];
Hooks.once("init", () => {
    for (const key of SETTINGS) game.settings.register(MOD, key, { name: `${MOD}.Settings.${key}.name`, hint: `${MOD}.Settings.${key}.hint`, scope: "world", config: true, type: Boolean, default: true });
    CONFIG.queries ??= {};
    CONFIG.queries[Q] = (data) => answer(data);
});
Hooks.on("preCreateChatMessage", (message) => {
    try {
        onPreCreate(message);
    } catch (err) {
        warn("Composition targets", err);
    }
});
Hooks.on("createChatMessage", (message) => onMessage(message).catch((err) => warn("Composition", err)));
Hooks.on("pncaSustained", ({ actor, name }) => {
    if (isActiveGM() && /hymn of healing/i.test(name ?? "")) hymnSustained(actor).catch(() => {});
});
Hooks.on("updateItem", (item) => dirgeFloor(item).catch(() => {}));
Hooks.on("deleteItem", (item) => {
    dirgeFloor(item, true).catch(() => {});
    houseDown(item).catch(() => {});
});
Hooks.on("updateCombat", (combat, changes) => {
    if (!isActiveGM() || !combat?.started || !("turn" in (changes ?? {}) || "round" in (changes ?? {}))) return;
    const prev = combat.previous?.combatantId ? combat.combatants.get(combat.previous.combatantId) : null;
    if (prev) songbirdEndTurn(prev).catch((err) => warn("Songbird's Call", err));
    throwdownTurn(combat.combatant).catch((err) => warn("Theatrical Throwdown", err));
});
Hooks.on("updateToken", (doc, changes) => {
    if (!("x" in changes || "y" in changes)) return;
    const was = before.get(doc.uuid) ?? null;
    before.set(doc.uuid, { x: doc.x, y: doc.y });
    if (isActiveGM()) songbirdEnter(doc, changes, was).catch((err) => warn("Songbird's Call", err));
});
Hooks.on("createToken", (doc) => before.set(doc.uuid, { x: doc.x, y: doc.y }));

globalThis.NurochCompositions = { dirge, dirgeFloor, hymnSustained, allegro, soothingBallad, symphony, fatalAria, throwdown, throwdownTurn, throwdownResult, house, houseDown, songbird, peck, songbirdEndTurn, songbirdEnter, onMessage, counteracts, guess, levelDC, feet, castOf, counteractable };

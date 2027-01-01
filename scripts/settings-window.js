/**
 * Nuroch's settings window: one window per module with a tab for each category, a search box, a dot beside every
 * setting changed from its default, and per-category "all on", "all off" and "reset" buttons.
 *
 * The same file ships in each Nuroch module and defines one shared global (the first copy to load wins), so a module
 * works whether or not the others are installed. A module calls, in its init hook after registering its settings:
 *
 *   NurochSettingsWindow.install({ module, title, categories: [{ id, label, keys?, match? }], keep: ["enabled"] });
 *
 * Every setting of that module shown in Configure Settings moves into the window, except the ones in `keep`.
 * A setting goes in the first category whose `keys` list it or whose `match` regex fits its key; the rest go in
 * "Other", so nothing is ever lost. World settings show to the GM only; players see their own (client) settings.
 */
(() => {
    if (globalThis.NurochSettingsWindow) return;

    const UI = {
        open: "Open settings",
        menuName: "All settings",
        menuHint: "Every setting of this module, in categories, with search.",
        search: "Search settings…",
        allOn: "All on",
        allOff: "All off",
        reset: "Reset to defaults",
        save: "Save changes",
        cancel: "Cancel",
        changed: "Changed from the default",
        unsaved: "{n} unsaved",
        none: "No settings match.",
        empty: "Nothing in this module for you to set here.",
        other: "Other",
        perUser: "Just for you",
        gmOnly: "GM",
    };
    const ui = (module, key, data = {}) => {
        const k = `${module}.SettingsWindow.${key}`;
        const text = game.i18n?.has?.(k) ? game.i18n.localize(k) : UI[key] ?? key;
        return text.replace(/\{(\w+)\}/g, (_, p) => String(data[p] ?? ""));
    };
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    const loc = (s) => (s ? game.i18n.localize(s) : "");

    const registry = new Map();

    /** The settings of a module that belong in its window, in registration order */
    function settingsOf(module) {
        const out = [];
        for (const s of game.settings.settings.values()) {
            if (s.namespace === module && s.ngaWindow) out.push(s);
        }
        return out;
    }

    function categorize(entry) {
        const cats = entry.categories.map((c) => ({ ...c, label: loc(c.label), settings: [] }));
        const other = { id: "other", label: ui(entry.module, "other"), settings: [] };
        for (const s of settingsOf(entry.module)) {
            if (!game.user.isGM && s.scope !== "client") continue;
            const cat = cats.find((c) => c.keys?.includes(s.key) || (c.match && c.match.test(s.key))) ?? other;
            cat.settings.push(s);
        }
        return [...cats, other].filter((c) => c.settings.length);
    }

    /** What kind of control a setting needs: boolean, select, number, text, or null (not editable here) */
    function kindOf(s) {
        const type = s.type;
        if (s.choices) return "select";
        if (type === Boolean || type?.name === "BooleanField") return "boolean";
        if (type === Number || type?.name === "NumberField") return "number";
        if (type === String || type?.name === "StringField") return "text";
        return null;
    }
    const current = (s) => game.settings.get(s.namespace, s.key);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    function control(s, value) {
        const id = `nga-sw-${s.namespace}-${s.key}`;
        const kind = kindOf(s);
        if (kind === "boolean") return `<input type="checkbox" id="${id}" data-key="${esc(s.key)}"${value ? " checked" : ""}>`;
        if (kind === "select") {
            const opts = Object.entries(s.choices).map(([v, label]) => `<option value="${esc(v)}"${String(value) === v ? " selected" : ""}>${esc(loc(label))}</option>`).join("");
            return `<select id="${id}" data-key="${esc(s.key)}">${opts}</select>`;
        }
        if (kind === "number") {
            const r = s.range ?? {};
            return `<input type="number" id="${id}" data-key="${esc(s.key)}" value="${esc(value)}"${r.min !== undefined ? ` min="${r.min}"` : ""}${r.max !== undefined ? ` max="${r.max}"` : ""}${r.step !== undefined ? ` step="${r.step}"` : ""}>`;
        }
        if (kind === "text") return `<input type="text" id="${id}" data-key="${esc(s.key)}" value="${esc(value)}">`;
        return "";
    }

    function row(module, s) {
        const value = current(s);
        const changed = !same(value, s.default);
        const kind = kindOf(s);
        const tags = [s.scope === "client" ? ui(module, "perUser") : null].filter(Boolean).map((tg) => `<span class="nga-sw-tag">${esc(tg)}</span>`).join("");
        return `<div class="nga-sw-row" data-key="${esc(s.key)}" data-kind="${kind}" data-search="${esc(`${loc(s.name)} ${loc(s.hint)} ${s.key}`.toLowerCase())}">
    <div class="nga-sw-text">
        <label for="nga-sw-${s.namespace}-${s.key}" class="nga-sw-name"><span class="nga-sw-dot${changed ? " nga-sw-on" : ""}" title="${esc(ui(module, "changed"))}" aria-label="${esc(ui(module, "changed"))}"></span><span class="nga-sw-label">${esc(loc(s.name))}${tags ? ` ${tags}` : ""}</span></label>
        ${s.hint ? `<p class="nga-sw-hint">${loc(s.hint)}</p>` : ""}
    </div>
    <div class="nga-sw-control">${control(s, value)}</div>
</div>`;
    }

    const STYLE = `
.nga-sw .window-content { padding: 0; container-type: inline-size; }
.nga-sw-root { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: 14px; }
.nga-sw-top { display: flex; gap: 0.5em; align-items: center; padding: 0.5em 0.75em; border-bottom: 1px solid var(--color-border, rgba(127,127,127,.35)); }
.nga-sw-top input[type=search] { flex: 1; min-width: 0; height: 2em; }
.nga-sw-body { display: flex; flex: 1; min-height: 0; }
.nga-sw-tabs { flex: 0 0 11.5em; display: flex; flex-direction: column; gap: 2px; padding: 0.5em; border-right: 1px solid var(--color-border, rgba(127,127,127,.35)); overflow-y: auto; }
.nga-sw-tabs .nga-sw-tab { flex: 0 0 auto; height: auto; min-height: 2em; width: 100%; text-align: left; padding: 0.4em 0.6em; border-radius: 4px; border: 0; background: none; color: inherit; cursor: pointer; font-size: 0.95em; line-height: 1.3; display: flex; align-items: flex-start; justify-content: space-between; gap: 0.4em; white-space: normal; text-transform: none; }
.nga-sw-tabs .nga-sw-tab:hover { background: rgba(127,127,127,.15); }
.nga-sw-tabs .nga-sw-tab.nga-sw-active { background: rgba(224,180,92,.25); font-weight: 600; box-shadow: inset 3px 0 0 #e0b45c; }
.nga-sw-count { opacity: 0.75; font-size: 0.85em; font-weight: normal; }
.nga-sw-panes { flex: 1; overflow-y: auto; padding: 0.25em 0.9em 0.75em; min-width: 0; }
.nga-sw-pane { display: none; }
.nga-sw-pane.nga-sw-active, .nga-sw-searching .nga-sw-pane { display: block; }
.nga-sw-searching .nga-sw-pane.nga-sw-nohits { display: none; }
.nga-sw-head { display: flex; align-items: center; gap: 0.4em; flex-wrap: wrap; padding: 0.55em 0 0.45em; border-bottom: 1px solid var(--color-border, rgba(127,127,127,.35)); }
.nga-sw-head h3 { flex: 1; margin: 0; font-size: 1.1em; border: 0; min-width: 8em; }
.nga-sw-head button { flex: 0 0 auto; width: auto; height: auto; min-height: 0; text-transform: none; padding: 0.2em 0.6em; font-size: 0.85em; line-height: 1.4; }
.nga-sw-row { display: flex; gap: 0.75em; align-items: flex-start; padding: 0.55em 0; border-bottom: 1px solid rgba(127,127,127,.18); }
.nga-sw-row[hidden] { display: none; }
.nga-sw-text { flex: 1; min-width: 0; }
.nga-sw-name { font-weight: 600; display: flex; align-items: flex-start; gap: 0.4em; cursor: pointer; }
.nga-sw-label { flex: 1; min-width: 0; }
.nga-sw-hint { margin: 0.2em 0 0 1em; font-size: 0.85em; opacity: 0.8; line-height: 1.35; }
.nga-sw-control { flex: 0 0 auto; padding-top: 0.1em; }
.nga-sw-control select, .nga-sw-control input[type=number], .nga-sw-control input[type=text] { width: 11em; max-width: 45cqw; }
.nga-sw-control input[type=checkbox] { width: 1.3em; height: 1.3em; margin: 0; }
.nga-sw-dot { flex: 0 0 auto; margin-top: 0.45em; width: 0.55em; height: 0.55em; border-radius: 50%; background: transparent; border: 1px solid transparent; }
.nga-sw-dot.nga-sw-on { background: #e0b45c; border-color: #a9812f; }
.nga-sw-tag { font-size: 0.75em; font-weight: normal; padding: 0 0.45em; border-radius: 999px; border: 1px solid rgba(127,127,127,.5); opacity: 0.9; }
.nga-sw-none { display: none; padding: 1em 0; opacity: 0.8; }
.nga-sw-searching.nga-sw-nothing .nga-sw-none { display: block; }
.nga-sw-foot { display: flex; gap: 0.5em; align-items: center; padding: 0.5em 0.75em; border-top: 1px solid var(--color-border, rgba(127,127,127,.35)); }
.nga-sw-foot .nga-sw-unsaved { flex: 1; font-size: 0.85em; opacity: 0.85; }
.nga-sw-foot button { flex: 0 0 auto; width: auto; padding: 0.3em 0.9em; }
@container (max-width: 560px) {
  .nga-sw-body { flex-direction: column; }
  .nga-sw-tabs { flex: 0 0 auto; flex-direction: row; flex-wrap: wrap; border-right: 0; border-bottom: 1px solid var(--color-border, rgba(127,127,127,.35)); max-height: 9em; }
  .nga-sw-tabs .nga-sw-tab { width: auto; }
  .nga-sw-tabs .nga-sw-tab.nga-sw-active { box-shadow: inset 0 -3px 0 #e0b45c; }
  .nga-sw-row:not([data-kind=boolean]) { flex-direction: column; gap: 0.35em; }
  .nga-sw-control select, .nga-sw-control input[type=number], .nga-sw-control input[type=text] { width: 100%; max-width: none; }
}`;
    function injectStyle() {
        if (document.getElementById("nga-settings-window-style")) return;
        const el = document.createElement("style");
        el.id = "nga-settings-window-style";
        el.textContent = STYLE;
        document.head.append(el);
    }

    function windowClass(module) {
        const { ApplicationV2 } = foundry.applications.api;
        return class NurochSettingsWindow extends ApplicationV2 {
            static DEFAULT_OPTIONS = {
                id: `${module}-settings-window`,
                classes: ["nga-sw"],
                window: { title: registry.get(module)?.title ?? module, icon: "fa-solid fa-sliders", resizable: true },
                position: { width: 760, height: 680 },
            };

            pending = new Map();
            tab = null;

            async _renderHTML() {
                injectStyle();
                const entry = registry.get(module);
                const cats = categorize(entry);
                this.cats = cats;
                if (!cats.some((c) => c.id === this.tab)) this.tab = cats[0]?.id ?? null;
                if (!cats.length) return `<div class="nga-sw-root"><p style="padding:1em">${esc(ui(module, "empty"))}</p></div>`;
                const tabs = cats.map((c) => `<button type="button" class="nga-sw-tab${c.id === this.tab ? " nga-sw-active" : ""}" data-tab="${esc(c.id)}"><span>${esc(c.label)}</span><span class="nga-sw-count">${c.settings.length}</span></button>`).join("");
                const panes = cats.map((c) => {
                    const hasBool = c.settings.some((s) => kindOf(s) === "boolean");
                    return `<section class="nga-sw-pane${c.id === this.tab ? " nga-sw-active" : ""}" data-pane="${esc(c.id)}">
    <div class="nga-sw-head"><h3>${esc(c.label)}</h3>${hasBool ? `<button type="button" data-do="on">${esc(ui(module, "allOn"))}</button><button type="button" data-do="off">${esc(ui(module, "allOff"))}</button>` : ""}<button type="button" data-do="reset">${esc(ui(module, "reset"))}</button></div>
    ${c.settings.map((s) => row(module, s)).join("")}
</section>`;
                }).join("");
                return `<div class="nga-sw-root">
    <div class="nga-sw-top"><input type="search" placeholder="${esc(ui(module, "search"))}" aria-label="${esc(ui(module, "search"))}"></div>
    <div class="nga-sw-body"><nav class="nga-sw-tabs">${tabs}</nav><div class="nga-sw-panes">${panes}<p class="nga-sw-none">${esc(ui(module, "none"))}</p></div></div>
    <div class="nga-sw-foot"><span class="nga-sw-unsaved"></span><button type="button" data-do="cancel">${esc(ui(module, "cancel"))}</button><button type="button" data-do="save" class="bright"><i class="fa-solid fa-floppy-disk"></i> ${esc(ui(module, "save"))}</button></div>
</div>`;
            }

            _replaceHTML(result, content) {
                content.innerHTML = result;
                this.wire(content);
            }

            settingFor(key) {
                return game.settings.settings.get(`${module}.${key}`);
            }

            /** What a control holds now, as the setting's type */
            valueOf(input, s) {
                const kind = kindOf(s);
                if (kind === "boolean") return input.checked;
                if (kind === "number") return input.value === "" ? s.default : Number(input.value);
                if (kind === "select" && typeof s.default === "number") return Number(input.value);
                return input.value;
            }

            setControl(input, s, value) {
                const kind = kindOf(s);
                if (kind === "boolean") input.checked = !!value;
                else input.value = value ?? "";
                this.track(input, s);
            }

            track(input, s) {
                const value = this.valueOf(input, s);
                if (same(value, current(s))) this.pending.delete(s.key);
                else this.pending.set(s.key, value);
                input.closest(".nga-sw-row")?.querySelector(".nga-sw-dot")?.classList.toggle("nga-sw-on", !same(value, s.default));
                const n = this.pending.size;
                const note = this.element?.querySelector(".nga-sw-unsaved");
                if (note) note.textContent = n ? ui(module, "unsaved", { n }) : "";
            }

            wire(root) {
                const search = root.querySelector("input[type=search]");
                const panes = root.querySelector(".nga-sw-panes");
                for (const tab of root.querySelectorAll(".nga-sw-tab")) {
                    tab.addEventListener("click", () => {
                        this.tab = tab.dataset.tab;
                        if (search) search.value = "";
                        this.filter(root, "");
                        root.querySelectorAll(".nga-sw-tab").forEach((b) => b.classList.toggle("nga-sw-active", b === tab));
                        root.querySelectorAll(".nga-sw-pane").forEach((p) => p.classList.toggle("nga-sw-active", p.dataset.pane === this.tab));
                        panes.scrollTop = 0;
                    });
                }
                search?.addEventListener("input", () => this.filter(root, search.value));
                for (const input of root.querySelectorAll("[data-key]:is(input, select)")) {
                    const s = this.settingFor(input.dataset.key);
                    if (s) input.addEventListener("change", () => this.track(input, s));
                }
                for (const pane of root.querySelectorAll(".nga-sw-pane")) {
                    for (const button of pane.querySelectorAll(".nga-sw-head button")) {
                        button.addEventListener("click", () => {
                            for (const r of pane.querySelectorAll(".nga-sw-row:not([hidden])")) {
                                const s = this.settingFor(r.dataset.key);
                                const input = r.querySelector("[data-key]:is(input, select)");
                                if (!s || !input) continue;
                                if (button.dataset.do === "reset") this.setControl(input, s, s.default);
                                else if (kindOf(s) === "boolean") this.setControl(input, s, button.dataset.do === "on");
                            }
                        });
                    }
                }
                root.querySelector("[data-do=cancel]")?.addEventListener("click", () => this.close());
                root.querySelector("[data-do=save]")?.addEventListener("click", () => this.save());
            }

            filter(root, text) {
                const q = text.trim().toLowerCase();
                const rootEl = root.querySelector(".nga-sw-root");
                rootEl?.classList.toggle("nga-sw-searching", !!q);
                let hits = 0;
                for (const pane of root.querySelectorAll(".nga-sw-pane")) {
                    let paneHits = 0;
                    for (const r of pane.querySelectorAll(".nga-sw-row")) {
                        const show = !q || q.split(/\s+/).every((w) => r.dataset.search.includes(w));
                        r.hidden = !show;
                        if (show) paneHits++;
                    }
                    pane.classList.toggle("nga-sw-nohits", !paneHits);
                    hits += paneHits;
                }
                rootEl?.classList.toggle("nga-sw-nothing", !!q && !hits);
            }

            async save() {
                let reload = null;
                for (const [key, value] of this.pending) {
                    const s = this.settingFor(key);
                    if (!s) continue;
                    try {
                        await game.settings.set(module, key, value);
                        if (s.requiresReload) reload = reload === "world" || s.scope !== "client" ? "world" : "client";
                    } catch (err) {
                        console.error(`${module} | Could not save ${key}`, err);
                    }
                }
                this.pending.clear();
                await this.close();
                if (reload) {
                    const Config = foundry.applications?.settings?.SettingsConfig;
                    if (Config?.reloadConfirm) await Config.reloadConfirm({ world: reload === "world" });
                    else foundry.utils?.debouncedReload?.();
                }
            }
        };
    }

    /** Register a module's window; call in its init hook after its settings are registered */
    function install({ module, title, categories = [], keep = ["enabled"], restricted = false }) {
        const entry = { module, title, categories, keep: new Set(keep) };
        registry.set(module, entry);
        const Window = windowClass(module);
        entry.Window = Window;
        game.settings.registerMenu(module, "allSettings", {
            name: `${module}.SettingsWindow.menuName`,
            label: `${module}.SettingsWindow.open`,
            hint: `${module}.SettingsWindow.menuHint`,
            icon: "fa-solid fa-sliders",
            type: Window,
            restricted,
        });
        // Settings can still be registered by other files later in init or setup: move them into the window once all are in
        const move = () => {
            for (const s of game.settings.settings.values()) {
                if (s.namespace !== module || entry.keep.has(s.key) || !s.config) continue;
                s.config = false;
                s.ngaWindow = true;
            }
        };
        Hooks.once("setup", move);
        Hooks.once("ready", move);
    }

    /** Open a module's window from code (a macro, another module) */
    function open(module) {
        const entry = registry.get(module);
        if (entry?.Window) new entry.Window().render({ force: true });
    }

    globalThis.NurochSettingsWindow = { install, open, _test: { categorize, kindOf, settingsOf, registry } };
})();

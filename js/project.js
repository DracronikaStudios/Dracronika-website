import {
    auth,
    db,
    onAuthStateChanged,
    signOut,
    collection,
    doc,
    updateDoc,
    onSnapshot,
    serverTimestamp,
    writeBatch,
    setDoc,
} from "./firebase.js";
import { deleteField, getDoc, arrayUnion, arrayRemove } from "./firebase-extra.js";
import { startSession } from "./session.js";
import { renderMindMap, ROOT_ID } from "./mindmap.js";
import { initDiscord } from "./discord.js";
import {
    safeUrl,
    el,
    ROLE_LABELS,
    ROLE_BADGES,
    commitBatches,
    personName,
    userInfo,
    normalizeDiscordInvite,
} from "./tools.js";
import { initShare } from "./share.js";

const $ = (id) => document.getElementById(id);

const projectId = new URLSearchParams(location.search).get("id");
if (!projectId) location.replace("app.html");

const projectRef = doc(db, "projects", projectId);
const nodesCol = collection(db, "projects", projectId, "nodes");
const nodeRef = (id) => doc(db, "projects", projectId, "nodes", id);
const linkRef = (id) => doc(db, "projects", projectId, "links", id);

// ---------- État ----------
let user = null;
let project = null;
let nodes = [];
let index = new Map(); // parentId (ou null) -> enfants triés
let role = "viewer";
let canEdit = false;
// Propriétaire ou administrateur du projet : gère les restrictions, les rôles et les droits par branche
const isAdminRole = () => role === "owner" || role === "admin";
let started = false;
let fatal = false;
let leaving = false;
let healed = false;
let share = null;
let discord = null;
let viewMode = "mindmap"; // "mindmap" (carte mentale) ou "list" (dossiers en lignes)

// URL des liens restreints auxquels j'ai accès (id du nœud -> url), alimentées en direct.
const linkUrls = new Map();
const linkSubs = new Map();

const collapsedKey = `dracronika:collapsed:${projectId}`;
const collapsed = new Set(loadCollapsed());

function loadCollapsed() {
    try {
        const v = JSON.parse(localStorage.getItem(collapsedKey));
        return Array.isArray(v) ? v : [];
    } catch {
        return [];
    }
}

function saveCollapsed() {
    try {
        localStorage.setItem(collapsedKey, JSON.stringify([...collapsed]));
    } catch {
        /* stockage indisponible : on ignore */
    }
}

// ---------- Démarrage ----------
onAuthStateChanged(auth, (u) => {
    if (!u) {
        location.replace("index.html");
        return;
    }
    if (!started) {
        started = true;
        user = u;
        start();
    }
});

function showFatal(message) {
    fatal = true;
    $("fatal").textContent = message;
    $("fatal").classList.remove("d-none");
    $("content").classList.add("d-none");
}

function showError(message) {
    $("page-error").textContent = message;
    $("page-error").classList.remove("d-none");
}

async function start() {
    // Accès autorisé ? + pseudo/avatar dans la barre de navigation
    const session = await startSession(user);
    if (!session) return;
    $("btn-logout").addEventListener("click", () => signOut(auth));

    share = initShare({
        user,
        projectId,
        getProject: () => project,
        getRole: () => role,
        setLeaving: (v) => {
            leaving = v;
        },
    });

    discord = initDiscord({
        user,
        projectId,
        getProject: () => project,
        getRole: () => role,
    });

    setupViewMenu();
    setupMapUi();

    onSnapshot(
        projectRef,
        (snap) => {
            if (leaving) return;
            if (!snap.exists()) {
                showFatal("Ce projet n'existe plus.");
                return;
            }
            project = snap.data();
            role = project.members?.[user.uid] ?? "viewer";
            canEdit = role === "owner" || role === "admin" || role === "editor";

            // Anciens projets : on complète la fiche du propriétaire (nom affiché dans la liste des membres).
            if (role === "owner" && !project.memberInfo?.[user.uid] && !healed) {
                healed = true;
                updateDoc(projectRef, { [`memberInfo.${user.uid}`]: userInfo(user) }).catch((err) =>
                    console.warn("Mise à jour de memberInfo impossible :", err)
                );
            }

            $("content").classList.remove("d-none");
            renderHeader();
            syncLinkSubs();
            renderTree();
            scheduleMaintenance();
            share.refresh();
            discord.refresh();
        },
        () => {
            if (!leaving) showFatal("Projet introuvable ou accès refusé.");
        }
    );

    onSnapshot(
        nodesCol,
        (snap) => {
            nodes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            syncLinkSubs();
            renderTree();
            scheduleMaintenance();
        },
        (err) => {
            if (!fatal && !leaving) showError("Impossible de charger l'arborescence : " + err.message);
        }
    );

    setupProjectModal();
    setupNodeModal();
}

// ---------- En-tête du projet ----------
function renderHeader() {
    document.title = `${project.name} – Dracronika Studio`;
    $("project-name").textContent = project.name;

    const badge = $("project-role");
    badge.textContent = ROLE_LABELS[role] || role;
    badge.className = "badge " + (ROLE_BADGES[role] || "text-bg-secondary");

    $("project-desc").textContent = project.description || "";
    $("project-desc").classList.toggle("d-none", !project.description);

    const url = project.siteUrl ? safeUrl(project.siteUrl) : null;
    const link = $("project-url");
    if (url) {
        link.href = url;
        link.textContent = url;
        link.classList.remove("d-none");
    } else {
        link.classList.add("d-none");
    }

    $("btn-edit-project").classList.toggle("d-none", !canEdit);
}

function setupProjectModal() {
    $("btn-edit-project").addEventListener("click", () => {
        $("edit-project-error").classList.add("d-none");
        $("e-name").value = project.name || "";
        $("e-desc").value = project.description || "";
        $("e-url").value = project.siteUrl || "";
        $("e-discord").value = project.discordInvite || "";
        // Seul le propriétaire peut changer le serveur Discord du projet
        $("e-discord-group").classList.toggle("d-none", role !== "owner");
    });

    $("form-edit-project").addEventListener("submit", async (e) => {
        e.preventDefault();
        const errorBox = $("edit-project-error");
        errorBox.classList.add("d-none");

        const name = $("e-name").value.trim();
        const rawUrl = $("e-url").value.trim();
        const siteUrl = rawUrl ? safeUrl(rawUrl) : "";
        if (!name) return;
        if (siteUrl === null) {
            errorBox.textContent = "L'URL doit commencer par http:// ou https://";
            errorBox.classList.remove("d-none");
            return;
        }

        const btn = $("btn-save-project");
        btn.disabled = true;
        try {
            const changes = {
                name,
                description: $("e-desc").value.trim(),
                siteUrl,
                updatedAt: serverTimestamp(),
            };
            if (role === "owner") {
                const discordInvite = normalizeDiscordInvite($("e-discord").value);
                if (discordInvite === null) {
                    throw new Error("Lien d'invitation Discord invalide (exemple : https://discord.gg/abc123)");
                }
                changes.discordInvite = discordInvite;
            }
            await updateDoc(projectRef, changes);
            bootstrap.Modal.getOrCreateInstance($("modal-edit-project")).hide();
        } catch (err) {
            errorBox.textContent = "Enregistrement impossible : " + err.message;
            errorBox.classList.remove("d-none");
        } finally {
            btn.disabled = false;
        }
    });
}

// ---------- Liens restreints ----------
// Un nœud restreint contient seulement le libellé et la liste des personnes autorisées (allowedUids).
// Son URL est dans projects/{id}/links/{nodeId}, lisible uniquement par ces personnes et le propriétaire.
const myRoleIds = () => project?.memberRoles?.[user.uid] || [];
const roleName = (rid) => project?.roles?.[rid]?.name || "rôle supprimé";

function hasAccess(n) {
    return (
        isAdminRole() ||
        (n.allowedUids || []).includes(user.uid) ||
        (n.allowedRoles || []).some((r) => myRoleIds().includes(r))
    );
}

function syncLinkSubs() {
    if (!user || !project) return;

    const wanted = new Set();
    for (const n of nodes) {
        if (n.type === "link" && n.restricted && hasAccess(n)) wanted.add(n.id);
    }

    for (const [id, unsub] of linkSubs) {
        if (!wanted.has(id)) {
            unsub();
            linkSubs.delete(id);
            linkUrls.delete(id);
        }
    }

    for (const id of wanted) {
        if (linkSubs.has(id)) continue;
        const unsub = onSnapshot(
            linkRef(id),
            (snap) => {
                if (snap.exists()) linkUrls.set(id, snap.data().url);
                else linkUrls.delete(id);
                renderTree();
            },
            (err) => {
                // Accès refusé ou document absent : on retentera au prochain changement de l'arbre.
                console.warn("Lien restreint illisible :", id, err.code);
                linkSubs.delete(id);
                linkUrls.delete(id);
                renderTree();
            }
        );
        linkSubs.set(id, unsub);
    }
}

function allowedNames(n) {
    return [
        ...(n.allowedUids || []).map((uid) => personName(project?.memberInfo?.[uid], uid)),
        ...(n.allowedRoles || []).map((rid) => "🏷️ " + roleName(rid)),
    ];
}

// ---------- Zones de modification ----------
// Une branche « à modification restreinte » (editRestricted) ne peut être modifiée, avec tout ce qu'elle contient,
// que par le propriétaire et les personnes / rôles listés. Chaque nœud mémorise sa zone dans « guard ».
let byId = new Map();

// Zone dans laquelle se trouvent les enfants de ce parent (valeur enregistrée dans leur champ guard)
function childZone(parentId) {
    if (!parentId) return null;
    const p = byId.get(parentId);
    if (!p) return null;
    return p.editRestricted ? p.id : p.guard ?? null;
}

function mayWriteZone(zone) {
    if (!zone) return canEdit;
    if (isAdminRole()) return true;
    const g = byId.get(zone);
    if (!g) return false;
    return (g.editUids || []).includes(user.uid) || (g.editRoles || []).some((r) => myRoleIds().includes(r));
}

function canManage(n) {
    return (
        mayWriteZone(n.guard ?? null) &&
        (!n.restricted || isAdminRole() || n.createdBy === user.uid) &&
        (!n.editRestricted || isAdminRole())
    );
}

function canAddUnder(n) {
    return n.type === "branch" && mayWriteZone(childZone(n.id));
}

function editNames(n) {
    return [
        ...(n.editUids || []).map((uid) => personName(project?.memberInfo?.[uid], uid)),
        ...(n.editRoles || []).map((rid) => "🏷️ " + roleName(rid)),
    ];
}

// ---------- Arborescence ----------
function buildIndex() {
    byId = new Map(nodes.map((n) => [n.id, n]));
    const ids = new Set(nodes.map((n) => n.id));
    const byParent = new Map();
    for (const n of nodes) {
        // Un nœud dont le parent a disparu remonte à la racine plutôt que de devenir invisible.
        const key = n.parentId && ids.has(n.parentId) ? n.parentId : null;
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key).push(n);
    }
    const cmp = (a, b) =>
        (a.order ?? 0) - (b.order ?? 0) || String(a.label).localeCompare(String(b.label), "fr");
    for (const list of byParent.values()) list.sort(cmp);
    return byParent;
}

function linkIcon(url) {
    let host = "";
    let path = "";
    try {
        const u = new URL(url);
        host = u.hostname;
        path = u.pathname;
    } catch {
        return "🔗";
    }
    if (/drive\.google\./.test(host)) return /\/folders\//.test(path) ? "☁️" : "📄";
    if (/docs\.google|notion\./.test(host)) return "📄";
    if (/youtube|youtu\.be|soundcloud|spotify|bandcamp/.test(host)) return "🎵";
    if (/github|gitlab|bitbucket/.test(host)) return "💻";
    if (/figma|canva|lospec|piskel|aseprite/.test(host)) return "🎨";
    return "🔗";
}

function iconButton(text, title, onClick, disabled = false) {
    const b = el("button", "btn btn-outline-secondary btn-sm px-2", text);
    b.type = "button";
    b.title = title;
    b.setAttribute("aria-label", title);
    b.disabled = disabled;
    b.addEventListener("click", onClick);
    return b;
}

function addMenu(parentId) {
    const wrap = el("div", "dropdown");
    const toggle = el("button", "btn btn-outline-primary btn-sm px-2 dropdown-toggle", "＋");
    toggle.type = "button";
    toggle.dataset.bsToggle = "dropdown";
    toggle.title = "Ajouter";
    toggle.setAttribute("aria-label", "Ajouter");

    const menu = el("ul", "dropdown-menu dropdown-menu-end");
    for (const [type, label] of [
        ["branch", "📁 Nouvelle branche"],
        ["link", "🔗 Nouveau lien"],
    ]) {
        const li = el("li");
        const item = el("button", "dropdown-item", label);
        item.type = "button";
        item.addEventListener("click", () => openNodeModal({ mode: "create", type, parentId }));
        li.append(item);
        menu.append(li);
    }
    wrap.append(toggle, menu);
    return wrap;
}

function toggleBranch(id) {
    if (collapsed.has(id)) collapsed.delete(id);
    else collapsed.add(id);
    saveCollapsed();
    renderTree();
}

function buildList(parentKey) {
    const list = index.get(parentKey) ?? [];
    const ul = el("ul", "tree-list");
    list.forEach((n, i) => ul.append(buildItem(n, parentKey, i, list.length)));
    return ul;
}

// Petit lien « 👁 » vers la version en lecture seule, à côté du lien principal
function appendViewLink(row, n) {
    const view = safeUrl(n.viewUrl || "");
    if (!view) return;
    const a = el("a", "text-decoration-none", "👁");
    a.href = view;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.title = "Ouvrir la version en lecture seule";
    row.append(a);
}

function appendLinkContent(row, n) {
    if (!n.restricted) {
        // Lien visible de tous les membres (ou ancien lien créé avant les accès restreints)
        const url = safeUrl(n.url || "");
        row.append(el("span", "tree-toggle"), el("span", "tree-icon", url ? linkIcon(url) : "🔗"));
        if (url) {
            const a = el("a", "text-break", n.label);
            a.href = url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            row.append(a);
            appendViewLink(row, n);
        } else {
            row.append(el("span", "text-break", n.label));
        }
        return;
    }

    const url = hasAccess(n) ? safeUrl(linkUrls.get(n.id) || "") : null;
    const names = allowedNames(n);
    const title = "Accès restreint" + (names.length ? " : " + names.join(", ") : "");

    const viewOnly = !url ? safeUrl(n.viewUrl || "") : null;
    row.append(el("span", "tree-toggle"), el("span", "tree-icon", url ? linkIcon(url) : viewOnly ? "👁" : "🔒"));
    if (url) {
        const a = el("a", "text-break", n.label);
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        row.append(a);
        appendViewLink(row, n);
    } else if (viewOnly) {
        // Pas d'accès au lien principal : on propose la version en lecture seule
        const a = el("a", "text-break", n.label);
        a.href = viewOnly;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.title = "Ouvrir en lecture seule";
        row.append(a, el("span", "badge text-bg-secondary", "lecture seule"));
    } else {
        const span = el("span", "text-break text-body-secondary", n.label);
        span.title = "Vous n'avez pas accès à ce lien";
        row.append(span);
    }
    const badge = el("span", "badge text-bg-dark border", url ? "🔒 restreint" : "🔒");
    badge.title = title;
    row.append(badge);
}

function buildItem(n, parentKey, i, total) {
    const li = el("li");
    const row = el("div", "tree-row d-flex align-items-center gap-2");
    const isBranch = n.type === "branch";
    const children = isBranch ? index.get(n.id) ?? [] : [];

    if (isBranch) {
        const isCollapsed = collapsed.has(n.id);
        const t = el("button", "btn btn-link p-0 tree-toggle text-body-secondary", isCollapsed ? "▸" : "▾");
        t.type = "button";
        t.title = isCollapsed ? "Déplier" : "Replier";
        t.setAttribute("aria-label", t.title);
        t.setAttribute("aria-expanded", String(!isCollapsed));
        t.addEventListener("click", () => toggleBranch(n.id));
        row.append(t, el("span", "tree-icon", isCollapsed ? "📁" : "📂"), el("span", "fw-semibold", n.label));
        if (children.length) row.append(el("span", "badge rounded-pill text-bg-secondary", String(children.length)));
    } else {
        appendLinkContent(row, n);
    }

    if (isBranch && n.editRestricted) {
        const names = editNames(n);
        const badge = el("span", "badge text-bg-dark border", "✏️ restreint");
        badge.title = "Modification réservée à : " + (names.length ? names.join(", ") : "le propriétaire");
        row.append(badge);
    }

    const reorder = mayWriteZone(n.guard ?? null);
    const addHere = isBranch && canAddUnder(n);
    const manage = canManage(n);
    if (reorder || addHere || manage) {
        const actions = el("span", "tree-actions ms-auto d-flex gap-1");
        if (addHere) actions.append(addMenu(n.id));
        if (reorder) {
            actions.append(
                iconButton("↑", "Monter", () => moveNode(n, parentKey, -1), i === 0),
                iconButton("↓", "Descendre", () => moveNode(n, parentKey, +1), i === total - 1)
            );
        }
        if (manage) {
            actions.append(iconButton("✎", "Modifier", () => openNodeModal({ mode: "edit", type: n.type, node: n })));
        }
        row.append(actions);
    }

    li.append(row);
    if (isBranch && children.length && !collapsed.has(n.id)) li.append(buildList(n.id));
    return li;
}

function renderTree() {
    if (!project) return;
    index = buildIndex();

    const isMap = viewMode === "mindmap";
    $("map-wrap").classList.toggle("d-none", !isMap);
    $("tree").classList.toggle("d-none", isMap);
    document.body.classList.toggle("map-mode", isMap);
    if (isMap) {
        window.scrollTo(0, 0);
        sizeMapToViewport();
        renderMap();
    } else renderList();
}

function renderList() {
    const container = $("tree");
    container.replaceChildren();

    const rootUl = el("ul", "tree-root");
    const rootLi = el("li");
    const rootRow = el("div", "tree-row d-flex align-items-center gap-2");
    rootRow.append(el("span", "tree-icon", "🗂️"), el("span", "fw-bold", project.name));
    if (canEdit) {
        const actions = el("span", "tree-actions ms-auto d-flex gap-1");
        actions.append(addMenu(null));
        rootRow.append(actions);
    }
    rootLi.append(rootRow);

    if ((index.get(null) ?? []).length) {
        rootLi.append(buildList(null));
    } else {
        rootLi.append(
            el(
                "p",
                "text-body-secondary small ms-4 mt-2 mb-0",
                canEdit
                    ? "L'arbre est vide. Ajoutez une première branche avec « ＋ » (par exemple « Sprites », « Musiques », « Documents »)."
                    : "Cet arbre est encore vide."
            )
        );
    }

    rootUl.append(rootLi);
    container.append(rootUl);
}

// ---------- Réglage d'affichage (carte mentale ou dossiers) ----------
const VIEW_KEY = "dracronika:view";

function updateViewMenu() {
    document.querySelectorAll("[data-view]").forEach((b) => {
        const active = b.dataset.view === viewMode;
        b.classList.toggle("active", active);
        b.setAttribute("aria-current", String(active));
    });
}

function setViewMode(mode, persist = true) {
    if (mode !== "mindmap" && mode !== "list") return;
    viewMode = mode;
    if (persist) {
        try {
            localStorage.setItem(VIEW_KEY, mode);
        } catch {
            /* stockage indisponible */
        }
        // Mémorisé dans le compte : le choix suit la personne d'un appareil à l'autre.
        setDoc(doc(db, "users", user.uid), { prefs: { view: mode } }, { merge: true }).catch(() => {});
    }
    updateViewMenu();
    renderTree();
}

function setupViewMenu() {
    try {
        const saved = localStorage.getItem(VIEW_KEY);
        if (saved === "mindmap" || saved === "list") viewMode = saved;
    } catch {
        /* stockage indisponible */
    }
    document.querySelectorAll("[data-view]").forEach((b) =>
        b.addEventListener("click", () => setViewMode(b.dataset.view))
    );
    updateViewMenu();

    getDoc(doc(db, "users", user.uid))
        .then((snap) => {
            const v = snap.data()?.prefs?.view;
            if ((v === "mindmap" || v === "list") && v !== viewMode) setViewMode(v, false);
        })
        .catch(() => {});
}

// ---------- Carte mentale ----------
let selectedId = null;
let mapScale = null;
let mapNatural = null;
let mapCentered = false;
let justPanned = false;
const MAP_MIN = 0.3;
const MAP_MAX = 2.5;

// État d'affichage d'un lien (visible, restreint avec accès, ou verrouillé)
function linkState(n) {
    if (!n.restricted) {
        return { url: safeUrl(n.url || ""), locked: false, restricted: false, title: "" };
    }
    const url = hasAccess(n) ? safeUrl(linkUrls.get(n.id) || "") : null;
    const names = allowedNames(n);
    const viewOnly = !url ? safeUrl(n.viewUrl || "") : null;
    if (viewOnly) {
        return { url: viewOnly, locked: false, restricted: true, readOnly: true, title: "Lecture seule (accès restreint au lien principal)" };
    }
    return {
        url,
        locked: !url,
        restricted: true,
        title: "Accès restreint" + (names.length ? " : " + names.join(", ") : ""),
    };
}

function describeNode(n) {
    if (n.type === "branch") {
        return { kind: "branch", label: n.label, icon: collapsed.has(n.id) ? "📁" : "📂", title: n.label };
    }
    const s = linkState(n);
    return {
        kind: "link",
        label: n.label,
        icon: s.locked ? "🔒" : s.readOnly ? "👁" : linkIcon(s.url || ""),
        title: s.restricted ? `${n.label} — ${s.title}` : n.label,
        locked: s.locked,
        href: s.url,
    };
}

function parentKeyOf(n) {
    return n.parentId && nodes.some((x) => x.id === n.parentId) ? n.parentId : null;
}

function selectedNode() {
    return selectedId && selectedId !== ROOT_ID ? nodes.find((n) => n.id === selectedId) ?? null : null;
}

function applyMapScale() {
    if (!mapNatural) return;
    mapNatural.svg.setAttribute("width", String(Math.round(mapNatural.width * mapScale)));
    mapNatural.svg.setAttribute("height", String(Math.round(mapNatural.height * mapScale)));
}

function fitMapScale() {
    const wrap = $("map");
    if (!mapNatural || !wrap.clientWidth) return;
    const s = Math.min((wrap.clientWidth - 8) / mapNatural.width, (wrap.clientHeight - 8) / mapNatural.height);
    mapScale = Math.min(1, Math.max(MAP_MIN, s));
}

function openNodeLink(id) {
    const n = nodes.find((x) => x.id === id);
    const url = n?.type === "link" ? linkState(n).url : null;
    if (url) window.open(url, "_blank", "noopener,noreferrer");
}

function selectNode(id) {
    selectedId = id;
    renderMap();
}

function renderMap() {
    if (!project) return;
    if (selectedId && selectedId !== ROOT_ID && !nodes.some((n) => n.id === selectedId)) selectedId = null;

    const wrap = $("map");
    const left = wrap.scrollLeft;
    const top = wrap.scrollTop;

    mapNatural = renderMindMap({
        container: wrap,
        rootLabel: project.name,
        getChildren: (id) => index.get(id) ?? [],
        describe: describeNode,
        isCollapsed: (id) => collapsed.has(id),
        onToggle: toggleBranch,
        onSelect: selectNode,
        onOpen: openNodeLink,
        selectedId,
    });

    if (mapScale === null) fitMapScale();
    applyMapScale();

    if (!mapCentered && wrap.clientWidth) {
        mapCentered = true;
        wrap.scrollLeft = Math.max(0, (wrap.scrollWidth - wrap.clientWidth) / 2);
        wrap.scrollTop = Math.max(0, (wrap.scrollHeight - wrap.clientHeight) / 2);
    } else {
        wrap.scrollLeft = left;
        wrap.scrollTop = top;
    }
    updateMapToolbar();
}

function updateMapToolbar() {
    const show = (id, visible) => $(id).classList.toggle("d-none", !visible);
    const node = selectedNode();
    const isRoot = selectedId === ROOT_ID;

    $("map-selection").textContent = isRoot
        ? `🗂️ ${project.name}`
        : node
        ? `${describeNode(node).icon} ${node.label}`
        : "Cliquez sur un élément pour le sélectionner (double-clic sur un lien pour l'ouvrir).";

    const open = $("map-open");
    const url = node?.type === "link" ? linkState(node).url : null;
    if (url) {
        open.href = url;
        show("map-open", true);
    } else {
        open.removeAttribute("href");
        show("map-open", false);
    }

    const canAdd = isRoot ? canEdit : !!node && canAddUnder(node);
    show("map-add-branch", canAdd);
    show("map-add-link", canAdd);
    show("map-edit", !!node && canManage(node));

    const siblings = node ? index.get(parentKeyOf(node)) ?? [] : [];
    const pos = siblings.findIndex((s) => s.id === node?.id);
    const reorder = !!node && mayWriteZone(node.guard ?? null);
    show("map-up", reorder);
    show("map-down", reorder);
    $("map-up").disabled = pos <= 0;
    $("map-down").disabled = pos < 0 || pos >= siblings.length - 1;

    const hasKids = node?.type === "branch" && (index.get(node.id)?.length ?? 0) > 0;
    show("map-collapse", hasKids);
    if (hasKids) $("map-collapse").textContent = collapsed.has(node.id) ? "Déplier" : "Replier";
}

// En mode carte, la page ne défile plus : la carte occupe toute la hauteur restante de la fenêtre
function sizeMapToViewport() {
    const wrap = $("map");
    if (viewMode !== "mindmap" || $("map-wrap").classList.contains("d-none")) return;
    wrap.style.height = "";
    const top = wrap.getBoundingClientRect().top + window.scrollY;
    wrap.style.height = Math.max(300, window.innerHeight - top - 40) + "px";
}

function setupMapUi() {
    const wrap = $("map");

    window.addEventListener("resize", sizeMapToViewport);

    // Panneau Discord flottant (en bas à droite), agrandissable au centre ; Échap le ferme
    const card = $("discord-card");
    const discordBtn = $("btn-discord");
    const syncDiscordBtn = () => discordBtn.classList.toggle("d-none", card.classList.contains("d-none"));
    new MutationObserver(syncDiscordBtn).observe(card, { attributes: true, attributeFilter: ["class"] });
    syncDiscordBtn();
    const setDiscordOpen = (open) => {
        card.classList.toggle("open", open);
        if (!open) card.classList.remove("expanded");
        $("discord-expand").textContent = card.classList.contains("expanded") ? "⤡" : "⤢";
    };
    discordBtn.addEventListener("click", () => setDiscordOpen(!card.classList.contains("open")));
    $("discord-close").addEventListener("click", () => setDiscordOpen(false));
    $("discord-expand").addEventListener("click", () => {
        card.classList.toggle("expanded");
        $("discord-expand").textContent = card.classList.contains("expanded") ? "⤡" : "⤢";
        $("discord-expand").title = card.classList.contains("expanded") ? "Réduire" : "Agrandir";
    });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && card.classList.contains("open") && !document.querySelector(".modal.show")) setDiscordOpen(false);
    });

    const zoom = (factor) => {
        if (!mapNatural) return;
        mapScale = Math.min(MAP_MAX, Math.max(MAP_MIN, (mapScale ?? 1) * factor));
        applyMapScale();
    };
    // Ctrl + molette : zoom centré sur le pointeur (le point sous la souris reste en place)
    wrap.addEventListener(
        "wheel",
        (e) => {
            // Molette seule : la carte défile normalement. Ctrl (ou Cmd, ou pincement) + molette : zoom.
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            if (!mapNatural) return;
            const svg = mapNatural.svg;
            const before = svg.getBoundingClientRect();
            if (!before.width || !before.height) return;
            const rx = (e.clientX - before.left) / before.width;
            const ry = (e.clientY - before.top) / before.height;
            const delta = Math.max(-120, Math.min(120, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY));
            mapScale = Math.min(MAP_MAX, Math.max(MAP_MIN, (mapScale ?? 1) * Math.exp(-delta * 0.0015)));
            applyMapScale();
            const after = svg.getBoundingClientRect();
            wrap.scrollLeft += after.left + rx * after.width - e.clientX;
            wrap.scrollTop += after.top + ry * after.height - e.clientY;
        },
        { passive: false }
    );

    $("map-zoom-in").addEventListener("click", () => zoom(1.2));
    $("map-zoom-out").addEventListener("click", () => zoom(1 / 1.2));
    $("map-zoom-fit").addEventListener("click", () => {
        fitMapScale();
        applyMapScale();
        wrap.scrollLeft = Math.max(0, (wrap.scrollWidth - wrap.clientWidth) / 2);
        wrap.scrollTop = Math.max(0, (wrap.scrollHeight - wrap.clientHeight) / 2);
    });

    const parentOfSelection = () => (selectedId === ROOT_ID ? null : selectedId);
    $("map-add-branch").addEventListener("click", () =>
        openNodeModal({ mode: "create", type: "branch", parentId: parentOfSelection() })
    );
    $("map-add-link").addEventListener("click", () =>
        openNodeModal({ mode: "create", type: "link", parentId: parentOfSelection() })
    );
    $("map-edit").addEventListener("click", () => {
        const n = selectedNode();
        if (n) openNodeModal({ mode: "edit", type: n.type, node: n });
    });
    $("map-up").addEventListener("click", () => {
        const n = selectedNode();
        if (n) moveNode(n, parentKeyOf(n), -1);
    });
    $("map-down").addEventListener("click", () => {
        const n = selectedNode();
        if (n) moveNode(n, parentKeyOf(n), +1);
    });
    $("map-collapse").addEventListener("click", () => {
        const n = selectedNode();
        if (n) toggleBranch(n.id);
    });

    // Déplacement de la carte en la faisant glisser
    let drag = null;
    wrap.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest(".mm-node, .mm-toggle")) return;
        drag = { x: e.clientX, y: e.clientY, left: wrap.scrollLeft, top: wrap.scrollTop, moved: false };
        wrap.setPointerCapture(e.pointerId);
    });
    wrap.addEventListener("pointermove", (e) => {
        if (!drag) return;
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) > 4) {
            drag.moved = true;
            wrap.classList.add("panning");
        }
        if (drag.moved) {
            wrap.scrollLeft = drag.left - dx;
            wrap.scrollTop = drag.top - dy;
        }
    });
    const endDrag = () => {
        if (drag?.moved) {
            justPanned = true;
            setTimeout(() => (justPanned = false), 0);
        }
        drag = null;
        wrap.classList.remove("panning");
    };
    wrap.addEventListener("pointerup", endDrag);
    wrap.addEventListener("pointercancel", endDrag);

    // Clic dans le vide : on désélectionne
    wrap.addEventListener("click", (e) => {
        if (justPanned || e.target.closest(".mm-node, .mm-toggle")) return;
        if (selectedId !== null) selectNode(null);
    });
}

// ---------- Réorganisation ----------
async function moveNode(node, parentKey, delta) {
    const siblings = [...(index.get(parentKey) ?? [])];
    const i = siblings.findIndex((s) => s.id === node.id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= siblings.length) return;
    [siblings[i], siblings[j]] = [siblings[j], siblings[i]];

    try {
        // On renumérote tous les frères : cela évite les ordres en double.
        await commitBatches(
            siblings.map((s, k) => (batch) => {
                if (s.order !== k) batch.update(nodeRef(s.id), { order: k });
            })
        );
    } catch (err) {
        showError("Déplacement impossible : " + err.message);
    }
}

function nextOrder(parentKey) {
    const list = index.get(parentKey) ?? [];
    return Math.max(-1, ...list.map((n) => n.order ?? 0)) + 1;
}

function collectSubtreeIds(rootId) {
    const ids = [];
    const stack = [rootId];
    while (stack.length) {
        const id = stack.pop();
        ids.push(id);
        for (const child of index.get(id) ?? []) stack.push(child.id);
    }
    return ids;
}

// ---------- Fenêtre branche / lien ----------
let nodeState = null;

function populateParentSelect(selectedId, excludeId) {
    const select = $("n-parent");
    select.replaceChildren();

    const root = el("option", "", "🗂️ Racine du projet");
    root.value = "";
    select.append(root);

    const walk = (parentKey, depth) => {
        for (const n of index.get(parentKey) ?? []) {
            // On exclut le nœud édité (et donc tout son sous-arbre) : impossible de le placer dans lui-même.
            if (n.type !== "branch" || n.id === excludeId) continue;
            if (n.id !== selectedId && !mayWriteZone(childZone(n.id))) {
                walk(n.id, depth + 1);
                continue;
            }
            const opt = el("option", "", "\u00A0\u00A0".repeat(depth) + "📁 " + n.label);
            opt.value = n.id;
            select.append(opt);
            walk(n.id, depth + 1);
        }
    };
    walk(null, 0);
    select.value = selectedId ?? "";
}

// Liste des membres à cocher pour un lien restreint (moi exclu : j'y suis toujours).
function populateAllowed(node, forcedUid) {
    const box = $("n-allowed-list");
    box.replaceChildren();

    const others = (project.memberUids || []).filter((uid) => uid !== user.uid);
    if (!others.length) {
        box.append(
            el(
                "p",
                "small text-body-secondary mb-0",
                "Aucun autre membre pour l'instant. Invitez des personnes avec « Membres et partage »."
            )
        );
        return;
    }

    const current = new Set(node?.allowedUids || []);
    for (const uid of others) {
        const wrap = el("div", "form-check");
        const input = el("input", "form-check-input");
        input.type = "checkbox";
        input.id = "allow-" + uid;
        input.value = uid;
        input.checked = current.has(uid) || uid === forcedUid;
        input.disabled = uid === forcedUid;
        const label = el(
            "label",
            "form-check-label",
            `${personName(project.memberInfo?.[uid], uid)} (${ROLE_LABELS[project.members?.[uid]] || "Membre"})`
        );
        label.htmlFor = input.id;
        wrap.append(input, label);
        box.append(wrap);
    }
}

function readAllowed(forcedUid) {
    const set = new Set([forcedUid]);
    $("n-allowed-list")
        .querySelectorAll("input:checked")
        .forEach((input) => set.add(input.value));
    return [...set].filter((uid) => (project.memberUids || []).includes(uid));
}

// Liste de cases à cocher générique (rôles, personnes)
function fillChecklist(box, items, selected, emptyText) {
    box.replaceChildren();
    if (!items.length) {
        box.append(el("p", "small text-body-secondary mb-0", emptyText));
        return;
    }
    for (const item of items) {
        const wrap = el("div", "form-check");
        const input = el("input", "form-check-input");
        input.type = "checkbox";
        input.value = item.value;
        input.id = `${box.id}-${item.value}`;
        input.checked = selected.has(item.value);
        const label = el("label", "form-check-label", item.label);
        label.htmlFor = input.id;
        wrap.append(input, label);
        box.append(wrap);
    }
}

const readChecklist = (box) => [...box.querySelectorAll("input:checked")].map((i) => i.value);

function roleItems() {
    return Object.entries(project.roles || {})
        .map(([value, r]) => ({ value, label: "🏷️ " + (r.name || value) }))
        .sort((a, b) => a.label.localeCompare(b.label, "fr"));
}

const NO_ROLES = "Aucun rôle défini : créez-en dans « Membres et partage ».";

function openNodeModal({ mode, type, parentId = null, node = null }) {
    const isLink = type === "link";
    const canToggle = isLink && (mode === "create" || isAdminRole() || node.createdBy === user.uid);
    // Le créateur doit toujours rester dans la liste des personnes autorisées.
    const forcedUid = mode === "edit" ? node.createdBy || user.uid : user.uid;
    nodeState = { mode, type, node, forcedUid, canToggle };
    $("node-error").classList.add("d-none");

    $("node-title").textContent =
        mode === "create"
            ? isLink ? "Nouveau lien" : "Nouvelle branche"
            : isLink ? "Modifier le lien" : "Modifier la branche";

    $("n-label").value = node?.label ?? "";
    $("n-url").value = node?.restricted ? linkUrls.get(node.id) ?? "" : node?.url ?? "";
    $("n-url").required = isLink;
    $("n-url-group").classList.toggle("d-none", !isLink);
    $("btn-node-delete").classList.toggle("d-none", mode !== "edit");

    $("n-restrict-group").classList.toggle("d-none", !canToggle);
    $("n-view-url").value = node?.viewUrl ?? "";
    $("n-view-group").classList.toggle("d-none", !isLink);
    // Dans une branche à modification restreinte, un nouveau lien est restreint par défaut,
    // avec le même accès que la branche.
    const startZone = childZone(mode === "edit" ? node.parentId ?? null : parentId);
    $("n-restricted").checked = mode === "edit" ? !!node.restricted : isLink && !!startZone;
    $("n-inherit").checked = mode === "edit" ? !!node.accessInherited : true;
    $("n-allowed-box").classList.toggle("d-none", !$("n-restricted").checked);
    if (canToggle) {
        populateAllowed(node, forcedUid);
        fillChecklist($("n-allowed-roles"), roleItems(), new Set(node?.allowedRoles || []), NO_ROLES);
    }

    // Droits de modification par branche : propriétaire et administrateurs du projet
    const showEdit = isAdminRole() && type === "branch";
    $("n-edit-group").classList.toggle("d-none", !showEdit);
    if (showEdit) {
        $("n-edit-restricted").checked = !!node?.editRestricted;
        $("n-edit-box").classList.toggle("d-none", !$("n-edit-restricted").checked);
        const others = (project.memberUids || []).filter((uid) => uid !== user.uid);
        fillChecklist(
            $("n-edit-members"),
            others.map((uid) => ({
                value: uid,
                label: `${personName(project.memberInfo?.[uid], uid)} (${ROLE_LABELS[project.members?.[uid]] || "Membre"})`,
            })),
            new Set(node?.editUids || []),
            "Aucun autre membre pour l'instant."
        );
        fillChecklist($("n-edit-roles"), roleItems(), new Set(node?.editRoles || []), NO_ROLES);
    }

    populateParentSelect(mode === "edit" ? node.parentId ?? null : parentId, node?.id);
    if (showEdit) $("n-edit-apply").checked = mode === "edit" && !node.editRestricted ? true : false;
    refreshInheritUi();
    bootstrap.Modal.getOrCreateInstance($("modal-node")).show();
    setTimeout(() => $("n-label").focus(), 300);
}

// Branche à modification restreinte qui contient l'élément en cours d'édition (selon le « Placer dans » choisi)
function currentZoneNode() {
    const zoneId = childZone($("n-parent").value || null);
    return zoneId ? byId.get(zoneId) ?? null : null;
}

// Interrupteur « même accès que la branche » : affiché seulement dans une branche à modification restreinte
function refreshInheritUi() {
    const zone = currentZoneNode();
    const show = nodeState?.canToggle && nodeState.type === "link" && $("n-restricted").checked && !!zone;
    $("n-inherit-group").classList.toggle("d-none", !show);
    $("n-inherit-zone").textContent = zone ? `« ${zone.label} »` : "";
    $("n-custom-access").classList.toggle("d-none", !!show && $("n-inherit").checked);
}

// Applique l'accès d'une branche à tous les liens qu'elle contient (propriétaire / administrateur)
async function applyAccessToContent(branchId, uids, roles) {
    const under = new Set();
    const walk = (id) => {
        for (const c of nodes.filter((x) => (x.parentId ?? null) === id)) {
            under.add(c.id);
            if (c.type === "branch") walk(c.id);
        }
    };
    walk(branchId);

    const ops = [];
    for (const n of nodes) {
        if (n.type !== "link" || !under.has(n.id)) continue;
        if (n.restricted) {
            ops.push((batch) => {
                batch.update(nodeRef(n.id), { accessInherited: true, allowedUids: uids, allowedRoles: roles, updatedAt: serverTimestamp() });
                batch.update(linkRef(n.id), { allowedUids: uids, allowedRoles: roles, updatedAt: serverTimestamp() });
            });
        } else if (safeUrl(n.url || "")) {
            const url = safeUrl(n.url);
            ops.push((batch) => {
                batch.update(nodeRef(n.id), {
                    restricted: true,
                    url: "",
                    accessInherited: true,
                    allowedUids: uids,
                    allowedRoles: roles,
                    updatedAt: serverTimestamp(),
                });
                batch.set(linkRef(n.id), { url, allowedUids: uids, allowedRoles: roles, createdBy: user.uid, updatedAt: serverTimestamp() });
            });
        }
    }
    if (ops.length) await commitBatches(ops, 4);
}

function setupNodeModal() {
    const modalEl = $("modal-node");
    const errorBox = $("node-error");
    const fail = (message) => {
        errorBox.textContent = message;
        errorBox.classList.remove("d-none");
    };

    $("n-restricted").addEventListener("change", () => {
        $("n-allowed-box").classList.toggle("d-none", !$("n-restricted").checked);
        refreshInheritUi();
    });
    $("n-inherit").addEventListener("change", refreshInheritUi);
    $("n-parent").addEventListener("change", refreshInheritUi);
    $("n-edit-restricted").addEventListener("change", () => {
        $("n-edit-box").classList.toggle("d-none", !$("n-edit-restricted").checked);
    });

    $("form-node").addEventListener("submit", async (e) => {
        e.preventDefault();
        errorBox.classList.add("d-none");
        if (!nodeState) return;

        const { mode, type, node, forcedUid, canToggle } = nodeState;
        const isLink = type === "link";
        const label = $("n-label").value.trim();
        if (!label) return;

        let url = "";
        if (isLink) {
            url = safeUrl($("n-url").value.trim());
            if (!url) return fail("L'URL doit commencer par http:// ou https://");
        }

        let viewUrl = "";
        if (isLink) {
            const typed = $("n-view-url").value.trim();
            if (typed) {
                viewUrl = safeUrl(typed);
                if (!viewUrl) return fail("Le lien en lecture seule doit commencer par http:// ou https://");
            }
        }

        const wasRestricted = !!node?.restricted;
        const restricted = isLink && (canToggle ? $("n-restricted").checked : wasRestricted);
        const zoneNode = currentZoneNode();
        const inherit = restricted && canToggle && !!zoneNode && $("n-inherit").checked;
        const allowed = !restricted ? [] : inherit ? [...(zoneNode.editUids || [])] : readAllowed(forcedUid);
        const allowedRoles = !restricted
            ? []
            : inherit
              ? [...(zoneNode.editRoles || [])]
              : canToggle
                ? readChecklist($("n-allowed-roles"))
                : node?.allowedRoles || [];
        const ownerBranch = isAdminRole() && type === "branch";
        const editRestricted = ownerBranch ? $("n-edit-restricted").checked : false;
        const editUids = editRestricted ? readChecklist($("n-edit-members")) : [];
        const editRoles = editRestricted ? readChecklist($("n-edit-roles")) : [];

        if (mode === "edit" && wasRestricted && !linkUrls.has(node.id)) {
            return fail("Le lien restreint est encore en cours de chargement, réessayez dans un instant.");
        }

        const parentId = $("n-parent").value || null;
        const btn = $("btn-node-save");
        btn.disabled = true;
        try {
            const batch = writeBatch(db);

            if (mode === "create") {
                const ref = doc(nodesCol);
                const data = {
                    type,
                    label,
                    url: restricted ? "" : url,
                    parentId,
                    order: nextOrder(parentId),
                    restricted,
                    guard: childZone(parentId),
                    createdBy: user.uid,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                };
                if (isLink && viewUrl) data.viewUrl = viewUrl;
                if (restricted) {
                    data.allowedUids = allowed;
                    data.allowedRoles = allowedRoles;
                    data.accessInherited = inherit;
                }
                if (editRestricted) {
                    data.editRestricted = true;
                    data.editUids = editUids;
                    data.editRoles = editRoles;
                }
                batch.set(ref, data);
                if (restricted) {
                    batch.set(linkRef(ref.id), {
                        url,
                        allowedUids: allowed,
                        allowedRoles,
                        createdBy: user.uid,
                        updatedAt: serverTimestamp(),
                    });
                }
            } else {
                const changes = { label, parentId, restricted, guard: childZone(parentId), updatedAt: serverTimestamp() };
                if (ownerBranch) {
                    if (editRestricted) {
                        changes.editRestricted = true;
                        changes.editUids = editUids;
                        changes.editRoles = editRoles;
                    } else {
                        changes.editRestricted = false;
                        changes.editUids = deleteField();
                        changes.editRoles = deleteField();
                    }
                }
                if ((node.parentId ?? null) !== parentId) changes.order = nextOrder(parentId);
                if (isLink) changes.viewUrl = viewUrl;

                if (isLink) {
                    if (!wasRestricted && !restricted) {
                        changes.url = url;
                    } else if (!wasRestricted && restricted) {
                        changes.url = "";
                        changes.allowedUids = allowed;
                        changes.allowedRoles = allowedRoles;
                        changes.accessInherited = inherit;
                        batch.set(linkRef(node.id), {
                            url,
                            allowedUids: allowed,
                            allowedRoles,
                            createdBy: user.uid,
                            updatedAt: serverTimestamp(),
                        });
                    } else if (wasRestricted && !restricted) {
                        changes.url = url;
                        changes.allowedUids = deleteField();
                        changes.allowedRoles = deleteField();
                        changes.accessInherited = false;
                        batch.delete(linkRef(node.id));
                    } else {
                        changes.allowedUids = allowed;
                        changes.allowedRoles = allowedRoles;
                        changes.accessInherited = inherit;
                        batch.update(linkRef(node.id), {
                            url,
                            allowedUids: allowed,
                            allowedRoles,
                            updatedAt: serverTimestamp(),
                        });
                    }
                }
                batch.update(nodeRef(node.id), changes);
            }

            await batch.commit();

            // Option « appliquer aux liens déjà présents » (branche à modification restreinte)
            if (mode === "edit" && ownerBranch && editRestricted && $("n-edit-apply").checked) {
                await applyAccessToContent(node.id, editUids, editRoles);
            }

            if (parentId && collapsed.has(parentId)) {
                collapsed.delete(parentId);
                saveCollapsed();
            }
            bootstrap.Modal.getOrCreateInstance(modalEl).hide();
        } catch (err) {
            fail("Enregistrement impossible : " + err.message);
        } finally {
            btn.disabled = false;
        }
    });

    $("btn-node-delete").addEventListener("click", async () => {
        if (!nodeState || nodeState.mode !== "edit") return;
        const { node } = nodeState;
        const ids = collectSubtreeIds(node.id);
        const extra = ids.length - 1;
        const message = extra
            ? `Supprimer « ${node.label} » et les ${extra} élément(s) qu'il contient ?`
            : `Supprimer « ${node.label} » ?`;
        if (!confirm(message)) return;

        const byId = new Map(nodes.map((n) => [n.id, n]));
        const ops = [];
        for (const id of ids) {
            // L'URL secrète d'abord : sa règle de suppression consulte encore le nœud.
            if (byId.get(id)?.restricted) ops.push((batch) => batch.delete(linkRef(id)));
            ops.push((batch) => batch.delete(nodeRef(id)));
        }

        try {
            await commitBatches(ops);
            bootstrap.Modal.getOrCreateInstance(modalEl).hide();
        } catch (err) {
            fail(
                "Suppression impossible (certains éléments restreints appartiennent peut-être à quelqu'un d'autre) : " +
                    err.message
            );
        }
    });
}

// ---------- Entretien de l'arborescence ----------
// 1. Le propriétaire retire des nœuds les personnes et rôles qui n'existent plus (membre retiré, rôle supprimé).
// 2. Chaque membre remet à jour le champ « guard » des nœuds dont la zone de modification a changé
//    (restriction ajoutée ou retirée plus haut, branche déplacée).
let maintainTimer = null;
let maintainSig = "";

function scheduleMaintenance() {
    clearTimeout(maintainTimer);
    maintainTimer = setTimeout(maintainTree, 500);
}

function expectedGuard(n) {
    let id = n.parentId ?? null;
    const seen = new Set();
    while (id && !seen.has(id)) {
        seen.add(id);
        const p = byId.get(id);
        if (!p) return null;
        if (p.editRestricted) return id;
        id = p.parentId ?? null;
    }
    return null;
}

const depthOf = (n) => {
    let d = 0;
    let id = n.parentId ?? null;
    const seen = new Set();
    while (id && byId.has(id) && !seen.has(id)) {
        seen.add(id);
        d++;
        id = byId.get(id).parentId ?? null;
    }
    return d;
};

async function maintainTree() {
    if (!project || !user || leaving || fatal || !nodes.length) return;
    byId = new Map(nodes.map((n) => [n.id, n]));

    const ops = [];
    const sig = [];

    if (isAdminRole()) {
        const uids = new Set(project.memberUids || []);
        const roles = new Set(Object.keys(project.roles || {}));
        for (const n of nodes) {
            const fix = {};
            for (const [field, valid] of [["allowedUids", uids], ["allowedRoles", roles], ["editUids", uids], ["editRoles", roles]]) {
                const list = n[field];
                if (Array.isArray(list) && list.some((v) => !valid.has(v))) fix[field] = list.filter((v) => valid.has(v));
            }
            if (!Object.keys(fix).length) continue;
            sig.push("s:" + n.id + JSON.stringify(fix));
            ops.push((batch) => batch.update(nodeRef(n.id), { ...fix, updatedAt: serverTimestamp() }));
            if (n.restricted && (fix.allowedUids || fix.allowedRoles)) {
                const linkFix = {};
                if (fix.allowedUids) linkFix.allowedUids = fix.allowedUids;
                if (fix.allowedRoles) linkFix.allowedRoles = fix.allowedRoles;
                ops.push((batch) => batch.update(linkRef(n.id), { ...linkFix, updatedAt: serverTimestamp() }));
            }
        }
    }

    // Liens « même accès que la branche » : alignés sur la liste de la branche qui les contient
    if (isAdminRole()) {
        const same = (a = [], b = []) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");
        for (const n of nodes) {
            if (n.type !== "link" || !n.restricted || !n.accessInherited) continue;
            const zone = byId.get(n.guard ?? expectedGuard(n));
            if (!zone?.editRestricted) continue;
            const uids = zone.editUids || [];
            const roles = zone.editRoles || [];
            if (same(n.allowedUids, uids) && same(n.allowedRoles, roles)) continue;
            sig.push(`i:${n.id}:${uids.join(",")}:${roles.join(",")}`);
            ops.push((batch) => {
                batch.update(nodeRef(n.id), { allowedUids: uids, allowedRoles: roles, updatedAt: serverTimestamp() });
                batch.update(linkRef(n.id), { allowedUids: uids, allowedRoles: roles, updatedAt: serverTimestamp() });
            });
        }
    }

    const wrong = nodes
        .filter((n) => (n.guard ?? null) !== expectedGuard(n))
        .sort((a, b) => depthOf(a) - depthOf(b));
    for (const n of wrong) {
        const guard = expectedGuard(n);
        sig.push(`g:${n.id}:${guard}`);
        ops.push((batch) => batch.update(nodeRef(n.id), { guard, updatedAt: serverTimestamp() }));
    }

    const signature = sig.join("|");
    if (!ops.length || signature === maintainSig) return;
    maintainSig = signature;
    try {
        // Petits paquets : les règles de sécurité consultent plusieurs documents par écriture.
        await commitBatches(ops, 4);
    } catch (err) {
        console.warn("Entretien de l'arborescence impossible :", err.code || err.message);
    }
}

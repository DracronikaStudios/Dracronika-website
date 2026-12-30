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
} from "./firebase.js";
import { deleteField } from "./firebase-extra.js";
import {
    safeUrl,
    el,
    ROLE_LABELS,
    ROLE_BADGES,
    commitBatches,
    personName,
    userInfo,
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
let started = false;
let fatal = false;
let leaving = false;
let healed = false;
let share = null;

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

function start() {
    $("user-name").textContent = user.displayName || user.email || "";
    if (user.photoURL) {
        $("user-photo").src = user.photoURL;
        $("user-photo").classList.remove("d-none");
    }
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
            canEdit = role === "owner" || role === "editor";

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
            share.refresh();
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
            await updateDoc(projectRef, {
                name,
                description: $("e-desc").value.trim(),
                siteUrl,
                updatedAt: serverTimestamp(),
            });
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
function hasAccess(n) {
    return role === "owner" || (n.allowedUids || []).includes(user.uid);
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
    return (n.allowedUids || []).map((uid) => personName(project?.memberInfo?.[uid], uid));
}

function canManage(n) {
    return canEdit && (!n.restricted || role === "owner" || n.createdBy === user.uid);
}

// ---------- Arborescence ----------
function buildIndex() {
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
        } else {
            row.append(el("span", "text-break", n.label));
        }
        return;
    }

    const url = hasAccess(n) ? safeUrl(linkUrls.get(n.id) || "") : null;
    const names = allowedNames(n);
    const title = "Accès restreint" + (names.length ? " : " + names.join(", ") : "");

    row.append(el("span", "tree-toggle"), el("span", "tree-icon", url ? linkIcon(url) : "🔒"));
    if (url) {
        const a = el("a", "text-break", n.label);
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        row.append(a);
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

    if (canEdit) {
        const actions = el("span", "tree-actions ms-auto d-flex gap-1");
        if (isBranch) actions.append(addMenu(n.id));
        actions.append(
            iconButton("↑", "Monter", () => moveNode(n, parentKey, -1), i === 0),
            iconButton("↓", "Descendre", () => moveNode(n, parentKey, +1), i === total - 1)
        );
        if (canManage(n)) {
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

function openNodeModal({ mode, type, parentId = null, node = null }) {
    const isLink = type === "link";
    const canToggle = isLink && (mode === "create" || role === "owner" || node.createdBy === user.uid);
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
    $("n-restricted").checked = !!node?.restricted;
    $("n-allowed-box").classList.toggle("d-none", !$("n-restricted").checked);
    if (canToggle) populateAllowed(node, forcedUid);

    populateParentSelect(mode === "edit" ? node.parentId ?? null : parentId, node?.id);
    bootstrap.Modal.getOrCreateInstance($("modal-node")).show();
    setTimeout(() => $("n-label").focus(), 300);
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

        const wasRestricted = !!node?.restricted;
        const restricted = isLink && (canToggle ? $("n-restricted").checked : wasRestricted);
        const allowed = restricted ? readAllowed(forcedUid) : [];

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
                    createdBy: user.uid,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                };
                if (restricted) data.allowedUids = allowed;
                batch.set(ref, data);
                if (restricted) {
                    batch.set(linkRef(ref.id), {
                        url,
                        allowedUids: allowed,
                        createdBy: user.uid,
                        updatedAt: serverTimestamp(),
                    });
                }
            } else {
                const changes = { label, parentId, restricted, updatedAt: serverTimestamp() };
                if ((node.parentId ?? null) !== parentId) changes.order = nextOrder(parentId);

                if (isLink) {
                    if (!wasRestricted && !restricted) {
                        changes.url = url;
                    } else if (!wasRestricted && restricted) {
                        changes.url = "";
                        changes.allowedUids = allowed;
                        batch.set(linkRef(node.id), {
                            url,
                            allowedUids: allowed,
                            createdBy: user.uid,
                            updatedAt: serverTimestamp(),
                        });
                    } else if (wasRestricted && !restricted) {
                        changes.url = url;
                        changes.allowedUids = deleteField();
                        batch.delete(linkRef(node.id));
                    } else {
                        changes.allowedUids = allowed;
                        batch.update(linkRef(node.id), {
                            url,
                            allowedUids: allowed,
                            updatedAt: serverTimestamp(),
                        });
                    }
                }
                batch.update(nodeRef(node.id), changes);
            }

            await batch.commit();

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

import {
    db,
    doc,
    collection,
    updateDoc,
    setDoc,
    deleteDoc,
    onSnapshot,
    serverTimestamp,
} from "./firebase.js";
import { arrayRemove, arrayUnion, deleteField, Timestamp } from "./firebase-extra.js";
import {
    el,
    ROLE_LABELS,
    ROLE_BADGES,
    randomToken,
    copyText,
    personName,
    formatDateTime,
    makeAvatar,
} from "./tools.js";

const $ = (id) => document.getElementById(id);
const ROLE_ORDER = { owner: 0, admin: 1, editor: 2, viewer: 3 };

const avatar = (info, uid) => makeAvatar(info, uid, 36);

export function initShare({ user, projectId, getProject, getRole, setLeaving }) {
    const projectRef = doc(db, "projects", projectId);
    const invitesCol = collection(db, "projects", projectId, "invites");

    let invites = [];
    let invitesUnsub = null;

    const errorBox = $("share-error");
    const infoBox = $("share-info");

    function fail(message) {
        infoBox.classList.add("d-none");
        errorBox.textContent = message;
        errorBox.classList.remove("d-none");
    }

    function info(message) {
        errorBox.classList.add("d-none");
        infoBox.textContent = message;
        infoBox.classList.remove("d-none");
    }

    function clearMessages() {
        errorBox.classList.add("d-none");
        infoBox.classList.add("d-none");
    }

    // withRoles : seul le propriétaire peut aussi effacer les rôles du membre retiré
    function removalChanges(uid, withRoles = false) {
        const changes = {
            [`members.${uid}`]: deleteField(),
            [`memberInfo.${uid}`]: deleteField(),
            memberUids: arrayRemove(uid),
            updatedAt: serverTimestamp(),
        };
        if (withRoles) changes[`memberRoles.${uid}`] = deleteField();
        return changes;
    }

    // ---------- Rôles du projet ----------
    const sortedRoles = () =>
        Object.entries(getProject().roles || {})
            .map(([id, r]) => ({ id, name: r.name || id }))
            .sort((a, b) => a.name.localeCompare(b.name, "fr"));

    function renderRoles() {
        const list = $("share-roles");
        if (!list) return;
        list.replaceChildren();
        const project = getProject();
        const roles = sortedRoles();
        if (!roles.length) {
            list.append(el("li", "list-group-item small text-body-secondary", "Aucun rôle pour l'instant."));
            return;
        }
        for (const r of roles) {
            const count = Object.values(project.memberRoles || {}).filter((l) => l.includes(r.id)).length;
            const li = el("li", "list-group-item d-flex align-items-center gap-2 flex-wrap");
            li.append(el("span", "me-auto", "🏷️ " + r.name), el("span", "small text-body-secondary", `${count} membre(s)`));

            const rename = el("button", "btn btn-outline-secondary btn-sm", "Renommer");
            rename.type = "button";
            rename.addEventListener("click", async () => {
                const name = (prompt("Nouveau nom du rôle :", r.name) || "").trim().slice(0, 30);
                if (!name || name === r.name) return;
                clearMessages();
                try {
                    await updateDoc(projectRef, { [`roles.${r.id}.name`]: name, updatedAt: serverTimestamp() });
                } catch (err) {
                    fail("Renommage impossible : " + err.message);
                }
            });

            const remove = el("button", "btn btn-outline-danger btn-sm", "Supprimer");
            remove.type = "button";
            remove.addEventListener("click", async () => {
                if (!confirm(`Supprimer le rôle « ${r.name} » ? Il sera retiré des membres et des restrictions qui l'utilisent.`)) return;
                clearMessages();
                const changes = { [`roles.${r.id}`]: deleteField(), updatedAt: serverTimestamp() };
                for (const [uid, list] of Object.entries(project.memberRoles || {})) {
                    if (list.includes(r.id)) changes[`memberRoles.${uid}`] = arrayRemove(r.id);
                }
                try {
                    await updateDoc(projectRef, changes);
                } catch (err) {
                    fail("Suppression impossible : " + err.message);
                }
            });
            li.append(rename, remove);
            list.append(li);
        }
    }

    $("form-role").addEventListener("submit", async (e) => {
        e.preventDefault();
        clearMessages();
        const name = $("role-name").value.trim().slice(0, 30);
        if (!name) return;
        const project = getProject();
        if (Object.keys(project.roles || {}).length >= 20) {
            fail("20 rôles au maximum.");
            return;
        }
        if (sortedRoles().some((r) => r.name.toLowerCase() === name.toLowerCase())) {
            fail("Ce rôle existe déjà.");
            return;
        }
        const id = "r" + randomToken(6).replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase();
        try {
            await updateDoc(projectRef, { [`roles.${id}`]: { name }, updatedAt: serverTimestamp() });
            e.target.reset();
        } catch (err) {
            fail("Création du rôle impossible : " + err.message);
        }
    });

    // ---------- Membres ----------
    function renderMembers() {
        const project = getProject();
        const isOwner = getRole() === "owner";
        const isManager = isOwner || getRole() === "admin"; // peut gérer rôles du projet et invitations
        const infos = project.memberInfo || {};
        const uids = [...(project.memberUids || [])];
        uids.sort(
            (a, b) =>
                (ROLE_ORDER[project.members?.[a]] ?? 3) - (ROLE_ORDER[project.members?.[b]] ?? 3) ||
                personName(infos[a], a).localeCompare(personName(infos[b], b), "fr")
        );

        const list = $("share-members");
        list.replaceChildren();

        for (const uid of uids) {
            const memberRole = project.members?.[uid] ?? "viewer";
            const li = el("li", "list-group-item d-flex align-items-center gap-3 flex-wrap");

            const text = el("div", "me-auto");
            const name = el("div", "fw-semibold", personName(infos[uid], uid) + (uid === user.uid ? " (vous)" : ""));
            text.append(name);
            if (infos[uid]?.email) text.append(el("div", "small text-body-secondary", infos[uid].email));

            li.append(avatar(infos[uid], uid), text);

            // Rôles du projet : pastilles à cocher pour le propriétaire, simple affichage pour les autres
            const allRoles = sortedRoles();
            const mine = project.memberRoles?.[uid] || [];
            if (allRoles.length && (isManager || mine.length)) {
                const chips = el("div", "d-flex flex-wrap gap-1 w-100 ps-5 ms-2");
                chips.style.order = "10";
                for (const r of allRoles) {
                    const has = mine.includes(r.id);
                    if (!isManager && !has) continue;
                    const chip = el("button", "btn btn-sm py-0 " + (has ? "btn-info" : "btn-outline-secondary"), r.name);
                    chip.type = "button";
                    chip.disabled = !isManager;
                    chip.title = isManager ? (has ? "Retirer ce rôle" : "Donner ce rôle") : "";
                    chip.addEventListener("click", async () => {
                        clearMessages();
                        try {
                            await updateDoc(projectRef, {
                                [`memberRoles.${uid}`]: has ? arrayRemove(r.id) : arrayUnion(r.id),
                                updatedAt: serverTimestamp(),
                            });
                        } catch (err) {
                            fail("Changement de rôle impossible : " + err.message);
                        }
                    });
                    chips.append(chip);
                }
                li.append(chips);
            }

            if (isOwner && memberRole !== "owner") {
                const select = el("select", "form-select form-select-sm w-auto");
                for (const r of ["admin", "editor", "viewer"]) {
                    const opt = el("option", "", ROLE_LABELS[r]);
                    opt.value = r;
                    select.append(opt);
                }
                select.value = memberRole;
                select.setAttribute("aria-label", "Rôle");
                select.addEventListener("change", async () => {
                    clearMessages();
                    try {
                        await updateDoc(projectRef, {
                            [`members.${uid}`]: select.value,
                            updatedAt: serverTimestamp(),
                        });
                    } catch (err) {
                        select.value = memberRole;
                        fail("Changement de rôle impossible : " + err.message);
                    }
                });

                const remove = el("button", "btn btn-outline-danger btn-sm", "Retirer");
                remove.type = "button";
                remove.addEventListener("click", async () => {
                    if (!confirm(`Retirer ${personName(infos[uid], uid)} du projet ? Son accès sera révoqué immédiatement.`)) return;
                    clearMessages();
                    try {
                        await updateDoc(projectRef, removalChanges(uid, true));
                    } catch (err) {
                        fail("Retrait impossible : " + err.message);
                    }
                });
                li.append(select, remove);
            } else {
                li.append(el("span", "badge " + (ROLE_BADGES[memberRole] || "text-bg-secondary"), ROLE_LABELS[memberRole] || memberRole));
            }
            list.append(li);
        }
    }

    // ---------- Invitations ----------
    function inviteUrl(token) {
        const u = new URL("join.html", location.href);
        u.search = new URLSearchParams({ p: projectId, t: token }).toString();
        return u.href;
    }

    function renderInvites() {
        const list = $("share-invites");
        list.replaceChildren();
        $("share-invites-empty").classList.toggle("d-none", invites.length > 0);

        const sorted = [...invites].sort(
            (a, b) =>
                (b.createdAt?.toMillis?.() ?? Number.MAX_SAFE_INTEGER) -
                (a.createdAt?.toMillis?.() ?? Number.MAX_SAFE_INTEGER)
        );

        for (const inv of sorted) {
            const expired = inv.expiresAt && inv.expiresAt.toMillis() < Date.now();
            const li = el("li", "list-group-item d-flex align-items-center gap-2 flex-wrap");

            const text = el("div", "me-auto");
            const top = el("div", "d-flex align-items-center gap-2");
            top.append(
                el("span", "badge " + (ROLE_BADGES[inv.role] || "text-bg-secondary"), ROLE_LABELS[inv.role] || inv.role)
            );
            if (expired) top.append(el("span", "badge text-bg-danger", "Expiré"));
            text.append(top);

            const who = inv.email ? `Réservé à ${inv.email}` : "Ouvert à toute personne ayant le lien";
            const until = inv.expiresAt
                ? expired ? "expiré le " + formatDateTime(inv.expiresAt) : "expire le " + formatDateTime(inv.expiresAt)
                : "sans expiration";
            text.append(el("div", "small text-body-secondary mt-1", `${who} · ${until}`));

            const copy = el("button", "btn btn-outline-primary btn-sm", "Copier le lien");
            copy.type = "button";
            copy.disabled = !!expired;
            copy.addEventListener("click", async () => {
                const ok = await copyText(inviteUrl(inv.id));
                if (ok) info("Lien copié dans le presse-papiers.");
                else prompt("Copiez ce lien :", inviteUrl(inv.id));
            });

            const revoke = el("button", "btn btn-outline-danger btn-sm", "Révoquer");
            revoke.type = "button";
            revoke.addEventListener("click", async () => {
                if (!confirm("Révoquer ce lien d'invitation ? Il ne fonctionnera plus (les personnes déjà entrées restent membres).")) return;
                clearMessages();
                try {
                    await deleteDoc(doc(invitesCol, inv.id));
                } catch (err) {
                    fail("Révocation impossible : " + err.message);
                }
            });

            li.append(text, copy, revoke);
            list.append(li);
        }
    }

    // Option « Administrateur » (propriétaire seulement) et rôles du projet attribués à l'arrivée
    function renderInviteForm(isOwner) {
        const select = $("invite-role");
        const hasAdmin = [...select.options].some((o) => o.value === "admin");
        if (isOwner && !hasAdmin) {
            const opt = el("option", "", ROLE_LABELS.admin);
            opt.value = "admin";
            select.prepend(opt);
            select.value = "editor";
        }
        const box = $("invite-roles");
        const checked = new Set([...box.querySelectorAll("input:checked")].map((i) => i.value));
        box.replaceChildren();
        const roles = sortedRoles();
        $("invite-roles-group").classList.toggle("d-none", roles.length === 0);
        for (const r of roles) {
            const wrap = el("div", "form-check form-check-inline");
            const input = el("input", "form-check-input");
            input.type = "checkbox";
            input.value = r.id;
            input.id = "invite-role-" + r.id;
            input.checked = checked.has(r.id);
            const label = el("label", "form-check-label small", r.name);
            label.htmlFor = input.id;
            wrap.append(input, label);
            box.append(wrap);
        }
    }

    $("form-invite").addEventListener("submit", async (e) => {
        e.preventDefault();
        clearMessages();

        const project = getProject();
        const role = $("invite-role").value;
        const days = Number($("invite-expiry").value);
        const email = $("invite-email").value.trim().toLowerCase();
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
            fail("Adresse e-mail invalide.");
            return;
        }

        const token = randomToken();
        const btn = $("btn-create-invite");
        btn.disabled = true;
        try {
            await setDoc(doc(invitesCol, token), {
                role,
                projectRoles: [...$("invite-roles").querySelectorAll("input:checked")].map((i) => i.value),
                email: email || null,
                expiresAt: days ? Timestamp.fromMillis(Date.now() + days * 86400000) : null,
                projectName: project.name,
                createdBy: user.uid,
                createdAt: serverTimestamp(),
            });
            e.target.reset();
            const ok = await copyText(inviteUrl(token));
            info(ok ? "Lien créé et copié dans le presse-papiers." : "Lien créé : utilisez « Copier le lien » dans la liste.");
        } catch (err) {
            fail("Création du lien impossible : " + err.message);
        } finally {
            btn.disabled = false;
        }
    });

    // ---------- Quitter le projet ----------
    $("btn-leave").addEventListener("click", async () => {
        if (!confirm("Quitter ce projet ? Vous perdrez l'accès tant qu'on ne vous réinvite pas.")) return;
        clearMessages();
        setLeaving(true);
        try {
            await updateDoc(projectRef, removalChanges(user.uid));
            location.replace("app.html");
        } catch (err) {
            setLeaving(false);
            fail("Impossible de quitter le projet : " + err.message);
        }
    });

    // ---------- Mise à jour de l'affichage ----------
    function refresh() {
        const project = getProject();
        if (!project) return;
        const isOwner = getRole() === "owner";
        const isManager = isOwner || getRole() === "admin";

        $("share-owner-section").classList.toggle("d-none", !isManager);
        $("share-leave-section").classList.toggle("d-none", isOwner);
        $("btn-share").textContent = isManager ? "Membres et partage" : "Membres";
        renderInviteForm(isOwner);

        if (isManager && !invitesUnsub) {
            invitesUnsub = onSnapshot(
                invitesCol,
                (snap) => {
                    invites = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
                    renderInvites();
                },
                (err) => console.warn("Lecture des invitations impossible :", err)
            );
        }

        renderMembers();
        renderRoles();
        renderInvites();
    }

    return { refresh };
}

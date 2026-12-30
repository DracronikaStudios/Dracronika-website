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
import { arrayRemove, deleteField, Timestamp } from "./firebase-extra.js";
import {
    el,
    ROLE_LABELS,
    ROLE_BADGES,
    randomToken,
    copyText,
    personName,
    formatDateTime,
} from "./tools.js";

const $ = (id) => document.getElementById(id);
const ROLE_ORDER = { owner: 0, editor: 1, viewer: 2 };

function avatar(info, uid) {
    if (info?.photoURL) {
        const img = el("img", "rounded-circle");
        img.src = info.photoURL;
        img.width = 36;
        img.height = 36;
        img.alt = "";
        img.referrerPolicy = "no-referrer";
        return img;
    }
    const letter = personName(info, uid).trim().charAt(0).toUpperCase() || "?";
    return el("div", "avatar-fallback rounded-circle", letter);
}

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

    function removalChanges(uid) {
        return {
            [`members.${uid}`]: deleteField(),
            [`memberInfo.${uid}`]: deleteField(),
            memberUids: arrayRemove(uid),
            updatedAt: serverTimestamp(),
        };
    }

    // ---------- Membres ----------
    function renderMembers() {
        const project = getProject();
        const isOwner = getRole() === "owner";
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

            if (isOwner && memberRole !== "owner") {
                const select = el("select", "form-select form-select-sm w-auto");
                for (const r of ["editor", "viewer"]) {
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
                        await updateDoc(projectRef, removalChanges(uid));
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

        $("share-owner-section").classList.toggle("d-none", !isOwner);
        $("share-leave-section").classList.toggle("d-none", isOwner);
        $("btn-share").textContent = isOwner ? "Membres et partage" : "Membres";

        if (isOwner && !invitesUnsub) {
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
        renderInvites();
    }

    return { refresh };
}

import {
    auth,
    db,
    onAuthStateChanged,
    signOut,
    collection,
    doc,
    addDoc,
    setDoc,
    deleteDoc,
    getDocs,
    onSnapshot,
    query,
    where,
    serverTimestamp,
} from "./firebase.js";
import { commitBatches, userInfo, normalizeDiscordInvite, el } from "./tools.js";
import { startSession } from "./session.js";

const $ = (id) => document.getElementById(id);
const projectsEl = $("projects");
const emptyEl = $("empty");
const pageError = $("page-error");

let started = false;

onAuthStateChanged(auth, (user) => {
    if (!user) {
        location.replace("index.html");
        return;
    }
    if (!started) {
        started = true;
        start(user);
    }
});

function showError(message) {
    pageError.textContent = message;
    pageError.classList.remove("d-none");
}

// N'accepte que les URL http(s) (évite les liens "javascript:").
function safeUrl(value) {
    try {
        const u = new URL(value);
        return ["http:", "https:"].includes(u.protocol) ? u.href : null;
    } catch {
        return null;
    }
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

const ROLE_LABELS = { owner: "Propriétaire", admin: "Administrateur", editor: "Éditeur", viewer: "Lecteur" };
const ROLE_BADGES = { owner: "text-bg-warning", admin: "text-bg-danger", editor: "text-bg-info", viewer: "text-bg-secondary" };

async function start(user) {
    // Accès autorisé ? + affichage de l'utilisateur (pseudo, avatar) dans la barre de navigation
    const session = await startSession(user);
    if (!session) return;
    $("btn-logout").addEventListener("click", () => signOut(auth));

    loadInvitations(user);

    // Fiche utilisateur (servira à afficher les noms des membres d'un projet partagé)
    try {
        await setDoc(
            doc(db, "users", user.uid),
            {
                displayName: user.displayName || "",
                email: user.email || "",
                photoURL: user.photoURL || "",
                lastLogin: serverTimestamp(),
            },
            { merge: true }
        );
    } catch (err) {
        console.warn("Impossible d'enregistrer la fiche utilisateur :", err);
    }

    // Liste en direct des projets dont je suis membre
    const q = query(collection(db, "projects"), where("memberUids", "array-contains", user.uid));
    onSnapshot(
        q,
        (snap) => render(snap, user),
        (err) => showError("Impossible de charger les projets : " + err.message)
    );

    // Création d'un projet
    const modalEl = $("modal-project");
    $("form-project").addEventListener("submit", async (e) => {
        e.preventDefault();
        pageError.classList.add("d-none");

        const name = $("p-name").value.trim();
        const description = $("p-desc").value.trim();
        const rawUrl = $("p-url").value.trim();
        const siteUrl = rawUrl ? safeUrl(rawUrl) : "";

        const discordInvite = normalizeDiscordInvite($("p-discord").value);

        if (!name) return;
        if (siteUrl === null) {
            showError("L'URL du site doit commencer par http:// ou https://");
            return;
        }
        if (discordInvite === null) {
            showError("Lien d'invitation Discord invalide (exemple : https://discord.gg/abc123).");
            return;
        }

        const btn = $("btn-create");
        btn.disabled = true;
        try {
            await addDoc(collection(db, "projects"), {
                name,
                description,
                siteUrl,
                discordInvite,
                ownerUid: user.uid,
                members: { [user.uid]: "owner" },
                memberInfo: { [user.uid]: userInfo(user) },
                memberUids: [user.uid],
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
            });
            e.target.reset();
            bootstrap.Modal.getOrCreateInstance(modalEl).hide();
        } catch (err) {
            showError("Création impossible : " + err.message);
        } finally {
            btn.disabled = false;
        }
    });
}

function render(snap, user) {
    projectsEl.replaceChildren();
    emptyEl.classList.toggle("d-none", !snap.empty);

    const projects = snap.docs.map((d) => ({
        id: d.id,
        ...d.data({ serverTimestamps: "estimate" }),
    }));
    projects.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));

    for (const p of projects) {
        const role = p.members?.[user.uid] ?? "viewer";

        const col = el("div", "col-12 col-md-6 col-lg-4");
        const card = el("div", "card h-100 project-card");
        const body = el("div", "card-body d-flex flex-column");

        const head = el("div", "d-flex justify-content-between align-items-start gap-2 mb-2");
        head.append(
            el("h2", "h5 mb-0", p.name),
            el("span", "badge " + (ROLE_BADGES[role] || "text-bg-secondary"), ROLE_LABELS[role] || role)
        );
        body.append(head);

        if (p.description) body.append(el("p", "text-body-secondary small project-desc", p.description));

        const url = p.siteUrl ? safeUrl(p.siteUrl) : null;
        if (url) {
            const a = el("a", "small mb-3 text-truncate", url);
            a.href = url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            body.append(a);
        }

        const actions = el("div", "mt-auto d-flex gap-2 pt-2");
        const open = el("a", "btn btn-outline-primary btn-sm", "Ouvrir");
        open.href = "project.html?id=" + encodeURIComponent(p.id);
        actions.append(open);

        if (role === "owner") {
            const del = el("button", "btn btn-outline-danger btn-sm ms-auto", "Supprimer");
            del.type = "button";
            del.addEventListener("click", async () => {
                if (!confirm(`Supprimer définitivement le projet « ${p.name} » ?`)) return;
                try {
                    // Firestore ne supprime pas les sous-collections en cascade :
                    // on supprime d'abord les nœuds de l'arbre, puis le projet.
                    for (const sub of ["links", "nodes", "invites", "joins", "discordFiles"]) {
                        const snap = await getDocs(collection(db, "projects", p.id, sub));
                        await commitBatches(snap.docs.map((d) => (batch) => batch.delete(d.ref)));
                    }
                    await deleteDoc(doc(db, "projects", p.id));
                } catch (err) {
                    showError("Suppression impossible : " + err.message);
                }
            });
            actions.append(del);
        }

        body.append(actions);
        card.append(body);
        col.append(card);
        projectsEl.append(col);
    }
}

// Invitations déposées dans ma boîte par un administrateur de projet : un clic pour rejoindre
async function loadInvitations(user) {
    const box = $("invitations");
    try {
        const snap = await getDocs(collection(db, "inbox", user.uid, "items"));
        box.replaceChildren();
        box.classList.toggle("d-none", snap.empty);
        if (snap.empty) return;
        box.append(el("h2", "h6 mb-2", "Invitations à rejoindre un projet"));
        for (const d of snap.docs) {
            const inv = d.data();
            const row = el("div", "alert alert-info d-flex align-items-center gap-2 flex-wrap mb-2");
            row.append(
                el(
                    "span",
                    "me-auto",
                    `${inv.invitedByName || "Quelqu'un"} vous invite à rejoindre « ${inv.projectName} » (${ROLE_LABELS[inv.role] || inv.role}).`
                )
            );
            const accept = el("a", "btn btn-primary btn-sm", "Rejoindre");
            accept.href = `join.html?p=${encodeURIComponent(d.id)}&t=${encodeURIComponent(inv.token)}`;
            const ignore = el("button", "btn btn-outline-secondary btn-sm", "Ignorer");
            ignore.type = "button";
            ignore.addEventListener("click", async () => {
                await deleteDoc(d.ref).catch(() => {});
                loadInvitations(user);
            });
            row.append(accept, ignore);
            box.append(row);
        }
    } catch (err) {
        console.warn("Invitations illisibles :", err.message);
    }
}

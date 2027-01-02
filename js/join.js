import {
    auth,
    db,
    onAuthStateChanged,
    signOut,
    doc,
    deleteDoc,
    writeBatch,
    serverTimestamp,
} from "./firebase.js";
import { getDoc, arrayUnion } from "./firebase-extra.js";
import { ROLE_LABELS, userInfo } from "./tools.js";
import { startSession } from "./session.js";

const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(location.search);
const projectId = params.get("p");
const token = params.get("t");

function show(message, kind = "danger") {
    const box = $("message");
    box.className = `alert alert-${kind}`;
    box.textContent = message;
    $("loading").classList.add("d-none");
}

function maskEmail(email) {
    const [name = "", domain = ""] = String(email).split("@");
    return `${name.charAt(0)}***@${domain}`;
}

let started = false;

onAuthStateChanged(auth, (user) => {
    if (!user) {
        // On renvoie vers la connexion, qui nous ramènera ici ensuite.
        const next = "join.html" + location.search;
        location.replace("index.html?next=" + encodeURIComponent(next));
        return;
    }
    if (!started) {
        started = true;
        start(user);
    }
});

async function start(user) {
    // Le compte doit avoir été autorisé par l'administrateur avant de pouvoir rejoindre un projet
    if (!(await startSession(user))) return;
    if (!projectId || !token) {
        show("Lien d'invitation incomplet.");
        return;
    }

    const projectRef = doc(db, "projects", projectId);
    const inviteRef = doc(db, "projects", projectId, "invites", token);

    // Déjà membre ? (la lecture du projet n'est autorisée qu'aux membres)
    try {
        const existing = await getDoc(projectRef);
        if (existing.exists()) {
            location.replace("project.html?id=" + encodeURIComponent(projectId));
            return;
        }
    } catch {
        /* accès refusé : pas encore membre, on continue */
    }

    let invite;
    try {
        const snap = await getDoc(inviteRef);
        if (!snap.exists()) {
            show("Cette invitation n'existe pas ou a été révoquée.");
            return;
        }
        invite = snap.data();
    } catch (err) {
        show("Impossible de lire l'invitation : " + err.message);
        return;
    }

    if (invite.expiresAt && invite.expiresAt.toMillis() < Date.now()) {
        show("Cette invitation a expiré. Demandez-en une nouvelle au propriétaire du projet.");
        return;
    }

    if (invite.email && invite.email !== (user.email || "").toLowerCase()) {
        show(
            `Cette invitation est réservée à l'adresse ${maskEmail(invite.email)}. ` +
                `Vous êtes connecté avec ${user.email}.`,
            "warning"
        );
        const switchBtn = $("btn-switch");
        switchBtn.classList.remove("d-none");
        switchBtn.addEventListener("click", async () => {
            await signOut(auth);
            location.reload();
        });
        return;
    }

    $("loading").classList.add("d-none");
    $("project-name").textContent = invite.projectName || "un projet";
    $("project-role").textContent = ROLE_LABELS[invite.role] || invite.role;
    $("ready").classList.remove("d-none");

    $("btn-join").addEventListener("click", async () => {
        const btn = $("btn-join");
        btn.disabled = true;
        try {
            const batch = writeBatch(db);
            // 1. On présente le jeton d'invitation (vérifié par les règles de sécurité)
            batch.set(doc(db, "projects", projectId, "joins", user.uid), {
                token,
                createdAt: serverTimestamp(),
            });
            // 2. On s'ajoute au projet avec le rôle prévu par l'invitation
            const changes = {
                [`members.${user.uid}`]: invite.role,
                [`memberInfo.${user.uid}`]: userInfo(user),
                memberUids: arrayUnion(user.uid),
                updatedAt: serverTimestamp(),
            };
            // Rôles du projet prévus par l'invitation (Artiste, Musicien…)
            if (Array.isArray(invite.projectRoles) && invite.projectRoles.length) {
                changes[`memberRoles.${user.uid}`] = invite.projectRoles;
            }
            batch.update(projectRef, changes);
            await batch.commit();
            // L'invitation directe éventuelle n'a plus lieu d'être dans ma boîte de réception
            await deleteDoc(doc(db, "inbox", user.uid, "items", projectId)).catch(() => {});
            location.replace("project.html?id=" + encodeURIComponent(projectId));
        } catch (err) {
            btn.disabled = false;
            $("ready").classList.add("d-none");
            show(
                "Invitation refusée (expirée, révoquée ou réservée à une autre adresse). Détail : " + err.message
            );
        }
    });
}

// Démarrage commun des pages connectées :
//  - vérifie que le compte a été autorisé par l'administrateur (demande d'accès) ;
//  - charge le profil (pseudo, avatar) et remplit la barre de navigation.
import { db, doc, setDoc, serverTimestamp } from "./firebase.js";
import { getDoc } from "./firebase-extra.js";
import { setCachedProfile, effectiveInfo, makeAvatar } from "./tools.js";

// Compte administrateur du site (les règles Firestore vérifient la même adresse côté serveur).
export const ADMIN_EMAIL = "magic.evil75@gmail.com";

export const isAdminUser = (user) => (user.email || "").toLowerCase() === ADMIN_EMAIL;

function redirectToAccess(status) {
    const page = location.pathname.split("/").pop() || "app.html";
    const next = page.endsWith(".html") && page !== "index.html" ? page + location.search : "";
    const params = new URLSearchParams({ access: status });
    if (next) params.set("next", next);
    location.replace("index.html?" + params.toString());
}

export function renderNavbar(user, info, admin) {
    const nameEl = document.getElementById("user-name");
    if (nameEl) nameEl.textContent = info.name || info.email;

    const avatarEl = document.getElementById("user-avatar");
    if (avatarEl) avatarEl.replaceChildren(makeAvatar(info, user.uid, 32));

    const chip = document.getElementById("user-chip");
    if (chip) {
        const text = `Connecté en tant que ${info.name || "—"} (${info.email})`;
        chip.title = text;
        chip.setAttribute("aria-label", text + " — modifier mon profil");
        if (window.bootstrap?.Tooltip) {
            chip.removeAttribute("title");
            new window.bootstrap.Tooltip(chip, { title: text, placement: "bottom" });
        }
    }

    document.getElementById("admin-link")?.classList.toggle("d-none", !admin);
}

// Renvoie { profile, info, isAdmin } ou null si la personne est redirigée (accès non accordé).
export async function startSession(user) {
    const admin = isAdminUser(user);

    if (!admin) {
        const ref = doc(db, "accessRequests", user.uid);
        let status;
        try {
            const snap = await getDoc(ref);
            if (snap.exists()) {
                status = snap.data().status;
            } else {
                await setDoc(ref, {
                    email: user.email || "",
                    name: user.displayName || "",
                    photoURL: user.photoURL || "",
                    status: "pending",
                    requestedAt: serverTimestamp(),
                });
                status = "pending";
            }
        } catch (err) {
            console.error("Vérification de l'accès impossible :", err);
            status = "error";
        }
        if (status !== "approved") {
            redirectToAccess(status);
            return null;
        }
    }

    let profile = {};
    try {
        const snap = await getDoc(doc(db, "users", user.uid));
        if (snap.exists()) profile = snap.data();
    } catch (err) {
        console.warn("Profil illisible :", err);
    }
    setCachedProfile(profile);

    const info = effectiveInfo(user, profile);
    renderNavbar(user, info, admin);
    // Fenêtre de profil (import différé : profil-ui dépend lui-même de ce fichier)
    if (admin) import("./admin-ui.js").then((m) => m.initAdminModal(user)).catch((err) => console.warn("Administration :", err));
    import("./profile-ui.js").then((m) => m.initProfileModal(user, profile)).catch((err) => console.warn("Profil :", err));
    return { profile, info, isAdmin: admin };
}

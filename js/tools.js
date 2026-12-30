import { db, writeBatch } from "./firebase.js";

// N'accepte que les URL http(s) (évite les liens "javascript:").
export function safeUrl(value) {
    try {
        const u = new URL(value);
        return ["http:", "https:"].includes(u.protocol) ? u.href : null;
    } catch {
        return null;
    }
}

// Crée un élément DOM avec une classe et un texte (textContent : pas d'injection HTML).
export function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export const ROLE_LABELS = { owner: "Propriétaire", editor: "Éditeur", viewer: "Lecteur" };
export const ROLE_BADGES = {
    owner: "text-bg-warning",
    editor: "text-bg-info",
    viewer: "text-bg-secondary",
};

// Exécute une liste d'opérations (batch) => void par paquets.
// Paquets de 20 : les règles de sécurité font des get() par écriture, et Firestore
// limite ces appels par lot.
export async function commitBatches(ops, size = 20) {
    for (let i = 0; i < ops.length; i += size) {
        const batch = writeBatch(db);
        ops.slice(i, i + size).forEach((op) => op(batch));
        await batch.commit();
    }
}

// Informations publiques d'un utilisateur, copiées dans le projet (memberInfo)
// pour afficher les noms des membres sans exposer la collection "users".
export function userInfo(user) {
    return {
        name: user.displayName || "",
        email: user.email || "",
        photoURL: user.photoURL || "",
    };
}

export function personName(info, uid) {
    return info?.name || info?.email || "Membre " + String(uid).slice(0, 6);
}

// Jeton aléatoire (192 bits) en base64url, utilisé comme identifiant secret d'invitation.
export function randomToken(bytes = 24) {
    const a = new Uint8Array(bytes);
    crypto.getRandomValues(a);
    return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

export function formatDateTime(ts) {
    return ts?.toDate
        ? ts.toDate().toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })
        : "";
}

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

export const ROLE_LABELS = { owner: "Propriétaire", admin: "Administrateur", editor: "Éditeur", viewer: "Lecteur" };
export const ROLE_BADGES = {
    owner: "text-bg-warning",
    admin: "text-bg-danger",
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

// ---------- Profil et avatars ----------
export const AVATAR_EMOJIS = [
    "🐉", "🔥", "⚔️", "🛡️", "🏹", "🧙", "🦊", "🐺", "🦉", "🐱", "🐸", "🦄",
    "🎨", "🎵", "🎮", "💻", "📚", "🌙", "⭐", "🍀", "💎", "🚀", "🌊", "🍄",
];
export const AVATAR_COLORS = [
    "#e74c3c", "#e67e22", "#f1c40f", "#2ecc71", "#1abc9c", "#3498db",
    "#6c5ce7", "#9b59b6", "#e84393", "#95a5a6", "#34495e", "#8d6e63",
];

// Profil de la personne connectée (users/{uid}), renseigné au démarrage de chaque page.
let cachedProfile = null;
export function setCachedProfile(profile) {
    cachedProfile = profile || {};
}

// Nom et avatar effectivement affichés : pseudo choisi sinon nom du compte Google ;
// photo du compte Google sinon avatar (emoji sur fond coloré).
export function effectiveInfo(user, profile = cachedProfile) {
    const preset = profile?.avatarMode === "preset";
    const info = {
        name: String(profile?.nickname || user.displayName || "").trim().slice(0, 100),
        email: user.email || "",
        photoURL: preset ? "" : user.photoURL || "",
    };
    if (preset) {
        info.emoji = String(profile.emoji || "").slice(0, 8);
        info.color = /^#[0-9a-fA-F]{6}$/.test(profile.color || "") ? profile.color : "#6c757d";
    }
    return info;
}

// Informations publiques d'un utilisateur, copiées dans le projet (memberInfo)
// pour afficher les noms des membres sans exposer la collection "users".
export function userInfo(user, profile = cachedProfile) {
    return effectiveInfo(user, profile);
}

// Pastille d'avatar : photo, sinon emoji sur fond coloré, sinon initiale.
export function makeAvatar(info, uid = "", size = 36) {
    if (info?.photoURL) {
        const img = el("img", "rounded-circle");
        img.src = info.photoURL;
        img.width = size;
        img.height = size;
        img.alt = "";
        img.referrerPolicy = "no-referrer";
        return img;
    }
    const letter = personName(info, uid).trim().charAt(0).toUpperCase() || "?";
    const badge = el("div", "avatar-fallback rounded-circle", info?.emoji || letter);
    badge.style.width = badge.style.height = size + "px";
    badge.style.fontSize = Math.round(size * (info?.emoji ? 0.55 : 0.45)) + "px";
    if (info?.color) {
        badge.style.background = info.color;
        badge.style.color = "#fff";
    }
    return badge;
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

// Normalise un lien d'invitation Discord. "" = aucun, null = invalide.
export function normalizeDiscordInvite(value) {
    let v = String(value || "").trim();
    if (!v) return "";
    if (!/^https?:\/\//i.test(v)) v = "https://" + v;
    try {
        const u = new URL(v);
        const host = u.hostname.replace(/^www\./, "").toLowerCase();
        let code = null;
        if (host === "discord.gg") code = u.pathname.slice(1);
        else if (["discord.com", "discordapp.com"].includes(host) && u.pathname.startsWith("/invite/")) {
            code = u.pathname.slice("/invite/".length);
        }
        if (!code || !/^[A-Za-z0-9-]{2,40}$/.test(code)) return null;
        return host === "discord.gg" ? `https://discord.gg/${code}` : `https://discord.com/invite/${code}`;
    } catch {
        return null;
    }
}

export function formatDateTime(ts) {
    return ts?.toDate
        ? ts.toDate().toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })
        : "";
}

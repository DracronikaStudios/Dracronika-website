// Carte « Discord » de la page projet : liaison du compte, invitation au serveur,
// et liste des fichiers postés sur le serveur (alimentée par le bot Dracronibot).
import {
    db,
    doc,
    collection,
    query,
    onSnapshot,
    setDoc,
    deleteDoc,
    serverTimestamp,
} from "./firebase.js";
import { orderBy, limit, Timestamp } from "./firebase-extra.js";
import { el, safeUrl, formatDateTime } from "./tools.js";

const $ = (id) => document.getElementById(id);
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sans 0/O/1/I pour éviter les confusions
const CODE_MINUTES = 10;

function newCode() {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

function button(text, className, onClick) {
    const b = el("button", className, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
}

function anchor(text, className, href) {
    const a = el("a", className, text);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
}

export function initDiscord({ user, projectId, getProject, getRole }) {
    const card = $("discord-card");
    const body = $("discord-body");

    let link; // undefined = chargement, null = non lié
    let access; // undefined = chargement, null = aucune donnée
    let files = [];
    let filesUnsub = null;
    let filesKey = null;
    let pending = null; // { code, timer }
    let notice = "";
    let filter = "";

    const linkRef = doc(db, "discordLinks", user.uid);
    const accessRef = doc(db, "discordAccess", user.uid);

    onSnapshot(
        linkRef,
        (snap) => {
            link = snap.exists() ? snap.data() : null;
            if (link) clearPending();
            render();
        },
        (err) => {
            console.warn("discordLinks illisible :", err.code);
            link = null;
            render();
        }
    );
    onSnapshot(
        accessRef,
        (snap) => {
            access = snap.exists() ? snap.data() : null;
            render();
        },
        (err) => {
            console.warn("discordAccess illisible :", err.code);
            access = null;
            render();
        }
    );

    function clearPending() {
        if (pending?.timer) clearTimeout(pending.timer);
        pending = null;
    }

    function setNotice(text) {
        notice = text;
        render();
    }

    async function createCode() {
        setNotice("");
        for (let attempt = 0; attempt < 3; attempt++) {
            const code = newCode();
            try {
                await setDoc(doc(db, "discordLinkCodes", code), {
                    uid: user.uid,
                    createdAt: serverTimestamp(),
                    expiresAt: Timestamp.fromMillis(Date.now() + CODE_MINUTES * 60 * 1000),
                });
                clearPending();
                pending = {
                    code,
                    timer: setTimeout(() => {
                        pending = null;
                        render();
                    }, CODE_MINUTES * 60 * 1000),
                };
                render();
                return;
            } catch (err) {
                if (err.code !== "permission-denied") {
                    setNotice("Impossible de générer le code : " + err.message);
                    return;
                }
                // code déjà pris (collision très improbable) : on réessaie avec un autre
            }
        }
        setNotice("Impossible de générer un code, réessayez.");
    }

    async function requestSync() {
        try {
            await setDoc(doc(db, "discordSync", user.uid), { requestedAt: serverTimestamp() });
            setNotice("Vérification demandée : la mise à jour peut prendre quelques secondes.");
        } catch (err) {
            setNotice("Demande impossible : " + err.message);
        }
    }

    async function unlink() {
        if (!confirm("Délier votre compte Discord de votre compte Dracronika ?")) return;
        try {
            await deleteDoc(linkRef);
        } catch (err) {
            setNotice("Impossible de délier : " + err.message);
        }
    }

    // ---------- Fichiers du serveur ----------
    function syncFiles(shouldRead, guildId) {
        const key = shouldRead ? guildId : null;
        if (key === filesKey) return;
        if (filesUnsub) filesUnsub();
        filesUnsub = null;
        filesKey = key;
        files = [];
        if (!key) return;

        const q = query(
            collection(db, "projects", projectId, "discordFiles"),
            orderBy("createdAt", "desc"),
            limit(100)
        );
        filesUnsub = onSnapshot(
            q,
            (snap) => {
                files = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
                renderFiles();
            },
            (err) => {
                console.warn("Fichiers Discord illisibles :", err.code);
                files = [];
                renderFiles();
            }
        );
    }

    function renderFiles() {
        const list = $("discord-files");
        if (!list) return;
        list.replaceChildren();

        const needle = filter.trim().toLowerCase();
        const shown = files.filter((f) => {
            if (!needle) return true;
            const hay = [
                f.channelName,
                f.authorName,
                f.snippet,
                ...(f.attachments || []).map((a) => a.name),
            ]
                .join(" ")
                .toLowerCase();
            return hay.includes(needle);
        });

        $("discord-files-empty").classList.toggle("d-none", shown.length > 0);
        $("discord-files-empty").textContent = files.length
            ? "Aucun fichier ne correspond à la recherche."
            : "Aucun fichier indexé pour l'instant. Les fichiers postés dans les salons publics du serveur apparaîtront ici.";

        const guildId = getProject()?.discordGuildId;
        for (const f of shown) {
            const li = el("li", "list-group-item d-flex flex-wrap align-items-center gap-2");

            const names = (f.attachments || []).map((a) => a.name);
            const text = el("div", "me-auto");
            const title = names.slice(0, 3).join(", ") + (names.length > 3 ? ` (+${names.length - 3})` : "");
            text.append(el("div", "fw-semibold text-break", "📎 " + title));
            const meta = `#${f.channelName || "?"} · ${f.authorName || "?"} · ${formatDateTime(f.createdAt)}`;
            text.append(el("div", "small text-body-secondary", meta));
            if (f.snippet) text.append(el("div", "small text-body-secondary fst-italic text-truncate", "« " + f.snippet + " »"));
            li.append(text);

            if (/^\d+$/.test(String(f.channelId)) && /^\d+$/.test(String(f.messageId)) && /^\d+$/.test(String(guildId))) {
                li.append(
                    anchor(
                        "Voir le message ↗",
                        "btn btn-outline-primary btn-sm",
                        `https://discord.com/channels/${guildId}/${f.channelId}/${f.messageId}`
                    )
                );
            }
            list.append(li);
        }
    }

    // ---------- Affichage ----------
    function section(title, ...children) {
        const wrap = el("div", "mb-3");
        wrap.append(el("div", "fw-semibold mb-1", title), ...children);
        return wrap;
    }

    function render() {
        const project = getProject();
        const invite = project?.discordInvite ? safeUrl(project.discordInvite) : null;
        card.classList.toggle("d-none", !invite);
        if (!invite) {
            syncFiles(false);
            return;
        }
        if (link === undefined || access === undefined) return;

        $("discord-guild").textContent = project.discordGuildName || "";
        $("discord-guild").classList.toggle("d-none", !project.discordGuildName);

        const isOwner = getRole() === "owner";
        const inGuild = !!project.discordGuildId && (access?.guilds || []).includes(project.discordGuildId);
        syncFiles(inGuild && project.discordStatus === "ok", project.discordGuildId);

        body.replaceChildren();
        if (notice) body.append(el("div", "alert alert-info py-2", notice));

        // 1. Invitation invalide
        if (project.discordStatus === "invite_invalid") {
            body.append(
                el(
                    "div",
                    "alert alert-warning mb-0",
                    isOwner
                        ? "L'invitation Discord de ce projet est invalide ou a expiré. Modifiez-la avec « Modifier les infos »."
                        : "L'invitation Discord de ce projet n'est plus valable. Prévenez le propriétaire du projet."
                )
            );
            return;
        }

        // 2. Le bot n'a pas encore traité ce projet
        if (!project.discordStatus) {
            body.append(
                el(
                    "p",
                    "text-body-secondary mb-0",
                    "Connexion au serveur Discord en cours… Si cela dure, le bot Dracronibot n'est probablement pas en ligne."
                )
            );
            return;
        }

        // 3. Le bot n'est pas sur le serveur
        if (project.discordStatus === "bot_absent") {
            const box = el("div", "alert alert-warning mb-0");
            box.append(
                el(
                    "div",
                    "mb-2",
                    "Le bot Dracronibot n'est pas encore sur ce serveur Discord : la liaison de compte et la liste des fichiers sont indisponibles."
                )
            );
            const botUrl = project.discordBotInviteUrl ? safeUrl(project.discordBotInviteUrl) : null;
            if (isOwner && botUrl) box.append(anchor("Ajouter le bot au serveur ↗", "btn btn-warning btn-sm", botUrl));
            else if (!isOwner) box.append(el("div", "small", "Demandez au propriétaire du projet (ou à un administrateur du serveur) de l'ajouter."));
            body.append(box);
            return;
        }

        // 4. Compte non lié
        if (!link) {
            body.append(
                el(
                    "p",
                    "text-body-secondary",
                    "Liez votre compte Discord pour retrouver ici les fichiers du serveur du projet."
                )
            );
            body.append(
                section(
                    "Étape 1 : rejoindre le serveur (si ce n'est pas déjà fait)",
                    el(
                        "p",
                        "small text-body-secondary mb-2",
                        "La commande de liaison n'existe que sur les serveurs où le bot est présent."
                    ),
                    anchor("Rejoindre le serveur Discord ↗", "btn btn-outline-primary btn-sm", invite)
                )
            );

            const step2 = section("Étape 2 : lier votre compte");
            if (pending) {
                step2.append(
                    el("p", "small mb-2", "Dans Discord, sur le serveur du projet, tapez cette commande :"),
                    el("code", "d-inline-block fs-5 px-2 py-1 bg-body-secondary rounded user-select-all", `/lier code:${pending.code}`)
                );
                const actions = el("div", "d-flex gap-2 mt-2 align-items-center flex-wrap");
                actions.append(
                    button("Copier le code", "btn btn-outline-secondary btn-sm", async () => {
                        try {
                            await navigator.clipboard.writeText(pending.code);
                            setNotice("Code copié.");
                        } catch {
                            setNotice("Copie impossible : sélectionnez le code à la main.");
                        }
                    }),
                    el("span", "small text-body-secondary", `Valable ${CODE_MINUTES} minutes. En attente de la liaison…`)
                );
                step2.append(actions);
            } else {
                step2.append(button("Générer un code de liaison", "btn btn-primary btn-sm", createCode));
            }
            body.append(step2);
            return;
        }

        // 5. Compte lié
        const who = link.displayName || link.username || "compte Discord";
        const head = el("div", "d-flex flex-wrap align-items-center gap-2 mb-3");
        head.append(
            el("span", "badge text-bg-success", "Compte lié"),
            el("span", "", who),
            button("Délier", "btn btn-link btn-sm ms-auto", unlink)
        );
        body.append(head);

        if (!inGuild) {
            const box = el("div", "alert alert-info");
            box.append(el("div", "mb-2", `Vous n'êtes pas encore membre du serveur ${project.discordGuildName || "Discord"} du projet.`));
            const row = el("div", "d-flex flex-wrap gap-2");
            row.append(
                anchor("Rejoindre le serveur ↗", "btn btn-primary btn-sm", invite),
                button("J'ai rejoint, actualiser", "btn btn-outline-secondary btn-sm", requestSync)
            );
            box.append(row);
            body.append(box);
            return;
        }

        const ok = el("div", "d-flex flex-wrap align-items-center gap-2 mb-3");
        ok.append(
            el("span", "text-success", "✓ Vous êtes membre du serveur."),
            anchor("Ouvrir le serveur ↗", "btn btn-outline-primary btn-sm ms-auto", invite)
        );
        body.append(ok);

        body.append(el("h3", "h6", "Fichiers du serveur"));
        const search = el("input", "form-control form-control-sm mb-2");
        search.type = "search";
        search.placeholder = "Rechercher un fichier, un salon, un auteur…";
        search.value = filter;
        search.addEventListener("input", () => {
            filter = search.value;
            renderFiles();
        });
        const list = el("ul", "list-group");
        list.id = "discord-files";
        const empty = el("p", "small text-body-secondary mt-2 mb-0");
        empty.id = "discord-files-empty";
        body.append(search, list, empty);
        renderFiles();
    }

    return { refresh: render };
}

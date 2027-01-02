// Administration du site, en fenêtre par-dessus la page en cours (aucun changement d'adresse) :
//  - demandes d'accès (approuver / refuser / révoquer), avec une pastille sur le bouton quand il y en a en attente ;
//  - invitation directe d'un compte approuvé dans un projet, avec son niveau d'accès et ses rôles.
import { db, doc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs, onSnapshot, serverTimestamp } from "./firebase.js";
import { Timestamp } from "./firebase-extra.js";
import { el, makeAvatar, formatDateTime, randomToken, ROLE_LABELS } from "./tools.js";

const MODAL_HTML = `
<div class="modal fade" id="modal-admin" tabindex="-1" aria-labelledby="adm-title" aria-hidden="true">
    <div class="modal-dialog modal-lg modal-dialog-scrollable">
        <div class="modal-content">
            <div class="modal-header">
                <h2 class="modal-title h5" id="adm-title">Administration du site</h2>
                <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fermer"></button>
            </div>
            <div class="modal-body">
                <p class="small text-body-secondary">
                    Les personnes qui se connectent pour la première fois apparaissent en attente. Seuls les comptes approuvés
                    peuvent utiliser le site. Vous pouvez aussi inviter directement un compte approuvé dans l'un de vos projets.
                </p>
                <div id="adm-error" class="alert alert-danger d-none" role="alert"></div>
                <div id="adm-info" class="alert alert-success d-none" role="status"></div>

                <div id="adm-invite" class="card mb-3 d-none">
                    <div class="card-body">
                        <h3 class="h6">Inviter <span id="adm-invite-who"></span> dans un projet</h3>
                        <div class="row g-2">
                            <div class="col-12 col-md-6">
                                <label for="adm-project" class="form-label small mb-1">Projet</label>
                                <select id="adm-project" class="form-select form-select-sm"></select>
                            </div>
                            <div class="col-12 col-md-6">
                                <label for="adm-level" class="form-label small mb-1">Accès dans le projet</label>
                                <select id="adm-level" class="form-select form-select-sm"></select>
                            </div>
                            <div class="col-12" id="adm-roles-group">
                                <div class="small mb-1">Rôles du projet</div>
                                <div id="adm-roles"></div>
                            </div>
                        </div>
                        <div class="d-flex gap-2 justify-content-end mt-3">
                            <button id="adm-invite-cancel" type="button" class="btn btn-outline-secondary btn-sm">Annuler</button>
                            <button id="adm-invite-send" type="button" class="btn btn-primary btn-sm">Envoyer l'invitation</button>
                        </div>
                        <div class="form-text">
                            La personne verra l'invitation sur sa page « Mes projets » et n'aura qu'à cliquer pour rejoindre.
                        </div>
                    </div>
                </div>

                <div class="d-flex flex-wrap gap-2 mb-3" id="adm-filters">
                    <button type="button" class="btn btn-sm btn-outline-secondary" data-filter="pending">En attente <span id="adm-count-pending" class="badge text-bg-warning"></span></button>
                    <button type="button" class="btn btn-sm btn-outline-secondary" data-filter="approved">Approuvés <span id="adm-count-approved" class="badge text-bg-success"></span></button>
                    <button type="button" class="btn btn-sm btn-outline-secondary" data-filter="denied">Refusés <span id="adm-count-denied" class="badge text-bg-secondary"></span></button>
                    <button type="button" class="btn btn-sm btn-outline-secondary" data-filter="all">Tous</button>
                </div>
                <ul id="adm-list" class="list-group"></ul>
                <p id="adm-empty" class="text-body-secondary text-center my-4 d-none">Aucun compte dans cette catégorie.</p>
            </div>
        </div>
    </div>
</div>`;

const STATUS = {
    pending: ["En attente", "text-bg-warning"],
    approved: ["Approuvé", "text-bg-success"],
    denied: ["Refusé", "text-bg-secondary"],
};

export function initAdminModal(user) {
    const button = document.getElementById("admin-link");
    if (!button || document.getElementById("modal-admin")) return;

    document.body.insertAdjacentHTML("beforeend", MODAL_HTML);
    const $ = (id) => document.getElementById(id);
    const modalEl = $("modal-admin");

    let requests = [];
    let filter = "pending";
    let myProjects = null; // chargés à la première invitation
    let target = null; // compte en cours d'invitation

    const fail = (text) => {
        $("adm-info").classList.add("d-none");
        $("adm-error").textContent = text;
        $("adm-error").classList.remove("d-none");
    };
    const ok = (text) => {
        $("adm-error").classList.add("d-none");
        $("adm-info").textContent = text;
        $("adm-info").classList.remove("d-none");
    };
    const clear = () => {
        $("adm-error").classList.add("d-none");
        $("adm-info").classList.add("d-none");
    };

    async function setStatus(uid, status) {
        clear();
        try {
            await updateDoc(doc(db, "accessRequests", uid), { status, decidedAt: serverTimestamp() });
        } catch (err) {
            fail("Action impossible : " + err.message);
        }
    }

    // ---------- Liste ----------
    function render() {
        for (const key of Object.keys(STATUS)) {
            $("adm-count-" + key).textContent = String(requests.filter((r) => r.status === key).length);
        }
        modalEl.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b.dataset.filter === filter));

        const shown = requests
            .filter((r) => filter === "all" || r.status === filter)
            .sort((a, b) => (b.requestedAt?.toMillis?.() ?? 0) - (a.requestedAt?.toMillis?.() ?? 0));

        const list = $("adm-list");
        list.replaceChildren();
        $("adm-empty").classList.toggle("d-none", shown.length > 0);

        const btn = (label, cls, fn) => {
            const b = el("button", "btn btn-sm " + cls, label);
            b.type = "button";
            b.addEventListener("click", fn);
            return b;
        };

        for (const r of shown) {
            const li = el("li", "list-group-item d-flex align-items-center gap-3 flex-wrap");
            const text = el("div", "me-auto");
            text.append(el("div", "fw-semibold", r.name || r.email));
            text.append(el("div", "small text-body-secondary", `${r.email} · demandé le ${formatDateTime(r.requestedAt)}`));
            const [label, cls] = STATUS[r.status] || [r.status, "text-bg-secondary"];
            li.append(makeAvatar({ photoURL: r.photoURL, name: r.name, email: r.email }, r.id, 36), text, el("span", "badge " + cls, label));

            if (r.status !== "approved") li.append(btn("Approuver", "btn-success", () => setStatus(r.id, "approved")));
            if (r.status === "approved" && r.id !== user.uid) {
                li.append(btn("Inviter dans un projet", "btn-outline-primary", () => openInvite(r)));
                li.append(
                    btn("Révoquer", "btn-outline-danger", () => {
                        if (confirm(`Révoquer l'accès de ${r.email} ? Cette personne ne pourra plus utiliser le site.`)) setStatus(r.id, "denied");
                    })
                );
            } else if (r.status === "pending") {
                li.append(btn("Refuser", "btn-outline-danger", () => setStatus(r.id, "denied")));
            }
            li.append(
                btn("Supprimer", "btn-outline-secondary", async () => {
                    if (!confirm(`Supprimer la demande de ${r.email} ? Elle réapparaîtra si la personne se reconnecte.`)) return;
                    clear();
                    try {
                        await deleteDoc(doc(db, "accessRequests", r.id));
                    } catch (err) {
                        fail("Suppression impossible : " + err.message);
                    }
                })
            );
            list.append(li);
        }
    }

    // ---------- Invitation directe dans un projet ----------
    function fillRoles() {
        const project = myProjects?.find((p) => p.id === $("adm-project").value);
        const box = $("adm-roles");
        box.replaceChildren();
        const roles = Object.entries(project?.roles || {}).sort((a, b) => (a[1].name || "").localeCompare(b[1].name || "", "fr"));
        $("adm-roles-group").classList.toggle("d-none", roles.length === 0);
        for (const [id, role] of roles) {
            const wrap = el("div", "form-check form-check-inline");
            const input = el("input", "form-check-input");
            input.type = "checkbox";
            input.value = id;
            input.id = "adm-role-" + id;
            const label = el("label", "form-check-label small", role.name || id);
            label.htmlFor = input.id;
            wrap.append(input, label);
            box.append(wrap);
        }
        // « Administrateur » : seulement si je suis propriétaire du projet
        const level = $("adm-level");
        level.replaceChildren();
        const levels = project?.members?.[user.uid] === "owner" ? ["admin", "editor", "viewer"] : ["editor", "viewer"];
        for (const l of levels) {
            const opt = el("option", "", ROLE_LABELS[l]);
            opt.value = l;
            level.append(opt);
        }
        level.value = "editor";
    }

    async function openInvite(request) {
        clear();
        target = request;
        $("adm-invite-who").textContent = request.name || request.email;
        $("adm-invite").classList.remove("d-none");
        $("adm-invite").scrollIntoView({ block: "nearest" });
        try {
            if (!myProjects) {
                const snap = await getDocs(query(collection(db, "projects"), where("memberUids", "array-contains", user.uid)));
                myProjects = snap.docs
                    .map((d) => ({ id: d.id, ...d.data() }))
                    .filter((p) => ["owner", "admin"].includes(p.members?.[user.uid]))
                    .sort((a, b) => (a.name || "").localeCompare(b.name || "", "fr"));
            }
        } catch (err) {
            fail("Impossible de charger vos projets : " + err.message);
            return;
        }
        const select = $("adm-project");
        select.replaceChildren();
        for (const p of myProjects) {
            const opt = el("option", "", p.name);
            opt.value = p.id;
            select.append(opt);
        }
        if (!myProjects.length) {
            fail("Vous n'êtes propriétaire ni administrateur d'aucun projet : il n'y a rien où inviter.");
            $("adm-invite").classList.add("d-none");
            return;
        }
        fillRoles();
    }

    $("adm-project").addEventListener("change", fillRoles);
    $("adm-invite-cancel").addEventListener("click", () => {
        target = null;
        $("adm-invite").classList.add("d-none");
    });

    $("adm-invite-send").addEventListener("click", async () => {
        if (!target) return;
        clear();
        const project = myProjects.find((p) => p.id === $("adm-project").value);
        if (!project) return;
        if ((project.memberUids || []).includes(target.id)) {
            fail(`${target.name || target.email} est déjà membre de « ${project.name} ».`);
            return;
        }
        const level = $("adm-level").value;
        const projectRoles = [...$("adm-roles").querySelectorAll("input:checked")].map((i) => i.value);
        const sendBtn = $("adm-invite-send");
        sendBtn.disabled = true;
        try {
            const token = randomToken();
            // 1. L'invitation elle-même, réservée à l'adresse e-mail de la personne (30 jours)
            await setDoc(doc(db, "projects", project.id, "invites", token), {
                role: level,
                projectRoles,
                email: (target.email || "").toLowerCase(),
                expiresAt: Timestamp.fromMillis(Date.now() + 30 * 86400000),
                projectName: project.name,
                createdBy: user.uid,
                createdAt: serverTimestamp(),
            });
            // 2. Dans la boîte de réception de la personne
            await setDoc(doc(db, "inbox", target.id, "items", project.id), {
                token,
                projectName: project.name,
                role: level,
                invitedBy: user.uid,
                invitedByName: user.displayName || user.email || "",
                createdAt: serverTimestamp(),
            });
            ok(`Invitation envoyée à ${target.name || target.email} pour « ${project.name} ».`);
            $("adm-invite").classList.add("d-none");
            target = null;
        } catch (err) {
            fail("Invitation impossible : " + err.message);
        } finally {
            sendBtn.disabled = false;
        }
    });

    modalEl.querySelectorAll("[data-filter]").forEach((b) =>
        b.addEventListener("click", () => {
            filter = b.dataset.filter;
            render();
        })
    );

    // Ouverture depuis la barre de navigation : pas de changement de page
    button.addEventListener("click", (e) => {
        e.preventDefault();
        clear();
        render();
        window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
    });

    // Suivi en direct : la pastille du bouton indique les demandes en attente
    const badge = $("admin-badge");
    onSnapshot(
        collection(db, "accessRequests"),
        (snap) => {
            requests = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            const pending = requests.filter((r) => r.status === "pending").length;
            if (badge) {
                badge.textContent = String(pending);
                badge.classList.toggle("d-none", pending === 0);
            }
            button.title = pending ? `${pending} demande(s) d'accès en attente` : "Administration";
            render();
        },
        (err) => console.warn("Demandes d'accès illisibles :", err.message)
    );
}

// Fenêtre « Mon profil » : s'ouvre par-dessus la page en cours (aucun changement d'adresse,
// donc on ne quitte pas le projet sur lequel on travaille).
import { db, doc, setDoc, collection, query, where, getDocs, serverTimestamp } from "./firebase.js";
import { AVATAR_EMOJIS, AVATAR_COLORS, effectiveInfo, makeAvatar, commitBatches, setCachedProfile, el } from "./tools.js";
import { renderNavbar, isAdminUser } from "./session.js";

const MODAL_HTML = `
<div class="modal fade" id="modal-profile" tabindex="-1" aria-labelledby="pf-title" aria-hidden="true">
    <div class="modal-dialog">
        <form id="pf-form" class="modal-content">
            <div class="modal-header">
                <h2 class="modal-title h5" id="pf-title">Mon profil</h2>
                <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fermer"></button>
            </div>
            <div class="modal-body">
                <div id="pf-error" class="alert alert-danger d-none" role="alert"></div>
                <div id="pf-info" class="alert alert-success d-none" role="status"></div>
                <div class="d-flex align-items-center gap-3 mb-4">
                    <div id="pf-preview" class="d-inline-flex"></div>
                    <div>
                        <div id="pf-preview-name" class="fw-semibold"></div>
                        <div id="pf-preview-email" class="small text-body-secondary"></div>
                    </div>
                </div>
                <div class="mb-4">
                    <label for="pf-nickname" class="form-label">Pseudo affiché</label>
                    <input id="pf-nickname" class="form-control" maxlength="40" />
                    <div class="form-text">
                        Le nom que les autres membres voient. Laissez vide pour utiliser le nom de votre compte Google
                        (<span id="pf-google-name"></span>).
                    </div>
                </div>
                <fieldset class="mb-3">
                    <legend class="form-label fs-6">Photo de profil</legend>
                    <div class="form-check">
                        <input class="form-check-input" type="radio" name="pf-mode" id="pf-mode-google" value="google" />
                        <label class="form-check-label" for="pf-mode-google">Photo de mon compte Google</label>
                    </div>
                    <div class="form-check">
                        <input class="form-check-input" type="radio" name="pf-mode" id="pf-mode-preset" value="preset" />
                        <label class="form-check-label" for="pf-mode-preset">Un avatar</label>
                    </div>
                </fieldset>
                <div id="pf-preset" class="d-none">
                    <div class="small text-body-secondary mb-1">Symbole</div>
                    <div id="pf-emojis" class="d-flex flex-wrap gap-1 mb-3"></div>
                    <div class="small text-body-secondary mb-1">Couleur</div>
                    <div id="pf-colors" class="d-flex flex-wrap gap-2"></div>
                </div>
            </div>
            <div class="modal-footer">
                <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Fermer</button>
                <button id="pf-save" type="submit" class="btn btn-primary">Enregistrer</button>
            </div>
        </form>
    </div>
</div>`;

export function initProfileModal(user, profile) {
    const chip = document.getElementById("user-chip");
    if (!chip || document.getElementById("modal-profile")) return;

    document.body.insertAdjacentHTML("beforeend", MODAL_HTML);
    const $ = (id) => document.getElementById(id);
    const modalEl = $("modal-profile");

    const state = {};
    const load = (p) => {
        state.nickname = p.nickname || "";
        state.avatarMode = p.avatarMode === "preset" ? "preset" : "google";
        state.emoji = p.emoji || AVATAR_EMOJIS[0];
        state.color = p.color || AVATAR_COLORS[5];
    };
    load(profile);
    let saved = profile;

    const current = () => ({ nickname: state.nickname.trim(), avatarMode: state.avatarMode, emoji: state.emoji, color: state.color });

    for (const emoji of AVATAR_EMOJIS) {
        const b = el("button", "btn btn-outline-secondary btn-sm fs-5 px-2", emoji);
        b.type = "button";
        b.dataset.emoji = emoji;
        b.addEventListener("click", () => {
            state.emoji = emoji;
            refresh();
        });
        $("pf-emojis").append(b);
    }
    for (const color of AVATAR_COLORS) {
        const b = el("button", "btn p-0 rounded-circle border border-2");
        b.type = "button";
        b.dataset.color = color;
        b.style.cssText = `width:28px;height:28px;background:${color}`;
        b.setAttribute("aria-label", "Couleur " + color);
        b.addEventListener("click", () => {
            state.color = color;
            refresh();
        });
        $("pf-colors").append(b);
    }

    function refresh() {
        $(state.avatarMode === "preset" ? "pf-mode-preset" : "pf-mode-google").checked = true;
        $("pf-preset").classList.toggle("d-none", state.avatarMode !== "preset");
        $("pf-emojis").querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.emoji === state.emoji));
        $("pf-colors").querySelectorAll("button").forEach((b) => {
            b.classList.toggle("border-light", b.dataset.color === state.color);
            b.classList.toggle("border-dark", b.dataset.color !== state.color);
        });
        const info = effectiveInfo(user, current());
        $("pf-preview").replaceChildren(makeAvatar(info, user.uid, 64));
        $("pf-preview-name").textContent = info.name || info.email;
    }

    $("pf-google-name").textContent = user.displayName || user.email;
    $("pf-preview-email").textContent = user.email || "";
    $("pf-nickname").addEventListener("input", (e) => {
        state.nickname = e.target.value;
        refresh();
    });
    document.querySelectorAll('input[name="pf-mode"]').forEach((r) =>
        r.addEventListener("change", () => {
            state.avatarMode = r.value;
            refresh();
        })
    );

    // Ouverture depuis la barre de navigation : pas de changement de page
    chip.addEventListener("click", (e) => {
        e.preventDefault();
        load(saved);
        $("pf-nickname").value = state.nickname;
        $("pf-error").classList.add("d-none");
        $("pf-info").classList.add("d-none");
        refresh();
        window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
    });

    $("pf-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        $("pf-error").classList.add("d-none");
        $("pf-info").classList.add("d-none");
        const btn = $("pf-save");
        btn.disabled = true;
        try {
            const next = current();
            await setDoc(doc(db, "users", user.uid), next, { merge: true });
            saved = next;
            setCachedProfile(next);
            const info = effectiveInfo(user, next);
            renderNavbar(user, info, isAdminUser(user));

            // La fiche publique est aussi copiée dans chacun de mes projets (liste des membres)
            const mine = await getDocs(query(collection(db, "projects"), where("memberUids", "array-contains", user.uid)));
            await commitBatches(
                mine.docs.map((d) => (batch) => batch.update(d.ref, { [`memberInfo.${user.uid}`]: info, updatedAt: serverTimestamp() })),
                20
            );
            $("pf-info").textContent = "Profil enregistré.";
            $("pf-info").classList.remove("d-none");
        } catch (err) {
            $("pf-error").textContent = "Enregistrement impossible : " + err.message;
            $("pf-error").classList.remove("d-none");
        } finally {
            btn.disabled = false;
        }
    });
}

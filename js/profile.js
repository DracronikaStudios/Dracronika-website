import { auth, db, onAuthStateChanged, signOut, doc, setDoc, updateDoc, collection, query, where, getDocs, serverTimestamp } from "./firebase.js";
import { startSession } from "./session.js";
import { AVATAR_EMOJIS, AVATAR_COLORS, effectiveInfo, makeAvatar, commitBatches, setCachedProfile, el } from "./tools.js";

const $ = (id) => document.getElementById(id);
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

function message(id, text) {
    for (const box of ["page-error", "page-info"]) $(box).classList.add("d-none");
    $(id).textContent = text;
    $(id).classList.remove("d-none");
}

async function start(user) {
    const session = await startSession(user);
    if (!session) return;
    $("btn-logout").addEventListener("click", () => signOut(auth));

    const state = {
        nickname: session.profile.nickname || "",
        avatarMode: session.profile.avatarMode === "preset" ? "preset" : "google",
        emoji: session.profile.emoji || AVATAR_EMOJIS[0],
        color: session.profile.color || AVATAR_COLORS[5],
    };

    $("google-name").textContent = user.displayName || user.email;
    $("preview-email").textContent = user.email || "";

    const emojiGrid = $("emoji-grid");
    for (const emoji of AVATAR_EMOJIS) {
        const b = el("button", "btn btn-outline-secondary btn-sm fs-5 px-2", emoji);
        b.type = "button";
        b.dataset.emoji = emoji;
        b.addEventListener("click", () => {
            state.emoji = emoji;
            refresh();
        });
        emojiGrid.append(b);
    }
    const colorGrid = $("color-grid");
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
        colorGrid.append(b);
    }

    function currentProfile() {
        return {
            nickname: state.nickname.trim(),
            avatarMode: state.avatarMode,
            emoji: state.emoji,
            color: state.color,
        };
    }

    function refresh() {
        $(state.avatarMode === "preset" ? "mode-preset" : "mode-google").checked = true;
        $("preset-box").classList.toggle("d-none", state.avatarMode !== "preset");
        emojiGrid.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.emoji === state.emoji));
        colorGrid.querySelectorAll("button").forEach((b) => {
            b.classList.toggle("border-light", b.dataset.color === state.color);
            b.classList.toggle("border-dark", b.dataset.color !== state.color);
        });
        const info = effectiveInfo(user, currentProfile());
        $("preview").replaceChildren(makeAvatar(info, user.uid, 64));
        $("preview-name").textContent = info.name || info.email;
    }

    $("p-nickname").value = state.nickname;
    $("p-nickname").addEventListener("input", (e) => {
        state.nickname = e.target.value;
        refresh();
    });
    document.querySelectorAll('input[name="avatar-mode"]').forEach((r) =>
        r.addEventListener("change", () => {
            state.avatarMode = r.value;
            refresh();
        })
    );
    refresh();

    $("form-profile").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = $("btn-save-profile");
        btn.disabled = true;
        try {
            const profile = currentProfile();
            await setDoc(doc(db, "users", user.uid), profile, { merge: true });
            setCachedProfile(profile);
            const info = effectiveInfo(user, profile);

            // La fiche publique est aussi copiée dans chacun de mes projets (affichage dans la liste des membres)
            const mine = await getDocs(query(collection(db, "projects"), where("memberUids", "array-contains", user.uid)));
            await commitBatches(
                mine.docs.map((d) => (batch) => batch.update(d.ref, { [`memberInfo.${user.uid}`]: info, updatedAt: serverTimestamp() })),
                20
            );
            message("page-info", "Profil enregistré.");
            await startSession(user); // met à jour la barre de navigation
        } catch (err) {
            message("page-error", "Enregistrement impossible : " + err.message);
        } finally {
            btn.disabled = false;
        }
    });
}

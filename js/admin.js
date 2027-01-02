import { auth, db, onAuthStateChanged, signOut, doc, collection, onSnapshot, updateDoc, deleteDoc, serverTimestamp } from "./firebase.js";
import { startSession } from "./session.js";
import { el, makeAvatar, formatDateTime } from "./tools.js";

const $ = (id) => document.getElementById(id);
let started = false;
let requests = [];
let filter = "pending";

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

const STATUS = {
    pending: ["En attente", "text-bg-warning"],
    approved: ["Approuvé", "text-bg-success"],
    denied: ["Refusé", "text-bg-secondary"],
};

function showError(text) {
    $("page-error").textContent = text;
    $("page-error").classList.remove("d-none");
}

async function setStatus(uid, status) {
    $("page-error").classList.add("d-none");
    try {
        await updateDoc(doc(db, "accessRequests", uid), { status, decidedAt: serverTimestamp() });
    } catch (err) {
        showError("Action impossible : " + err.message);
    }
}

function render() {
    for (const key of Object.keys(STATUS)) {
        $("count-" + key).textContent = String(requests.filter((r) => r.status === key).length);
    }
    document.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b.dataset.filter === filter));

    const shown = requests
        .filter((r) => filter === "all" || r.status === filter)
        .sort((a, b) => (b.requestedAt?.toMillis?.() ?? 0) - (a.requestedAt?.toMillis?.() ?? 0));

    const list = $("requests");
    list.replaceChildren();
    $("requests-empty").classList.toggle("d-none", shown.length > 0);

    for (const r of shown) {
        const li = el("li", "list-group-item d-flex align-items-center gap-3 flex-wrap");
        const text = el("div", "me-auto");
        text.append(el("div", "fw-semibold", r.name || r.email));
        text.append(el("div", "small text-body-secondary", `${r.email} · demandé le ${formatDateTime(r.requestedAt)}`));
        const [label, cls] = STATUS[r.status] || [r.status, "text-bg-secondary"];
        li.append(makeAvatar({ photoURL: r.photoURL, name: r.name, email: r.email }, r.id, 36), text, el("span", "badge " + cls, label));

        const btn = (text, cls, fn) => {
            const b = el("button", "btn btn-sm " + cls, text);
            b.type = "button";
            b.addEventListener("click", fn);
            return b;
        };
        if (r.status !== "approved") li.append(btn("Approuver", "btn-success", () => setStatus(r.id, "approved")));
        if (r.status === "approved") {
            li.append(btn("Révoquer", "btn-outline-danger", () => confirm(`Révoquer l'accès de ${r.email} ? Cette personne ne pourra plus utiliser le site.`) && setStatus(r.id, "denied")));
        } else if (r.status === "pending") {
            li.append(btn("Refuser", "btn-outline-danger", () => setStatus(r.id, "denied")));
        }
        li.append(
            btn("Supprimer", "btn-outline-secondary", async () => {
                if (!confirm(`Supprimer la demande de ${r.email} ? Elle réapparaîtra si la personne se reconnecte.`)) return;
                try {
                    await deleteDoc(doc(db, "accessRequests", r.id));
                } catch (err) {
                    showError("Suppression impossible : " + err.message);
                }
            })
        );
        list.append(li);
    }
}

async function start(user) {
    const session = await startSession(user);
    if (!session) return;
    if (!session.isAdmin) {
        location.replace("app.html");
        return;
    }
    $("btn-logout").addEventListener("click", () => signOut(auth));
    document.querySelectorAll("[data-filter]").forEach((b) =>
        b.addEventListener("click", () => {
            filter = b.dataset.filter;
            render();
        })
    );
    onSnapshot(
        collection(db, "accessRequests"),
        (snap) => {
            requests = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            render();
        },
        (err) => showError("Impossible de charger les demandes : " + err.message)
    );
}

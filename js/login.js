import {
    auth,
    GoogleAuthProvider,
    signInWithPopup,
    signOut,
    onAuthStateChanged,
} from "./firebase.js";

const btn = document.getElementById("btn-login");
const errorBox = document.getElementById("login-error");

function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.remove("d-none");
}

// Page de retour après connexion (ex. un lien d'invitation). Seuls les chemins
// relatifs simples "page.html?..." sont acceptés, pour éviter les redirections vers un autre site.
function nextUrl() {
    const next = new URLSearchParams(location.search).get("next");
    return next && /^[A-Za-z0-9_-]+\.html(\?[A-Za-z0-9_=&%.\-]*)?$/.test(next) ? next : "app.html";
}

// Message affiché quand le compte n'a pas (encore) été autorisé par l'administrateur
const ACCESS_MESSAGES = {
    pending:
        "Votre demande d'accès a bien été enregistrée. L'administrateur doit l'approuver avant que vous puissiez utiliser le site. Revenez plus tard et cliquez sur « Vérifier à nouveau ».",
    denied: "L'accès à ce site a été refusé pour ce compte. Si c'est une erreur, contactez l'administrateur de Dracronika Studio.",
    error: "Impossible de vérifier votre accès pour le moment. Réessayez dans un instant.",
};
const accessStatus = new URLSearchParams(location.search).get("access");

function showAccessBox(user) {
    btn.classList.add("d-none");
    document.getElementById("access-message").textContent =
        (ACCESS_MESSAGES[accessStatus] || ACCESS_MESSAGES.error) + ` (Compte : ${user.email})`;
    document.getElementById("access-box").classList.remove("d-none");
    document.getElementById("btn-recheck").onclick = () => location.replace(nextUrl());
    document.getElementById("btn-switch-account").onclick = async () => {
        await signOut(auth);
        location.replace("index.html");
    };
}

// Déjà connecté ? On file directement vers la bonne page (sauf si l'accès vient d'être refusé ou est en attente).
onAuthStateChanged(auth, (user) => {
    if (!user) return;
    if (accessStatus) showAccessBox(user);
    else location.replace(nextUrl());
});

btn.addEventListener("click", async () => {
    errorBox.classList.add("d-none");
    btn.disabled = true;
    try {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });
        await signInWithPopup(auth, provider);
        // La redirection est gérée par onAuthStateChanged ci-dessus.
    } catch (err) {
        if (err.code === "auth/popup-closed-by-user" || err.code === "auth/cancelled-popup-request") {
            // Fenêtre fermée par l'utilisateur : pas une vraie erreur.
        } else if (err.code === "auth/unauthorized-domain") {
            showError("Ce domaine n'est pas autorisé dans Firebase (Authentication → Paramètres → Domaines autorisés).");
        } else if (err.code === "auth/popup-blocked") {
            showError("La fenêtre de connexion a été bloquée par le navigateur. Autorisez les pop-ups pour ce site.");
        } else {
            showError("Connexion impossible : " + (err.message || err.code));
        }
        btn.disabled = false;
    }
});

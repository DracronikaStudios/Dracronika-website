import {
    auth,
    GoogleAuthProvider,
    signInWithPopup,
    onAuthStateChanged,
} from "./firebase.js";

const btn = document.getElementById("btn-login");
const errorBox = document.getElementById("login-error");

function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.remove("d-none");
}

// Déjà connecté ? On file directement vers l'espace personnel.
onAuthStateChanged(auth, (user) => {
    if (user) location.replace("app.html");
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

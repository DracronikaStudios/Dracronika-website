// Configuration et exports Firebase (SDK modulaire chargé depuis le CDN de Google).
// Pour changer de version du SDK, modifiez uniquement la constante V ci-dessous.
const V = "11.10.0";
const CDN = `https://www.gstatic.com/firebasejs/${V}`;

const { initializeApp } = await import(`${CDN}/firebase-app.js`);
const authLib = await import(`${CDN}/firebase-auth.js`);
const fsLib = await import(`${CDN}/firebase-firestore.js`);

// ⚠️ À remplacer par la config de VOTRE projet Firebase
// (console Firebase → Paramètres du projet → Vos applications → Application Web).
// Ces valeurs ne sont pas secrètes : la sécurité repose sur firestore.rules.
const firebaseConfig = {
    apiKey: "VOTRE_API_KEY",
    authDomain: "VOTRE_PROJET.firebaseapp.com",
    projectId: "VOTRE_PROJET",
    storageBucket: "VOTRE_PROJET.firebasestorage.app",
    messagingSenderId: "000000000000",
    appId: "VOTRE_APP_ID",
};

const app = initializeApp(firebaseConfig);

export const auth = authLib.getAuth(app);
export const db = fsLib.getFirestore(app);

export const {
    GoogleAuthProvider,
    signInWithPopup,
    signOut,
    onAuthStateChanged,
} = authLib;

export const {
    collection,
    doc,
    addDoc,
    setDoc,
    deleteDoc,
    updateDoc,
    getDocs,
    writeBatch,
    onSnapshot,
    query,
    where,
    serverTimestamp,
} = fsLib;

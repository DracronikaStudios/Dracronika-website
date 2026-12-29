# Dracronika Studio – site interne

Bibliothèque de projets partagée (HTML/CSS/JS + Bootstrap 5, Firebase Authentication + Firestore).

## État d'avancement

- [x] Étape 1 : connexion avec Google
- [x] Étape 2 : espace personnel (liste, création, suppression de projets)
- [ ] Étape 3 : page de projet avec arborescence (branches et liens)
- [ ] Étape 4 : partage (membres, lien d'invitation, révocation)
- [ ] Étape 5 : finitions (rôles lecture seule, recherche, vue carte mentale)

## Mise en route

### 1. Créer le projet Firebase
1. Aller sur https://console.firebase.google.com et créer un projet (Analytics inutile).
2. **Authentication → Méthode de connexion** : activer **Google**.
3. **Authentication → Paramètres → Domaines autorisés** : ajouter `TON-COMPTE.github.io`
   (`localhost` est déjà autorisé pour les tests).
4. **Firestore Database → Créer une base de données** : mode *production*, région européenne (ex. `eur3` ou `europe-west1`).
5. **Firestore → Règles** : coller le contenu de `firestore.rules`, puis **Publier**.

### 2. Brancher le site sur Firebase
1. **Paramètres du projet → Vos applications → Ajouter une application Web** (`</>`).
2. Copier l'objet `firebaseConfig` fourni et remplacer celui de `js/firebase.js`.
   (Ces valeurs ne sont pas secrètes : c'est `firestore.rules` qui protège les données.)

### 3. Tester en local
Les modules JavaScript ne fonctionnent pas en ouvrant le fichier directement (`file://`). Lancer un petit serveur :

```bash
python -m http.server 8000
```

puis ouvrir http://localhost:8000.

### 4. Publier sur GitHub Pages
Pousser les fichiers dans le dépôt `Dracronika-website` (le logo doit rester dans `ressources/icons/Dracronika logo.png`),
puis activer GitHub Pages sur la branche principale.

## Structure

```
index.html          Page de connexion
app.html            Espace personnel (liste des projets)
css/style.css       Styles complémentaires à Bootstrap
js/firebase.js      Configuration + exports Firebase
js/login.js         Connexion Google
js/dashboard.js     Liste / création / suppression de projets
firestore.rules     Règles de sécurité Firestore
```

## Modèle de données

- `users/{uid}` : `displayName`, `email`, `photoURL`, `lastLogin`
- `projects/{pid}` : `name`, `description`, `siteUrl`, `ownerUid`, `members` (`{uid: "owner"|"editor"|"viewer"}`), `memberUids` (liste des uid, pour les requêtes), `createdAt`, `updatedAt`
- `projects/{pid}/nodes/{nid}` (étape 3) : `parentId`, `type` (`branch`|`link`), `label`, `url`, `order`

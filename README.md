# Dracronika Studio – site interne

Bibliothèque de projets partagée (HTML/CSS/JS + Bootstrap 5, Firebase Authentication + Firestore).

## État d'avancement

- [x] Étape 1 : connexion avec Google
- [x] Étape 2 : espace personnel (liste, création, suppression de projets)
- [x] Étape 3 : page de projet avec arborescence (branches et liens)
- [x] Étape 4a : membres, liens d'invitation, révocation, quitter un projet
- [x] Étape 4b : liens à accès restreint (cadenas)
- [ ] Étape 5 : passerelle Discord (site + bot dans un dépôt séparé)
- [ ] Étape 6 : finitions (recherche, vue carte mentale)

## Mise en route

Voir les étapes Firebase (projet, Authentication Google, domaines autorisés, Firestore) puis :

1. **Publier `firestore.rules`** dans Firestore → Règles (à refaire à chaque mise à jour de ce fichier).
   La console signale les erreurs de syntaxe au moment de publier.
2. La configuration Firebase reste dans `js/firebase.js` (ne pas l'écraser).
   `js/firebase-extra.js` contient la même version du SDK (constante `V`) : gardez les deux identiques.
3. Tester en local : `python -m http.server 8000`, puis http://localhost:8000
4. Publier sur GitHub Pages.

## Fonctionnement du partage

- Le propriétaire crée un lien d'invitation (rôle éditeur ou lecteur, durée, adresse Google éventuellement imposée).
- La personne ouvre `join.html?p=…&t=…`, se connecte avec Google, puis rejoint le projet.
- Révoquer un lien l'invalide ; retirer un membre lui coupe l'accès immédiatement.
- Rôles : propriétaire (tout), éditeur (arbre + infos du projet), lecteur (consultation).

## Liens à accès restreint

- À la création ou modification d'un lien, on peut cocher les membres autorisés.
- L'URL est stockée à part (`links/{id}`), lisible seulement par ces personnes et le propriétaire du projet.
  Les autres voient le libellé avec un cadenas, jamais l'URL.
- La liste des personnes autorisées est visible des membres (survol du cadenas).
- Attention : le site ne change pas les droits chez Google ou ailleurs. Le lien reste ouvert à toute personne
  qui l'obtiendrait par un autre moyen si le document est en « toute personne disposant du lien ».
- Ça fonctionne aussi pour les Drive (dossiers ou fichiers) : ce sont des liens comme les autres.

## Structure

```
index.html            Connexion
app.html              Espace personnel (liste des projets)
project.html          Page d'un projet (arbre, membres)
join.html             Page d'acceptation d'une invitation
css/style.css         Styles complémentaires à Bootstrap
js/firebase.js        Configuration + exports Firebase (votre config)
js/firebase-extra.js  Exports Firestore supplémentaires
js/tools.js           Utilitaires
js/login.js           Connexion Google
js/dashboard.js       Liste / création / suppression de projets
js/project.js         Arbre, liens restreints
js/share.js           Membres et invitations
js/join.js            Rejoindre via une invitation
firestore.rules       Règles de sécurité Firestore
```

## Modèle de données

- `users/{uid}` : fiche personnelle (lisible uniquement par son propriétaire)
- `projects/{pid}` : `name`, `description`, `siteUrl`, `ownerUid`, `members` (`{uid: rôle}`), `memberUids`, `memberInfo` (`{uid: {name, email, photoURL}}`)
- `projects/{pid}/nodes/{nid}` : `type` (`branch`|`link`), `label`, `url` (liens non restreints), `parentId`, `order`, `restricted`, `allowedUids` (liens restreints), `createdBy`
- `projects/{pid}/links/{nid}` : `url`, `allowedUids`, `createdBy` (URL secrète des liens restreints)
- `projects/{pid}/invites/{jeton}` : `role`, `email`, `expiresAt`, `projectName`
- `projects/{pid}/joins/{uid}` : jeton présenté pour rejoindre (visible du propriétaire)

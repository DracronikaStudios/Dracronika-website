// Exports Firestore supplémentaires, séparés de firebase.js pour ne PAS toucher à votre
// configuration Firebase. La version du SDK doit rester identique à la constante V de firebase.js.
const V = "11.10.0";

const fs = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`);

export const { getDoc, arrayUnion, arrayRemove, deleteField, Timestamp, orderBy, limit } = fs;

// Firebase 設定：在 Firebase 主控台「專案設定 → 你的應用程式」複製過來貼上。
// 這些值本來就會出現在網頁裡，不是密碼；真正的保護是 firestore.rules。
export const firebaseConfig = {
  apiKey: "AIzaSyCthIsOpNGQIdHoyZvY29pFZlGlEzQGYz8",
  authDomain: "novel-writer-1551e.firebaseapp.com",
  projectId: "novel-writer-1551e",
  storageBucket: "novel-writer-1551e.firebasestorage.app",
  messagingSenderId: "464699543084",
  appId: "1:464699543084:web:cd87ef0d34c626c33a4b89"
};

const V = '11.0.2';
let cache = null;

// 回傳 { fs, db, auth, uid } ；尚未設定時回傳 null
export async function connect() {
  if (!firebaseConfig.apiKey || !firebaseConfig.projectId) return null;
  if (cache) return cache;
  cache = (async () => {
    const { initializeApp } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`);
    const fs = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`);
    const au = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`);
    const app = initializeApp(firebaseConfig);
    const auth = au.getAuth(app);
    await au.setPersistence(auth, au.browserLocalPersistence);
    const user = auth.currentUser || await new Promise(res => {
      const off = au.onAuthStateChanged(auth, u => { if (u) { off(); res(u); } });
      au.signInAnonymously(auth).catch(() => {});
    });
    return { fs, db: fs.getFirestore(app), auth, uid: user.uid };
  })();
  try { return await cache; } catch (e) { cache = null; throw e; }
}

export function newShareId() {
  const a = new Uint8Array(16); crypto.getRandomValues(a);
  return Array.from(a, b => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 56]).join('');
}

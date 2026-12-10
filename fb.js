// Firebase 設定。這些值本來就會出現在網頁裡，不是密碼；真正的保護是 firestore.rules。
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

// 回傳 { fs, au, db, auth, uid（目前使用者）}；尚未設定時回傳 null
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
    await auth.authStateReady();                       // 先等上次的登入狀態載入，避免蓋掉
    if (!auth.currentUser) await au.signInAnonymously(auth);
    return {
      fs, au, auth, db: fs.getFirestore(app),
      get uid() { return auth.currentUser?.uid; },
      get user() { return auth.currentUser; },
    };
  })();
  try { return await cache; } catch (e) { cache = null; throw e; }
}

// 用 Google 登入。若目前是匿名身分，會「升級」成 Google 帳號（同一個 uid，原本的分享照樣屬於你）。
export async function signInGoogle() {
  const F = await connect();
  const { au, auth } = F;
  const provider = new au.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cur = auth.currentUser;
  if (cur && cur.isAnonymous) {
    try { await au.linkWithPopup(cur, provider); return { linked: true }; }
    catch (e) {
      if (e.code !== 'auth/credential-already-in-use') throw e;
      const cred = au.GoogleAuthProvider.credentialFromError(e);
      await au.signInWithCredential(auth, cred);       // 這個 Google 帳號以前登入過（例如在別台電腦）
      return { linked: false };
    }
  }
  await au.signInWithPopup(auth, provider);
  return { linked: false };
}

export async function signOutGoogle() {
  const F = await connect();
  await F.au.signOut(F.auth);
  await F.au.signInAnonymously(F.auth);
}

export function newShareId() {
  const a = new Uint8Array(16); crypto.getRandomValues(a);
  return Array.from(a, b => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 56]).join('');
}

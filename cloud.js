// 雲端備份：用 Google 登入後，每次存檔自動把作品備份到 Firestore（users/{uid}/works/{workId}），
// 版本放在 users/{uid}/works/{workId}/versions。換裝置登入同一個帳號就會自動拿回來。
// 原則：任何時候都不讓文字消失 —— 要覆蓋任何一邊之前，先把被覆蓋的那份存成一個雲端版本。
import { connect, signInGoogle, signOutGoogle } from './fb.js';

const NW = window.NW;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const AUTO_VERSION_MS = 30 * 60 * 1000;   // 寫作時每 30 分鐘自動存一個雲端版本
const FIELDS = ['id', 'title', 'chapters', 'outline', 'chars', 'notes', 'daily', 'shareId', 'created', 'updated'];

let F = null, unsub = null, pushTimer = null, pushing = false, lastSyncAt = 0, status = '';

const isOn = () => !!(F && F.user && (!F.user.isAnonymous || window.__cloudTest));
const workCol = () => F.fs.collection(F.db, 'users', F.uid, 'works');
const workDoc = id => F.fs.doc(F.db, 'users', F.uid, 'works', id);
const verCol = id => F.fs.collection(F.db, 'users', F.uid, 'works', id, 'versions');
const pick = w => Object.fromEntries(FIELDS.map(k => [k, w[k] ?? (k === 'daily' ? {} : k === 'chapters' ? [] : '')]));
const dirty = w => (w.updated || 0) > (w.syncedAt || 0);

function setStatus(s) { status = s; renderButton(); }
function renderButton() {
  const b = $('#btnCloud'); if (!b) return;
  if (!F) { b.textContent = '雲端備份'; return; }
  if (!isOn()) { b.textContent = '雲端備份：未登入'; return; }
  const t = lastSyncAt ? new Date(lastSyncAt).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }) : '';
  b.textContent = status || (t ? `☁ 已備份 ${t}` : '☁ 已登入');
}

async function addVersion(w, label) {
  const count = (w.chapters || []).map(c => c.text).join('\n').match(/\S/gu)?.length || 0;
  await F.fs.addDoc(verCol(w.id), { t: Date.now(), label, title: w.title || '', chapters: w.chapters || [], count });
  w.cloudVerAt = Date.now();
}

// 這台 → 雲端
async function push() {
  if (!isOn() || pushing) return;
  pushing = true;
  try {
    const st = NW.state();
    for (const w of st.works) {
      if (!dirty(w)) continue;
      setStatus('☁ 備份中…');
      const snap = await F.fs.getDoc(workDoc(w.id));
      if (snap.exists()) {
        const r = snap.data();
        if ((r.updated || 0) > (w.cloudBase || 0) && r.updated !== w.updated) {
          // 雲端在這期間被別台裝置改過：先把雲端那份存成版本再覆蓋
          await addVersion(r, '另一台裝置的版本（被這台覆蓋前）');
        }
      }
      const at = w.updated;
      w.pendingAt = at;
      await F.fs.setDoc(workDoc(w.id), pick(w));
      w.syncedAt = w.cloudBase = at;
      if (!w.cloudVerAt || Date.now() - w.cloudVerAt > AUTO_VERSION_MS) await addVersion(w, '自動');
    }
    for (const id of st.deletedWorks || []) await F.fs.deleteDoc(workDoc(id)).catch(() => {});
    st.deletedWorks = [];
    await F.fs.setDoc(F.fs.doc(F.db, 'users', F.uid), { settings: st.settings, current: st.current, updated: Date.now() }, { merge: true });
    lastSyncAt = Date.now(); setStatus('');
    NW.saveQuiet();
  } catch (e) {
    console.warn('雲端備份失敗', e); setStatus('☁ 備份失敗，稍後重試');
    clearTimeout(pushTimer); pushTimer = setTimeout(push, 30000);
  } finally { pushing = false; }
}

// 雲端 → 這台
async function applyRemote(r) {
  const st = NW.state();
  let w = st.works.find(x => x.id === r.id);
  if ((st.deletedWorks || []).includes(r.id)) return;
  if (!w) {
    st.works.push({ ...r, snapshots: [], syncedAt: r.updated, cloudBase: r.updated });
    NW.refresh(); return;
  }
  // 只有「雲端比這台最後一次編輯還新」才套用；自己剛送出去的回音一律忽略
  if ((r.updated || 0) <= Math.max(w.cloudBase || 0, w.pendingAt || 0, w.updated || 0)) return;
  if (dirty(w)) await addVersion(w, '這台裝置尚未同步的版本（被雲端覆蓋前）');
  Object.assign(w, pick(r), { syncedAt: r.updated, cloudBase: r.updated });
  NW.refresh(w.id);
}

async function start() {
  if (unsub) { unsub(); unsub = null; }
  renderButton();
  if (!isOn()) return;
  setStatus('☁ 同步中…');
  const st = NW.state();
  // 第一次登入：把本機作品全部標成待上傳
  if (!st.cloudUid || st.cloudUid !== F.uid) { st.works.forEach(w => { w.syncedAt = 0; w.cloudBase = 0; }); st.cloudUid = F.uid; }
  // 剛登入的新裝置：若本機只有一份空白作品，就直接用雲端的
  const empty = st.works.length === 1 && !st.works[0].title && !st.works[0].chapters.some(c => c.text.trim());
  const remote = await F.fs.getDocs(workCol());
  if (empty && remote.size) { st.works = []; }
  for (const d of remote.docs) await applyRemote(d.data());
  if (!st.works.length) st.works.push(NW.newWork());
  if (!st.works.find(w => w.id === st.current)) st.current = st.works[0].id;
  NW.refresh();
  await push();
  unsub = F.fs.onSnapshot(workCol(), snap => {
    snap.docChanges().forEach(ch => {
      if (ch.type !== 'removed' && !ch.doc.metadata.hasPendingWrites) applyRemote(ch.doc.data());
    });
  }, e => console.warn(e));
}

document.addEventListener('nw-saved', () => { if (isOn()) { clearTimeout(pushTimer); pushTimer = setTimeout(push, 3000); } });
document.addEventListener('nw-snapshot', e => { if (isOn()) addVersion(e.detail.work, e.detail.label).catch(() => {}); });
window.addEventListener('beforeunload', () => { if (isOn() && NW.state().works.some(dirty)) push(); });

// ---------- 雲端備份對話框 ----------
function renderDialog() {
  const b = $('#cloudBody');
  if (location.protocol === 'file:') { b.innerHTML = '<div class="hint">雲端備份要從網址打開才能用，直接開電腦裡的檔案不行。</div>'; return; }
  if (!F) { b.innerHTML = '<div class="hint">目前無法連線，請稍後再試。</div>'; return; }
  if (!isOn()) {
    b.innerHTML = `<div class="hint">登入 Google 帳號後：<br>・每次存檔都會自動備份到雲端<br>・版本紀錄也存在雲端，不怕清瀏覽器、換電腦<br>・在別台電腦或手機登入同一個帳號，就能接著寫<br><br>稿子只有你自己看得到，不會公開。</div>
      <div class="btns" style="justify-content:flex-start"><button id="cloudIn">用 Google 登入</button></div>`;
    $('#cloudIn').onclick = async () => {
      try { $('#cloudIn').disabled = true; await signInGoogle(); await start(); renderDialog(); }
      catch (e) { $('#cloudIn').disabled = false; if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') alert('登入失敗：' + (e.message || e)); }
    };
  } else {
    const n = NW.state().works.length;
    b.innerHTML = `<div class="hint">已登入：<b>${esc(F.user.email || '（測試）')}</b><br>
      ${n} 部作品都會自動備份。${lastSyncAt ? '最後備份 ' + new Date(lastSyncAt).toLocaleString('zh-TW') : ''}<br>
      版本紀錄在上方「版本」裡，雲端版本會列在下面那區。</div>
      <div class="btns" style="justify-content:flex-start"><button id="cloudNow">現在備份一次</button><button id="cloudOut" style="margin-left:auto">登出</button></div>`;
    $('#cloudNow').onclick = async () => { NW.state().works.forEach(w => { w.syncedAt = 0; }); await push(); renderDialog(); };
    $('#cloudOut').onclick = async () => {
      if (!confirm('登出後這台電腦就不會再自動備份。稿子仍會留在這台電腦上。確定登出？')) return;
      if (unsub) { unsub(); unsub = null; }
      await signOutGoogle(); renderButton(); renderDialog();
    };
  }
}
$('#btnCloud').addEventListener('click', async () => {
  $('#cloudBody').innerHTML = '<div class="hint">連線中…</div>'; $('#dlgCloud').showModal();
  try { F = F || await connect(); } catch { F = null; }
  renderDialog();
});
$('#cloudClose').addEventListener('click', () => $('#dlgCloud').close());

// ---------- 版本對話框裡的「雲端版本」 ----------
let cloudVers = [];
async function loadVersions() {
  const box = $('#cloudVerList'); if (!box) return;
  if (!isOn()) { box.innerHTML = '<div class="hint">登入「雲端備份」後，版本也會存到雲端，數量不限。</div>'; return; }
  box.innerHTML = '<div class="hint">載入中…</div>';
  const w = NW.work();
  const q = F.fs.query(verCol(w.id), F.fs.orderBy('t', 'desc'), F.fs.limit(200));
  cloudVers = (await F.fs.getDocs(q)).docs.map(d => ({ id: d.id, ...d.data() }));
  box.innerHTML = cloudVers.length ? cloudVers.map((s, i) => `
    <div class="snap"><span>${new Date(s.t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
      · ${(s.count || 0).toLocaleString()} 字 <span class="hint">${esc(s.label || '')}</span></span>
      <button data-ci="${i}" data-op="view">預覽</button><button data-ci="${i}" data-op="restore">還原</button></div>`).join('')
    : '<div class="hint">還沒有雲端版本。</div>';
}
document.getElementById('btnSnap').addEventListener('click', () => setTimeout(loadVersions, 0));
document.getElementById('btnSnapNow').addEventListener('click', () => setTimeout(loadVersions, 800));
$('#cloudVerList').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const s = cloudVers[+b.dataset.ci];
  if (b.dataset.op === 'view') NW.preview(s);
  else if (confirm('還原到這個雲端版本？目前內容會先存成一個版本。')) { NW.restore(s); setTimeout(loadVersions, 800); }
});

// ---------- 啟動 ----------
(async () => {
  if (location.protocol === 'file:') return;
  try { F = await connect(); } catch { F = null; }
  F?.au.onAuthStateChanged(F.auth, () => renderButton());
  await start();
})();

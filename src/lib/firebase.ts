import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import { doc, getDoc, getFirestore } from 'firebase/firestore';
import { trade } from './trade';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'kosho-gura.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'kosho-gura',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'kosho-gura.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '407818398486',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
export const db = getFirestore(app);

export interface Shopkeeper {
  uid: string;
  name: string;
}

const messages: Record<string, string> = {
  'auth/invalid-credential': '電子郵件或密碼不正確',
  'auth/invalid-email': '電子郵件格式不正確',
  'auth/too-many-requests': '嘗試次數過多，請稍後再試',
  'auth/network-request-failed': '無法連線，請檢查網路',
  'auth/operation-not-allowed': '此登入方式尚未在 Firebase 啟用',
};
export const authMessage = (e: any): string => messages[e?.code] || e?.message || String(e);

/** 以商店的 Firebase 帳號登入，並以雲端 admins 名冊確認權限；寫入權限最終由 Firestore 規則把關 */
export function watchShopkeeper(cb: (who: Shopkeeper | null, error?: string) => void): () => void {
  return onAuthStateChanged(auth, async (u) => {
    if (!u) return cb(null);
    try {
      const snap = await getDoc(doc(db, 'admins', u.uid));
      if (auth.currentUser?.uid !== u.uid) return;
      if (snap.exists()) return cb({ uid: u.uid, name: u.displayName || u.email || '管理者' });
      await signOut(auth);
      cb(null, '此帳號不在商店的管理者名冊內');
    } catch (e) {
      cb(null, `無法確認管理者身分：${authMessage(e)}`);
    }
  });
}

export const signInEmail = (email: string, password: string) => signInWithEmailAndPassword(auth, email.trim(), password);

export async function signInGoogle() {
  const idToken = await trade<string>('googleSignIn', firebaseConfig);
  await signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
}

export const signOutShop = () => signOut(auth);

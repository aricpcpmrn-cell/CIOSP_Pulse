import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth, Auth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json';

let cachedAdminAuth: Auth | null = null;

export function getFirebaseAdminAuth(): Auth | null {
  if (cachedAdminAuth) return cachedAdminAuth;

  const projectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    (firebaseConfig as { projectId?: string })?.projectId;

  if (!projectId) {
    return null;
  }

  if (!getApps().length) {
    initializeApp({ projectId });
  }

  cachedAdminAuth = getAuth();
  return cachedAdminAuth;
}

export const adminAuth = getFirebaseAdminAuth();

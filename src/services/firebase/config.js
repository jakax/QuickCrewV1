import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import {
  getAuth,
  initializeAuth,
  getReactNativePersistence,
} from "firebase/auth";
import { getStorage } from "firebase/storage";
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Updates from "expo-updates";

// APP_ENV picks which Firebase project this build talks to.
//
// IMPORTANT (2026-11-04): this used to read only process.env.EXPO_PUBLIC_APP_ENV,
// a value baked into the JS bundle at `eas build`/`eas update` time. That's fine
// for `eas build` (EAS resolves the build profile's env automatically), but
// `eas update` does NOT — it falls back to the local .env file unless every
// variable is exported by hand on that exact command. A publish done without
// that got a real App Store user's data written to the dev Firebase project
// instead of prod.
//
// Fix: prefer Updates.channel, which is baked into the NATIVE binary at `eas
// build` time (see eas.json's per-profile "channel") and can never be changed
// by an `eas update` publish, however it's invoked — only a new native build +
// store submission changes it. So a real App Store/Play Store install (channel
// "production") now can't be routed to dev no matter what env vars a future
// OTA publish does or doesn't set. Local `expo start` has no update channel at
// all, so it falls back to the env var (defaulting to development) as before.
const resolveAppEnv = () => {
  if (Updates.channel === "production") return "production";
  if (Updates.channel) return "development"; // "preview" / "development" channels
  return process.env.EXPO_PUBLIC_APP_ENV || "development";
};

const APP_ENV = resolveAppEnv();

const firebaseConfigByEnv = {
  development: {
    apiKey: "AIzaSyB0FgY56i-oLfkMVSUvJY6trOMUBPMT9Ps",
    authDomain: "quickcrew-2c10c.firebaseapp.com",
    projectId: "quickcrew-2c10c",
    storageBucket: "quickcrew-2c10c.firebasestorage.app",
    messagingSenderId: "222676842218",
    appId: "1:222676842218:web:2ac84790955c34ccce0993",
  },
  production: {
    apiKey: "AIzaSyDJikdpD4cdtgWjsT1zwGavcyjTuDH2QFY",
    authDomain: "quickcrew-prod.firebaseapp.com",
    projectId: "quickcrew-prod",
    storageBucket: "quickcrew-prod.firebasestorage.app",
    messagingSenderId: "806987404946",
    appId: "1:806987404946:web:8cd95892b88b2458aa784b",
  },
};

const firebaseConfig = firebaseConfigByEnv[APP_ENV] || firebaseConfigByEnv.development;

const app = initializeApp(firebaseConfig);

export const db = getFirestore(app);
export const storage = getStorage(app);

// Exposed so the app can show which project it's actually talking to (see the
// "Connected" debug line on LoginEntry/Profile) — a direct, on-device way to
// confirm this without guessing from bundle internals.
export const connectedFirebaseProjectId = firebaseConfig.projectId;

// ✅ IMPORTANT: different auth for web vs native
export const auth =
  Platform.OS === "web"
    ? getAuth(app)
    : initializeAuth(app, {
        persistence: getReactNativePersistence(AsyncStorage),
      });
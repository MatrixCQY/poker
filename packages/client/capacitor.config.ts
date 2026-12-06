// Android app = a thin shell around the live site. The app opens https://poker.matrixcqy.org directly,
// so every web update reaches the app at once (no new APK needed), and the app talks to the server
// from the same origin as the browser version (no CORS / origin allowlist changes).
import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "org.matrixcqy.poker",
  appName: "Poker",
  webDir: "dist",
  server: {
    url: "https://poker.matrixcqy.org",
    cleartext: false,
  },
  android: {
    backgroundColor: "#4b2a7a",
  },
};

export default config;

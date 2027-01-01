import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: "node",
      include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
      // firebase.ts inicializa o SDK ao ser importado: valores de mentira, para os testes não dependerem de um .env.local.
      env: { VITE_FIREBASE_API_KEY: "demo", VITE_FIREBASE_PROJECT_ID: "demo-yune", VITE_FIREBASE_APP_ID: "demo" },
    },
  }),
);

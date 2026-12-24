import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Fuso do produto (igual ao Zapp): vários testes assumem America/Sao_Paulo.
process.env.TZ = "America/Sao_Paulo";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

// `@/` aponta para o HOSPEDEIRO DE TESTE: só o contrato que o módulo exige de
// quem o hospeda (componentes shadcn em `@/components/ui/*` e `cn` em
// `@/lib/utils`). Nada de `src/` usa `@/` para si mesmo. O CSS de tokens do
// hospedeiro (lido por 4 testes) vem de `PROMO_TAREFAS_CSS_DIR`.

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    globalSetup: ["./host-teste/test/global-setup-tz.ts"],
    setupFiles: ["./host-teste/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    testTimeout: 15000,
    env: {
      PROMO_TAREFAS_CSS_DIR: path.resolve(rootDir, "host-teste/styles"),
      // Arquivo principal de tokens do hospedeiro (o do app é `src/index.css`).
      PROMO_TAREFAS_INDEX_CSS: path.resolve(rootDir, "host-teste/styles/index.css"),
    },
  },
  resolve: {
    alias: { "@": path.resolve(rootDir, "./host-teste") },
  },
});

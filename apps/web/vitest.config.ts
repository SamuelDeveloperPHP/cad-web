import { configDefaults, defineConfig } from "vitest/config";

// Os testes rodam sobre o código-fonte; a saída de tipos do tsc (dist-types) não entra.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "dist-types/**"]
  }
});

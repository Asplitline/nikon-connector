import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

// 前端目录依赖规则：app → sources → features → features/catalog → shared/lib/i18n。
// 完整说明见 docs/frontend-conventions.md「目录与依赖」。
const noParentImport = {
  regex: "(^|/)\\.\\./",
  message: "跨目录 import 用 @/ 别名，同目录用 ./",
};

function layerRule(files, forbidden) {
  return {
    files,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            noParentImport,
            ...forbidden.map(([regex, message]) => ({ regex, message })),
          ],
        },
      ],
    },
  };
}

const importBoundaries = [
  layerRule(["src/**/*.{ts,tsx}"], []),
  layerRule(
    ["src/sources/**/*.{ts,tsx}"],
    [
      ["^@/app/", "sources 不能依赖 app"],
      ["^@/sources/", "source 之间不能互相依赖，同目录用 ./"],
    ],
  ),
  layerRule(
    ["src/features/**/*.{ts,tsx}"],
    [
      ["^@/(app|sources)/", "features 不能依赖 app 或 sources"],
      ["^@/features/(?!catalog/)", "feature 之间只能依赖 features/catalog；同目录用 ./"],
    ],
  ),
  layerRule(
    ["src/features/catalog/**/*.{ts,tsx}"],
    [["^@/(app|sources|features)/", "features/catalog 是底座，只能依赖 shared、lib、i18n"]],
  ),
  layerRule(
    ["src/shared/**/*.{ts,tsx}", "src/lib/**/*.{ts,tsx}"],
    [["^@/(app|sources|features|shared|lib)/", "shared / lib 只能依赖 i18n 与同目录"]],
  ),
  layerRule(["src/i18n.ts"], [["^@/", "i18n 是最底层，不能依赖任何目录"]]),
];

export default tseslint.config(
  {
    ignores: ["dist", "src-tauri/target"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        console: "readonly",
        process: "readonly",
      },
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        console: "readonly",
        document: "readonly",
        window: "readonly",
      },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
    },
  },
  ...importBoundaries,
);

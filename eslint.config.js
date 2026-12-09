import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'dist-electron']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/exhaustive-deps': 'off',
    },
  },
  {
    // E2E（Playwright）不是 React 代码，但规则集来自上面那份全局配置：
    // - `react-hooks/rules-of-hooks` 会把 fixture 回调 `use(...)` 误判成 React Hook；
    // - `no-empty-pattern` 会拦 `async ({}, use)` —— 这是 Playwright 声明
    //   「本夹具不依赖其它夹具」的固定写法，不是笔误。
    // 两者在 e2e/ 下关闭；其余规则（含 TS 类型相关）照常生效。
    files: ['e2e/**/*.ts', 'playwright.config.ts'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      'react-hooks/rules-of-hooks': 'off',
      'no-empty-pattern': 'off',
    },
  },
])

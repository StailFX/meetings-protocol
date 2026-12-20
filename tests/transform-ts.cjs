// Jest runs CommonJS. Mirror Vite's unset board URL while tsc checks the original entry.
const { transformSync } = require('esbuild')

module.exports = {
  process(source, sourcefile) {
    return transformSync(source, {
      sourcefile,
      loader: 'tsx',
      jsx: 'automatic',
      format: 'cjs',
      define: { 'import.meta.env.VITE_BOARD_URL': 'undefined' },
      sourcemap: 'inline',
    })
  },
}

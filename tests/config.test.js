const pkg = require('../package.json')
test('production build uses the Vite artifact', () => {
  expect(pkg.scripts['build:prod']).toBe('vite build')
})

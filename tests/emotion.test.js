/** @jest-environment jsdom */
const React = require('react')
const { render } = require('@testing-library/react')
const {
  ProtocolEmotionProvider,
  createProtocolEmotionCache,
  protocolGlobalStyles,
  protocolTheme,
} = require('../src/theme')
const Screen = require('../src/Screen').default
const { HeroBanner, PanelCard } = require('../src/styled')

describe('Emotion theme, cache isolation, and styled rendering', () => {
  test('exposes exact v1.1.0 palette and isolated rp Emotion cache key', () => {
    const cache = createProtocolEmotionCache()
    expect(cache.key).toBe('rp')
    expect(protocolTheme.pine).toBe('#103f36')
    expect(protocolTheme.pineHover).toBe('#165247')
    expect(protocolTheme.pineDeep).toBe('#0a2b25')
    expect(protocolTheme.lime).toBe('#d8f6a2')
    expect(protocolTheme.bg).toBe('#f6f7f1')
    expect(protocolTheme.surface).toBe('#ffffff')
    expect(protocolTheme.surfaceSoft).toBe('#fafbf8')
    expect(protocolTheme.ink).toBe('#172e29')
    expect(protocolTheme.muted).toBe('#526961')
    expect(protocolTheme.coral).toBe('#c94a3d')
    expect(protocolTheme.amber).toBe('#c8841d')
  })

  test('ProtocolEmotionProvider renders styles under data-emotion="rp" without raw inline style tags', () => {
    const cache = createProtocolEmotionCache()
    const { container } = render(
      React.createElement(
        ProtocolEmotionProvider,
        { cache },
        React.createElement(
          HeroBanner,
          { className: 'protocol-intro' },
          React.createElement(PanelCard, { className: 'protocol-guide-card' }, 'Контент'),
        ),
        React.createElement(Screen),
      ),
    )

    const rpStyles = document.head.querySelectorAll('style[data-emotion^="rp"]')
    expect(rpStyles.length).toBeGreaterThan(0)
    expect(container.querySelectorAll('style').length).toBe(0)
    expect(container.querySelectorAll('main').length).toBe(1)

    const cssText = protocolGlobalStyles.styles
    expect(cssText).toContain('.protocol-publish-bar, .protocol-nav) > :is(button, a)')
    expect(cssText).toContain(".protocol-picker [role='combobox'] > span:first-of-type")
  })

  test('ProtocolEmotionProvider reuses a singleton browser cache across repeated mount/unmount cycles', () => {
    document.head.querySelectorAll('style[data-emotion^="rp"]').forEach((node) => node.remove())
    const counts = []
    for (let i = 0; i < 4; i++) {
      const view = render(
        React.createElement(
          ProtocolEmotionProvider,
          null,
          React.createElement(
            HeroBanner,
            { className: 'protocol-intro' },
            React.createElement(PanelCard, { className: 'protocol-guide-card' }, `Цикл ${i}`),
          ),
        ),
      )
      counts.push(document.head.querySelectorAll('style[data-emotion="rp"]').length)
      view.unmount()
    }
    expect(counts[0]).toBeGreaterThan(0)
    expect(counts.every((n) => n === counts[0])).toBe(true)
    expect(document.head.querySelectorAll('style[data-emotion="rp-global"]').length).toBe(0)
  })
})

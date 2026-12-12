import { mount } from './entry'
import { resolveBooleanFeature } from './brojsRuntime'

const container = document.getElementById('app')
if (container) {
  mount(container, {
    basePath: '/',
    flags: {
      aiParse: resolveBooleanFeature('aiParse', undefined, window.location.search, true),
    },
  })
}

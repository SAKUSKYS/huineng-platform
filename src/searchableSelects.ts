import type { Plugin } from 'vue'
import { installSelectEnhancer } from '../provider/site/select-enhancer.js'
import '../provider/site/select-enhancer.css'

export const SearchableSelects: Plugin = {
  install(app) {
    const selectEnhancer = installSelectEnhancer()
    app.mixin({ updated: selectEnhancer.refresh, mounted: selectEnhancer.refresh })
    app.onUnmount(selectEnhancer.destroy)
  },
}

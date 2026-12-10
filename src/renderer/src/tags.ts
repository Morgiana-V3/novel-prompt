import { createApp } from 'vue'
import TagsWindow from './app/TagsWindow.vue'
import { installTooltips } from './shared/lib/tooltips'
import './shared/styles/variables.css'
import './shared/styles/base.css'
import './shared/styles/controls.css'
import './shared/styles/forms.css'
import './features/tags/styles/tag-card.css'
import './shared/styles/notifications.css'
import './shared/styles/motion.css'

createApp(TagsWindow).mount('#app')
const disposeTooltips = installTooltips()
import.meta.hot?.dispose(disposeTooltips)

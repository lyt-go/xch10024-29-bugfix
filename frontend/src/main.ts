import { createApp } from 'vue'

import App from './App.vue'
import router from './router'
import { installFieldNotebookBridge } from './api/bridge'
import './styles/global.css'

installFieldNotebookBridge()

const app = createApp(App)
app.use(router)
app.mount('#app')

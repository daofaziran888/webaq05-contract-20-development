import { createRouter, createWebHistory } from 'vue-router'

import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'
import CirculationView from '@/views/CirculationView.vue'
import DeliveryReaderView from '@/views/DeliveryReaderView.vue'
import ReinspectionView from '@/views/ReinspectionView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/circulation', name: 'circulation', component: CirculationView },
    { path: '/reinspection', name: 'reinspection', component: ReinspectionView },
    { path: '/delivery-reader', name: 'delivery-reader', component: DeliveryReaderView },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router

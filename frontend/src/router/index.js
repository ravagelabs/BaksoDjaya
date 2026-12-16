import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/', redirect: '/kasir' },
    { path: '/kasir', name: 'kasir', component: () => import('@/views/KasirView.vue') },
    { path: '/meja', name: 'meja', component: () => import('@/views/MejaView.vue') },
    // Halaman pelanggan setelah scan QR meja (dirender App.vue tanpa login)
    { path: '/pesan', name: 'pesan', component: () => import('@/views/PesanView.vue') },
    { path: '/meja/qr', name: 'qr-meja', component: () => import('@/views/QrMejaView.vue') },
    { path: '/dapur', name: 'dapur', component: () => import('@/views/DapurView.vue') },
    { path: '/transaksi', name: 'transaksi', component: () => import('@/views/TransaksiView.vue') },
    { path: '/transaksi/bayar', name: 'bayar', component: () => import('@/views/PembayaranView.vue') },
    { path: '/member', name: 'member', component: () => import('@/views/MemberView.vue') },
    { path: '/laporan', name: 'laporan', component: () => import('@/views/LaporanView.vue') },
    { path: '/pengaturan', name: 'pengaturan', component: () => import('@/views/PengaturanView.vue') },
    // Khusus pemilik Ravage POS (server menolak akun lain)
    { path: '/admin', name: 'admin', component: () => import('@/views/AdminView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/kasir' },
  ],
})

export default router

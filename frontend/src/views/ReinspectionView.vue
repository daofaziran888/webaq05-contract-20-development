<template>
  <section class="page reread-page">
    <div class="page-head">
      <h2>再查阅检索</h2>
      <p class="page-desc">按合同号或对方身份检索能办理再查阅的实际签发记录，选中后核对本次阅览范围，再向收件人交阅可独立查验的正文。</p>
    </div>
    <ReinspectionPanel />
  </section>
</template>

<script setup lang="ts">
import ReinspectionPanel from '@/components/ReinspectionPanel.vue'
</script>

<style scoped>
.reread-page { max-width: 76rem; }
.reread-page .page-head { display: block; }
.reread-page .page-desc { max-width: 46rem; line-height: 1.7; }
</style>

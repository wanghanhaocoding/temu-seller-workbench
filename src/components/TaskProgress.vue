<template>
  <div class="task-progress">
    <div class="tp-head">
      <a-tag :color="status.dryRun ? 'blue' : 'red'">
        {{ status.dryRun ? '演练模式（不会真执行）' : '真执行模式' }}
      </a-tag>
      <span v-if="status.taskLabel" class="tp-task">{{ status.taskLabel }}</span>
      <span>进度 {{ status.done ?? 0 }} / {{ status.total ?? 0 }}</span>
      <span class="tp-ok">成功 {{ status.ok ?? 0 }}</span>
      <span class="tp-skip">跳过 {{ status.skipped ?? 0 }}</span>
      <span class="tp-fail">失败 {{ status.failed ?? 0 }}</span>
      <span v-if="status.current" class="tp-cur">当前 {{ status.current }}</span>
      <a-tag v-if="status.status && !status.running" :color="statusColor">{{ status.status }}</a-tag>
    </div>

    <a-progress
      :percent="status.total ? Math.round(((status.done ?? 0) / status.total) * 100) : 0"
      :status="status.failed ? 'exception' : 'active'"
      size="small"
    />

    <div v-if="status.note" class="tp-note">{{ status.note }}</div>
    <div v-if="status.error" class="tp-err">{{ status.error }}</div>

    <div v-if="showResume" class="tp-resume">
      <span>
        可续跑：失败 {{ resumable.failed }} · 未完成 {{ resumable.remaining }}
      </span>
      <a-space>
        <a-button v-if="resumable.failed" size="small" @click="$emit('resume', 'failed')">
          只重试失败项 ({{ resumable.failed }})
        </a-button>
        <a-button v-if="resumable.remaining" size="small" @click="$emit('resume', 'remaining')">
          继续未完成 ({{ resumable.remaining }})
        </a-button>
      </a-space>
    </div>

    <div v-if="(status.failures ?? []).length" class="tp-fail-list">
      <div>失败清单（前 {{ status.failures.length }} 条）：</div>
      <div v-for="(f, i) in status.failures" :key="i" class="tp-fail-item">
        {{ f.productId ?? f.key ?? f.label }} — {{ f.message }}
      </div>
      <a-button size="small" style="margin-top: 8px" @click="$emit('export')">导出失败清单 CSV</a-button>
    </div>

    <div v-if="status.running" class="tp-actions">
      <a-button size="small" danger @click="$emit('stop')">停止</a-button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  status: { type: Object, default: () => ({}) },
  resumable: { type: Object, default: null },
});

defineEmits(['stop', 'resume', 'export']);

// 任务运行中不显示续跑入口：此时点续跑会被后端 409 拒绝（同一时间只允许一个任务）
const showResume = computed(
  () => !props.status?.running
    && !!props.resumable
    && (props.resumable.failed > 0 || props.resumable.remaining > 0),
);

const statusColor = computed(() => ({
  done: 'success',
  stopped: 'warning',
  error: 'error',
}[props.status?.status] ?? 'default'));
</script>

<style scoped>
.tp-head {
  display: flex;
  gap: 14px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 10px;
  font-size: 13px;
}
.tp-task { font-weight: 600; }
.tp-ok { color: #389e0d; }
.tp-skip { color: #8c8c8c; }
.tp-fail { color: #cf1322; }
.tp-cur { color: #8c8c8c; }
.tp-note { margin-top: 8px; color: #d46b08; font-size: 13px; }
.tp-err { margin-top: 8px; color: #cf1322; font-size: 13px; }

.tp-resume {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 12px;
  padding: 8px 12px;
  font-size: 13px;
  color: #0958d9;
  background: #e6f4ff;
  border: 1px solid #91caff;
  border-radius: 6px;
}

.tp-fail-list {
  margin-top: 12px;
  max-height: 240px;
  overflow: auto;
  font-size: 12px;
}
.tp-fail-item { padding: 3px 0; color: #cf1322; }
.tp-actions { display: flex; justify-content: flex-end; margin-top: 10px; }
</style>

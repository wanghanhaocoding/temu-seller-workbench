<template>
  <div class="crud-page">
    <!-- 当前任务 -->
    <!-- 当前任务。
         `done` 也要显示（否则 reportData 任务跑完就看不到统计了）：只在有统计口径时参加，
         无 reportData 的任务「已完成」后仍不渲染卡片，既有观感不变。 -->
    <a-card
      v-if="status.running || status.status === 'stopped' || status.status === 'error' || (status.status === 'done' && reportTags.length)"
      :bordered="false"
      class="block"
    >
      <template #title>当前任务{{ status.running ? '' : '（已结束）' }}</template>
      <!-- 轮询失败**不能静默**：此前 catch 里只 clearInterval，status 不更新 ⇒ 卡片一直挂「运行中」+ 停止按钮，
           用户以为任务还在跑（任务可能真的还在跑，所以不伪造成「已结束」，只说清「读不到了」并给重试）。 -->
      <a-alert v-if="pollError" type="warning" show-icon style="margin-bottom: 10px">
        <template #message>
          {{ pollError }}
          <a style="margin-left: 8px" @click="poll">重新轮询</a>
        </template>
      </a-alert>
      <!-- reportData 统计（只有声明了统计口径的任务才有；无则整行不渲染，既有 tab 观感不变） -->
      <div v-if="reportTags.length" style="margin-bottom: 10px">
        <a-space wrap>
          <a-tag v-for="t in reportTags" :key="t.key" :color="t.color">{{ t.label }} {{ t.value }}</a-tag>
        </a-space>
      </div>
      <TaskProgress
        :status="status"
        :resumable="resumable"
        @stop="onStop"
        @resume="onResume"
        @export="exportFailures(status.batchId)"
      />
    </a-card>

    <!-- 任务列表：启动过的任务都会落在这里 -->
    <a-card :bordered="false" class="block">
      <template #title>
        <span>任务列表</span>
        <a-button size="small" style="float: right" :loading="jobsLoading" @click="loadJobs">刷新</a-button>
      </template>

      <a-alert
        type="info"
        show-icon
        style="margin-bottom: 12px"
        message="任务在这里只做「看结果 / 续跑 / 导出失败清单」；配置与启动请到「店铺管理」页的任务 tab（对齐竞品的布局：配置文件在店铺页、历史在任务列表）。"
      />

      <a-table
        :columns="jobColumns"
        :data-source="jobs"
        :loading="jobsLoading"
        :pagination="{ pageSize: 10, size: 'small' }"
        size="small"
        row-key="batchId"
        :scroll="{ x: 900 }"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'task'">
            <div class="j-task">{{ record.taskLabel }}</div>
            <div class="j-meta">{{ record.batchId }}</div>
          </template>

          <template v-else-if="column.key === 'mode'">
            <a-tag :color="record.dryRun ? 'blue' : 'red'">{{ record.dryRun ? '演练' : '真执行' }}</a-tag>
          </template>

          <template v-else-if="column.key === 'progress'">
            <div class="j-progress">
              已处理 {{ record.doneOk }} / {{ record.total }}
              <span v-if="record.failed" class="j-fail">· 失败 {{ record.failed }}</span>
              <span v-if="record.remaining" class="j-remain">· 未完成 {{ record.remaining }}</span>
            </div>
            <a-progress
              :percent="record.total ? Math.round((record.doneOk / record.total) * 100) : 0"
              :status="record.failed ? 'exception' : record.status === 'done' ? 'success' : 'active'"
              size="small"
              :show-info="false"
            />
          </template>

          <template v-else-if="column.key === 'status'">
            <a-tag :color="{ done: 'success', stopped: 'warning', error: 'error', running: 'processing' }[record.status] ?? 'default'">
              {{ { done: '已完成', stopped: '已停止', error: '出错', running: '运行中' }[record.status] ?? record.status }}
            </a-tag>
          </template>

          <template v-else-if="column.key === 'action'">
            <a-space>
              <a @click="openDetail(record)">明细</a>
              <a v-if="record.failed" @click="onResumeJob(record, 'failed')">重试失败 {{ record.failed }}</a>
              <a v-if="record.remaining" @click="onResumeJob(record, 'remaining')">继续 {{ record.remaining }}</a>
              <a v-if="record.failed" @click="exportFailures(record.batchId)">导出失败</a>
            </a-space>
          </template>
        </template>
      </a-table>
    </a-card>

    <!-- 任务明细 -->
    <a-drawer v-model:open="detailOpen" :title="`任务明细 · ${detailBatch}`" width="820" placement="right">
      <a-spin :spinning="detailLoading">
        <a-space style="margin-bottom: 12px">
          <a-tag>共 {{ detailRows.length }} 条</a-tag>
          <a-button size="small" :loading="detailLoading" @click="reloadDetail">刷新</a-button>
          <a-button size="small" @click="exportFailures(detailBatch)">导出失败清单</a-button>
        </a-space>
        <a-table
          :columns="detailColumns"
          :data-source="detailRows"
          :pagination="{ pageSize: 20, size: 'small' }"
          size="small"
          row-key="id"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'result'">
              <a-tag v-if="record.skipped" color="default">跳过</a-tag>
              <a-tag v-else-if="record.ok" color="success">成功</a-tag>
              <a-tag v-else color="error">失败</a-tag>
            </template>
            <template v-else-if="column.key === 'message'">
              <span :class="{ 'd-fail': !record.ok && !record.skipped }">{{ record.message }}</span>
            </template>
          </template>
        </a-table>
      </a-spin>
    </a-drawer>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { Modal, message } from 'ant-design-vue';
import TaskProgress from '@/components/TaskProgress.vue';
import {
  fetchTaskTypes, fetchTaskStatus, resumeTask, stopTask, fetchTaskJobs, fetchTaskLog,
} from '@/api/temu';

const status = ref({});
/** 轮询失败的原因（非空 = 已停止轮询、状态可能不新）*/
const pollError = ref('');
const resumable = ref(null);
const jobs = ref([]);
const jobsLoading = ref(false);
const detailOpen = ref(false);
const detailLoading = ref(false);
const detailBatch = ref('');
const detailRows = ref([]);
let timer = null;

/** reportData 的 key → 中文名（未列出的 key 直接显原名，见契约 task-services.md §3） */
const REPORT_LABELS = { normalNum: '正常', suspiciousNum: '疑似', infringementNum: '侵权' };
const REPORT_COLORS = { normalNum: 'green', suspiciousNum: 'orange', infringementNum: 'red' };
/** 当前任务的统计标签行；任务结束时 status 仍保留最后一次 reportData（「已结束」态不丢） */
const reportTags = computed(() =>
  Object.entries(status.value?.reportData ?? {}).map(([key, value]) => ({
    key,
    label: REPORT_LABELS[key] ?? key,
    value,
    color: REPORT_COLORS[key],
  })),
);

/** 任务类型 → confirmToken（续跑真执行时必须带各任务自己的令牌，不能硬编码） */
const confirmTokens = ref({});

const jobColumns = [
  { title: '任务', key: 'task', width: 240 },
  { title: '模式', key: 'mode', width: 80 },
  { title: '进度', key: 'progress', width: 220 },
  { title: '状态', key: 'status', width: 90 },
  { title: '开始时间', dataIndex: 'createdAt', width: 160, customRender: ({ text }) => (text ?? '').slice(0, 19).replace('T', ' ') },
  { title: '操作', key: 'action', width: 260 },
];

const detailColumns = [
  { title: '对象', dataIndex: 'item_label', width: 130 },
  { title: '结果', key: 'result', width: 80 },
  { title: '消息', key: 'message' },
  { title: '时间', dataIndex: 'at', width: 150, customRender: ({ text }) => (text ?? '').slice(11, 19) },
];

async function loadJobs() {
  jobsLoading.value = true;
  try {
    const r = await fetchTaskJobs({ limit: 50 });
    jobs.value = r.items ?? [];
    resumable.value = jobs.value.find((j) => j.failed > 0 || j.remaining > 0) ?? null;
  } catch (e) {
    message.error('任务列表加载失败: ' + e.message);
  } finally {
    jobsLoading.value = false;
  }
}

async function openDetail(record) {
  detailBatch.value = record.batchId;
  detailOpen.value = true;
  await reloadDetail();
}

async function reloadDetail() {
  detailLoading.value = true;
  try {
    const r = await fetchTaskLog({ batchId: detailBatch.value, limit: 1000 });
    detailRows.value = (r.items ?? []).slice().reverse();
  } catch (e) {
    message.error('明细加载失败: ' + e.message);
  } finally {
    detailLoading.value = false;
  }
}

async function exportFailures(batchId) {
  try {
    const r = await fetchTaskLog({ onlyFailed: 1, limit: 1000, batchId });
    const esc = (v) => {
      let t = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
      return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const lines = [['批次', '类型', '对象', '消息', '演练', '时间'].join(',')];
    for (const x of r.items) {
      lines.push([x.batch_id, x.task_type, x.item_label || x.item_key, x.message, x.dry_run ? '是' : '否', x.at].map(esc).join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `task-failed-${batchId || Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    message.success(`已导出 ${r.items.length} 条失败记录`);
  } catch (e) {
    message.error('导出失败: ' + e.message);
  }
}

function poll() {
  clearInterval(timer);
  pollError.value = '';
  timer = setInterval(async () => {
    try {
      const r = await fetchTaskStatus();
      status.value = r.status ?? {};
      if (!r.status?.running) {
        clearInterval(timer);
        timer = null;
        await loadJobs();
      }
    } catch (e) {
      // 静默停轮询会让「当前任务（运行中）」永远挂着。如实告知 + 给重试，不假装还在跑、也不假装结束了。
      clearInterval(timer);
      timer = null;
      pollError.value = '读取任务状态失败，已停止轮询：' + e.message + '（任务可能仍在运行）';
    }
  }, 1500);
}

async function onStop() {
  try { await stopTask(); message.info('已请求停止'); } catch (e) { message.error(e.message); }
}

async function onResume(mode) {
  if (!resumable.value) return;
  await onResumeJob(resumable.value, mode);
}

/** 续跑：真执行必须带**该任务自己的** confirmToken（以前硬编码 DELIST，别的任务会带错令牌） */
async function onResumeJob(job, mode) {
  if (!job) return;
  if (!job.dryRun) {
    const ok = await new Promise((resolve) => {
      Modal.confirm({
        title: '确认继续真执行？',
        content: `继续任务 ${job.batchId}（${mode === 'failed' ? '只重试失败项' : '继续未完成项'}），会真实写入 Temu。`,
        okText: '继续',
        okType: 'danger',
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
    if (!ok) return;
  }
  try {
    const token = confirmTokens.value[job.taskType];
    if (!job.dryRun && !token) {
      message.error(`不知道「${job.taskLabel ?? job.taskType}」的真执行令牌，无法续跑真执行`);
      return;
    }
    const r = await resumeTask({ batchId: job.batchId, mode, confirm: job.dryRun ? undefined : token });
    message.success(r.note || '已开始续跑');
    resumable.value = null;
    await loadJobs();
    poll();
  } catch (e) {
    message.error('续跑失败: ' + e.message);
  }
}

onMounted(async () => {
  try {
    const [types, st] = await Promise.all([fetchTaskTypes(), fetchTaskStatus()]);
    confirmTokens.value = Object.fromEntries((types.items ?? []).map((t) => [t.id, t.confirmToken]));
    status.value = st.status ?? {};
    if (status.value.running) poll();
    await loadJobs();
  } catch (e) {
    message.error('任务列表初始化失败: ' + e.message);
  }
});

onUnmounted(() => clearInterval(timer));
</script>

<style scoped>
.block { margin-bottom: 16px; }
.j-task { font-weight: 600; }
.j-meta { font-size: 12px; color: #8c8c8c; }
.j-progress { font-size: 12px; margin-bottom: 2px; }
.j-fail { color: #cf1322; }
.j-remain { color: #d46b08; }
.d-fail { color: #cf1322; }
</style>

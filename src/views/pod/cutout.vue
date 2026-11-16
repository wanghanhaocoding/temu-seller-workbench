<template>
  <div class="cutout-page">
    <!-- 顶部：目录一览。主线是「图丢进收件目录 → 自动抠图 → 产物拿去发货」 -->
    <a-card size="small" class="mb">
      <a-row :gutter="12" align="middle">
        <a-col :span="8">
          <div class="dir-item">
            <div class="dir-label">收件目录（待抠的商品原图放这里）</div>
            <div class="dir-path" :title="dirs.inputDir">{{ dirs.inputDir }}</div>
            <a-space size="small">
              <a-button size="small" type="link" @click="copyText(dirs.inputDir)">复制</a-button>
            </a-space>
          </div>
        </a-col>
        <a-col :span="8">
          <div class="dir-item">
            <div class="dir-label">产物目录（去背景商品图）</div>
            <div class="dir-path" :title="dirs.outDir">{{ dirs.outDir }}</div>
            <a-space size="small">
              <a-button size="small" type="link" @click="copyText(dirs.outDir)">复制</a-button>
            </a-space>
          </div>
        </a-col>
        <a-col :span="8">
          <div class="dir-item">
            <div class="dir-label">提示词留档</div>
            <div class="dir-path" :title="dirs.promptDir">{{ dirs.promptDir }}</div>
            <a-space size="small">
              <a-button size="small" type="link" @click="copyText(dirs.promptDir)">复制</a-button>
            </a-space>
          </div>
        </a-col>
      </a-row>
    </a-card>

    <!-- 豆包登录状态条：免费通道要人工登录一次 -->
    <a-card size="small" class="mb">
      <a-space wrap>
        <span>豆包登录：</span>
        <a-tag :color="doubao.loggedIn ? 'green' : 'orange'">
          {{ doubao.loggedIn ? '已登录' : (doubao.open ? '窗口已开、未登录' : '未登录') }}
        </a-tag>
        <a-button size="small" :loading="doubaoLoading" @click="loadDoubaoStatus">刷新状态</a-button>
        <a-button v-if="!doubao.loggedIn" size="small" :loading="doubaoLoading" @click="openDoubao">
          打开豆包窗口登录一次
        </a-button>
        <span class="hint">免费通道（豆包网页版），不需要密钥；登录只做一次，之后自动复用</span>
      </a-space>
    </a-card>

    <!-- 图源：定时从淘金出海拉「待整理」订单图（服务端定时，关掉页面也在拉） -->
    <a-card size="small" class="mb">
      <a-space wrap>
        <span>图源（待整理）：</span>
        <a-tag :color="taojin.loggedIn ? 'green' : 'orange'">{{ taojin.loggedIn ? '淘金出海已登录' : (taojin.open ? '窗口已开、未登录' : '未登录') }}</a-tag>
        <a-button v-if="!taojin.loggedIn" size="small" :loading="taojinLoading" @click="openTaojin">打开淘金出海窗口登录一次</a-button>
        <a-divider type="vertical" />
        <a-button size="small" type="primary" :loading="pulling" :disabled="pulling" @click="runPull">立即拉取待整理图片</a-button>
        <a-select v-model:value="pullStatus" style="width: 120px" :disabled="pulling" @change="onPullStatusChange">
          <a-select-option v-for="o in (pull.statusOptions || [{ value: 0, label: '待整理' }])" :key="o.value" :value="o.value">{{ o.label }}</a-select-option>
        </a-select>
        <a-switch :checked="pull.enabled" :disabled="pulling" checked-children="自动" un-checked-children="手动" @change="onPullEnabledChange" />
        <a-select
          v-model:value="pullInterval"
          style="width: 120px"
          :disabled="!pull.enabled || pulling"
          @change="onPullIntervalChange"
        >
          <a-select-option v-for="m in (pull.intervals || [5, 15, 30, 60])" :key="m" :value="m">每 {{ m }} 分钟</a-select-option>
        </a-select>
        <span class="hint">拉进收件目录后由本页定时抠图（页面开着才会自动抠）</span>
      </a-space>
      <div class="hint" style="margin-top: 6px">
        <template v-if="pulling">{{ pull.progress || '正在拉取…' }}</template>
        <template v-else-if="pull.lastError">上次拉取失败：{{ pull.lastError }}</template>
        <template v-else-if="pull.lastResult">上次拉取 {{ (pull.lastResult.at || '').slice(0, 19).replace('T', ' ') }}：订单 {{ pull.lastResult.orderCount }} 条 → 图 {{ pull.lastResult.imageCount }} 张（成功 {{ pull.lastResult.downloaded }}，失败 {{ pull.lastResult.failed }}）</template>
        <template v-else>还没拉过；点「立即拉取待整理图片」试一次</template>
      </div>
    </a-card>

    <!-- 背景口径：由实测证据决定；点一下按钮就能测，不用敲命令 -->
    <a-card size="small" class="mb">
      <a-space wrap>
        <span>背景口径：</span>
        <a-tag :color="bg.verified ? (bg.background === 'transparent' ? 'green' : 'blue') : 'orange'">
          {{ bg.background === 'transparent' ? '透明底' : '白底 #FFFFFF' }}
        </a-tag>
        <span class="hint">
          {{ bg.verified ? ('已实测' + (bg.probedAt ? '（' + new Date(bg.probedAt).toLocaleString() + '）' : '')) : '未实测：按白底跑（不无证据宣称透明底）' }}
        </span>
        <a-button size="small" type="primary" :loading="probing" :disabled="!counts.total || probing" @click="runProbe">
          检测透明底能力
        </a-button>
        <span v-if="probing" class="hint">正在跑：Codex 反推 + 豆包免费生成，约 1~4 分钟，请勿关页面</span>
        <span v-else-if="!counts.total" class="hint">先丢一张商品原图进收件目录，才能检测</span>
        <span v-else class="hint">拿收件目录第 1 张图试跑一次：Codex 走本机已配好的模型通道，豆包网页版免费；不新增密钥/计费</span>
      </a-space>
      <div v-if="probeResult" class="hint" style="margin-top: 6px">
        上次检测：{{ probeResult.ok ? '透明底可用' : ('不可用（' + (probeResult.error || '未知') + '）→ 已切白底') }}
      </div>
    </a-card>

    <!-- 控制条：计数 + 间隔设置 + 立即检查 + 手动触发 -->
    <a-card size="small" class="mb">
      <a-space wrap size="middle">
        <a-tag>待处理 {{ counts.pending }}</a-tag>
        <a-tag color="blue">处理中 {{ counts.processing }}</a-tag>
        <a-tag color="green">已完成 {{ counts.done }}</a-tag>
        <a-tag color="red">失败 {{ counts.failed }}</a-tag>
        <a-divider type="vertical" />
        <span>巡检间隔：</span>
        <a-select v-model:value="pollMinutes" style="width: 120px" @change="onPollMinutesChange">
          <a-select-option v-for="m in intervalOptions" :key="m" :value="m">{{ m }} 分钟</a-select-option>
          <a-select-option :value="-1">自定义…</a-select-option>
        </a-select>
        <a-input-number
          v-if="pollMinutes === -1"
          v-model:value="customMinutes"
          :min="1"
          :max="120"
          addon-after="分钟"
          style="width: 150px"
          @change="onCustomMinutesChange"
        />
        <a-tag v-else>每 {{ pollMinutes }} 分钟自动巡检一次</a-tag>
        <a-divider type="vertical" />
        <a-button size="small" :loading="loading" @click="poll">立即检查</a-button>
        <a-button size="small" :loading="starting" :disabled="!hasWork" @click="runAll(true)">
          演练（出提示词·推荐）
        </a-button>
        <a-button size="small" type="primary" :loading="starting" :disabled="!hasWork" @click="runAll(false)">
          真执行（豆包自动出图）
        </a-button>
        <span v-if="lastChecked" class="hint">上次巡检 {{ lastChecked }}</span>
      </a-space>
      <div style="margin-top: 8px">
        <a-space wrap>
          <span>自动抠图（服务端）：</span>
          <a-switch :checked="auto.enabled" checked-children="自动" un-checked-children="仅手动" @change="onAutoCutChange" />
          <a-input-number
            :value="auto.maxPerCycle"
            :min="1"
            :max="auto.maxPerCycleLimit || 200"
            :disabled="!auto.enabled"
            addon-before="每轮"
            addon-after="张"
            style="width: 190px"
            @change="onAutoMaxChange"
          />
          <span class="hint">
            <template v-if="auto.lastError">{{ auto.lastError }}</template>
            <template v-else-if="auto.lastResult">上次自动：{{ (auto.lastResult.at || '').slice(11, 19) }} 完成 {{ auto.lastResult.count }} 张（成功 {{ auto.lastResult.ok }}，失败 {{ auto.lastResult.failed }}）</template>
            <template v-else>默认关；打开后服务端发现未出图的图会自动跑（豆包窗口会跳到前台）</template>
          </span>
        </a-space>
      </div>
    </a-card>

    <!-- 任务进度（有抠图任务在跑/刚跑完时显示） -->
    <a-alert
      v-if="task"
      class="mb"
      :type="task.running ? 'info' : 'success'"
      show-icon
      :message="`抠图任务：${task.running ? '运行中' : task.status}｜${task.dryRun ? '演练' : '真执行'}｜${task.done}/${task.total}（成功 ${task.ok} / 跳过 ${task.skipped} / 失败 ${task.failed}）`"
    />

    <!-- 列表：四态 + 结果缩略预览（按需加载） -->
    <a-card size="small" :body-style="{ padding: '0' }">
      <template #title>
        <span>待抠图列表</span>
        <a-tag v-if="counts.total" style="margin-left: 8px">{{ counts.done }}/{{ counts.total }} 已完成</a-tag>
      </template>
      <template #extra>
        <a-button size="small" :loading="loading" @click="poll">刷新</a-button>
      </template>

      <a-table
        size="small"
        :columns="columns"
        :data-source="items"
        :loading="loading"
        :pagination="{ pageSize: 20, showSizeChanger: false, showTotal: (n) => `共 ${n} 张` }"
        row-key="name"
        :scroll="{ y: 420 }"
      >
        <template #emptyText>
          <a-empty description="收件目录里还没有图片">
            <span class="hint">把要抠的商品原图放进「{{ dirs.inputDir }}」，页面会自动巡检并处理</span>
          </a-empty>
        </template>
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'">
            <div>{{ record.name }}</div>
            <div class="hint">{{ humanBytes(record.bytes) }}</div>
          </template>
          <template v-else-if="column.key === 'status'">
            <a-tag :color="statusColor(record.status)">{{ statusLabel(record.status) }}</a-tag>
            <div v-if="record.failMessage" class="hint fail">{{ record.failMessage }}</div>
          </template>
          <template v-else-if="column.key === 'preview'">
            <div class="prev-box">
              <img v-if="thumbs[record.name]" :src="thumbs[record.name]" alt="产物预览" />
              <span v-else class="prev-empty">{{ record.result ? '点「预览」加载' : '尚无产物' }}</span>
            </div>
          </template>
          <template v-else-if="column.key === 'action'">
            <a-space size="small">
              <a-button v-if="record.result" size="small" type="link" @click="loadThumb(record.name)">预览</a-button>
              <a-button
                v-if="record.status !== 'processing'"
                size="small"
                type="link"
                @click="runOne(record, false)"
              >重抠</a-button>
            </a-space>
          </template>
        </template>
      </a-table>
    </a-card>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import {
  fetchCutoutState, fetchCutoutThumb, startTask, fetchDoubaoStatus, openDoubaoWindow, runCutoutProbe,
  runCutoutPull, saveCutoutPullSettings, openTaojinLogin, fetchCutoutPullStatus, saveCutoutAutoSettings,
} from '@/api/temu';

const POLL_KEY = 'cutout_poll_minutes';
const DEFAULT_MINUTES = 5;
const MAX_MINUTES = 120;
/** 首轮自动处理的上限：超过就当积压（只登记，让人点批量按钮） */
const SMALL_BATCH_MAX = 20;
/** 后端 start 会等整批跑完才返回：给足超时，否则默认 60s 会把「仍在正常跑」误报成失败 */
const START_TIMEOUT_MS = 30 * 60 * 1000;

const loading = ref(false);
const starting = ref(false);
const lastChecked = ref('');
const dirs = reactive({ inputDir: 'data/cutout/in', outDir: 'data/cutout/out', promptDir: 'data/cutout/prompts' });
const counts = reactive({ total: 0, pending: 0, processing: 0, done: 0, failed: 0 });
const items = ref([]);
const task = ref(null);
const doubao = reactive({ open: false, loggedIn: false });
const doubaoLoading = ref(false);
/** 当前背景口径（由实测证据决定；verified=false 说明还没跑探针，按白底跑） */
const bg = reactive({ background: 'white', source: 'no-evidence', verified: false, probedAt: null });
const probing = ref(false);
const probeResult = ref(null);
/** 图源（淘金出海「待整理」）状态：登录态 / 自动拉取开关与间隔 / 上次结果 */
const taojin = reactive({ open: false, loggedIn: false, hint: null });
const taojinLoading = ref(false);
const pulling = ref(false);
const pull = reactive({ enabled: true, intervalMinutes: 15, intervals: [5, 15, 30, 60], running: false, progress: null, lastAt: null, lastResult: null, lastError: null });
const pullInterval = ref(15);
const pullStatus = ref(0);
/** 服务端自动抠图状态（开关/每轮上限/上次结果） */
const auto = reactive({ enabled: true, maxPerCycle: 20, maxPerCycleLimit: 200, lastRunAt: null, lastResult: null, lastError: null });

/** 巡检间隔（分钟）：1/5/10/30 + 自定义；存 localStorage，默认 5 分钟，初值夹到 1..120 */
const intervalOptions = [1, 5, 10, 30];
function readInitialMinutes() {
  let v = DEFAULT_MINUTES;
  try {
    const raw = Number(localStorage.getItem(POLL_KEY));
    if (Number.isFinite(raw) && raw > 0) v = Math.min(MAX_MINUTES, Math.max(1, Math.round(raw)));
  } catch { /* 隐私模式下读不了就用默认值 */ }
  return v;
}
const initialMinutes = readInitialMinutes();
// 存的是自定义值（不在预设项里）时直接把选择器置为「自定义…」，否则显示会空白
const initialIsPreset = intervalOptions.includes(initialMinutes);
const pollMinutes = ref(initialIsPreset ? initialMinutes : -1);
const customMinutes = ref(initialMinutes);

const hasWork = computed(() => counts.pending > 0 || counts.failed > 0);
const columns = [
  { title: '图片', key: 'name' },
  { title: '状态', key: 'status', width: 160 },
  { title: '产物预览', key: 'preview', width: 140 },
  { title: '操作', key: 'action', width: 120 },
];

const humanBytes = (n) => {
  if (n === null || n === undefined) return '尺寸未知';
  if (n < 1024) return `${n}B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)}KB`;
  return `${(n / 1048576).toFixed(1)}MB`;
};
const statusLabel = (s) => ({ pending: '待处理', processing: '处理中', done: '已完成', failed: '失败' }[s] ?? s);
const statusColor = (s) => ({ pending: 'default', processing: 'blue', done: 'green', failed: 'red' }[s] ?? 'default');

/* ── 结果缩略图：按需加载 + in-flight 去重 + 孤儿回收
   （产物 PNG 是 MB 级，不能对全量清单预加载，也不能只增不减） */
const thumbs = reactive({});
const inflight = new Set();

async function loadThumb(name) {
  if (thumbs[name] || inflight.has(name)) return;
  inflight.add(name);
  try {
    const blob = await fetchCutoutThumb(name);
    if (!blob) return;
    if (thumbs[name]) URL.revokeObjectURL(thumbs[name]);
    thumbs[name] = URL.createObjectURL(blob);
  } catch (e) {
    message.error('加载缩略图失败：' + e.message);
  } finally {
    inflight.delete(name);
  }
}
function dropThumb(name) {
  if (!thumbs[name]) return;
  URL.revokeObjectURL(thumbs[name]);
  delete thumbs[name];
}
function revokeAllThumbs() {
  for (const k of Object.keys(thumbs)) dropThumb(k);
}
/** 列表里已经消失的图（被删/改名）要把对象 URL 回收掉 */
function syncThumbs() {
  const alive = new Set(items.value.map((i) => i.name));
  for (const k of Object.keys(thumbs)) if (!alive.has(k)) dropThumb(k);
}

/* ── 巡检：定时与「立即检查」共用同一个 poll() ───────────────── */
/** 已**成功提交处理**的文件名。故意不用「见过」：没处理成功的名字下一轮仍要被当新图 */
const processedNames = new Set();
let firstRound = true;
/** 自动处理防重入：一轮触发没结束时不再触发第二轮 */
let arming = false;

const laterTimers = new Set();
function laterPoll(ms = 1500) {
  const id = setTimeout(() => { laterTimers.delete(id); poll(); }, ms);
  laterTimers.add(id);
}

async function poll() {
  loading.value = true;
  try {
    const st = await fetchCutoutState();
    items.value = st.items ?? [];
    for (const k of Object.keys(counts)) counts[k] = 0;   // 先清零：后端少回一键时不留旧值
    Object.assign(counts, st.counts ?? {});
    Object.assign(dirs, st.dirs ?? {});
    Object.assign(bg, st.background ?? {});
    if (st.pull) {
      Object.assign(pull, st.pull);
      pullInterval.value = st.pull.intervalMinutes ?? pullInterval.value;
      pullStatus.value = st.pull.orderStatus ?? pullStatus.value;
      pulling.value = !!st.pull.running;
    }
    if (st.auto) Object.assign(auto, st.auto);
    task.value = st.task ?? null;
    lastChecked.value = new Date().toLocaleTimeString();
    syncThumbs();

    const fresh = items.value.filter((i) => i.status === 'pending' && !processedNames.has(i.name));
    if (firstRound) {
      firstRound = false;
      if (!fresh.length) return;
      // 首轮：少量待处理（例如自动拉取刚拉进来的几张）直接当新图处理；
      // 积压很多时只登记并提示，避免一开页面就批量跑几百张
      if (fresh.length > SMALL_BATCH_MAX) {
        for (const i of fresh) processedNames.add(i.name);
        message.info('发现 ' + fresh.length + ' 张待处理，已登记不自动跑；点「开始抠图」批量处理');
        return;
      }
      await autoProcess(fresh);
      return;
    }
    if (fresh.length) await autoProcess(fresh);
  } catch (e) {
    message.error('巡检失败：' + e.message);
  } finally {
    loading.value = false;
  }
}

/**
 * 新图到达：先演练（出提示词并落档）再真执行（复用同一段提示词）。
 * 只有**真执行提交成功**后才登记进 processedNames —— 任何提前登记都会让这批图
 * 在「任务运行中/未登录/防重入」等分支下被永久漏掉。
 */
async function autoProcess(fresh) {
  if (arming) return;
  if (auto.enabled) return;                   // 服务端自动抠图开着时，页面不抢：避免两边同时起（会 409/双跑）
  if (task.value?.running) return;          // 有任务在跑：不登记，等它结束后再当新图处理
  if (!doubao.loggedIn) {
    message.warning(`发现 ${fresh.length} 张新图，但豆包未登录——点「打开豆包窗口登录一次」，登录后会自动处理`);
    return;                                  // 不登记：登录后的下一轮仍会被当新图
  }
  arming = true;
  const payload = fresh.map((i) => ({ key: i.name, label: i.name, payload: { file: i.name } }));
  try {
    const dry = await startTask('cutout', { items: payload, options: taskOptions('codex'), dryRun: true }, { timeout: START_TIMEOUT_MS });
    if (dry?.started === false) { message.warning('演练没启动：' + (dry.reason ?? '已有任务在跑')); return; }
    const real = await startTask('cutout', { items: payload, options: taskOptions('reuse'), dryRun: false }, { timeout: START_TIMEOUT_MS });
    // 只有真执行**确实启动**了才登记；否则这批图下轮还要当新图（否则就永久漏掉）
    if (real?.started === false) { message.warning('真执行没启动（' + (real.reason ?? '已有任务在跑') + '），下轮会重试'); return; }
    for (const i of fresh) processedNames.add(i.name);
    message.success(`已抠图 ${fresh.length} 张（免费通道）`);
    laterPoll();
  } catch (e) {
    message.error('自动处理失败（下轮会重试）：' + e.message);
  } finally {
    arming = false;
  }
}

/** promptMode：演练用 codex 生成并落档；真执行用 reuse 复用同一段提示词（Codex 非确定）
 *  不传 background：由任务默认值决定（读 TASK-001 探针证据；无证据→白底），页面不替它宣称透明底 */
function taskOptions(promptMode) {
  return {
    provider: 'doubao-web',
    inputDir: dirs.inputDir,
    outDir: dirs.outDir,
    promptDir: dirs.promptDir,
    promptMode,
    skipExisting: 'skip',
  };
}

/** 手动触发：全量演练或真执行 */
async function runAll(dryRun) {
  const targets = items.value.filter((i) => i.status !== 'done');
  if (!targets.length) { message.info('没有待处理的图片'); return; }
  if (!dryRun && !doubao.loggedIn) { message.warning('豆包未登录，请先点「打开豆包窗口登录一次」'); return; }
  starting.value = true;
  try {
    const payload = targets.map((i) => ({ key: i.name, label: i.name, payload: { file: i.name } }));
    const res = await startTask('cutout', {
      items: payload, options: taskOptions(dryRun ? 'codex' : 'reuse'), dryRun,
    }, { timeout: START_TIMEOUT_MS });
    if (res?.started === false) { message.warning('没启动：' + (res.reason ?? '已有任务在跑，等它跑完')); return; }
    if (!dryRun) for (const i of targets) processedNames.add(i.name);
    message.success(`${dryRun ? '演练' : '已开始抠图'} ${payload.length} 张${dryRun ? '（只出提示词，不花钱）' : '（免费通道）'}`);
    laterPoll();
  } catch (e) {
    message.error('启动失败：' + e.message);
  } finally {
    starting.value = false;
  }
}

/** 单张重抠：必须用 redo，否则会被 skipExisting 直接跳过（按钮语义落空） */
async function runOne(record, dryRun) {
  if (!dryRun && !doubao.loggedIn) { message.warning('豆包未登录，请先点「打开豆包窗口登录一次」'); return; }
  starting.value = true;
  try {
    await startTask('cutout', {
      items: [{ key: record.name, label: record.name, payload: { file: record.name } }],
      options: { ...taskOptions(dryRun ? 'codex' : 'reuse'), skipExisting: 'redo' },
      dryRun,
    }, { timeout: START_TIMEOUT_MS });
    dropThumb(record.name);                  // 旧产物预览作废：重抠后要重新加载
    message.success(`${dryRun ? '演练' : '已开始重抠'}：${record.name}`);
    laterPoll();
  } catch (e) {
    message.error('启动失败：' + e.message);
  } finally {
    starting.value = false;
  }
}

/* ── 定时器：间隔改了就立刻重建 ─────────────────── */
let timer = null;
function restartTimer() {
  if (timer) clearInterval(timer);
  const minutes = pollMinutes.value > 0 ? pollMinutes.value : customMinutes.value;
  timer = setInterval(poll, Math.max(1, Math.min(MAX_MINUTES, minutes)) * 60 * 1000);
}
function persistMinutes(m) {
  try { localStorage.setItem(POLL_KEY, String(m)); } catch { /* 隐私模式下写不了就算了 */ }
}
function onPollMinutesChange() {
  // 选「自定义…」时保留 -1，让输入框显出来；具体值等 onCustomMinutesChange
  if (pollMinutes.value === -1) return;
  customMinutes.value = pollMinutes.value;
  persistMinutes(pollMinutes.value);
  restartTimer();
  message.success(`巡检间隔已改为每 ${pollMinutes.value} 分钟`);
}
function onCustomMinutesChange() {
  const m = Math.max(1, Math.min(MAX_MINUTES, Number(customMinutes.value) || DEFAULT_MINUTES));
  customMinutes.value = m;
  pollMinutes.value = -1;
  persistMinutes(m);
  restartTimer();
}

/* ── 豆包状态 ────────────────────────────────── */
async function loadDoubaoStatus() {
  doubaoLoading.value = true;
  try {
    Object.assign(doubao, (await fetchDoubaoStatus()) ?? {});
  } catch (e) {
    message.error('读豆包状态失败：' + e.message);
  } finally {
    doubaoLoading.value = false;
  }
}
async function openDoubao() {
  doubaoLoading.value = true;
  try {
    Object.assign(doubao, (await openDoubaoWindow()) ?? {});
    if (doubao.loggedIn) message.success('豆包已登录，可以直接抠图了');
    else message.info('窗口已打开，请在里面登录豆包（扫码或手机号），登完点「刷新状态」');
  } catch (e) {
    message.error('打开豆包窗口失败：' + e.message);
  } finally {
    doubaoLoading.value = false;
  }
}

/** 检测透明底能力：服务端跑一次探针（Codex 反推 + 豆包免费生成 + alpha 校验），写证据并切口径 */
async function runProbe() {
  if (!counts.total) { message.warning('收件目录里没有图片，先放一张商品原图'); return; }
  probing.value = true;
  probeResult.value = null;
  message.info('开始检测（约 1~4 分钟，期间会调 Codex 与豆包网页版，均免费）');
  try {
    const r = await runCutoutProbe();
    probeResult.value = r;
    if (r?.ok) message.success('透明底可用：已把背景口径切为「透明底」');
    else message.warning('透明底不可用（' + (r?.error ?? '未知原因') + '）：已回退白底');
    await poll();
  } catch (e) {
    message.error('检测失败：' + e.message);
  } finally {
    probing.value = false;
  }
}

/* ── 图源：淘金出海「待整理」拉取 ─────────────────── */
async function loadPullStatus() {
  try {
    const r = await fetchCutoutPullStatus();
    Object.assign(pull, r ?? {});
    Object.assign(taojin, r?.taojin ?? {});
    pullInterval.value = r?.intervalMinutes ?? pullInterval.value;
    pulling.value = !!r?.running;
  } catch { /* 淘金窗口没开也不该打断页面（后端已回「未登录」态） */ }
}

async function openTaojin() {
  taojinLoading.value = true;
  try {
    Object.assign(taojin, (await openTaojinLogin()) ?? {});
    if (taojin.loggedIn) message.success('淘金出海已登录，可以拉取待整理图片了');
    else message.info('窗口已打开，请在订单页登录一次，登完点「立即拉取待整理图片」');
  } catch (e) {
    message.error('打开淘金出海窗口失败：' + e.message);
  } finally {
    taojinLoading.value = false;
  }
}

async function runPull() {
  pulling.value = true;
  message.info('开始拉取「待整理」订单图（订单多时需几十秒）…');
  try {
    const r = await runCutoutPull();
    if (r?.ok) message.success('拉到订单 ' + r.orderCount + ' 条 → 图 ' + r.imageCount + ' 张（成功 ' + r.downloaded + '）');
    else message.warning('拉取未完成：' + (r?.error ?? '未知原因'));
    await loadPullStatus();
    await poll();
  } catch (e) {
    message.error('拉取失败：' + e.message);
  } finally {
    pulling.value = false;
  }
}

async function onPullEnabledChange(v) {
  try {
    await saveCutoutPullSettings({ enabled: v });
    pull.enabled = v;
    message.success(v ? '已开启自动拉取（服务端定时，关页面也会拉）' : '已关闭自动拉取（仍可手动拉）');
  } catch (e) {
    message.error('保存设置失败：' + e.message);
    pull.enabled = !v;
  }
}

async function onPullIntervalChange(v) {
  try {
    await saveCutoutPullSettings({ intervalMinutes: v });
    message.success('自动拉取间隔已改为每 ' + v + ' 分钟');
  } catch (e) {
    message.error('保存设置失败：' + e.message);
  }
}

async function onPullStatusChange(v) {
  try {
    await saveCutoutPullSettings({ orderStatus: v });
    message.success('拉取状态已改为「' + ((pull.statusOptions || []).find((o) => o.value === v)?.label ?? v) + '」');
  } catch (e) {
    message.error('保存设置失败：' + e.message);
  }
}

async function onAutoCutChange(v) {
  try {
    await saveCutoutAutoSettings({ enabled: v });
    auto.enabled = v;
    message.success(v ? '已开启服务端自动抠图（豆包窗口会跳到前台，关掉页面也会跑）' : '已关闭服务端自动抠图');
  } catch (e) {
    message.error('保存设置失败：' + e.message);
    auto.enabled = !v;
  }
}

async function onAutoMaxChange(v) {
  const n = Math.max(1, Math.min(auto.maxPerCycleLimit || 200, Number(v) || 20));
  try {
    await saveCutoutAutoSettings({ maxPerCycle: n });
    auto.maxPerCycle = n;
    message.success('自动抠图每轮上限已改为 ' + n + ' 张');
  } catch (e) {
    message.error('保存设置失败：' + e.message);
  }
}

function copyText(text) {
  if (!text) return;
  navigator.clipboard?.writeText(text).then(
    () => message.success('已复制'),
    () => message.error('复制失败'),
  );
}

onMounted(async () => {
  await Promise.all([loadDoubaoStatus(), loadPullStatus()]);
  await poll();
  restartTimer();
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  for (const id of laterTimers) clearTimeout(id);
  laterTimers.clear();
  revokeAllThumbs();
});
</script>

<style scoped>
.cutout-page :deep(.hint) { font-size: 12px; color: #8c8c8c; }
.cutout-page :deep(.fail) { color: #cf1322; }
.mb { margin-bottom: 12px; }
.dir-item { line-height: 1.6; }
.dir-label { color: #666; font-size: 12px; }
.dir-path { font-family: monospace; font-size: 12px; color: #333; word-break: break-all; }
.prev-box {
  width: 100px;
  height: 100px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #fafafa;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  overflow: hidden;
}
.prev-box img { max-width: 100%; max-height: 100%; object-fit: contain; }
.prev-empty { color: #bbb; font-size: 12px; }
</style>

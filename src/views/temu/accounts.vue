<template>
  <div class="crud-page">
    <a-card :bordered="false" class="block">
      <!-- ── 筛选 ─────────────────────────────── -->
      <a-form layout="inline" :model="query" class="filter-form" @submit.prevent>
        <a-form-item label="ID">
          <a-input v-model:value="query.id" placeholder="ID" allow-clear style="width: 120px" />
        </a-form-item>
        <a-form-item label="账号">
          <a-input v-model:value="query.account" placeholder="请输入账号" allow-clear style="width: 170px" />
        </a-form-item>
        <a-form-item label="备注">
          <a-input v-model:value="query.note" placeholder="请输入备注" allow-clear style="width: 170px" />
        </a-form-item>
        <a-form-item label="是否在线">
          <a-select v-model:value="query.online" style="width: 130px" :options="onlineFilterOptions" />
        </a-form-item>
        <a-form-item label="是否启用">
          <a-select v-model:value="query.enabled" style="width: 110px" :options="enabledFilterOptions" />
        </a-form-item>
        <a-form-item label="创建人">
          <a-input v-model:value="query.createdBy" placeholder="请输入创建人" allow-clear style="width: 150px" />
        </a-form-item>
        <a-form-item label="创建时间">
          <a-range-picker v-model:value="query.createdRange" value-format="YYYY-MM-DD" style="width: 240px" />
        </a-form-item>
        <a-form-item>
          <a-space>
            <a-button type="primary" :loading="loading" @click="reload(1)">查询</a-button>
            <a-button @click="resetQuery">重置</a-button>
          </a-space>
        </a-form-item>
      </a-form>

      <!-- ── 工具栏 ───────────────────────────── -->
      <div class="toolbar">
        <a-space wrap>
          <a-button type="primary" @click="openCreate">+ 创建</a-button>
          <a-button :disabled="!selectedRowKeys.length" @click="doBatchDelete">删除</a-button>
          <!-- 常亮：未勾选行时作用于**当前正在使用的店铺**（与「登录 Temu」同一语义）。
               之前「未勾选即禁用」会让人以为这个功能不在 —— 按钮灰着等于没有。 -->
          <a-button
            title="未勾选行时，作用于当前正在使用的店铺；勾选后作用于选中账号的店铺"
            @click="openBatchProxy"
          >IP隔离</a-button>
          <!-- 检测跟着刷新走：行里不再单独放「检测」链接（那是同一件事，只是多一次点击） -->
          <a-button
            title="刷新列表，并立刻按同一口径检测一轮在线状态"
            :loading="loading || detecting"
            @click="doRefresh"
          >刷新</a-button>
          <a-divider type="vertical" />
          <a-tooltip :title="autoCheckTooltip">
            <a-switch
              v-model:checked="autoCheck.enabled"
              checked-children="自动检测"
              un-checked-children="自动检测"
            />
          </a-tooltip>
          <a-select
            v-model:value="autoCheck.intervalMs"
            :options="autoCheckIntervals"
            :disabled="!autoCheck.enabled"
            title="自动检测间隔（只在账号管理页开着时才跑）"
            style="width: 104px"
          />
        </a-space>
        <span class="toolbar-hint">
          <template v-if="autoCheck.enabled">自动检测：{{ autoCheckStatus }}｜</template>
          共 {{ total }} 个账号
          <template v-if="meta.activeMallId">｜当前活跃店铺 ID：{{ meta.activeMallId }}</template>
        </span>
      </div>

      <!-- ── 表格 ─────────────────────────────── -->
      <a-table
        row-key="id"
        :columns="columns"
        :data-source="rows"
        :loading="loading"
        :row-selection="{ selectedRowKeys, onChange: (k) => (selectedRowKeys = k) }"
        :scroll="{ x: 1700 }"
        :pagination="{
          current: query.page,
          pageSize: query.size,
          total,
          showSizeChanger: true,
          showTotal: (t) => `共 ${t} 条`,
          onChange: (p, s) => { query.page = p; query.size = s; load(); },
        }"
        size="middle"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'online'">
            <!-- 三态必须分开显示：「未检测」不能显示成「离线」 -->
            <a-tooltip :title="record.lastCheckError || (record.online === null ? '尚未检测过' : '')">
              <a-tag :color="onlineView(record).color">{{ onlineView(record).label }}</a-tag>
            </a-tooltip>
          </template>
          <template v-else-if="column.key === 'enabled'">
            <a-tag :color="record.enabled ? 'green' : 'default'">{{ record.enabled ? '是' : '否' }}</a-tag>
          </template>
          <template v-else-if="column.key === 'autoRelogin'">
            <a-tag :color="record.autoRelogin ? 'blue' : 'default'">{{ record.autoRelogin ? '是' : '否' }}</a-tag>
          </template>
          <template v-else-if="column.key === 'malls'">
            <a-tag v-if="!record.malls.length" color="orange">未绑定</a-tag>
            <a-tag v-for="m in record.malls" :key="m.mallId" color="blue">
              {{ m.mallName || m.mallId }}
            </a-tag>
          </template>
          <template v-else-if="column.key === 'action'">
            <a-space size="small" wrap>
              <a @click="doLogin(record)">登录</a>
              <a @click="openBind(record)">绑定店铺</a>
              <a @click="openProxyFor(record)">IP管理</a>
              <a @click="openEdit(record)">修改</a>
              <a class="d-fail" @click="doDelete(record)">删除</a>
            </a-space>
          </template>
        </template>
      </a-table>
    </a-card>

    <!-- ── 创建 / 修改（照竞品「创建Temu账号」表单完整复刻：字段与顺序一致）── -->
    <a-modal
      v-model:open="editOpen"
      :title="editingId ? `修改Temu账号 #${editingId}` : '创建Temu账号'"
      :confirm-loading="saving"
      width="560px"
      ok-text="确定"
      cancel-text="取消"
      @ok="doSave"
    >
      <a-form layout="vertical">
        <a-form-item label="账号" required>
          <a-input v-model:value="form.account" placeholder="请输入账号" />
        </a-form-item>
        <a-form-item label="密码">
          <a-input-password
            v-model:value="form.password"
            placeholder="请输入密码"
            autocomplete="new-password"
          />
          <div v-if="editingId" class="field-hint">
            {{ editTarget?.hasPassword ? '已存过密码；留空即不改' : '还没存过密码' }}。
            凭据只进不出：读口只回「有没有」，不回原文。
          </div>
        </a-form-item>
        <a-form-item label="国际站Cookie">
          <a-textarea
            v-model:value="form.globalCookie"
            :rows="4"
            placeholder="请输入国际站Cookie"
          />
          <div v-if="editingId" class="field-hint">
            {{ editTarget?.hasCookie ? '已存过 Cookie；留空即不改' : '还没存过 Cookie' }}。
          </div>
        </a-form-item>
        <a-form-item label="备注">
          <a-input v-model:value="form.note" placeholder="请输入备注" />
        </a-form-item>
        <!-- 字段顺序对齐竞品「修改Temu账号」：是否启用 在 是否自动重登 **之前**。
             放最后会被弹窗滚动区截掉，看起来就像「少了是否启用」。 -->
        <a-form-item v-if="editingId" label="是否启用">
          <a-select v-model:value="form.enabled" :options="yesNoOptions" style="width: 100%" />
        </a-form-item>
        <a-form-item label="是否自动重登">
          <a-select v-model:value="form.autoRelogin" :options="yesNoOptions" style="width: 100%" />
          <div class="field-hint">期 1 只记录该开关；调度未实现（期 3）。</div>
        </a-form-item>
      </a-form>
    </a-modal>

    <!-- ── 绑定店铺（对齐竞品：勾选列表 + 标签 + 行内「分配IP」+ 顶部「一键分配店铺IP」）── -->
    <a-modal
      v-model:open="bindOpen"
      :title="`绑定店铺 · 账号 #${bindTarget?.id ?? ''}`"
      :confirm-loading="saving"
      width="760px"
      ok-text="确定"
      cancel-text="取消"
      @ok="doBind"
    >
      <a-alert type="info" show-icon style="margin-bottom: 12px">
        <template #message>选择需要绑定的店铺</template>
        <template #description>
          <div class="bind-tip">
            <span>
              勾选店铺后点击「确定」进行绑定。一个店铺同时只属于一个账号（换绑会自动从原账号移走）。
            </span>
            <a-button size="small" type="primary" :loading="autoAssigning" @click="doAutoAssign">
              一键分配店铺IP
            </a-button>
          </div>
        </template>
      </a-alert>

      <a-spin :spinning="mallsLoading">
        <div v-if="!bindShops.length" class="field-hint">
          没有拿到店铺列表（会话未返回店铺；可能未登录）。
        </div>
        <div v-for="s in bindShops" :key="s.mallId" class="bind-row">
          <a-checkbox
            :checked="bindSelected.includes(s.mallId)"
            @change="(e) => toggleBind(s.mallId, e.target.checked)"
          />
          <div class="bind-main">
            <div class="bind-title">
              <span class="bind-name">{{ s.mallName || '(未命名店铺)' }}</span>
              <a-tag v-if="s.managedLabel" :color="s.managedColor">{{ s.managedLabel }}</a-tag>
              <a-tag v-if="s.bound" color="red">已绑定</a-tag>
              <a-tag :color="s.proxy ? 'default' : 'orange'">
                {{ s.proxy ? '已分配IP' : '未分配IP' }}
              </a-tag>
            </div>
            <div class="bind-meta">
              店铺ID: {{ s.mallId }}
              <template v-if="s.proxy">
                　代理: {{ s.proxy.protocol }}://{{ s.proxy.host }}:{{ s.proxy.port }}
              </template>
            </div>
          </div>
          <div class="bind-ops">
            <a @click="openProxyForMall(s)">分配IP</a>
            <a v-if="s.bound" class="d-fail" @click="doUnbind(s)">解绑</a>
          </div>
        </div>
      </a-spin>

      <div class="bind-footer">已选择 {{ bindSelected.length }} 个店铺</div>
    </a-modal>

    <!-- 登录：工具栏**不放按钮**（竞品的工具栏也没有 —— 登录是行操作）。
         这里只挂一个 hide-button 的实例，把「进度浮窗 + start()」借给行操作的「登录」用，
         否则 session 过期后就没有任何登录入口了。 -->
    <TemuLogin ref="loginRef" hide-button @logged-in="load" />

    <!-- IP 隔离（复用既有弹窗，不另起一套） -->
    <ProxyIsolationModal
      v-model:open="proxyOpen"
      :mall-id="proxyMallId"
      :malls="proxyMalls"
      @changed="onProxyChanged"
    />
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { Modal, message } from 'ant-design-vue';
import { fetchSession } from '@/api/temu';
import { createLatestGuard } from '@/utils/latest';
import {
  accountMeta, listAccounts, createAccount, updateAccount, deleteAccounts,
  checkAccount, bindAccountMall, unbindAccountMall, loginAccount,
} from '@/api/accounts';
import ProxyIsolationModal from '@/components/ProxyIsolationModal.vue';
import TemuLogin from '@/components/TemuLogin.vue';
import { listProxies, autoAssignProxies } from '@/api/proxy';

const meta = reactive({ onlineStates: ['online', 'offline', 'unknown'], activeMallId: null });

const query = reactive({
  id: '', account: '', note: '', online: undefined, enabled: undefined,
  createdBy: '', createdRange: [], page: 1, size: 20,
});

const rows = ref([]);
const total = ref(0);
const loading = ref(false);
const selectedRowKeys = ref([]);
const saving = ref(false);
/** 工具栏登录组件实例：行操作的「登录」复用它，保证进度浮窗只有一份 */
const loginRef = ref(null);
/** 「未检测」必须与「离线」分开显示 —— 三态合并成一个灰点就再也分不出「查不了」和「不行」 */
function onlineView(record) {
  if (record.online === true) return { color: 'green', label: '在线' };
  if (record.online === false) return { color: 'red', label: '离线' };
  return { color: 'default', label: '未检测' };
}

const onlineFilterOptions = computed(() => [
  { value: '', label: '全部' },
  { value: 'online', label: '在线' },
  { value: 'offline', label: '离线' },
  { value: 'unknown', label: '未检测' },
]);
const enabledFilterOptions = [
  { value: '', label: '全部' },
  { value: '1', label: '是' },
  { value: '0', label: '否' },
];

const columns = [
  { title: 'ID', dataIndex: 'id', key: 'id', width: 90 },
  { title: '账号', dataIndex: 'account', key: 'account', width: 150 },
  { title: '备注', dataIndex: 'note', key: 'note', ellipsis: true },
  { title: '绑定店铺', key: 'malls', width: 180 },
  { title: '是否在线', key: 'online', width: 100 },
  { title: '是否启用', key: 'enabled', width: 100 },
  { title: '是否自动重登', key: 'autoRelogin', width: 120 },
  { title: '创建人', dataIndex: 'createdBy', key: 'createdBy', width: 150 },
  { title: '最后检测时间', dataIndex: 'lastCheckedAt', key: 'lastCheckedAt', width: 180 },
  { title: '创建时间', dataIndex: 'createdAt', key: 'createdAt', width: 180 },
  { title: '操作', key: 'action', width: 260, fixed: 'right' },
];

function params() {
  const [from, to] = query.createdRange ?? [];
  return {
    id: query.id || undefined,
    account: query.account || undefined,
    note: query.note || undefined,
    online: query.online || undefined,
    enabled: query.enabled || undefined,
    createdBy: query.createdBy || undefined,
    createdFrom: from || undefined,
    createdTo: to || undefined,
    page: query.page,
    size: query.size,
  };
}

/** 列表加载的竞态守卫（见 src/utils/latest.js）*/
const loadGuard = createLatestGuard();

async function load() {
  const seq = loadGuard.begin();
  loading.value = true;
  try {
    const r = await listAccounts(params());
    if (!loadGuard.isLatest(seq)) return; // 旧响应不许覆盖新选择
    rows.value = r.records ?? [];
    total.value = r.total ?? 0;
  } catch (e) {
    if (!loadGuard.isLatest(seq)) return;
    message.error('账号列表加载失败：' + e.message);
  } finally {
    if (loadGuard.isLatest(seq)) loading.value = false;
  }
}

function reload(page) {
  if (page) query.page = page;
  load();
}

function resetQuery() {
  Object.assign(query, {
    id: '', account: '', note: '', online: undefined, enabled: undefined,
    createdBy: '', createdRange: [], page: 1, size: query.size,
  });
  load();
}

// ── 创建 / 修改 ───────────────────────────────────────────
const editOpen = ref(false);
const editingId = ref(null);
const editTarget = ref(null);
// a-select 的 value **不接受布尔**（antd 会报 Invalid prop: Boolean）——内部一律用 '1'/'0'，
// 只在提交/回填两个边界处转布尔。
const yesNoOptions = [
  { value: '1', label: '是' },
  { value: '0', label: '否' },
];
/** 密码 / 国际站Cookie **不在表单里回填**（读口本来就不回原文）；留空即不改 */
const form = reactive({
  account: '', password: '', globalCookie: '', note: '', autoRelogin: '1', enabled: '1',
});

function openCreate() {
  editingId.value = null;
  editTarget.value = null;
  // 默认「是否自动重登 = 是」—— 与竞品一致
  Object.assign(form, { account: '', password: '', globalCookie: '', note: '', autoRelogin: '1', enabled: '1' });
  editOpen.value = true;
}

function openEdit(record) {
  editingId.value = record.id;
  editTarget.value = record;
  Object.assign(form, {
    account: record.account,
    password: '',        // 不回填：留空 = 不改
    globalCookie: '',
    note: record.note ?? '',
    autoRelogin: record.autoRelogin ? '1' : '0',
    enabled: record.enabled ? '1' : '0',
  });
  editOpen.value = true;
}

async function doSave() {
  if (!String(form.account ?? '').trim()) {
    message.warning('账号必填');
    return;
  }
  saving.value = true;
  try {
    if (editingId.value) {
      const patch = {
        account: form.account, note: form.note,
        enabled: form.enabled === '1', autoRelogin: form.autoRelogin === '1',
      };
      // 留空 = 不改（后端也会把空串剥掉，双保险）
      if (form.password) patch.password = form.password;
      if (form.globalCookie) patch.globalCookie = form.globalCookie;
      const r = await updateAccount(editingId.value, patch);
      message.success(`已更新账号 #${r.id}`);
    } else {
      // 不传 id：服务端自动分配（id 就是 profile 目录名，竞品表单也没这一栏）
      const r = await createAccount({
        account: form.account,
        password: form.password || undefined,
        globalCookie: form.globalCookie || undefined,
        note: form.note || undefined,
        autoRelogin: form.autoRelogin === '1',
      });
      message.success(`已创建账号 #${r.id}`);
    }
    editOpen.value = false;
    load();
  } catch (e) {
    message.error(e.message);
  } finally {
    saving.value = false;
  }
}

// ── 检测：刷新即检测 ／ 自动检测（页面级轮询）─────────────
//
// 边界必须显式，别让人以为「全都在后台自动测」：
//   · **页面级**：只有本页开着才跑，组件卸载立即停。后端不做常驻定时 —— 与代理健康巡检同一口径
//     （探测会发真实外网请求，频率是使用者的决定，不在后台跑成看不见的网络活动）。
//   · **只测判得动的**：期 1 后端只服务一个店铺（MALL_ID），拿别的账号去探测只会写回
//     「未判定 + 原因」，还会把上一次的真实结论（如「离线」）抹掉。所以只自动测**当前页**里
//     「已启用 且 绑定当前活跃店铺」的账号，其余行原样不动。
//   · **只检测、不登录**：判定离线只写回状态；重登仍由人点行「登录」触发
//     （「是否自动重登」的调度尚未实现）。
//   · **刷新即检测**：行里没有单独的「检测」入口，点「刷新」就按同一口径跑一轮。
const autoCheckIntervals = [
  { value: 60000, label: '1 分钟' },
  { value: 300000, label: '5 分钟' },
  { value: 900000, label: '15 分钟' },
  { value: 1800000, label: '30 分钟' },
];
/** 默认关：自动发起真实外网请求这种事，得由人先开一次，不替使用者决定 */
const autoCheck = reactive({ enabled: false, intervalMs: 300000, running: false, lastResult: null });
let autoCheckTimer = null;
/** 正在跑的那一轮：刷新撞上定时轮时复用它，不叠加请求 */
let roundInFlight = null;
/** 刷新按钮自己的忙碌态（定时轮在跑时不该让刷新一直转圈） */
const detecting = ref(false);

/** 这一行现在能不能被自动检测（口径与后端 check 路由的判定能力一致，不发注定白跑的请求） */
function autoCheckable(record) {
  if (!record.enabled) return false;
  if (!meta.activeMallId) return false;
  return (record.malls ?? []).some((m) => String(m.mallId) === String(meta.activeMallId));
}

const autoCheckTargets = computed(() => rows.value.filter(autoCheckable));

const autoCheckStatus = computed(() => {
  const every = autoCheckIntervals.find((i) => i.value === autoCheck.intervalMs)?.label ?? `${autoCheck.intervalMs}ms`;
  const n = autoCheckTargets.value.length;
  if (autoCheck.running) return `每 ${every} 测 ${n} 个，检测中…`;
  const r = autoCheck.lastResult;
  if (!r) return `每 ${every} 测 ${n} 个`;
  const at = new Date(r.at).toLocaleTimeString('zh-CN', { hour12: false });
  return `每 ${every} 测 ${n} 个，上次 ${at}：在线 ${r.online} / 离线 ${r.offline} / 未判定 ${r.unknown}`;
});

const autoCheckTooltip = computed(() => {
  const head = meta.activeMallId
    ? `自动检测：每轮只测本页里「已启用 且 绑定当前活跃店铺（${meta.activeMallId}）」的账号，现有 ${autoCheckTargets.value.length} 个。`
    : '自动检测：还没有店铺信息（未登录？），没有任何账号可判定 —— 期 1 只探测正在使用的那个店铺。';
  return head
    + '期 1 后端只服务一个店铺，其它账号探测只会回「未判定」并把上次结论抹掉，所以不自动测它们。'
    + '只检测并写回在线状态，不会自动登录；离开本页即停止。';
});

/**
 * 跑一轮：**串行**探测（并发等于同时开好几个真实请求，既没必要也不礼貌）。
 *
 * @param {{ followSwitch?: boolean }} opts followSwitch=true（定时轮）：中途关掉开关就立刻收手；
 *   刷新触发的轮次**不受开关影响** —— 人点了刷新就是在要一次结论。
 * @returns {Promise<null | { online: number, offline: number, unknown: number }>} 本轮计数；
 *   撞上正在跑的一轮就返回**同一轮**（不排队、不叠加）。
 */
async function runAutoCheckRound(opts = {}) {
  const followSwitch = opts.followSwitch === true;
  // 上一轮没跑完就丢掉这一拍 —— 排队只会让请求越积越多
  if (autoCheck.running) return roundInFlight;
  const ids = autoCheckTargets.value.map((r) => r.id);
  if (!ids.length) return null;

  const tally = { at: new Date().toISOString(), online: 0, offline: 0, unknown: 0 };
  autoCheck.running = true;
  roundInFlight = (async () => {
    try {
      for (const id of ids) {
        if (followSwitch && !autoCheck.enabled) break; // 已发出的那一条让它跑完
        try {
          const r = await checkAccount(id);
          // 就地替换这一行：不 load()，否则分页 / 筛选 / 勾选会被一起重置
          const i = rows.value.findIndex((x) => x.id === r.id);
          if (i >= 0) rows.value[i] = { ...rows.value[i], ...r };
          if (r.online === true) tally.online += 1;
          else if (r.online === false) tally.offline += 1;
          else tally.unknown += 1;
        } catch {
          // 单条失败不打断整轮，也不弹 toast（每一拍都弹就是刷屏）；下一拍会再试
          tally.unknown += 1;
        }
      }
    } finally {
      autoCheck.running = false;
      autoCheck.lastResult = tally;
      roundInFlight = null;
    }
    return tally;
  })();
  return roundInFlight;
}

/**
 * 刷新 = 重拉列表 + 立刻检测一轮（行里那个「检测」链接就此去掉）。
 * 汇总用**一条**提示反馈：逐条弹就是刷屏。
 */
async function doRefresh() {
  if (detecting.value) return;
  detecting.value = true;
  try {
    await load();
    const tally = await runAutoCheckRound();
    // 没有可检测的账号（没登录 → 没有活跃店铺 / 本页没有绑定它的行）：不弹没信息量的提示
    if (!tally) return;
    const text = `检测完成：在线 ${tally.online} / 离线 ${tally.offline} / 未判定 ${tally.unknown}`;
    if (tally.offline) message.warning(text);
    else message.success(text);
  } finally {
    detecting.value = false;
  }
}

function stopAutoCheck() {
  if (autoCheckTimer) { clearInterval(autoCheckTimer); autoCheckTimer = null; }
}

function startAutoCheck() {
  stopAutoCheck();
  if (!autoCheck.enabled) return;
  runAutoCheckRound({ followSwitch: true }); // 打开就先测一轮：给人即时反馈，而不是干等一个间隔
  // 定时轮受开关约束（关掉即收手）；刷新触发的轮次不受
  autoCheckTimer = setInterval(runAutoCheckRound.bind(null, { followSwitch: true }), autoCheck.intervalMs);
}

// 开关与间隔任一变化都重建定时器（间隔改了还沿用旧周期就是明摆着的假设置）
watch([() => autoCheck.enabled, () => autoCheck.intervalMs], startAutoCheck);
onUnmounted(stopAutoCheck);

// ── 登录 ──────────────────────────────────────────────────
/**
 * 登录：期 1 **只能登录「正在使用的那个店铺」** —— POST /api/login 不接受 accountId。
 * 所以这里必须如实分流，不能给一个看起来能点、点了没用的按钮。
 */
/**
 * 行操作「登录」= 用**这一行自己的账号与密码**登录（凭据在后端按 id 取，前端不接触密码）。
 *
 * 不像从前那样先弹一个“将要登录的是当前店铺”的确认框 —— 语义已经对齐，现在真的登这个账号。
 * 期 1 fail-closed：若该账号不是当前会话的账号，后端回 409（防串店），由组件崱出原因。
 */
function doLogin(record) {
  if (!record.hasPassword) {
    Modal.info({
      title: `账号 #${record.id} 还没存密码`,
      content: '行「登录」用的是该账号自己的账号+密码。请先点「修改」把密码填上，再回来登录。',
    });
    return;
  }
  // 交给登录组件：它负责进度浮窗与轮询（凭据不出前端）
  loginRef.value?.startWith(() => loginAccount(record.id));
}

// ── 绑定店铺 ────────────────────────────────────────────
const bindOpen = ref(false);
const bindTarget = ref(null);
const bindShops = ref([]);
const bindSelected = ref([]);
const mallsLoading = ref(false);
const autoAssigning = ref(false);

/** 托管类型：0=全托管 / 1=半托管（实测字段名 `managedType`）；取不到就不显示标签，不猜 */
const MANAGE_TAG = { 0: { label: '全托管', color: 'green' }, 1: { label: '半托管', color: 'blue' } };

/**
 * 弹窗要用的三份数据，合一次：
 *   ① 会话里的店铺列表（含托管类型）　② 该账号已绑哪些店　③ 代理池里哪些店已分配
 * 三者不在同一个接口里；任一项拿不到都不挡弹窗打开（拿不到的维度就不显示那个标签）。
 */
async function loadBindShops(record) {
  mallsLoading.value = true;
  try {
    const [s, pool] = await Promise.all([
      fetchSession().catch(() => null),
      listProxies({ page: 1, size: 200 }).catch(() => null),
    ]);
    const boundIds = new Set((record?.malls ?? []).map((m) => String(m.mallId)));
    const proxyByMall = new Map();
    for (const p of pool?.records ?? []) {
      if (p.assignedMallId) proxyByMall.set(String(p.assignedMallId), p);
    }
    bindShops.value = (s?.malls ?? []).map((m) => {
      const tag = MANAGE_TAG[m.managedType] ?? null;
      return {
        mallId: String(m.mallId),
        mallName: m.mallName ?? '',
        bound: boundIds.has(String(m.mallId)),
        proxy: proxyByMall.get(String(m.mallId)) ?? null,
        managedLabel: tag?.label ?? '',
        managedColor: tag?.color ?? 'default',
      };
    });
  } finally {
    mallsLoading.value = false;
  }
}

async function openBind(record) {
  bindTarget.value = record;
  bindSelected.value = [];
  bindShops.value = [];
  bindOpen.value = true;
  await loadBindShops(record);
}

function toggleBind(mallId, checked) {
  const rest = bindSelected.value.filter((x) => x !== mallId);
  bindSelected.value = checked ? [...rest, mallId] : rest;
}

async function doBind() {
  const ids = [...bindSelected.value];
  if (!ids.length) { message.warning('请先勾选要绑定的店铺'); return; }
  saving.value = true;
  try {
    for (const mallId of ids) {
      const shop = bindShops.value.find((x) => x.mallId === mallId);
      await bindAccountMall(bindTarget.value.id, { mallId, mallName: shop?.mallName || undefined });
    }
    message.success(`已绑定 ${ids.length} 个店铺`);
    bindSelected.value = [];
    load();
    await loadBindShops(bindTarget.value);
  } catch (e) {
    message.error(e.message);
  } finally {
    saving.value = false;
  }
}

/**
 * 一键分配店铺IP：作用于**勾选的**店铺；一个都没勾时作用于**该账号已绑定的**店铺。
 * 不碰既没勾也没绑的店 —— 那等于擅自替别的账号配代理。
 * 逐店结果分开回（`assigned` / `skipped`），跳过的原因如实列出来，不静默。
 */
async function doAutoAssign() {
  const bound = bindShops.value.filter((s) => s.bound).map((s) => s.mallId);
  const ids = bindSelected.value.length ? [...bindSelected.value] : bound;
  if (!ids.length) { message.warning('请先勾选店铺（或先把店铺绑到这个账号）'); return; }
  autoAssigning.value = true;
  try {
    const r = await autoAssignProxies(ids);
    const ok = r?.assigned?.length ?? 0;
    const skip = r?.skipped ?? [];
    if (ok) message.success(`已给 ${ok} 个店铺分配了代理`);
    if (skip.length) {
      Modal.info({
        title: `${skip.length} 个店铺没能分配`,
        content: skip.map((s) => `${s.mallId}：${s.reason}`).join('；'),
      });
    } else if (!ok) {
      message.warning('没有可分配的店铺');
    }
    // 「未体检过」的代理按现有口径算可用，但**体检没过会 fail-closed** —— 所以这里明确提醒，
    // 不然用户会莫名其妙地发现“刚配好代理，工具反而用不了了”。
    const unchecked = (r?.assigned ?? []).filter((a) => a.lastCheckedAt == null);
    if (unchecked.length) {
      message.warning(`其中 ${unchecked.length} 条从没体检过 —— 建议先在 IP 隔离弹窗点「体检全部」确认可用`, 6);
    }
    await loadBindShops(bindTarget.value);
    load();
  } catch (e) {
    message.error(e.message);
  } finally {
    autoAssigning.value = false;
  }
}

async function doUnbind(shop) {
  try {
    await unbindAccountMall(bindTarget.value.id, shop.mallId);
    message.success('已解绑');
    load();
    await loadBindShops(bindTarget.value);
  } catch (e) {
    message.error(e.message);
  }
}

/** 行内「分配IP」= 复用既有的 IP 隔离弹窗，作用域就只有这一个店铺 */
function openProxyForMall(shop) {
  proxyMallId.value = String(shop.mallId);
  proxyMalls.value = [{ tag: 'shop', ID: String(shop.mallId), mallName: shop.mallName || shop.mallId }];
  proxyOpen.value = true;
}

/** IP 隔离弹窗里改完代理 → 账号列表与（若开着）绑定弹窗都要重拉，否则标签是旧的 */
async function onProxyChanged() {
  load();
  if (bindOpen.value && bindTarget.value) await loadBindShops(bindTarget.value);
}

// ── 删除 ────────────────────────────────────────────────
function doDelete(record) {
  Modal.confirm({
    title: `删除账号 #${record.id}？`,
    content: '会同时清掉它的店铺绑定（不会动 Temu 上的任何东西）。',
    okType: 'danger',
    async onOk() {
      try {
        await deleteAccounts([record.id]);
        message.success('已删除');
        load();
      } catch (e) {
        message.error(e.message);
      }
    },
  });
}

function doBatchDelete() {
  const ids = [...selectedRowKeys.value];
  Modal.confirm({
    title: `删除选中的 ${ids.length} 个账号？`,
    content: '会同时清掉它们的店铺绑定（不会动 Temu 上的任何东西）。',
    okType: 'danger',
    async onOk() {
      try {
        await deleteAccounts(ids);
        selectedRowKeys.value = [];
        message.success(`已删除 ${ids.length} 个`);
        load();
      } catch (e) {
        message.error(e.message);
      }
    },
  });
}

// ── IP 隔离（复用既有弹窗）───────────────────────────────
const proxyOpen = ref(false);
const proxyMallId = ref('');
const proxyMalls = ref([]);

function openProxyFor(record) {
  const list = record.malls ?? [];
  if (!list.length) { message.warning('该账号还没有绑定店铺，无法做 IP 隔离'); return; }
  proxyMallId.value = String(list[0].mallId);
  proxyMalls.value = list.map((m) => ({ tag: 'shop', ID: String(m.mallId), mallName: m.mallName || m.mallId }));
  proxyOpen.value = true;
}

/**
 * IP隔离（工具栏）：未勾选行时作用于**当前正在使用的店铺**（与「登录 Temu」同一语义），
 * 勾选后作用于选中账号的店铺。
 *
 * 为什么不再「未勾选即禁用」：按钮灰着等于没有 —— 实测反馈就是「很明显少了一个 IP 隔离的按钮」。
 * 而这个动作本来就有一个合理默认对象（当前店铺），没必要把它藏在一个前提条件后面。
 */
function openBatchProxy() {
  const picked = rows.value.filter((r) => selectedRowKeys.value.includes(r.id) && (r.malls ?? []).length);
  if (picked.length) { openProxyFor(picked[0]); return; }

  // 没勾选（或勾选的账号都没绑店）→ 退回当前活跃店铺；malls 不传，让弹窗自己按 mallId 兜底标签
  if (!meta.activeMallId) { message.warning('还没有店铺信息（未登录？），无法做 IP 隔离'); return; }
  proxyMallId.value = String(meta.activeMallId);
  proxyMalls.value = [];
  proxyOpen.value = true;
}

onMounted(async () => {
  try {
    Object.assign(meta, await accountMeta());
  } catch { /* 拿不到 meta 不影响列表；下拉用本地默认值 */ }
  load();
});
</script>

<style scoped>
.block { margin-bottom: 16px; }
.filter-form :deep(.ant-form-item) {
  margin-bottom: 12px;
}
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
  gap: 12px;
  flex-wrap: wrap;
}
.toolbar-hint {
  color: #8c8c8c;
  font-size: 12px;
}
.field-hint {
  color: #8c8c8c;
  font-size: 12px;
  margin-top: 4px;
}
.d-fail {
  color: #cf1322;
}

/* 绑定店铺弹窗（对齐竞品的勾选列表）*/
.bind-tip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.bind-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 4px;
  border-bottom: 1px solid #f0f0f0;
}
.bind-main {
  flex: 1;
  min-width: 0;
}
.bind-title {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.bind-name {
  font-weight: 600;
}
.bind-meta {
  margin-top: 2px;
  font-size: 12px;
  color: #8c8c8c;
}
.bind-ops {
  display: flex;
  gap: 12px;
  flex: none;
}
.bind-footer {
  margin-top: 12px;
  text-align: right;
  color: #8c8c8c;
  font-size: 12px;
}
</style>

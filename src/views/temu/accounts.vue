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
          <a-button :loading="loading" @click="reload()">刷新</a-button>
        </a-space>
        <span class="toolbar-hint">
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
              <a @click="doCheck(record)">检测</a>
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

    <!-- ── 绑定店铺 ──────────────────────────────── -->
    <a-modal
      v-model:open="bindOpen"
      :title="`绑定店铺 · 账号 #${bindTarget?.id ?? ''}`"
      :confirm-loading="saving"
      width="560px"
      ok-text="确定"
      cancel-text="取消"
      @ok="doBind"
    >
      <a-alert
        type="warning"
        show-icon
        style="margin-bottom: 12px"
        message="一个店铺同时只能属于一个账号 —— 换绑会自动把它从原账号移走。"
      />
      <a-form layout="vertical">
        <a-form-item label="选择店铺（来自当前会话；未登录时可能为空）">
          <a-select
            v-model:value="bindMallId"
            allow-clear
            placeholder="选择或直接在下面手填"
            :options="mallOptions"
            :loading="mallsLoading"
          />
        </a-form-item>
        <a-form-item label="店铺 ID">
          <a-input v-model:value="bindMallId" placeholder="如 634418231468795" />
        </a-form-item>
        <a-form-item label="店铺名（可选）">
          <a-input v-model:value="bindMallName" placeholder="如 Hearth Wares" />
        </a-form-item>
        <a-divider style="margin: 8px 0">已绑定</a-divider>
        <a-tag v-for="m in bindTarget?.malls ?? []" :key="m.mallId" color="blue" closable @close="doUnbind(m)">
          {{ m.mallName || m.mallId }}
        </a-tag>
        <span v-if="!(bindTarget?.malls ?? []).length" class="field-hint">还没有绑定任何店铺。</span>
      </a-form>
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
      @changed="load()"
    />
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { Modal, message } from 'ant-design-vue';
import { fetchSession } from '@/api/temu';
import {
  accountMeta, listAccounts, createAccount, updateAccount, deleteAccounts,
  checkAccount, bindAccountMall, unbindAccountMall, loginAccount,
} from '@/api/accounts';
import ProxyIsolationModal from '@/components/ProxyIsolationModal.vue';
import TemuLogin from '@/components/TemuLogin.vue';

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

async function load() {
  loading.value = true;
  try {
    const r = await listAccounts(params());
    rows.value = r.records ?? [];
    total.value = r.total ?? 0;
  } catch (e) {
    message.error('账号列表加载失败：' + e.message);
  } finally {
    loading.value = false;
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

// ── 检测 / 登录 ──────────────────────────────────────────
async function doCheck(record) {
  try {
    const r = await checkAccount(record.id);
    if (r.online === true) message.success(`账号 #${r.id} 在线`);
    else if (r.online === false) message.error(`账号 #${r.id} 离线：${r.lastCheckError || '未给出原因'}`);
    else message.warning(`账号 #${r.id} 未能判定：${r.lastCheckError || '未知原因'}`);
    load();
  } catch (e) {
    message.error('检测失败：' + e.message);
  }
}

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
const bindMallId = ref('');
const bindMallName = ref('');
const mallOptions = ref([]);
const mallsLoading = ref(false);

async function openBind(record) {
  bindTarget.value = record;
  bindMallId.value = '';
  bindMallName.value = '';
  bindOpen.value = true;
  mallsLoading.value = true;
  try {
    const s = await fetchSession();
    mallOptions.value = (s?.malls ?? []).map((m) => ({
      value: String(m.mallId),
      label: `${m.mallName || '(未命名店铺)'} · ${m.mallId}`,
    }));
  } catch {
    mallOptions.value = []; // 会话不可用不该挡住手填 mallId
  } finally {
    mallsLoading.value = false;
  }
}

async function doBind() {
  if (!bindMallId.value) { message.warning('请选择或填写店铺 ID'); return; }
  saving.value = true;
  try {
    const r = await bindAccountMall(bindTarget.value.id, {
      mallId: bindMallId.value,
      mallName: bindMallName.value || undefined,
    });
    bindTarget.value = r;
    bindMallId.value = '';
    bindMallName.value = '';
    message.success('已绑定');
    load();
  } catch (e) {
    message.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function doUnbind(m) {
  try {
    await unbindAccountMall(bindTarget.value.id, m.mallId);
    const r = await listAccounts({ id: bindTarget.value.id });
    bindTarget.value = r.records?.[0] ?? bindTarget.value;
    message.success('已解绑');
    load();
  } catch (e) {
    message.error(e.message);
  }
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
</style>

<template>
  <a-modal
    v-model:open="open"
    title="IP隔离"
    width="1180px"
    :footer="null"
    :mask-closable="false"
    @cancel="onClose"
  >
    <!-- ── 筛选区（对标竞品：ID / IP / 已分配账号 / 过期时间 / 创建人 / 创建时间）── -->
    <a-form layout="inline" class="px-filter">
      <a-form-item label="ID">
        <a-input v-model:value="q.keyword" placeholder="ID 或 IP" allow-clear style="width: 150px" @press-enter="reload(1)" />
      </a-form-item>
      <a-form-item label="已分配账号">
        <a-select
          v-model:value="q.mallId"
          :options="mallOptions"
          placeholder="请选择店铺"
          allow-clear
          show-search
          style="width: 200px"
        />
      </a-form-item>
      <a-form-item label="代理状态">
        <a-select
          v-model:value="q.status"
          :options="statusOptions"
          placeholder="全部"
          allow-clear
          style="width: 130px"
        />
      </a-form-item>
      <a-form-item label="过期时间">
        <a-range-picker v-model:value="q.expireRange" value-format="YYYY-MM-DD" style="width: 230px" />
      </a-form-item>
      <a-form-item label="创建人">
        <a-input v-model:value="q.createdBy" placeholder="请输入创建人" allow-clear style="width: 130px" @press-enter="reload(1)" />
      </a-form-item>
      <a-form-item label="创建时间">
        <a-range-picker v-model:value="q.createdRange" value-format="YYYY-MM-DD" style="width: 230px" />
      </a-form-item>
      <a-form-item>
        <a-space>
          <a-button type="primary" :loading="loading" @click="reload(1)">查询</a-button>
          <a-button @click="resetQuery">重置</a-button>
        </a-space>
      </a-form-item>
    </a-form>

    <!-- ── 双 tab（manual = 自带代理 / bit = 比特IP），各自带条数 ── -->
    <a-tabs v-model:activeKey="tab" @change="reload(1)">
      <a-tab-pane v-for="t in tabDefs" :key="t.key">
        <template #tab>
          <span>{{ t.label }}<a-badge :count="stats.bySource?.[t.key] ?? 0" :show-zero="false" :offset="[8, -2]" /></span>
        </template>
      </a-tab-pane>
    </a-tabs>

    <!-- ── 顶部数字 + 网段告警 ── -->
    <div class="px-stats">
      <a-space wrap>
        <a-tag color="green">正常 {{ stats.normal }}</a-tag>
        <a-tag color="default">已过期 {{ stats.expired }}</a-tag>
        <a-tag color="orange">已分配 {{ stats.assigned }}</a-tag>
        <a-tag>共 {{ stats.total }}</a-tag>
      </a-space>
      <a-alert
        v-if="subnet.overflow && subnet.overflow.length"
        type="warning"
        show-icon
        class="px-subnet-alert"
        :message="`网段超限：${subnet.overflow.join('、')} 超过 ${subnet.maxPerSubnet} 个活跃店铺，建议重新分配`"
      />
      <!-- ASN 维度只展示、不阻断：/24 的 3 有行业惯例，ASN 没有可引用的阈值，
           而「同一供应商给几个不同 /24」本就是常见采购方式 -->
      <a-alert
        v-if="(groups.asns && groups.asns.length) || groups.asnUnknown"
        type="info"
        show-icon
        class="px-subnet-alert"
        :message="asnSummary"
      />
    </div>

    <!-- ── 操作条（对标竞品：添加IP / 一键分配 / 一键续费 / 移入到 / 删除）── -->
    <div class="px-actions">
      <a-space wrap>
        <a-button type="primary" @click="buyOpen = true">购买IP</a-button>
        <a-button @click="openCreate">添加IP</a-button>
        <a-button :disabled="!selected.length" @click="openAssign">一键分配</a-button>
        <a-button :disabled="!selected.length" @click="openRenew">一键续费</a-button>
        <a-button :disabled="!selected.length" @click="doUnassign">移入到（解绑）</a-button>
        <a-button danger :disabled="!selected.length" @click="doDelete">删除</a-button>
        <a-button :loading="checking" :disabled="!rows.length" @click="doHealth">
          {{ selected.length ? `体检选中（${selected.length}）` : '体检全部' }}
        </a-button>
        <a-button v-if="tab === 'bit'" :loading="syncing" @click="syncFromBit">从比特同步</a-button>
      </a-space>
      <span class="px-selected">
        已选 {{ selected.length }} 条
        <span class="px-balance">积分 {{ wallet.balance }}（≈ {{ (wallet.balance / (wallet.pointsPerYuan || 1000)).toFixed(2) }} 元）</span>
      </span>
    </div>

    <!-- ── 列表 ── -->
    <a-table
      :columns="columns"
      :data-source="rows"
      :loading="loading"
      :pagination="pagination"
      row-key="id"
      size="small"
      :scroll="{ x: 1380 }"
      @change="onTableChange"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'check'">
          <a-checkbox :checked="selected.includes(record.id)" @change="(e) => toggle(record.id, e.target.checked)" />
        </template>
        <template v-else-if="column.key === 'ip'">
          <a class="px-link" @click="openEdit(record)">{{ record.host }}:{{ record.port }}</a>
          <div class="px-sub">{{ record.protocol }}<span v-if="record.hasAuth"> · 已认证</span></div>
        </template>
        <template v-else-if="column.key === 'assigned'">
          <span v-if="record.assignedMallId">{{ record.assignedMallId }}</span>
          <span v-else class="px-muted">未分配</span>
        </template>
        <template v-else-if="column.key === 'expireAt'">
          <span :class="{ 'px-warn': record.expired }">{{ fmtTime(record.expireAt) }}</span>
        </template>
        <template v-else-if="column.key === 'status'">
          <a-tag :color="statusColor(record.status)">{{ statusLabel(record.status) }}</a-tag>
        </template>
        <template v-else-if="column.key === 'country'">
          <span>{{ record.country || '-' }}</span>
        </template>
        <template v-else-if="column.key === 'asn'">
          <span class="px-sub">{{ record.asn || '—' }}</span>
        </template>
        <template v-else-if="column.key === 'health'">
          <!-- 「未体检」与「体检不通」必须能分开：前者是没验过，后者是验了不行 -->
          <span v-if="record.lastCheckOk === null" class="px-sub">未体检</span>
          <span v-else-if="record.lastCheckOk">
            <span class="px-ok">正常{{ record.latencyMs != null ? ` ${record.latencyMs}ms` : '' }}</span>
            <div class="px-sub">出口 {{ record.exitIp || '—' }}{{ record.ipType ? ` · ${ipTypeLabel(record.ipType)}` : '' }}</div>
          </span>
          <span v-else>
            <span class="px-danger">不通</span>
            <div class="px-sub">{{ record.lastCheckError || '未知原因' }}</div>
          </span>
        </template>
        <template v-else-if="column.key === 'subnet'">
          <span class="px-sub">{{ record.subnet }}</span>
        </template>
        <template v-else-if="column.key === 'op'">
          <a-space size="small">
            <a @click="openEdit(record)">编辑</a>
            <a v-if="isPending(record)" class="px-warn" @click="openFulfill(record)">回填</a>
            <a v-if="record.assignedMallId" @click="doUnassignOne(record)">解绑</a>
            <a class="px-danger" @click="doDeleteOne(record)">删除</a>
          </a-space>
        </template>
      </template>
      <template #emptyText>
        <div class="px-empty">
          <InboxOutlined />
          <div>{{ tab === 'bit' ? '还没有比特代理' : '还没有代理，点「添加IP」开始' }}</div>
        </div>
      </template>
    </a-table>

    <!-- ── 新增 / 编辑 ── -->
    <a-modal
      v-model:open="editOpen"
      :title="editingId ? `编辑代理 #${editingId}` : `添加IP（${tab === 'bit' ? '比特IP' : '自带代理'}）`"
      :confirm-loading="saving"
      width="560px"
      @ok="saveEdit"
    >
      <a-form :label-col="{ span: 6 }" :wrapper-col="{ span: 17 }" class="px-form">
        <a-form-item label="IP / 主机" required>
          <a-input v-model:value="form.host" placeholder="如 1.2.3.4 或 proxy.example.com" />
        </a-form-item>
        <a-form-item label="端口" required>
          <a-input-number v-model:value="form.port" :min="1" :max="65535" style="width: 100%" />
        </a-form-item>
        <a-form-item label="协议">
          <a-select v-model:value="form.protocol" :options="protocolOptions" />
          <div class="px-hint">socks5h = DNS 也在远端解析（防泄漏），推荐</div>
        </a-form-item>
        <a-form-item label="国家">
          <a-select
            v-model:value="form.country"
            :options="countryOptions"
            allow-clear
            show-search
            placeholder="时区/语言据此派生；IP 形式的代理必须选"
          />
          <div class="px-hint">
            指纹的时区/语言跟随它派生。留空只会在 host 是域名时按后缀推断；
            host 是 IP 又留空，打开店铺/登录会明确报错提醒你补（不会默认按中国处理）。
          </div>
        </a-form-item>
        <a-form-item label="用户名">
          <a-input v-model:value="form.username" placeholder="无认证可留空" />
        </a-form-item>
        <a-form-item label="密码">
          <a-input-password v-model:value="form.password" placeholder="无认证可留空" />
        </a-form-item>
        <a-form-item v-if="tab === 'bit'" label="比特窗口ID">
          <a-input v-model:value="form.bitProfileId" placeholder="比特浏览器的窗口/环境 ID" />
        </a-form-item>
        <a-form-item label="过期时间">
          <a-date-picker v-model:value="form.expireAt" show-time value-format="YYYY-MM-DD HH:mm:ss" style="width: 100%" />
        </a-form-item>
        <a-form-item label="备注">
          <a-textarea v-model:value="form.note" :rows="2" :maxlength="500" />
        </a-form-item>
      </a-form>
    </a-modal>

    <!-- ── 一键分配 ── -->
    <a-modal v-model:open="assignOpen" title="一键分配" :confirm-loading="saving" @ok="doAssign">
      <a-alert
        type="info"
        show-icon
        class="px-mb"
        :message="`将为「${selected.length} 条」代理指定店铺。同一店铺只保留 1 个代理（会自动解绑旧的）；同一 /24 网段最多 ${subnet.maxPerSubnet} 个活跃代理。`"
      />
      <a-form :label-col="{ span: 6 }" :wrapper-col="{ span: 17 }">
        <a-form-item label="目标店铺" required>
          <a-select
            v-model:value="assignMallId"
            :options="mallOptions"
            show-search
            placeholder="选择店铺"
            style="width: 100%"
          />
        </a-form-item>
        <a-form-item v-if="assignWarnings.length" label="提示">
          <a-alert v-for="(w, i) in assignWarnings" :key="i" type="warning" :message="w" class="px-mb" />
        </a-form-item>
      </a-form>
    </a-modal>

    <!-- ── 购买IP（对标竞品：积分制，不是直连支付）── -->
    <ProxyPurchaseModal
      v-model:open="buyOpen"
      :country="q.country || undefined"
      @purchased="onPurchased"
    />

    <!-- ── 回填真实代理信息 ── -->
    <a-modal v-model:open="fulfillOpen" title="回填代理信息" :confirm-loading="saving" width="520px" @ok="doFulfill">
      <a-alert
        type="info"
        show-icon
        class="px-mb"
        message="填入供应商下发的真实地址"
        description="回填成功后该代理才会启用（enabled=1）。在此之前它不会参与分配，也不会被误用。"
      />
      <a-form :label-col="{ span: 6 }" :wrapper-col="{ span: 17 }">
        <a-form-item label="IP / 主机" required>
          <a-input v-model:value="fulfillForm.host" placeholder="供应商给的 IP 或域名" />
        </a-form-item>
        <a-form-item label="端口" required>
          <a-input-number v-model:value="fulfillForm.port" :min="1" :max="65535" style="width: 100%" />
        </a-form-item>
        <a-form-item label="协议">
          <a-select v-model:value="fulfillForm.protocol" :options="protocolOptions" />
        </a-form-item>
        <a-form-item label="用户名">
          <a-input v-model:value="fulfillForm.username" />
        </a-form-item>
        <a-form-item label="密码">
          <a-input-password v-model:value="fulfillForm.password" />
        </a-form-item>
      </a-form>
    </a-modal>

    <!-- ── 一键续费 ── -->
    <a-modal v-model:open="renewOpen" title="一键续费" :confirm-loading="saving" @ok="doRenew">
      <a-form :label-col="{ span: 6 }" :wrapper-col="{ span: 17 }">
        <a-form-item label="续费天数" required>
          <a-input-number v-model:value="renewDays" :min="1" :max="3650" style="width: 100%" />
          <div class="px-hint">以「当前过期时间与今天的较晚者」为基准累加</div>
        </a-form-item>
      </a-form>
    </a-modal>
  </a-modal>
</template>

<script setup>
import { ref, reactive, computed, watch } from 'vue';
import { message, Modal } from 'ant-design-vue';
import { InboxOutlined } from '@ant-design/icons-vue';
import * as api from '@/api/proxy';
import { createLatestGuard } from '@/utils/latest';
import ProxyPurchaseModal from '@/components/ProxyPurchaseModal.vue';

const props = defineProps({
  open: { type: Boolean, default: false },
  /** 可选：打开时预选的店铺（从店铺页的「IP管理」入口进来时传） */
  mallId: { type: String, default: '' },
  /** 可选：当前已知店铺列表（不传则只在有 mallId 时提供一项） */
  malls: { type: Array, default: () => [] },
});
const emit = defineEmits(['update:open', 'changed']);

/* ── 开关 ─────────────────────────────────── */
const open = computed({
  get: () => props.open,
  set: (v) => emit('update:open', v),
});
function onClose() {
  emit('update:open', false);
}

/* ── 元数据（从后端取，前端不重复写枚举）── */
const meta = reactive({ sources: ['manual', 'bit'], protocols: ['socks5h'], maxPerSubnet: 3, statuses: [], countries: [], pendingHost: '<pending>' });

/* ── 购买 IP / 回填 ──
 * 修的是既有缺陷：模板里引用了 `buyOpen` / `fulfillOpen` / `fulfillForm` / `openFulfill` /
 * `doFulfill` / `isPending` 六个名字，但**一个都没定义** —— 也就是「购买IP → 回填」整条链路
 * （`/api/proxy/purchase`、`/:id/fulfill`、积分扣费）根本没有可用的前端入口。
 * 事件处理器未定义不报错，只静默失效，所以一直没人发现。 */
const buyOpen = ref(false);
const fulfillOpen = ref(false);
const fulfillingId = ref(null);
const fulfillForm = reactive({ host: '', port: null, protocol: 'socks5h', username: '', password: '' });

/** 占位（待回填）判定：占位 host 由后端 meta 下发，前端不硬编码 */
function isPending(rec) {
  return !!meta.pendingHost && rec?.host === meta.pendingHost;
}

function openFulfill(rec) {
  fulfillingId.value = rec.id;
  Object.assign(fulfillForm, {
    host: '', port: null, protocol: rec.protocol ?? 'socks5h', username: '', password: '',
  });
  fulfillOpen.value = true;
}

async function doFulfill() {
  if (!fulfillForm.host || !fulfillForm.port) { message.warning('主机与端口必填'); return; }
  saving.value = true;
  try {
    await api.fulfillProxy(fulfillingId.value, {
      host: fulfillForm.host,
      port: Number(fulfillForm.port),
      protocol: fulfillForm.protocol,
      username: fulfillForm.username || undefined,
      password: fulfillForm.password || undefined,
    });
    message.success('已回填，该代理已启用');
    fulfillOpen.value = false;
    await reload();
    emit('changed');
  } catch (e) {
    message.error(e?.message || '回填失败');
  } finally {
    saving.value = false;
  }
}

/* ── 顶部那行积分余额（购买 IP 用）──
 * 修的是既有缺陷：模板一直渲染 `wallet.balance`，但 `wallet` 从未定义 ——
 * 弹窗一打开 render 就抛 `Property "wallet" was accessed during render but is not defined`，
 * 整个 IP隔离 弹窗（含店铺管理页的「IP管理」入口）实际是坏的。
 * 补上状态 + 加载；拿不到余额不能挡住代理管理本身。 */
const wallet = reactive({ balance: 0, pointsPerYuan: 1000 });

async function loadWallet() {
  try {
    Object.assign(wallet, (await api.walletMeta()) ?? {});
  } catch { /* 余额失败不阻断列表 */ }
}
const tabDefs = [
  { key: 'manual', label: '自带代理' },
  { key: 'bit', label: '比特IP' },
];
const protocolOptions = computed(() => meta.protocols.map((p) => ({ value: p, label: p })));
const statusOptions = [
  { value: 'normal', label: '正常' },
  { value: 'expired', label: '已过期' },
  { value: 'disabled', label: '已停用' },
];
const countryOptions = computed(() => (meta.countries ?? []).map((c) => ({ value: c.value, label: c.label })));

const mallOptions = computed(() => {
  const list = props.malls.length
    ? props.malls.filter((m) => m.tag !== 'shop')
    : (props.mallId ? [{ tag: 'shop', ID: props.mallId, mallName: props.mallId }] : []);
  return list.map((m) => ({ value: String(m.ID), label: `${m.mallName || '-'}（${m.ID}）` }));
});

/* ── 查询条件 ── */
const tab = ref('manual');
const q = reactive({
  keyword: undefined,
  mallId: undefined,
  status: undefined,
  expireRange: null,
  createdBy: undefined,
  createdRange: null,
});

const rows = ref([]);
const loading = ref(false);
const total = ref(0);
const page = ref(1);
const size = ref(20);
const stats = ref({ total: 0, normal: 0, expired: 0, disabled: 0, assigned: 0, bySource: {} });
const subnet = ref({ maxPerSubnet: 3, subnets: [], overflow: [] });
const groups = ref({ subnets: [], asns: [], asnUnknown: 0 });
const checking = ref(false);
const selected = ref([]);

/** ASN 维度摘要：把“风险更高”和“还没测过”分清楚，后者不是“无风险” */
const asnSummary = computed(() => {
  const parts = (groups.value.asns ?? []).map((a) => `${a.asn} × ${a.count}`);
  const unknown = groups.value.asnUnknown ?? 0;
  const head = parts.length ? `ASN 维度活跃：${parts.join('、')}` : 'ASN 维度：暂无已体检的活跃代理';
  const tail = unknown ? `；另有 ${unknown} 条未体检（没有 ASN 记录，不代表无风险）` : '';
  return `${head}${tail}。不同 /24 但同一 ASN 仍可能被平台归到一起，建议错开供应商或 ASN（只提示，不阻止分配）`;
});

// 措辞不能过度声明：ipType 只是对 org 字符串跑关键词正则，
// 同一个 ASN 下住宅线与机房段都叫「China Telecom」—— 写「疑似住宅」会让用户
// 以为已经验过，实际上一分未验。如实说「运营商段·住宅/机房未判定」。
const ipTypeLabel = (t) => ({ datacenter: '疑似机房', isp: '运营商段·未判住宅/机房', unknown: '类型未知' }[t] ?? t);

const pagination = computed(() => ({
  current: page.value,
  pageSize: size.value,
  total: total.value,
  showSizeChanger: true,
  pageSizeOptions: ['10', '20', '50', '100'],
  showTotal: (t) => `共 ${t} 条`,
}));

function rangeParams(range, fromKey, toKey) {
  const out = {};
  if (Array.isArray(range) && range.length === 2) {
    out[fromKey] = range[0];
    out[toKey] = range[1];
  }
  return out;
}

/** 列表加载的竞态守卫（见 src/utils/latest.js）：切 tab / 改筛选 / 点查询并发时旧响应不许覆盖新选择 */
const loadGuard = createLatestGuard();

async function reload(toPage) {
  const seq = loadGuard.begin();
  if (toPage) page.value = toPage;
  loading.value = true;
  try {
    const res = await api.listProxies({
      source: tab.value,
      keyword: q.keyword || undefined,
      mallId: q.mallId || undefined,
      status: q.status || undefined,
      country: q.country || undefined,
      createdBy: q.createdBy || undefined,
      ...rangeParams(q.expireRange, 'expireFrom', 'expireTo'),
      ...rangeParams(q.createdRange, 'createdFrom', 'createdTo'),
      page: page.value,
      size: size.value,
    });
    if (!loadGuard.isLatest(seq)) return; // 期间又 reload 了 → 这批作废，不写任何状态
    rows.value = res.records ?? [];
    total.value = res.total ?? 0;
    stats.value = res.stats ?? stats.value;
    subnet.value = res.subnet ?? subnet.value;
    groups.value = res.groups ?? groups.value;
    // 选中项在新结果里已不存在的剔除，避免"看不见却被操作"
    const alive = new Set(rows.value.map((r) => r.id));
    selected.value = selected.value.filter((id) => alive.has(id));
  } catch (e) {
    if (!loadGuard.isLatest(seq)) return;
    message.error(e?.message || '加载代理列表失败');
  } finally {
    if (loadGuard.isLatest(seq)) loading.value = false;
  }
}

function resetQuery() {
  q.keyword = undefined;
  q.mallId = undefined;
  q.status = undefined;
  q.expireRange = null;
  q.createdBy = undefined;
  q.createdRange = null;
  reload(1);
}

function onTableChange(pg) {
  page.value = pg.current;
  size.value = pg.pageSize;
  reload();
}

/* ── 表格列 ── */
const columns = [
  { key: 'check', title: '', width: 44, fixed: 'left' },
  { key: 'id', title: 'ID', dataIndex: 'id', width: 70 },
  { key: 'ip', title: 'IP', width: 210 },
  { key: 'assigned', title: '已分配账号', width: 130 },
  { key: 'expireAt', title: '过期时间', width: 190 },
  { key: 'country', title: '国家', width: 80 },
  { key: 'subnet', title: '网段', width: 130 },
  { key: 'asn', title: 'ASN', width: 110 },
  { key: 'health', title: '体检', width: 190 },
  { key: 'status', title: '状态', width: 100 },
  { key: 'note', title: '备注', dataIndex: 'note', width: 150, ellipsis: true },
  { key: 'createdBy', title: '创建人', dataIndex: 'createdBy', width: 100 },
  { key: 'op', title: '操作', width: 150, fixed: 'right' },
];

function toggle(id, checked) {
  if (checked) {
    if (!selected.value.includes(id)) selected.value = [...selected.value, id];
  } else {
    selected.value = selected.value.filter((x) => x !== id);
  }
}

const statusLabel = (s) => ({ normal: '正常', expired: '已过期', disabled: '已停用' }[s] ?? s);
const statusColor = (s) => ({ normal: 'green', expired: 'default', disabled: 'orange' }[s] ?? 'default');
function fmtTime(iso) {
  if (!iso) return '—';
  return String(iso).replace('T', ' ').replace(/\.\d+Z$/, '');
}

/* ── 新增 / 编辑 ── */
const editOpen = ref(false);
const editingId = ref(null);
const saving = ref(false);
const form = reactive({
  host: '', port: 1080, protocol: 'socks5h', username: '', password: '',
  bitProfileId: '', expireAt: null, note: '',
  // 国家：决定指纹的时区/语言。留空时 IP 形式的代理推不出来，会明确报错而不是默认 CN。
  country: undefined,
});

function resetForm() {
  form.host = '';
  form.port = 1080;
  form.protocol = 'socks5h';
  form.username = '';
  form.password = '';
  form.bitProfileId = '';
  form.expireAt = null;
  form.note = '';
  form.country = undefined;
}

function openCreate() {
  editingId.value = null;
  resetForm();
  editOpen.value = true;
}

function openEdit(rec) {
  editingId.value = rec.id;
  form.host = rec.host;
  form.port = rec.port;
  form.protocol = rec.protocol;
  form.username = rec.username ?? '';
  form.password = ''; // 密码不回传，留空 = 不改
  form.bitProfileId = rec.bitProfileId ?? '';
  form.expireAt = rec.expireAt ? String(rec.expireAt).replace('T', ' ').replace(/\.\d+Z$/, '') : null;
  form.note = rec.note ?? '';
  form.country = rec.country ?? undefined;
  editOpen.value = true;
}

async function saveEdit() {
  if (!form.host || !form.port) {
    message.warning('IP / 端口必填');
    return;
  }
  saving.value = true;
  try {
    if (editingId.value) {
      const patch = {
        host: form.host,
        port: form.port,
        protocol: form.protocol,
        username: form.username || null,
        expireAt: form.expireAt || null,
        note: form.note || null,
        country: form.country || null,
      };
      // 留空 = 不改密码（避免「打开编辑框一保存就把密码清空」）
      if (form.password) patch.password = form.password;
      if (tab.value === 'bit') patch.bitProfileId = form.bitProfileId || null;
      await api.updateProxy(editingId.value, patch);
      message.success('已更新');
    } else {
      await api.createProxy({
        source: tab.value,
        host: form.host,
        port: form.port,
        protocol: form.protocol,
        username: form.username || undefined,
        password: form.password || undefined,
        bitProfileId: tab.value === 'bit' ? (form.bitProfileId || undefined) : undefined,
        expireAt: form.expireAt || undefined,
        note: form.note || undefined,
        country: form.country || undefined,
      });
      message.success('已添加');
    }
    editOpen.value = false;
    await reload();
    emit('changed');
  } catch (e) {
    message.error(e?.message || '保存失败');
  } finally {
    saving.value = false;
  }
}

/* ── 分配 ── */
const assignOpen = ref(false);
const assignMallId = ref(undefined);
const assignWarnings = ref([]);

function openAssign() {
  assignMallId.value = props.mallId || undefined;
  assignWarnings.value = [];
  assignOpen.value = true;
}

async function doAssign({ allowOverflow = false } = {}) {
  if (!assignMallId.value) {
    message.warning('请选择目标店铺');
    return;
  }
  saving.value = true;
  try {
    const res = await api.assignProxies(selected.value, assignMallId.value, allowOverflow);
    if (res.unassigned?.length) {
      message.info(`已自动解绑该店铺原有 ${res.unassigned.length} 条代理`);
    }
    message.success(`已分配 ${res.assigned?.length ?? 0} 条`);
    assignOpen.value = false;
    await reload();
    emit('changed');
  } catch (e) {
    // 网段超限：给出「仍要分配」的显式二次确认，绝不静默绕过
    if (e?.code === 'SUBNET_OVERFLOW' || /网段超限/.test(e?.message || '')) {
      saving.value = false;
      Modal.confirm({
        title: '网段超限，仍要分配吗？',
        content: e.message,
        okText: '仍要分配',
        okType: 'danger',
        cancelText: '取消',
        onOk: () => doAssign({ allowOverflow: true }),
      });
      return;
    }
    message.error(e?.message || '分配失败');
  } finally {
    saving.value = false;
  }
}

/* ── 解绑 / 删除 ── */
async function doUnassign() {
  try {
    const r = await api.unassignProxies(selected.value);
    message.success(`已解绑 ${r.released} 条`);
    await reload();
    emit('changed');
  } catch (e) {
    message.error(e?.message || '解绑失败');
  }
}

async function doUnassignOne(rec) {
  try {
    await api.unassignProxies([rec.id]);
    message.success('已解绑');
    await reload();
    emit('changed');
  } catch (e) {
    message.error(e?.message || '解绑失败');
  }
}

function doDelete() {
  Modal.confirm({
    title: `确认删除 ${selected.value.length} 条代理？`,
    content: '删除后不可恢复；已分配的代理会同时解绑。',
    okType: 'danger',
    onOk: async () => {
      try {
        const r = await api.deleteProxies(selected.value);
        message.success(`已删除 ${r.deleted} 条`);
        selected.value = [];
        await reload();
        emit('changed');
      } catch (e) {
        message.error(e?.message || '删除失败');
      }
    },
  });
}

function doDeleteOne(rec) {
  Modal.confirm({
    title: `确认删除代理 ${rec.host}:${rec.port}？`,
    okType: 'danger',
    onOk: async () => {
      try {
        await api.deleteProxies([rec.id]);
        message.success('已删除');
        await reload();
        emit('changed');
      } catch (e) {
        message.error(e?.message || '删除失败');
      }
    },
  });
}

/* ── 续费 ── */
const renewOpen = ref(false);
const renewDays = ref(30);

function openRenew() {
  renewDays.value = 30;
  renewOpen.value = true;
}

async function doRenew() {
  saving.value = true;
  try {
    const r = await api.renewProxies(selected.value, renewDays.value);
    message.success(`已续费 ${r.records?.length ?? 0} 条，${r.days} 天`);
    renewOpen.value = false;
    await reload();
    emit('changed');
  } catch (e) {
    message.error(e?.message || '续费失败');
  } finally {
    saving.value = false;
  }
}

/* ── 比特同步 ──
   诚实实现：不做「假装打通」的假同步。比特的本地 API 需要本机装了比特客户端并拿到
   它的接口地址，这里没有该信息时明确拒绝并说明怎么做，而不是返回一个空的成功。 */
const syncing = ref(false);

/**
 * 一键体检（打真实外网请求，所以只在用户点按钮时跑，绝不自启动）。
 * 失败也如实汇报：`不通` 是有效结果，不能被静默吞成「看着还行」。
 */
async function doHealth() {
  checking.value = true;
  try {
    const ids = selected.value.length ? [...selected.value] : undefined;
    const r = await api.healthProxies(ids);
    const bad = r?.failed ?? 0;
    if (bad) message.warning(`体检完成：${r.ok}/${r.checked} 可用，${bad} 条不通（详情看「体检」列）`);
    else message.success(`体检完成：${r.ok}/${r.checked} 全部可用`);
    await reload();
    emit('changed');
  } catch (e) {
    message.error(e?.message || '体检失败');
  } finally {
    checking.value = false;
  }
}

async function syncFromBit() {
  syncing.value = true;
  try {
    const r = await api.syncBitProxies().catch((e) => {
      throw e;
    });
    if (r?.imported?.length) {
      message.success(`已从比特同步 ${r.imported.length} 条`);
      await reload();
      emit('changed');
    } else {
      message.info(r?.message || '比特侧没有可导入的代理');
    }
  } catch (e) {
    message.error(e?.message || '同步失败');
  } finally {
    syncing.value = false;
  }
}

/* ── 购买/回填成功后的收尾 ── */
/* 既有缺陷修复：模板里 `@purchased="onPurchased"` 引用了一个**从未定义**的处理器。
 * 事件处理器未定义不会报错，只会静默失效 —— 买完 IP 后列表与余额都不刷新，
 看起来就像「买了个寂寞」。这里把它补上，并顺手刷新余额（购买会扣积分）。 */
async function onPurchased() {
  await Promise.all([reload(), loadWallet()]);
  emit('changed');
}

/* ── 打开时加载 ── */
watch(
  () => props.open,
  async (v) => {
    if (!v) return;
    try {
      const m = await api.proxyMeta();
      Object.assign(meta, m);
      if (props.mallId) q.mallId = props.mallId;
    } catch { /* 元数据失败不阻断列表 */ }
    await loadWallet();
    selected.value = [];
    reload(1);
  },
);
</script>

<style scoped>
.px-filter { margin-bottom: 4px; }
.px-filter :deep(.ant-form-item) { margin-bottom: 10px; }
.px-stats { margin: 4px 0 12px; }
.px-subnet-alert { margin-top: 8px; }
.px-actions { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.px-selected { font-size: 12px; color: #8c8c8c; }
.px-balance { margin-left: 12px; color: #389e0d; }
.px-link { color: #1677ff; }
.px-sub { font-size: 12px; color: #8c8c8c; }
.px-muted { color: #bfbfbf; }
.px-warn { color: #cf1322; }
.px-danger { color: #cf1322; }
.px-ok { color: #389e0d; }
.px-mb { margin-bottom: 8px; }
.px-hint { font-size: 12px; color: #8c8c8c; margin-top: 2px; }
.px-empty { padding: 32px 0; text-align: center; color: #bfbfbf; }
.px-empty :deep(.anticon) { font-size: 40px; display: block; margin-bottom: 8px; }
</style>

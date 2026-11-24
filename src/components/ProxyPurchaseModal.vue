<template>
  <a-modal
    v-model:open="open"
    title="购买IP"
    width="560px"
    :confirm-loading="buying"
    ok-text="确认购买"
    cancel-text="取消"
    @ok="doPurchase"
    @cancel="close"
  >
    <!-- 余额条（竞品没有展示余额，但缺了它用户不知道够不够，点确认才报错体验差） -->
    <div class="buy-balance">
      <span>当前积分：<b>{{ balance }}</b></span>
      <span class="buy-balance-yuan">≈ {{ (balance / pointsPerYuan).toFixed(2) }} 元</span>
      <a-button size="small" type="link" @click="topUpOpen = true">充值</a-button>
    </div>

    <a-form :label-col="{ span: 5 }" :wrapper-col="{ span: 18 }">
      <a-form-item label="数量" required>
        <a-input-number v-model:value="qty" :min="1" :max="maxQty" style="width: 100%" @change="refreshQuote" />
        <div class="buy-hint">单次最多 {{ maxQty }} 条</div>
      </a-form-item>

      <a-form-item label="国家">
        <a-select
          v-model:value="country"
          :options="countryOptions"
          placeholder="选择 IP 归属地（决定浏览器时区/语言）"
          allow-clear
          show-search
          style="width: 100%"
        />
        <div class="buy-hint">时区与语言会跟着这个国家自动对齐，避免「美国 IP + 中文时区」的矛盾</div>
      </a-form-item>

      <a-form-item label="周期">
        <a-radio-group v-model:value="cycle" @change="refreshQuote">
          <a-radio v-for="c in cycles" :key="c.key" :value="c.key">{{ c.label }}</a-radio>
        </a-radio-group>
      </a-form-item>

      <!-- 复刻竞品那行算式：`所需积分：9000 * 1 = 9000` -->
      <a-form-item label="所需积分">
        <div class="buy-quote">
          <span v-if="quote">所需积分：{{ quote.formula }}</span>
          <span v-else class="buy-muted">计算中…</span>
          <span v-if="quote" class="buy-quote-yuan">≈ {{ (quote.total / pointsPerYuan).toFixed(2) }} 元</span>
        </div>
        <div v-if="quote && quote.discount < 1" class="buy-hint">
          已含 {{ Math.round(quote.discount * 100) / 10 }} 折（{{ quote.cycle.label }}付）
        </div>
        <a-alert
          v-if="quote && quote.total > balance"
          type="warning"
          show-icon
          class="buy-alert"
          :message="`积分不足，还差 ${quote.total - balance} 分（≈ ${((quote.total - balance) / pointsPerYuan).toFixed(2)} 元）`"
        />
      </a-form-item>

      <a-form-item label="备注">
        <a-input v-model:value="note" placeholder="可选" :maxlength="100" />
      </a-form-item>
    </a-form>

    <!-- 积分流水（最近 50 条）：后端一直有接口，之前前端没接 —— 只能看到余额、看不到明细 -->
    <div class="ledger-section">
      <div class="ledger-title">积分流水</div>
      <a-table
        :columns="ledgerColumns"
        :data-source="ledger"
        :loading="loadingLedger"
        :pagination="false"
        :scroll="{ y: 200 }"
        :locale="{ emptyText: '暂无流水记录' }"
        row-key="id"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'createdAt'">
            {{ formatLedgerTime(record.createdAt) }}
          </template>
          <template v-else-if="column.key === 'reason'">
            {{ LEDGER_REASON_MAP[record.reason] || record.reason || '-' }}
          </template>
          <template v-else-if="column.key === 'delta'">
            <span :class="record.delta > 0 ? 'ledger-in' : 'ledger-out'">
              {{ record.delta > 0 ? `+${record.delta}` : record.delta }}
            </span>
          </template>
          <template v-else-if="column.key === 'note'">
            <span :title="record.note || record.ref || '-'">
              {{ record.note || record.ref || '-' }}
            </span>
          </template>
        </template>
      </a-table>
    </div>

    <a-alert
      type="info"
      show-icon
      class="buy-alert"
      message="购买后为「待生效」状态"
      description="本工具不内置 IP 供应商：购买只完成扣费与占位，需拿到供应商下发的 host/port 后点「回填」才会启用。这样不会出现「以为买了其实没生效」。"
    />

    <!-- 充值（无支付网关，手工录入） -->
    <a-modal
      v-model:open="topUpOpen"
      title="充值积分"
      :confirm-loading="topping"
      width="420px"
      @ok="doTopUp"
    >
      <a-form :label-col="{ span: 6 }" :wrapper-col="{ span: 16 }">
        <a-form-item label="金额（元）" required>
          <a-input-number v-model:value="topUpYuan" :min="1" :max="100000" style="width: 100%" />
          <div class="buy-hint">= {{ topUpYuan * pointsPerYuan }} 积分</div>
        </a-form-item>
        <a-form-item label="备注">
          <a-input v-model:value="topUpNote" placeholder="如：2026-11 充值" :maxlength="100" />
        </a-form-item>
      </a-form>
      <a-alert
        type="warning"
        show-icon
        message="本工具没有支付通道"
        description="充值只登记积分，不对接任何支付。实际付款请自行与服务商结算。"
      />
    </a-modal>
  </a-modal>
</template>

<script setup>
import { ref, reactive, computed, watch } from 'vue';
import { message } from 'ant-design-vue';
import dayjs from 'dayjs';
import * as api from '@/api/proxy';

const props = defineProps({
  open: { type: Boolean, default: false },
  /** 可选：预设国家（从店铺页进来时按店铺代理猜测） */
  country: { type: String, default: undefined },
});
const emit = defineEmits(['update:open', 'purchased']);

const open = computed({
  get: () => props.open,
  set: (v) => emit('update:open', v),
});

const balance = ref(0);
const pointsPerYuan = ref(1000);
const maxQty = ref(20);
const cycles = ref([{ key: 'month', label: '月', months: 1 }]);
const countryOptions = ref([]);

const qty = ref(1);
const cycle = ref('month');
const country = ref(props.country);
const note = ref('');
const quote = ref(null);
const buying = ref(false);

const topUpOpen = ref(false);
const topUpYuan = ref(100);
const topUpNote = ref('');
const topping = ref(false);

async function loadMeta() {
  try {
    const m = await api.walletMeta();
    balance.value = m.balance ?? 0;
    pointsPerYuan.value = m.pointsPerYuan ?? 1000;
    maxQty.value = m.maxQty ?? 20;
    cycles.value = m.cycles ?? cycles.value;
    countryOptions.value = m.countries ?? [];
    if (!cycles.value.some((c) => c.key === cycle.value)) {
      cycle.value = cycles.value[0]?.key ?? 'month';
    }
    await loadLedger();
  } catch (e) {
    message.error(e?.message || '读取定价失败');
  }
}

async function refreshQuote() {
  if (!qty.value) { quote.value = null; return; }
  try {
    quote.value = await api.quotePurchase(qty.value, cycle.value);
  } catch (e) {
    quote.value = null;
  }
}

async function doPurchase() {
  if (!quote.value) { message.warning('请先选择数量与周期'); return; }
  if (quote.value.total > balance.value) { message.warning('积分不足，请先充值'); return; }
  buying.value = true;
  try {
    const r = await api.purchaseProxies({
      qty: qty.value,
      cycle: cycle.value,
      country: country.value || undefined,
      note: note.value || undefined,
    });
    message.success(`已购买 ${r.qty} 条，扣 ${r.charged} 积分，剩余 ${r.balance}`);
    balance.value = r.balance;
    loadLedger();
    emit('purchased', r);
    close();
  } catch (e) {
    message.error(e?.message || '购买失败');
  } finally {
    buying.value = false;
  }
}

// 积分流水列表与加载状态
const ledger = ref([]);
const loadingLedger = ref(false);

/** 流水类型中文映射（未知类型原样显示） */
const LEDGER_REASON_MAP = {
  topup: '充值',
  purchase: '购买扣费',
  refund: '退款',
};

/** 积分流水表格列定义 */
const ledgerColumns = [
  { title: '时间', dataIndex: 'createdAt', key: 'createdAt', width: 135 },
  { title: '类型', dataIndex: 'reason', key: 'reason', width: 84 },
  { title: '变动', dataIndex: 'delta', key: 'delta', width: 76, align: 'right' },
  { title: '余额', dataIndex: 'balanceAfter', key: 'balanceAfter', width: 76, align: 'right' },
  { title: '备注', dataIndex: 'note', key: 'note', ellipsis: true },
];

/** 格式化流水时间 */
function formatLedgerTime(val) {
  return val ? dayjs(val).format('YYYY-MM-DD HH:mm') : '-';
}

/** 读取最近 50 条积分流水 */
async function loadLedger() {
  loadingLedger.value = true;
  try {
    const r = await api.fetchLedger(50);
    ledger.value = Array.isArray(r?.records) ? r.records : [];
  } catch (e) {
    ledger.value = [];
    message.error(e?.message || '读取积分流水失败');
  } finally {
    loadingLedger.value = false;
  }
}

async function doTopUp() {
  topping.value = true;
  try {
    const r = await api.topUp(topUpYuan.value * pointsPerYuan.value, topUpNote.value || undefined);
    balance.value = r.balance;
    message.success(`已充值 ${topUpYuan.value} 元，余额 ${r.balance} 积分`);
    topUpOpen.value = false;
    await refreshQuote();
    await loadLedger();
  } catch (e) {
    message.error(e?.message || '充值失败');
  } finally {
    topping.value = false;
  }
}

function close() {
  emit('update:open', false);
}

watch(
  () => props.open,
  async (v) => {
    if (!v) return;
    country.value = props.country;
    await loadMeta();
    await refreshQuote();
  },
);
</script>

<style scoped>
.buy-balance {
  display: flex;
  align-items: center;
  gap: 8px;
  background: #f6ffed;
  border: 1px solid #b7eb8f;
  border-radius: 6px;
  padding: 6px 10px;
  margin-bottom: 14px;
  font-size: 13px;
}
.buy-balance-yuan { color: #8c8c8c; font-size: 12px; }
.buy-hint { font-size: 12px; color: #8c8c8c; margin-top: 2px; }
.buy-quote { font-size: 14px; font-weight: 500; color: #262626; }
.buy-quote-yuan { margin-left: 10px; font-weight: 400; font-size: 12px; color: #8c8c8c; }
.buy-muted { color: #bfbfbf; }
.buy-alert { margin-top: 8px; }

/* 积分流水区块 */
.ledger-section {
  margin: 12px 0;
}
.ledger-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 500;
  color: rgba(0, 0, 0, 0.85);
}
.ledger-in {
  color: #16a34a;
}
.ledger-out {
  color: #dc2626;
}
</style>

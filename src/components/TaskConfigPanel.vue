<template>
  <!-- 任务「配置」面板 —— 对齐竞品每个 tab 里的配置卡片：
       上方是范围（商品）选择，中间是任务字段，下方是「保存配置 / 保存配置并立即执行」 -->
  <div class="task-config-panel">
    <a-alert v-if="task.note" type="info" show-icon :message="task.note" style="margin-bottom: 12px" />

    <div v-if="task.interfaceStatus !== 'ready'" class="todo-box">
      这个任务还没接入（接口状态：{{ task.interfaceStatus }}）。已定位的接口可以照抄
      <code>docs/research/app-extract/</code> 里的反混淆源码；未提取到的用本地解码 harness 挖。
    </div>

    <a-form v-else layout="vertical">
      <!-- 范围 -->
      <a-form-item :label="`${task.item?.label ?? '待办项 ID'}（每行一个）${task.autoLoadCandidates ? '，可留空' : ''}`" :required="!task.autoLoadCandidates">
        <div v-if="pickerAvailable || task.hasCandidates" style="margin-bottom: 8px">
          <a-space wrap>
            <a-button v-if="pickerAvailable" size="small" @click="openPicker">选择商品</a-button>
            <a-button v-if="task.hasCandidates" size="small" :loading="candLoading" @click="loadCandidates">
              {{ task.candidatesLabel ?? '载入待办' }}
            </a-button>
            <span class="hint">
              <template v-if="pickerAvailable">从商品库勾选（每行产成：{{ itemKeyNames.join(' ') }}）</template>
              <template v-else-if="task.hasCandidates">从平台只读拉取当前待办（表格勾选）</template>
            </span>
            <a-tag v-if="savedAt" color="green">已保存配置 {{ savedAt }}</a-tag>
          </a-space>
        </div>
        <a-textarea v-model:value="itemsText" :rows="5" :placeholder="task.item?.hint ?? '每行一个 ID'" />
        <div class="hint" style="margin-top: 4px">
          已填 {{ filledCount }} 项
          <template v-if="task.autoLoadCandidates">
            ｜留空直接执行 = 自动载入平台当前全部待办（不用手输）
          </template>
        </div>
      </a-form-item>

      <!-- 任务字段（由后端 fields 声明驱动） -->
      <a-row :gutter="12">
        <a-col v-for="f in task.fields" :key="f.name" :span="f.type === 'textarea' ? 24 : f.type === 'text' ? 8 : 6">
          <a-form-item :label="f.label" :required="f.required">
            <a-select v-if="f.type === 'select'" v-model:value="values[f.name]" :options="optionsFor(f)" />
            <a-textarea v-else-if="f.type === 'textarea'" v-model:value="values[f.name]" :rows="4" :placeholder="f.placeholder" />
            <a-input
              v-else-if="f.type === 'text'"
              v-model:value="values[f.name]"
              :maxlength="f.maxlength"
              show-count
            />
            <a-input-number v-else v-model:value="values[f.name]" :min="f.min" :max="f.max" style="width: 100%" />
            <!-- 声明了 check:'dir' 的字段：给一个只读「校验目录」按钮（后端只 readdir 计数，不写盘） -->
            <div v-if="f.type === 'text' && f.check === 'dir'" style="margin-top: 6px">
              <a-space wrap>
                <a-button size="small" :loading="scanState[f.name]?.loading" @click="scanDir(f)">校验目录</a-button>
                <a-tag
                  v-if="scanState[f.name] && !scanState[f.name].loading"
                  :color="scanState[f.name].error ? 'orange' : 'green'"
                >
                  {{ scanState[f.name].error
                    ? `${f.label}：${scanState[f.name].error}`
                    : `${f.label}：图片 ${scanState[f.name].count} 张` }}
                </a-tag>
              </a-space>
            </div>
          </a-form-item>
        </a-col>
      </a-row>

      <!-- 模式 + 确认令牌 -->
      <a-row :gutter="12">
        <a-col :span="8">
          <a-form-item label="模式">
            <a-radio-group v-model:value="dryRun" button-style="solid">
              <a-radio-button :value="true">演练</a-radio-button>
              <a-radio-button :value="false">真执行</a-radio-button>
            </a-radio-group>
          </a-form-item>
        </a-col>
        <!-- 只有真需要令牌的任务才画这一栏（任务没声明 confirmToken 就不出现） -->
        <a-col v-if="!dryRun && task.confirmToken" :span="8">
          <a-form-item label="确认令牌（必填）" required>
            <a-input v-model:value="confirm" :placeholder="task.confirmToken" />
            <div v-if="tokenRemembered" class="hint" style="margin-top: 4px">
              已记住，下次自动填入
              <a style="margin-left: 6px" @click="forgetToken">忘记</a>
            </div>
          </a-form-item>
        </a-col>
      </a-row>

      <!-- POD 出图：豆包窗口。默认出图通道，且它是消费级网页、必须你先手工登录一次。 -->
      <a-row v-if="task.id === 'podImage'" :gutter="12">
        <a-col :span="16">
          <a-form-item label="豆包窗口（默认出图通道）">
            <a-space wrap>
              <a-button size="small" :loading="doubaoLoading" @click="openDoubao">打开豆包窗口</a-button>
              <a-button size="small" :loading="doubaoLoading" @click="loadDoubaoStatus">刷新状态</a-button>
              <a-tag :color="doubao.open ? (doubao.loggedIn ? 'green' : 'orange') : 'default'">
                {{ !doubao.open ? '窗口未开' : (doubao.loggedIn ? '已登录' : '未登录') }}
              </a-tag>
            </a-space>
            <div class="hint" style="margin-top: 4px">
              {{ !doubao.open
                ? '首次使用点左边按钮，在弹出的窗口里登录一次（之后不用再登）'
                : (doubao.loggedIn ? '可以直接真执行；每张图会新建一个对话，避免上文串味' : '请在弹出的窗口里扫码/手机号登录') }}
            </div>
          </a-form-item>
        </a-col>
      </a-row>

      <!-- POD 出图：Ark 密钥。这是个「只进不出」的输入框 —— 接口只回「配没配」，永不回显明文。
           它必须放在这里而不是 fields 里：fields 存进的是 task_config（数据库），而密钥只该进
           data/ai-config.json（0o600）+ 环境变量。 -->
      <a-row v-if="task.id === 'podImage'" :gutter="12">
        <a-col :span="16">
          <a-form-item label="火山方舟（豆包）API Key">
            <a-input-password
              v-model:value="arkKey"
              :placeholder="ark.configured
                ? `已配置（${ark.source === 'env' ? '来自环境变量 ARK_API_KEY' : '来自 data/ai-config.json'}），留空即不改动`
                : '未配置：粘贴后点「保存配置」'"
            />
            <div class="hint" style="margin-top: 4px">
              <a-tag :color="ark.configured ? 'green' : 'default'">{{ ark.configured ? '已配置' : '未配置' }}</a-tag>
              <span style="margin-left: 6px">
                {{ ark.configured ? '演练不需要它；真执行出图才用' : '真执行出图才需要；没配也能先跑演练看提示词' }}
              </span>
            </div>
          </a-form-item>
        </a-col>
      </a-row>

      <!-- 自动抠图：反推（看图写提示词）配置。与 Ark 密钥同理不进 fields：地址/模型/推理强度/Key
           存在 data/ai-config.json（0o600），不进 task_config。上面 fields 里的「反推通道」只选 codex/vlm，
           这里才是选 vlm 后实际调用的外部 API 地址/Key/模型/推理强度。 -->
      <template v-if="task.id === 'cutout'">
        <a-divider style="margin: 8px 0 16px">反推配置（外部 VLM API）</a-divider>
        <a-row :gutter="12">
          <a-col :span="12">
            <a-form-item label="外部 VLM API 地址" :help="'OpenAI 兼容协议：POST {地址}/chat/completions'">
              <a-input v-model:value="cutoutAsk.baseUrl" placeholder="例如 https://api.example.com/v1" />
            </a-form-item>
          </a-col>
          <a-col :span="12">
            <a-form-item label="反推模型">
              <a-input v-model:value="cutoutAsk.model" placeholder="例如 gpt-4o / qwen-vl-max" />
            </a-form-item>
          </a-col>
        </a-row>
        <a-row :gutter="12">
          <a-col :span="12">
            <a-form-item label="反推 API Key">
              <a-input-password
                v-model:value="cutoutAskApiKey"
                :placeholder="cutoutAsk.keyConfigured
                  ? `已配置（${cutoutAsk.keySource === 'env' ? '来自环境变量 CUTOUT_ASK_API_KEY' : '来自 data/ai-config.json'}），留空即不改动`
                  : '未配置：粘贴后点「保存配置」'"
              />
              <div class="hint" style="margin-top: 4px">
                <a-tag :color="cutoutAsk.keyConfigured ? 'green' : 'default'">{{ cutoutAsk.keyConfigured ? '已配置' : '未配置' }}</a-tag>
              </div>
            </a-form-item>
          </a-col>
          <a-col :span="12">
            <a-form-item label="推理强度" help="reasoning_effort：模型不认这个字段也不报错，会被直接忽略">
              <a-select
                v-model:value="cutoutAsk.reasoningEffort"
                :options="(cutoutAskReasoningEfforts.length ? cutoutAskReasoningEfforts : ['low', 'medium', 'high']).map((v) => ({ value: v, label: v }))"
              />
            </a-form-item>
          </a-col>
        </a-row>
        <div class="hint" style="margin: -8px 0 16px">
          上面「反推通道」选 codex 时这一组不用填；选 vlm 时必须配齐地址/Key/模型才能调通。
          <template v-if="cutoutAsk.missing?.length"> 当前缺：{{ cutoutAsk.missing.join('\uff0f') }}。</template>
        </div>
      </template>

      <a-space wrap>
        <a-button :loading="saving" @click="onSave">
          <template #icon><SaveOutlined /></template>
          保存配置
        </a-button>
        <a-button
          :type="dryRun ? 'primary' : 'danger'"
          :loading="starting"
          @click="onSaveAndRun"
        >
          <template #icon><PlayCircleOutlined /></template>
          保存配置并立即执行
        </a-button>
      </a-space>
    </a-form>

    <!-- 商品选择器（跨页累加用手写勾选列，不用 a-table 的受控 row-selection） -->
    <a-modal v-model:open="pickOpen" :title="`选择商品 · ${task.label}`" width="920px" ok-text="追加到输入框" @ok="confirmPicker">
      <a-space style="margin-bottom: 10px" wrap>
        <a-input-search v-model:value="pickQ" placeholder="商品名 / SPU / SKC / goodsId" style="width: 300px" @search="loadPickPage(1)" />
        <a-button size="small" :disabled="!pickRows.length" @click="pickSelectPage">选择本页</a-button>
        <a-button size="small" :loading="pickAllLoading" @click="pickSelectAllFiltered">选择全部筛选结果</a-button>
        <a-button size="small" @click="pickSelected = []">清空选择</a-button>
        <a-tag>已选 {{ pickSelected.length }}</a-tag>
        <a-tag>筛选结果 {{ pickTotal }}</a-tag>
      </a-space>
      <a-table
        size="small"
        :columns="pickColumns"
        :data-source="pickRows"
        :loading="pickLoading"
        :pagination="{ current: pickPage, pageSize: pickSize, total: pickTotal, showSizeChanger: false, showTotal: (n) => `共 ${n} 个` }"
        row-key="productId"
        :scroll="{ y: 360 }"
        @change="onPickTableChange"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'pick'">
            <a-checkbox :checked="pickHas(record)" @change="(e) => pickToggle(record, e.target.checked)" />
          </template>
          <template v-else-if="column.key === 'name'">
            <div>{{ record.name }}</div>
            <div class="hint">goodsId {{ record.goodsId }} ｜ 状态 {{ record.saleStatusLabel ?? record.saleStatus ?? '-' }}</div>
          </template>
        </template>
      </a-table>
    </a-modal>

    <!-- 待办选择器（平台只读候选）：表格 + 勾选，与商品选择器同一模式。
         候选一次性拉取（后端上限 500 条），分页仅为展示；textarea 仍是最终兜底。 -->
    <a-modal v-model:open="candOpen" :title="`载入待办 · ${task.label}`" width="860px" ok-text="追加到输入框" @ok="confirmCandidates">
      <a-space style="margin-bottom: 10px" wrap>
        <a-button size="small" :disabled="!candRows.length" @click="candSelectPage">选择本页</a-button>
        <a-button size="small" :disabled="!candAll.length" @click="candSelectAll">选择全部已载入</a-button>
        <a-button size="small" :disabled="!candSelected.length" @click="candSelected = []">清空选择</a-button>
        <a-tag>已选 {{ candSelected.length }}</a-tag>
        <a-tag>平台返回 {{ candTotal }}</a-tag>
      </a-space>
      <a-table
        size="small"
        :columns="candColumns"
        :data-source="candRows"
        :loading="candLoading"
        :pagination="{ current: candPage, pageSize: candSize, total: candTotal, showSizeChanger: false, showTotal: (n) => `共 ${n} 条` }"
        row-key="key"
        :scroll="{ y: 360 }"
        @change="onCandTableChange"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'pick'">
            <a-checkbox :checked="candHas(record)" @change="(e) => candToggle(record, e.target.checked)" />
          </template>
          <template v-else-if="column.key === 'name'">
            <div>{{ record.label }}</div>
            <div class="hint">productId {{ record.payload?.productId ?? '-' }}</div>
          </template>
          <template v-else-if="column.key === 'area'">
            {{ record.payload?.expectReceiveAreaConfigType ?? '-' }}
          </template>
        </template>
      </a-table>
    </a-modal>
  </div>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { Modal, message } from 'ant-design-vue';
import { PlayCircleOutlined, SaveOutlined } from '@ant-design/icons-vue';
import {
  fetchProducts, fetchProductsMeta, fetchTaskCandidates, fetchTaskConfig, saveTaskConfig, startTask,
  fetchPodImageSettings, savePodImageSettings, fetchDoubaoStatus, openDoubaoWindow, scanTaskInput,
  fetchCutoutAskConfig, saveCutoutAskConfig,
} from '@/api/temu';

const props = defineProps({
  task: { type: Object, required: true },
  mallId: { type: [String, Number], default: null },
});
const emit = defineEmits(['started', 'saved']);

const values = reactive({});
const itemsText = ref('');
const dryRun = ref(true);
const confirm = ref('');
const saving = ref(false);
const starting = ref(false);
const savedAt = ref('');
/** 已从本地配置带入的确认令牌（真执行不用每次手输） */
const tokenRemembered = ref(false);
/** POD 出图的 Ark 密钥：状态只读，明文只进不出 */
const ark = reactive({ configured: false, source: null });
const arkKey = ref('');
/** POD 出图的豆包窗口状态（默认出图通道） */
const doubao = reactive({ open: false, loggedIn: false });
const doubaoLoading = ref(false);
/** 自动抠图的反推（看图写提示词）配置：通道/地址/模型/推理强度只读，Key 明文只进不出 */
const cutoutAsk = reactive({
  channel: 'codex', baseUrl: '', model: '', reasoningEffort: 'medium', keyConfigured: false, keySource: null, missing: [],
});
const cutoutAskApiKey = ref('');
const cutoutAskChannels = ref([]);
const cutoutAskReasoningEfforts = ref([]);

async function loadArkStatus() {
  if (props.task.id !== 'podImage') return;
  try {
    const r = await fetchPodImageSettings();
    Object.assign(ark, r?.ark ?? {});
  } catch {
    // 拿不到状态不影响别的字段；真执行时后端会明确报「未配置 Ark Key」
  }
}

async function loadDoubaoStatus() {
  if (props.task.id !== 'podImage') return;
  doubaoLoading.value = true;
  try {
    Object.assign(doubao, (await fetchDoubaoStatus()) ?? {});
  } catch (e) {
    message.error('读豆包状态失败：' + e.message);
  } finally {
    doubaoLoading.value = false;
  }
}

/** 自动抠图的反推配置：只在抠图任务上读，不影响其它任务 */
async function loadCutoutAskConfig() {
  if (props.task.id !== 'cutout') return;
  try {
    const r = await fetchCutoutAskConfig();
    Object.assign(cutoutAsk, {
      channel: r?.channel ?? 'codex',
      baseUrl: r?.baseUrl ?? '',
      model: r?.model ?? '',
      reasoningEffort: r?.reasoningEffort ?? 'medium',
      keyConfigured: !!r?.keyConfigured,
      keySource: r?.keySource ?? null,
      missing: r?.missing ?? [],
    });
    cutoutAskChannels.value = r?.channels ?? [];
    cutoutAskReasoningEfforts.value = r?.reasoningEfforts ?? [];
  } catch {
    // 拿不到状态不影响其它字段；真要用外部 VLM 通道时后端会明确报「未配置完整」
  }
}

/** 打开豆包窗口（首次登录用）。注意：这是真实弹窗，不会自己关 */
async function openDoubao() {
  doubaoLoading.value = true;
  try {
    Object.assign(doubao, (await openDoubaoWindow()) ?? {});
    if (doubao.loggedIn) message.success('豆包已登录，可以直接用了');
    else message.info('窗口已打开，请在里面登录豆包（扫码或手机号），登完点「刷新状态」');
  } catch (e) {
    message.error('打开豆包窗口失败：' + e.message);
  } finally {
    doubaoLoading.value = false;
  }
}
const candLoading = ref(false);
/** 目录字段的只读校验结果（键 = 字段名，值 {loading,count,error}；null/缺省 = 还没校验） */
const scanState = reactive({});
/** 动态下拉选项（如任务字段声明 optionsFrom:'categories'） */
const dynOptions = reactive({});
const optionsFor = (f) => (f.optionsFrom ? (dynOptions[f.optionsFrom] ?? []) : (f.options ?? []));

async function loadDynOptions() {
  const needs = new Set((props.task.fields ?? []).map((f) => f.optionsFrom).filter(Boolean));
  for (const src of needs) {
    if (dynOptions[src]) continue;
    if (src === 'categories') {
      try {
        const m = await fetchProductsMeta();
        dynOptions.categories = (m.categories ?? []).map((c) => ({ label: `${c.name} (${c.count})`, value: c.id }));
      } catch {
        dynOptions.categories = [];   // 拿不到就退化成空下拉，不影响其他字段
      }
    }
  }
}

/** 商品库里能直接提供的 ID 字段 → 商品行字段 */
const PICK_FIELD_MAP = {
  productId: 'productId',
  spuId: 'productId',
  productSkcId: 'skcId',
  skcId: 'skcId',
  goodsId: 'goodsId',
  skcList: 'skcId',
  // 两列待办的第二列：模板商品叶子类目（商品库 products.leaf_cat_id，见 server/product-db.mjs）
  catId: 'leaf_cat_id',
};
const itemKeyNames = computed(() => {
  const it = props.task.item ?? {};
  if (Array.isArray(it.keys) && it.keys.length) return it.keys;
  return it.key ? [it.key] : [];
});
const pickerAvailable = computed(() => {
  const k = itemKeyNames.value;
  return k.length > 0 && k.every((x) => PICK_FIELD_MAP[x]);
});
const filledCount = computed(() => {
  const need = Math.max(1, itemKeyNames.value.length);
  return String(itemsText.value ?? '')
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((line) => line.split(/[\s,，;；]+/).filter(Boolean).length >= need).length;
});

/** 初始化字段：优先用已保存配置，否则用字段默认值 */
function initValues(saved = null) {
  clearScans();
  for (const f of props.task.fields ?? []) {
    const sv = saved?.[f.name];
    values[f.name] = sv !== undefined ? sv : (f.default ?? (f.type === 'number' ? undefined : ''));
  }
}

/** 拉该店铺该任务的已保存配置 */
async function loadSaved() {
  if (!props.mallId) return null;
  try {
    const r = await fetchTaskConfig(props.task.id, props.mallId);
    const c = r?.config;
    if (!c) { savedAt.value = ''; return null; }
    savedAt.value = c.updatedAt ? new Date(c.updatedAt).toLocaleString() : '已保存';
    return c;
  } catch {
    savedAt.value = '';
    return null;
  }
}

async function reset() {
  itemsText.value = '';
  dryRun.value = true;
  confirm.value = '';
  tokenRemembered.value = false;
  savedAt.value = '';
  arkKey.value = '';
  cutoutAskApiKey.value = '';
  loadDynOptions();
  loadArkStatus();
  loadDoubaoStatus();
  loadCutoutAskConfig();
  const c = await loadSaved();
  initValues(c?.options ?? null);
  if (c?.scope?.text) itemsText.value = c.scope.text;
  if (c?.confirmToken) { confirm.value = c.confirmToken; tokenRemembered.value = true; }
}

watch(() => props.task?.id, reset, { immediate: true });
watch(() => props.mallId, reset);

// ── 目录校验（只读诊断）──────────────────────
/** 清空全部目录校验结果（换任务/重载配置/字段值变了都该清，避免显示过期数字） */
function clearScans() {
  for (const k of Object.keys(scanState)) delete scanState[k];
}

/** 调后端只读校验一个目录字段；目录不存在/不可读时后端也回 200 + ok:false */
async function scanDir(f) {
  scanState[f.name] = { loading: true, count: null, error: null };
  const r = await scanTaskInput(props.task.id, {
    field: f.name,
    dir: values[f.name],
    options: { ...values },
  }).catch((e) => ({ ok: false, error: e.message }));
  scanState[f.name] = {
    loading: false,
    count: r?.imageCount ?? null,
    error: r?.ok === false ? (r?.error ?? '目录不可读') : null,
  };
}

// 字段值一变就清掉上一次的校验结果（只看 declare 了 check:'dir' 的字段）
watch(
  () => (props.task.fields ?? []).filter((f) => f.check === 'dir').map((f) => values[f.name]),
  clearScans,
);

// ── 校验与启动 ──────────────────────────────
function collect() {
  const keys = itemKeyNames.value;
  if (!keys.length) {
    message.error(`${props.task.label} 未声明待办项字段（item.key / item.keys），无法启动`);
    return null;
  }
  const need = Math.max(1, keys.length);
  const lines = String(itemsText.value ?? '').split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const items = [];
  const bad = [];
  for (const line of lines) {
    const toks = line.split(/[\s,，;；]+/).filter(Boolean);
    if (toks.length < need) { bad.push(line); continue; }
    const payload = {};
    keys.forEach((k, i) => {
      const v = toks[i];
      const n = Number(v);
      payload[k] = Number.isFinite(n) ? n : v;
    });
    items.push({ key: toks[0], label: line, payload });
  }
  if (!items.length) {
    // 声明了 autoLoadCandidates 的任务：留空由服务端只读拉待办，不算错
    if (props.task.autoLoadCandidates) return [];
    message.warning(`请先填写${props.task.item?.label ?? '待办项'}：每行需要 ${need} 个值（${keys.join(' ')}）`);
    return null;
  }
  if (bad.length) message.warning(`有 ${bad.length} 行格式不对，已忽略：${bad.slice(0, 2).join(' / ')}`);
  const missing = (props.task.fields ?? []).filter((f) => f.required && (values[f.name] === undefined || values[f.name] === ''));
  if (missing.length) {
    message.warning(`必填未填：${missing.map((f) => f.label).join('、')}`);
    return null;
  }
  if (props.task.confirmToken && !dryRun.value && !confirm.value) {
    message.warning('真执行必须填写确认令牌');
    return null;
  }
  return items;
}

function scopePayload() {
  return { mode: pickerAvailable.value ? 'pick-or-load' : 'manual', text: itemsText.value };
}

async function onSave() {
  if (!props.mallId) { message.warning('没有店铺 ID（未登录？），无法保存配置'); return false; }
  saving.value = true;
  try {
    // Ark 密钥走它自己的接口（不进 task_config、不进数据库）；填了才提交，留空不改动
    if (props.task.id === 'podImage' && arkKey.value.trim()) {
      const s = await savePodImageSettings(arkKey.value.trim());
      Object.assign(ark, s?.ark ?? {});
      arkKey.value = '';
    }
    // 反推配置同样走它自己的接口（同一份 ai-config.json）；通道/地址/模型/推理强度每次保存都会传，
    // Key 只在填了时才传（留空 = 不改动）
    if (props.task.id === 'cutout') {
      const s = await saveCutoutAskConfig({
        channel: cutoutAsk.channel,
        baseUrl: cutoutAsk.baseUrl,
        model: cutoutAsk.model,
        reasoningEffort: cutoutAsk.reasoningEffort,
        ...(cutoutAskApiKey.value.trim() ? { apiKey: cutoutAskApiKey.value.trim() } : {}),
      });
      Object.assign(cutoutAsk, {
        channel: s?.channel ?? cutoutAsk.channel,
        baseUrl: s?.baseUrl ?? cutoutAsk.baseUrl,
        model: s?.model ?? cutoutAsk.model,
        reasoningEffort: s?.reasoningEffort ?? cutoutAsk.reasoningEffort,
        keyConfigured: !!s?.keyConfigured,
        keySource: s?.keySource ?? null,
        missing: s?.missing ?? [],
      });
      cutoutAskApiKey.value = '';
    }
    const r = await saveTaskConfig(props.task.id, {
      mallId: props.mallId,
      options: { ...values },
      scope: scopePayload(),
      // 演练时令牌框是空的：不能因此把已记住的抹掉，所以只在填了的时候传
      ...(confirm.value.trim() ? { confirmToken: confirm.value.trim() } : {}),
    });
    savedAt.value = r?.config?.updatedAt ? new Date(r.config.updatedAt).toLocaleString() : '已保存';
    if (r?.config?.confirmToken) { confirm.value = r.config.confirmToken; tokenRemembered.value = true; }
    message.success(`${props.task.label} 配置已保存`);
    emit('saved', r?.config);
    return true;
  } catch (e) {
    message.error('保存配置失败：' + e.message);
    return false;
  } finally {
    saving.value = false;
  }
}

/** 忘掉记住的令牌：显式传空字符串清掉本地配置里的那一份 */
async function forgetToken() {
  if (!props.mallId) { confirm.value = ''; tokenRemembered.value = false; return; }
  try {
    await saveTaskConfig(props.task.id, {
      mallId: props.mallId, options: { ...values }, scope: scopePayload(), confirmToken: '',
    });
  } catch (e) {
    message.error('清除令牌失败：' + e.message);
    return;
  }
  confirm.value = '';
  tokenRemembered.value = false;
  message.info('已忘记该任务的确认令牌，下次真执行需重新填写');
}

async function onSaveAndRun() {
  const items = collect();
  if (!items) return;
  const run = async () => {
    starting.value = true;
    try {
      const res = await startTask(props.task.id, {
        items,
        options: { ...values },
        dryRun: dryRun.value,
        confirm: dryRun.value ? undefined : confirm.value,
        batchSize: values.batchSize,
      });
      // 留空自动载入时，真实条数以服务端返回为准
      const n = res?.total ?? items.length;
      message.success(`${props.task.label} 已启动（${dryRun.value ? '演练' : '真执行'}，${n} 项${items.length ? '' : '，已自动载入待办'}）`);
      emit('started');
    } catch (e) {
      message.error(`${props.task.label} 启动失败：${e.message}`);
    } finally {
      starting.value = false;
    }
  };
  // 真执行前先落配置，再二次确认。
  // **保存失败就不继续**：onSave 以前 catch 后只 message.error、返回 undefined，
  // 调用方无从判断成败 →「保存失败（含 Ark Key 没存上）但仍然把任务启动了」。
  if (props.mallId) {
    const saved = await onSave();
    if (saved === false) return;
  }
  if (dryRun.value) {
    await run();
  } else {
    const scopeText = items.length
      ? `将对 ${items.length} 项生效`
      : '待办项留空，将自动载入平台当前全部待办后执行';
    Modal.confirm({
      title: `确认真执行「${props.task.label}」？`,
      content: `${scopeText}，会真实写入 Temu，不可撤销。`,
      okType: 'danger',
      onOk: run,
    });
  }
}

// ── 载入待办（表格勾选）──────────────────────
async function loadCandidates() {
  candLoading.value = true;
  try {
    const r = await fetchTaskCandidates(props.task.id, { limit: 500, options: JSON.stringify(values) });
    candAll.value = (r.items ?? []).map((x) => ({
      key: x.key,
      line: x.line ?? String(x.key),
      label: x.label ?? String(x.key),
      payload: x.payload ?? {},
    }));
    candTotal.value = r.total ?? candAll.value.length;
    candSelected.value = [];
    candPage.value = 1;
    if (!candAll.value.length) { message.info('当前没有可载入的待办'); return; }
    candOpen.value = true;
  } catch (e) {
    message.error('载入待办失败：' + e.message);
  } finally {
    candLoading.value = false;
  }
}

/** 候选一次性拉取（后端上限 500 条），分页仅为展示；勾选跨页累加用手写勾选列 */
const candOpen = ref(false);
const candAll = ref([]);
const candPage = ref(1);
const candSize = ref(20);
const candTotal = ref(0);
const candSelected = ref([]);
const candColumns = [
  { title: '', key: 'pick', width: 46 },
  { title: 'SKC', key: 'skc', dataIndex: 'key', width: 130 },
  { title: '商品', key: 'name', dataIndex: 'label' },
  { title: '当前期望收货区域', key: 'area', dataIndex: 'expectReceiveAreaConfigType', width: 150 },
];
const candRows = computed(() =>
  candAll.value.slice((candPage.value - 1) * candSize.value, candPage.value * candSize.value),
);

const candHas = (record) => candSelected.value.some((x) => String(x.key) === String(record.key));
function candToggle(record, checked) {
  if (checked) {
    if (!candHas(record)) candSelected.value = [...candSelected.value, record];
  } else {
    candSelected.value = candSelected.value.filter((x) => String(x.key) !== String(record.key));
  }
}
function candSelectPage() {
  const m = new Map(candSelected.value.map((x) => [String(x.key), x]));
  for (const r of candRows.value) m.set(String(r.key), r);
  candSelected.value = [...m.values()];
}
function candSelectAll() {
  const m = new Map(candSelected.value.map((x) => [String(x.key), x]));
  for (const r of candAll.value) m.set(String(r.key), r);
  candSelected.value = [...m.values()];
}
const onCandTableChange = (pg) => { if (pg?.current) candPage.value = pg.current; };
function confirmCandidates() {
  if (!candSelected.value.length) { message.warning('还没勾选待办'); return; }
  const existed = new Set(String(itemsText.value ?? '').split(/\n+/).map((s) => s.trim()).filter(Boolean));
  let added = 0;
  for (const row of candSelected.value) {
    const line = row.line ?? String(row.key);
    if (existed.has(line)) continue;
    existed.add(line); added++;
  }
  itemsText.value = [...existed].join('\n');
  candOpen.value = false;
  message.success(`已追加 ${added} 项（平台返回 ${candTotal.value} 条，勾选 ${candSelected.value.length} 项）`);
}

const pickOpen = ref(false);
const pickLoading = ref(false);
const pickAllLoading = ref(false);
const pickRows = ref([]);
const pickTotal = ref(0);
const pickPage = ref(1);
const pickSize = ref(20);
const pickQ = ref('');
const pickSelected = ref([]);
const pickColumns = [
  { title: '', key: 'pick', width: 46 },
  { title: '商品', key: 'name' },
  { title: 'SPU', dataIndex: 'productId', width: 130 },
  { title: 'SKC', dataIndex: 'skcId', width: 130 },
];

const pickHas = (record) => pickSelected.value.some((x) => Number(x.productId) === Number(record.productId));
function pickToggle(record, checked) {
  const id = Number(record.productId);
  if (checked) {
    if (!pickHas(record)) pickSelected.value = [...pickSelected.value, record];
  } else {
    pickSelected.value = pickSelected.value.filter((x) => Number(x.productId) !== id);
  }
}
function pickSelectPage() {
  const m = new Map(pickSelected.value.map((x) => [Number(x.productId), x]));
  for (const r of pickRows.value) m.set(Number(r.productId), r);
  pickSelected.value = [...m.values()];
}
async function loadPickPage(page = 1) {
  pickPage.value = page;
  pickLoading.value = true;
  try {
    const r = await fetchProducts({ page, size: pickSize.value, q: pickQ.value || undefined });
    pickRows.value = r.items ?? [];
    pickTotal.value = r.total ?? 0;
  } catch (e) {
    message.error('加载商品失败：' + e.message);
  } finally {
    pickLoading.value = false;
  }
}
const onPickTableChange = (pg) => { if (pg?.current) loadPickPage(pg.current); };
async function pickSelectAllFiltered() {
  const CAP = 2000;
  pickAllLoading.value = true;
  try {
    const m = new Map(pickSelected.value.map((x) => [Number(x.productId), x]));
    for (let page = 1; page <= 20; page++) {
      const r = await fetchProducts({ page, size: 200, q: pickQ.value || undefined });
      const list = r.items ?? [];
      for (const it of list) m.set(Number(it.productId), it);
      if (list.length < 200 || m.size >= CAP) break;
    }
    pickSelected.value = [...m.values()].slice(0, CAP);
    if (pickTotal.value > CAP) message.warning(`筛选结果 ${pickTotal.value} 个，已只选前 ${CAP} 个（上限）`);
  } catch (e) {
    message.error('批量选择失败：' + e.message);
  } finally {
    pickAllLoading.value = false;
  }
}
function openPicker() {
  pickOpen.value = true;
  pickQ.value = '';
  pickSelected.value = [];
  pickRows.value = [];
  pickTotal.value = 0;
  loadPickPage(1);
}
function deriveLine(row) {
  const parts = itemKeyNames.value.map((k) => row?.[PICK_FIELD_MAP[k]]);
  if (parts.some((v) => v === undefined || v === null || v === '')) return null;
  return parts.join(' ');
}
function confirmPicker() {
  if (!pickSelected.value.length) { message.warning('还没勾选商品'); return; }
  const existed = new Set(String(itemsText.value ?? '').split(/\n+/).map((s) => s.trim()).filter(Boolean));
  let added = 0; let skipped = 0;
  for (const row of pickSelected.value) {
    const line = deriveLine(row);
    if (!line) { skipped++; continue; }
    if (existed.has(line)) continue;
    existed.add(line); added++;
  }
  itemsText.value = [...existed].join('\n');
  pickOpen.value = false;
  message.success(`已追加 ${added} 项${skipped ? `，${skipped} 项因缺字段被跳过` : ''}`);
}
</script>

<style scoped>
.task-config-panel :deep(.hint) { font-size: 12px; color: #8c8c8c; }
.todo-box {
  padding: 14px;
  font-size: 13px;
  line-height: 1.9;
  color: #595959;
  background: #fafafa;
  border: 1px dashed #d9d9d9;
  border-radius: 6px;
}
</style>

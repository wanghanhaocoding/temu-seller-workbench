<template>
  <div class="cutout-page">
    <!-- 三个目录压成一行：原来是三张卡片，占一大块但平时用得少。路径可点，旁边打开/复制 -->
    <a-card size="small" class="mb strip" :body-style="{ padding: '6px 12px' }">
      <a-space size="small" wrap>
        <span class="dir-label" title="待抠的商品原图放这里">收件目录</span>
        <span class="dir-path" :title="'点一下打开：' + dirs.inputDir" @click="openFolder('input')">{{ dirs.inputDir }}</span>
        <a-button size="small" type="link" @click="openFolder('input')">打开</a-button>
        <a-button size="small" type="link" @click="copyText(dirs.inputDir)">复制</a-button>
        <a-divider type="vertical" />
        <span class="dir-label" title="原样还原的成品图">产物目录</span>
        <span class="dir-path" :title="'点一下打开：' + dirs.outDir" @click="openFolder('out')">{{ dirs.outDir }}</span>
        <a-button size="small" type="link" @click="openFolder('out')">打开</a-button>
        <a-button size="small" type="link" @click="copyText(dirs.outDir)">复制</a-button>
        <a-divider type="vertical" />
        <span class="dir-label" title="每个商品一份，抠图时自动留档">提示词留档</span>
        <span class="dir-path" :title="'点一下打开：' + dirs.promptDir" @click="openFolder('prompt')">{{ dirs.promptDir }}</span>
        <a-button size="small" type="link" @click="openFolder('prompt')">打开</a-button>
        <a-button size="small" type="link" @click="copyText(dirs.promptDir)">复制</a-button>
      </a-space>
    </a-card>

    <!-- 豆包登录状态条：只有一行状态，用紧凑条以免白占一整块地方 -->
    <a-card size="small" class="mb strip" :body-style="{ padding: '6px 12px' }">
      <a-space wrap size="small" align="center">
        <span>豆包登录：</span>
        <a-tag :color="doubao.loggedIn ? 'green' : 'orange'">
          {{ doubao.loggedIn ? '已登录' : (doubao.open ? '窗口已开、未登录' : '未登录') }}
        </a-tag>
        <a-button size="small" type="link" :loading="doubaoLoading" @click="loadDoubaoStatus">刷新状态</a-button>
        <a-button v-if="!doubao.loggedIn" size="small" :loading="doubaoLoading" @click="openDoubao">
          打开豆包窗口登录一次
        </a-button>
        <a-tooltip title="免费通道（豆包网页版），不需要密钥；登录只做一次，之后自动复用">
          <span class="hint">免费通道 · 只需登录一次</span>
        </a-tooltip>
      </a-space>
    </a-card>

    <!-- 图源：定时从淘金出海拉「待整理」订单图（服务端定时，关掉页面也在拉） -->
    <a-card size="small" class="mb" :body-style="{ padding: '10px 12px' }">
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
        <a-button size="small" @click="openCatModal">
          品类反推提示词<span v-if="categories.length" class="hint">（{{ categories.length }}）</span>
        </a-button>
        <a-button size="small" :loading="loading" @click="poll">立即检查</a-button>
        <a-button size="small" type="primary" :loading="starting" :disabled="!hasWork" @click="runAll">
          开始抠图（豆包自动出图）
        </a-button>
        <span v-if="lastChecked" class="hint">上次巡检 {{ lastChecked }}</span>
      </a-space>
      <div style="margin-top: 8px">
        <a-space wrap>
          <span>提示词来源：</span>
          <a-switch :checked="preset.enabled" checked-children="预设" un-checked-children="Codex" @change="onPresetEnabledChange" />
          <a-button size="small" @click="openPresetModal">
            编辑预设提示词<span v-if="preset.prompt" class="hint">（{{ preset.prompt.length }} 字）</span>
          </a-button>
          <span class="hint">
            <template v-if="preset.enabled">用你填的这段话直接出图，<b>不调 Codex</b>（快、且每次措辞一致；页面抠图与服务端自动抠图都走它）</template>
            <template v-else>关着 = 照旧让 Codex 看图反推商品描述</template>
          </span>
        </a-space>
      </div>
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
      :message="`抠图任务：${task.running ? '运行中' : task.status}｜${task.dryRun ? '演练' : '出图'}｜${task.done}/${task.total}（成功 ${task.ok} / 跳过 ${task.skipped} / 失败 ${task.failed}）`"
    />

    <!-- 列表：四态 + 结果缩略预览（按需加载） -->
    <a-card size="small" :body-style="{ padding: '0' }">
      <template #title>
        <span>待抠图列表</span>
        <a-tag v-if="counts.total" style="margin-left: 8px">{{ counts.done }}/{{ counts.total }} 已完成</a-tag>
      </template>
      <template #extra>
        <a-space size="small">
          <a-button
            v-if="selectedNames.length"
            size="small"
            danger
            :loading="removing"
            @click="removeSelected"
          >删除选中（{{ selectedNames.length }}）</a-button>
          <a-button size="small" :loading="loading" @click="poll">刷新</a-button>
        </a-space>
      </template>

      <a-table
        size="small"
        :columns="columns"
        :data-source="items"
        :loading="loading"
        :pagination="{ pageSize: PAGE_SIZE, showSizeChanger: false, showTotal: (n) => `共 ${n} 张` }"
        row-key="name"
        :row-selection="rowSelection"
        :scroll="{ y: 420 }"
        @change="onTableChange"
      >
        <template #emptyText>
          <a-empty description="收件目录里还没有图片">
            <span class="hint">把要抠的商品原图放进「{{ dirs.inputDir }}」，页面会自动巡检并处理</span>
          </a-empty>
        </template>
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'">
            <div>{{ record.name }}</div>
            <div class="hint">{{ humanBytes(record.bytes) }}<template v-if="record.source?.size"> · {{ record.source.size }}</template></div>
          </template>
          <!-- 图源归因：同一张图可能被多张订单共用（实测有），所以按行列出而不是只取第一条 -->
          <template v-else-if="column.key === 'shop'">
            <template v-if="record.source?.items?.length">
              <div v-for="(o, i) in record.source.items" :key="i" class="src-row">
                <div>{{ o.shopName || '（店铺未知）' }}</div>
                <div class="hint mono">{{ o.orderNo || '—' }}<template v-if="record.source.items.length > 1"> 等 {{ record.source.items.length }} 单</template></div>
              </div>
            </template>
            <span v-else class="hint">—</span>
          </template>
          <template v-else-if="column.key === 'sku'">
            <template v-if="record.source?.items?.length">
              <div v-for="(o, i) in record.source.items" :key="i" class="src-row">
                <div class="mono">SKU {{ o.skuId ?? '—' }}</div>
                <div class="hint mono">SKC {{ o.skcId ?? '—' }}<template v-if="o.quantity != null"> · 数量 {{ o.quantity }}</template></div>
                <div v-if="o.spec" class="hint" :title="o.spec">{{ o.spec }}</div>
              </div>
            </template>
            <span v-else class="hint">—</span>
          </template>
          <!-- 原图：待抠的就是这张。走 blob（图片标签带不了 X-API-Token，接口要鉴权） -->
          <template v-else-if="column.key === 'src'">
            <a-image
              v-if="srcThumbs[record.name]"
              :src="srcThumbs[record.name]"
              :width="64"
              :height="64"
              style="object-fit: contain; background: #fafafa"
            />
            <a-spin v-else-if="srcInflight.has(record.name)" size="small" />
            <a-button v-else size="small" type="link" @click="loadSrcThumb(record.name)">看原图</a-button>
          </template>
          <!-- 提示词：每个商品一份（按 SKC/stem 对应）。品类标签 + 两行预览，全文走弹窗
               （原来在 240px 窄列里行内展开，行高被撑爆，也看不全） -->
          <template v-else-if="column.key === 'prompt'">
            <div class="prompt-cell">
              <a-space size="small" wrap>
                <a-tag v-if="record.category" color="geekblue" size="small">{{ record.category.name }}</a-tag>
                <a-tooltip v-else title="订单规格没匹配到任何品类关键词，反推用通用指令；点「品类反推提示词」可添加">
                  <a-tag size="small">未分类</a-tag>
                </a-tooltip>
                <span v-if="record.prompt" class="hint">{{ record.prompt.chars }} 字</span>
              </a-space>
              <div v-if="record.prompt" class="prompt-preview">{{ record.prompt.text }}</div>
              <span v-else class="hint">尚无（还没抠过）</span>
              <a-button v-if="record.prompt" size="small" type="link" @click="openPrompt(record)">全文</a-button>
            </div>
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
                @click="runOne(record)"
              >重抠</a-button>
              <a-button
                v-if="record.status !== 'processing'"
                size="small"
                type="link"
                danger
                @click="removeOne(record)"
              >删除</a-button>
            </a-space>
          </template>
        </template>
      </a-table>
    </a-card>

    <!-- 品类反推提示词编辑器：按品类各写一段要求，抠图时拼进 Codex 反推指令后面 -->
    <a-modal
      v-model:open="catModalOpen"
      title="品类反推提示词"
      width="860"
      :confirm-loading="catSaving"
      ok-text="保存"
      cancel-text="取消"
      @ok="saveCatModal"
    >
      <a-alert type="info" show-icon message="怎么生效" style="margin-bottom: 14px">
        <template #description>
          抠图时按<b>订单规格</b>（如「收纳箱25cm * 25cm * 35cm」）识别品类：命中关键词，就把这段要求拼到 Codex 反推指令后面，优先级高于通用指令。
          页面抠图和<b>服务端自动抠图</b>都走这套；没匹配到品类的图，仍用原来的通用反推指令。
        </template>
      </a-alert>
      <div v-for="(c, i) in catDraft" :key="i" class="cat-row">
        <div class="cat-row-line">
          <a-input v-model:value="c.name" placeholder="品类名，如：收纳箱" style="width: 150px" />
          <a-input
            v-model:value="c.keywordsText"
            placeholder="规格命中词，逗号分隔，如：收纳箱, 整理箱"
            allow-clear
            style="flex: 1; min-width: 0"
          />
          <a-button size="small" type="text" danger @click="removeCatRow(i)">删除</a-button>
        </div>
        <div class="cat-kw-preview">
          <a-tag v-for="(k, ki) in splitKeywords(c.keywordsText)" :key="ki" size="small">{{ k }}</a-tag>
          <span v-if="!splitKeywords(c.keywordsText).length" class="hint">还没填命中词 → 这个品类永远不会被匹配到</span>
        </div>
        <a-textarea
          v-model:value="c.instruction"
          :rows="3"
          :maxlength="2000"
          show-count
          placeholder="这一类商品的反推要求，如：必须描述折叠结构、透气网格与尺寸规格；表面印花文字逐字给出原文与位置。"
        />
      </div>
      <a-button type="dashed" block @click="addCatRow">+ 添加品类</a-button>
    </a-modal>

    <!-- 预设提示词编辑器：开关拨到「预设」时直接用这段话，整链路不调 Codex -->
    <a-modal
      v-model:open="presetModalOpen"
      title="预设提示词"
      width="760"
      :confirm-loading="presetSaving"
      ok-text="保存"
      cancel-text="取消"
      @ok="savePresetModal"
    >
      <a-alert type="info" show-icon message="怎么生效" style="margin-bottom: 14px">
        <template #description>
          控制条「提示词来源」拨到<b>预设</b>时，抠图就<b>直接用这段话</b>，不再让 Codex 看图反推。
          每张图用的是同一段话，所以商品之间的差异（型号、尺寸、印花内容）得由你自己写进这段话里。
          页面抠图和<b>服务端自动抠图</b>共用这一份；改动对下次抠图生效，不影响已出图的产物。
        </template>
      </a-alert>
      <a-textarea
        v-model:value="presetDraft"
        :rows="12"
        :maxlength="20000"
        show-count
        placeholder="生成图片：请以我提供的图片为唯一视觉参考，把画面中的商品主体完整抠出来，只保留商品本身，去掉背景、桌面、墙面与拍摄环境……完整保留造型、比例、结构与表面印花（印花文字逐字给出、不改字不改色）……商品居中，背景为纯白、干净无杂色。可用 {{SUBJECT}} 表示商品名。"
      />
    </a-modal>

    <!-- 提示词全文：最终提示词（留档）+ 拼进反推指令的品类要求 -->
    <a-modal
      v-model:open="promptModalOpen"
      :title="`提示词留档 · ${promptRow?.name ?? ''}`"
      width="760"
      :footer="null"
    >
      <template v-if="promptRow">
        <a-descriptions size="small" bordered :column="2">
          <a-descriptions-item label="品类">
            <a-tag v-if="promptRow.category" color="geekblue">{{ promptRow.category.name }}</a-tag>
            <span v-else class="hint">未分类（反推用通用指令）</span>
          </a-descriptions-item>
          <a-descriptions-item label="字数">{{ promptRow.prompt?.chars ?? 0 }} 字</a-descriptions-item>
        </a-descriptions>
        <div class="prompt-block-label">拼进反推指令的品类要求</div>
        <pre v-if="catInstrOf(promptRow)" class="prompt-pre">{{ catInstrOf(promptRow) }}</pre>
        <div v-else class="hint">这张图没有品类自定义要求（未分类，或该品类没填要求）——反推只用通用指令。</div>
        <div class="prompt-block-label">最终提示词（抠图实际用的，已留档 prompts/&lt;图名&gt;.prompt.txt）</div>
        <pre class="prompt-pre">{{ promptRow.prompt?.text }}</pre>
        <a-space style="margin-top: 12px">
          <a-button type="primary" @click="copyText(promptRow?.prompt?.text ?? '')">复制最终提示词</a-button>
          <a-button @click="promptModalOpen = false">关闭</a-button>
        </a-space>
      </template>
    </a-modal>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { Modal, message } from 'ant-design-vue';
import {
  fetchCutoutState, fetchCutoutThumb, fetchCutoutSource, startTask, fetchDoubaoStatus, openDoubaoWindow,
  runCutoutPull, saveCutoutPullSettings, openTaojinLogin, fetchCutoutPullStatus, saveCutoutAutoSettings,
  removeCutoutItem, openCutoutFolder, fetchCutoutCategories, saveCutoutCategories, saveCutoutPreset,
} from '@/api/temu';

const POLL_KEY = 'cutout_poll_minutes';
const DEFAULT_MINUTES = 5;
const MAX_MINUTES = 120;
/** 表格一页 20 行（模板分页与「原图列按页预拉」共用同一个口径） */
const PAGE_SIZE = 20;
/** 原图列预拉并发上限：一页同时开太多连接会把本地服务连接占满 */
const SRC_PRELOAD_CONCURRENCY = 4;
/** 后端 start 会等整批跑完才返回：给足超时，否则默认 60s 会把「仍在正常跑」误报成失败 */
const START_TIMEOUT_MS = 30 * 60 * 1000;

const loading = ref(false);
const starting = ref(false);
const lastChecked = ref('');
const dirs = reactive({ inputDir: 'data/cutout/in', outDir: 'data/cutout/out', promptDir: 'data/cutout/prompts' });
const counts = reactive({ total: 0, pending: 0, processing: 0, done: 0, failed: 0 });
const items = ref([]);
/** 表格多选：只存 name（row-key），批量删除靠它 */
const selectedNames = ref([]);
/** 表格当前页码：原图缩略只预拉当前页，靠 @change 回填 */
const page = ref(1);
const removing = ref(false);
/** 处理中的图不能删（后端还在写产物），勾选框给禁用掉 */
const rowSelection = computed(() => ({
  selectedRowKeys: selectedNames.value,
  onChange: (keys) => { selectedNames.value = keys; },
  getCheckboxProps: (record) => ({
    disabled: record.status === 'processing',
    name: record.name,
  }),
}));
const task = ref(null);
const doubao = reactive({ open: false, loggedIn: false });
const doubaoLoading = ref(false);
/** 图源（淘金出海「待整理」）状态：登录态 / 自动拉取开关与间隔 / 上次结果 */
const taojin = reactive({ open: false, loggedIn: false, hint: null });
const taojinLoading = ref(false);
const pulling = ref(false);
const pull = reactive({ enabled: true, intervalMinutes: 15, intervals: [5, 15, 30, 60], running: false, progress: null, lastAt: null, lastResult: null, lastError: null });
const pullInterval = ref(15);
const pullStatus = ref(0);
/** 品类反推指令库：按订单规格识品类 → 把品类要求拼进 Codex 反推指令
 *  （页面抠图与服务端自动抠图共用同一份配置，见 server/cutout-categories.mjs） */
const categories = ref([]);
const catModalOpen = ref(false);
const catSaving = ref(false);
/** 编辑器里的可改副本：keywordsText 是原始字符串（避免一边输入一边被规范化打断光标），
 *  保存时再按「逗号/分号/空格」拆成关键词数组交给后端 */
const catDraft = ref([]);
/** 「全文」弹窗：正在看的那一行（最终提示词 + 拼进反推指令的品类要求） */
const promptModalOpen = ref(false);
const promptRow = ref(null);
/** 服务端自动抠图状态（开关/每轮上限/上次结果） */
const auto = reactive({ enabled: true, maxPerCycle: 20, maxPerCycleLimit: 200, lastRunAt: null, lastResult: null, lastError: null });
/** 预设提示词：开着就用这段、不调 Codex（页面抠图与服务端自动抠图共用，见 server/cutout-preset.mjs） */
const preset = reactive({ enabled: false, prompt: '' });
const presetModalOpen = ref(false);
const presetSaving = ref(false);
/** 编辑器里的提示词副本：改到一半取消不该影响已保存的那份 */
const presetDraft = ref('');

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
  { title: '原图', key: 'src', width: 90 },
  { title: '图片', key: 'name', width: 200 },
  { title: '店铺 / 订单', key: 'shop', width: 180 },
  { title: 'SKU / SKC / 规格', key: 'sku', width: 200 },
  { title: '提示词', key: 'prompt', width: 240 },
  { title: '状态', key: 'status', width: 120 },
  { title: '产物预览', key: 'preview', width: 120 },
  { title: '操作', key: 'action', width: 170 },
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
// 原图缩略：<img> 带不了 X-API-Token，所以照样走 blob 拉
const srcThumbs = reactive({});
const srcInflight = reactive(new Set());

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

/** 原图缩略（原图列直接显示）：一张就几 MB，所以按页预拉、失败留按钮重试，不弹 toast。
 *  silent 给预加载用：一页 20 张同时失败会刷出 20 条错误提示 */
async function loadSrcThumb(name, silent = false) {
  if (srcThumbs[name] || srcInflight.has(name)) return;
  srcInflight.add(name);
  try {
    const blob = await fetchCutoutSource(name);
    if (!blob) return;
    if (srcThumbs[name]) URL.revokeObjectURL(srcThumbs[name]);
    srcThumbs[name] = URL.createObjectURL(blob);
  } catch (e) {
    if (!silent) message.error('加载原图失败：' + e.message);
  } finally {
    srcInflight.delete(name);
  }
}

/** 原图列直接显示：列表就位后把**当前页**的原图缩略拉出来（不再等用户点「看原图」）。
 *  只拉当前页（一页 PAGE_SIZE 张）：每张 MB 级，全量预拉会把内存和连接都占满。
 *  并发限 SRC_PRELOAD_CONCURRENCY；加载失败的留着「看原图」按钮，点了重试。 */
function preloadSrcThumbs() {
  const start = (page.value - 1) * PAGE_SIZE;
  const queue = items.value
    .slice(start, start + PAGE_SIZE)
    .map((i) => i.name)
    .filter((n) => !srcThumbs[n] && !srcInflight.has(n));
  let running = 0;
  let idx = 0;
  const pump = () => {
    while (running < SRC_PRELOAD_CONCURRENCY && idx < queue.length) {
      const name = queue[idx++];
      running++;
      loadSrcThumb(name, true).finally(() => { running--; pump(); });
    }
  };
  pump();
}

/** 翻页/筛选后按新的可见页补拉原图缩略（页码以表格自己的为准，回填给预加载用） */
function onTableChange(pag) {
  page.value = pag?.current ?? 1;
  preloadSrcThumbs();
}
function dropSrcThumb(name) {
  if (!srcThumbs[name]) return;
  URL.revokeObjectURL(srcThumbs[name]);
  delete srcThumbs[name];
}
function revokeAllThumbs() {
  for (const k of Object.keys(thumbs)) dropThumb(k);
}
/** 列表里已经消失的图（被删/改名）要把对象 URL 回收掉 */
function syncThumbs() {
  const alive = new Set(items.value.map((i) => i.name));
  for (const k of Object.keys(thumbs)) if (!alive.has(k)) dropThumb(k);
  for (const k of Object.keys(srcThumbs)) if (!alive.has(k)) dropSrcThumb(k);
}

/** 列表刷新后清掉失效选中项：行没了或变成处理中，残留在 selectedRowKeys 里会让批量删除报错 */
function syncSelection() {
  if (!selectedNames.value.length) return;
  const removable = new Set(items.value.filter((i) => i.status !== 'processing').map((i) => i.name));
  const kept = selectedNames.value.filter((n) => removable.has(n));
  if (kept.length !== selectedNames.value.length) selectedNames.value = kept;
}

/* ── 巡检：定时与「立即检查」共用同一个 poll() ───────────────── */
/** 已**成功提交处理**的文件名。故意不用「见过」：没处理成功的名字下一轮仍要被当新图 */
const processedNames = new Set();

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
    if (st.pull) {
      Object.assign(pull, st.pull);
      pullInterval.value = st.pull.intervalMinutes ?? pullInterval.value;
      pullStatus.value = st.pull.orderStatus ?? pullStatus.value;
      pulling.value = !!st.pull.running;
    }
    if (st.auto) Object.assign(auto, st.auto);
    if (st.preset) Object.assign(preset, st.preset);
    task.value = st.task ?? null;
    lastChecked.value = new Date().toLocaleTimeString();
    syncThumbs();
    syncSelection();
    preloadSrcThumbs();

    const fresh = items.value.filter((i) => i.status === 'pending' && !processedNames.has(i.name));
    // **始终手动**：发现新图只提示，绝不自动起任务（Codex 反推 + 豆包出图都要额度，
    // 轮询一进来就自动跟 = 没人看着也在烧 token）。
    // 首轮和后续巡检行为一致：只登记 + 提示，等用户点「开始抠图」。
    if (fresh.length) {
      for (const i of fresh) processedNames.add(i.name);
      message.info(`发现 ${fresh.length} 张待处理（${fresh.slice(0, 2).map((i) => i.name).join('、')}${fresh.length > 2 ? ' 等' : ''}），点「开始抠图」处理`);
    }
  } catch (e) {
    message.error('巡检失败：' + e.message);
  } finally {
    loading.value = false;
  }
}

/** promptMode：默认 codex（看图反推提示词 → 出图 → 落档，一次做完）
 *  预设提示词开关开着 → preset：整段用自己的话，不调 Codex
 *  不传 background：由任务默认值决定（读 TASK-001 探针证据；无证据→白底），页面不替它宣称透明底 */
function taskOptions() {
  return {
    provider: 'doubao-web',
    inputDir: dirs.inputDir,
    outDir: dirs.outDir,
    promptDir: dirs.promptDir,
    promptMode: preset.enabled ? 'preset' : 'codex',
    skipExisting: 'skip',
  };
}

/** 手动触发：直接出图（codex 模式一次搞定：看图反推提示词 → 出图 → 提示词留档）
 *  以前是「演练出提示词 → 真执行 reuse 复用」两步，但 codex 模式在真执行里
 *  本来就是先反推再出图，多跑一遍只是把同一件事做两次；且默认就是手动点，不需要预演。 */
async function runAll() {
  const targets = items.value.filter((i) => i.status !== 'done');
  if (!targets.length) { message.info('没有待处理的图片'); return; }
  if (!doubao.loggedIn) { message.warning('豆包未登录，请先点「打开豆包窗口登录一次」'); return; }
  starting.value = true;
  try {
    const payload = targets.map((i) => ({ key: i.name, label: i.name, payload: { file: i.name } }));
    const res = await startTask('cutout', {
      items: payload, options: taskOptions(), dryRun: false,
    }, { timeout: START_TIMEOUT_MS });
    if (res?.started === false) { message.warning('没启动：' + (res.reason ?? '已有任务在跑，等它跑完')); return; }
    for (const i of targets) processedNames.add(i.name);
    message.success(`已开始抠图 ${payload.length} 张（免费通道）`);
    laterPoll();
  } catch (e) {
    message.error('启动失败：' + e.message);
  } finally {
    starting.value = false;
  }
}

/** 单张重抠：必须用 redo，否则会被 skipExisting 直接跳过（按钮语义落空） */
async function runOne(record) {
  if (!doubao.loggedIn) { message.warning('豆包未登录，请先点「打开豆包窗口登录一次」'); return; }
  starting.value = true;
  try {
    await startTask('cutout', {
      items: [{ key: record.name, label: record.name, payload: { file: record.name } }],
      options: { ...taskOptions(), skipExisting: 'redo' },
      dryRun: false,
    }, { timeout: START_TIMEOUT_MS });
    dropThumb(record.name);                  // 旧产物预览作废：重抠后要重新加载
    message.success(`已开始重抠：${record.name}`);
    laterPoll();
  } catch (e) {
    message.error('启动失败：' + e.message);
  } finally {
    starting.value = false;
  }
}

/** 删除一项：连带磁盘上的原图 / 产物 / 提示词留档，不可恢复，所以先弹确认 */
function removeOne(record) {
  Modal.confirm({
    title: `确认删除「${record.name}」？`,
    content: '会同时删掉磁盘上的原图、产物和提示词留档（data/cutout 下三处），删除后不可恢复。',
    okType: 'danger',
    okText: '删除',
    onOk: async () => {
      try {
        const r = await removeCutoutItem(record.name);
        dropThumb(record.name);
        const skip = r?.skipped?.[0];
        if (skip) message.warning(`未删除：${skip.reason}`);
        else message.success(`已删除：${record.name}`);
        await poll();
      } catch (e) {
        message.error('删除失败：' + e.message);
      }
    },
  });
}

/** 批量删除：一次请求删掉所有选中项，失败项单独提示，不静默吞掉 */
function removeSelected() {
  const names = [...selectedNames.value];
  if (!names.length) return;
  Modal.confirm({
    title: `确认删除选中的 ${names.length} 项？`,
    content: '会同时删掉磁盘上的原图、产物和提示词留档（data/cutout 下三处），删除后不可恢复。',
    okType: 'danger',
    okText: `删除 ${names.length} 项`,
    onOk: async () => {
      removing.value = true;
      try {
        const r = await removeCutoutItem(names);
        for (const n of names) dropThumb(n);
        const okCount = r?.removed?.length ?? 0;
        const skipped = r?.skipped ?? [];
        if (okCount) message.success(`已删除 ${okCount} 项`);
        if (skipped.length) {
          // 有失败就逐条报出来，而不是只说「部分失败」
          Modal.warning({
            title: `${skipped.length} 项没删掉`,
            content: skipped.map((x) => `${x.name}：${x.reason}`).join('\n'),
          });
        }
        selectedNames.value = [];
        await poll();
      } catch (e) {
        message.error('批量删除失败：' + e.message);
      } finally {
        removing.value = false;
      }
    },
  });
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

/** 在文件管理器里打开抠图目录（目录不存在时后端会先建） */
async function openFolder(kind) {
  try {
    const r = await openCutoutFolder(kind);
    message.success('已打开：' + (r?.dir ?? kind));
  } catch (e) {
    message.error('打开失败：' + e.message);
  }
}

/* ── 品类反推指令（按订单规格自动识别 → 拼进 Codex 反推指令）────────────── */
async function loadCategories() {
  try {
    categories.value = (await fetchCutoutCategories())?.categories ?? [];
  } catch { /* 读不到品类库不该打断页面：当作没有自定义指令，反推照旧走通用指令 */ }
}

function openCatModal() {
  // 深拷贝成编辑器副本：改到一半取消，不该影响已保存的库
  catDraft.value = categories.value.map((c) => ({
    name: c.name,
    keywordsText: c.keywords.join('，'),
    instruction: c.instruction,
  }));
  catModalOpen.value = true;
}
function addCatRow() {
  catDraft.value.push({ name: '', keywordsText: '', instruction: '' });
}
function removeCatRow(i) {
  catDraft.value.splice(i, 1);
}
async function saveCatModal() {
  catSaving.value = true;
  try {
    // keywordsText 在这里才拆成数组（后端 normalizeKeywords 认字符串，也认数组）
    const payload = catDraft.value.map((c) => ({ name: c.name, keywords: c.keywordsText, instruction: c.instruction }));
    const r = await saveCutoutCategories(payload);
    categories.value = r?.categories ?? [];
    catModalOpen.value = false;
    message.success(`已保存 ${categories.value.length} 个品类（下次抠图生效；服务端自动抠图同样生效）`);
    await poll();   // 品类标签要按新库重新识别一遍
  } catch (e) {
    message.error('保存失败：' + e.message);
  } finally {
    catSaving.value = false;
  }
}
/** 命中词预览用：与后端 normalizeKeywords 同一套分隔符，避免「看到的」和「生效的」不一致 */
const splitKeywords = (t) => String(t ?? '').split(/[,，;；\s]+/).map((s) => s.trim()).filter(Boolean);

/* ── 预设提示词：开关开着就用这段，不调 Codex ─────────────────── */

/** 开开关前必须先有一段话：空提示词会让每一张都失败，而且失败点在跑的时候才暴露 */
async function onPresetEnabledChange(v) {
  if (v && !preset.prompt.trim()) {
    message.info('先填一段预设提示词 —— 开着之后就完全用它，不再调 Codex');
    openPresetModal();
    return;
  }
  presetSaving.value = true;
  try {
    const r = await saveCutoutPreset({ enabled: !!v });
    Object.assign(preset, r ?? {});
    message.success(v
      ? '已切到预设提示词：接下来不调 Codex，直接用你填的那段'
      : '已切回 Codex 看图反推');
  } catch (e) {
    message.error('切换失败：' + e.message);
  } finally {
    presetSaving.value = false;
  }
}

function openPresetModal() {
  // 深拷贝成编辑器副本：改到一半取消，不该影响已保存的那份
  presetDraft.value = preset.prompt;
  presetModalOpen.value = true;
}

async function savePresetModal() {
  presetSaving.value = true;
  try {
    const r = await saveCutoutPreset({ prompt: presetDraft.value });
    Object.assign(preset, r ?? {});
    presetModalOpen.value = false;
    message.success(`预设提示词已保存（${preset.prompt.length} 字）；开关${preset.enabled ? '开着' : '关着'}，${preset.enabled ? '下次抠图就用它' : '拨开开关才生效'}`);
  } catch (e) {
    message.error('保存失败：' + e.message);
  } finally {
    presetSaving.value = false;
  }
}
/** 某一行的品类指令（「全文」弹窗里展示：让用户看到这段要求确实拼进去了） */
function catInstrOf(row) {
  const name = row?.category?.name;
  if (!name) return '';
  return categories.value.find((c) => c.name === name)?.instruction ?? '';
}
function openPrompt(record) {
  promptRow.value = record;
  promptModalOpen.value = true;
}

onMounted(async () => {
  await Promise.all([loadDoubaoStatus(), loadPullStatus(), loadCategories()]);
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
/* 紧凑条：只有一行内容的卡片（如豆包登录）不要占一整块的上下留白 */
.strip { margin-bottom: 8px; }
.dir-label { color: #666; font-size: 12px; }
/* 路径可点：点一下直接在文件管理器里打开对应目录（三个目录压成一行，样式常驻） */
.dir-path { font-family: monospace; font-size: 12px; color: #1677ff; cursor: pointer; word-break: break-all; }
.dir-path:hover { text-decoration: underline; }
.src-row + .src-row { margin-top: 4px; padding-top: 4px; border-top: 1px dashed #eee; }
.mono { font-family: monospace; }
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
.prompt-cell { line-height: 1.5; }
/* 提示词预览：窄列里只露两行，全文走弹窗（原来行内展开会把行高撑爆） */
.prompt-preview {
  font-size: 12px;
  color: #595959;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-all;
}
.prompt-block-label { font-size: 12px; color: #8c8c8c; margin: 12px 0 4px; }
.prompt-pre {
  max-height: 260px;
  overflow: auto;
  margin: 0;
  padding: 10px 12px;
  background: #fafafa;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
}
.cat-row { margin-bottom: 14px; }
.cat-row-line { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; }
.cat-kw-preview { margin-bottom: 6px; }
</style>

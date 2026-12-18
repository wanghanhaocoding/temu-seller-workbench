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
        <a-divider type="vertical" />
        <a-button size="small" @click="openSettings">⚙ 配置</a-button>
      </a-space>
    </a-card>

    <!-- 登录状态合并：一个按钮打开豆包1、豆包2、淘金出海 -->
    <a-card size="small" class="mb strip" :body-style="{ padding: '6px 12px' }">
      <a-space wrap size="small" align="center">
        <span>登录：</span>
        <a-tooltip :title="loginTooltip">
          <a-tag :color="loginColor">{{ loginSummary }}</a-tag>
        </a-tooltip>
        <a-button size="small" :loading="openingAllLogins" @click="openAllLogins">打开全部登录窗口</a-button>
        <a-button size="small" type="link" :loading="doubaoLoading || taojinLoading" @click="refreshLoginStatus">刷新状态</a-button>
        <span class="hint">豆包1 · 豆包2 · 淘金出海</span>
      </a-space>
    </a-card>

    <!-- 图源：定时从淘金出海拉「待整理」订单图（服务端定时，关掉页面也在拉） -->
    <a-card size="small" class="mb" :body-style="{ padding: '10px 12px' }">
      <a-space wrap>
        <span>图源（待整理）：</span>
        <a-button size="small" type="primary" :loading="pulling" :disabled="pulling" @click="runPull">立即拉取待整理图片</a-button>
        <a-select v-model:value="pullStatus" style="width: 120px" :disabled="pulling" @change="onPullStatusChange">
          <a-select-option v-for="o in (pull.statusOptions || [{ value: 0, label: '待整理' }])" :key="o.value" :value="o.value">{{ o.label }}</a-select-option>
        </a-select>
      </a-space>
      <div class="hint" style="margin-top: 6px">
        <template v-if="pulling">{{ pull.progress || '正在拉取…' }}</template>
        <template v-else-if="pull.lastError">上次拉取失败：{{ pull.lastError }}</template>
        <template v-else-if="pull.lastResult">上次拉取 {{ (pull.lastResult.at || '').slice(0, 19).replace('T', ' ') }}：订单 {{ pull.lastResult.orderCount }} 条 → 图 {{ pull.lastResult.imageCount }} 张（新下 {{ pull.lastResult.downloaded }}<template v-if="pull.lastResult.reused || pull.lastResult.present">，跳过 {{ (pull.lastResult.reused || 0) + (pull.lastResult.present || 0) }}：已有产物 {{ pull.lastResult.reused || 0 }} / 已有输入 {{ pull.lastResult.present || 0 }}</template><template v-if="pull.lastResult.failed">，失败 {{ pull.lastResult.failed }}</template>）</template>
        <template v-else>还没拉过；点「立即拉取待整理图片」试一次</template>
      </div>
      <!-- 回填：抠图产物 → 淘金出海对应订单的生产图 -->
      <a-space wrap style="margin-top: 8px">
        <span>回填订单：</span>
        <a-switch :checked="push.enabled" :disabled="push.corrupt" checked-children="自动回填" un-checked-children="不回填" @change="onPushEnabledChange" />
        <a-button size="small" :loading="pushing" :disabled="pushing || push.running || !taojin.loggedIn" @click="runPush()">立即补回填</a-button>
        <a-button size="small" type="primary" :loading="pushing" :disabled="pushing || push.running || !taojin.loggedIn || !selectedNames.length" @click="runPushSelected">只回填勾选的 {{ selectedNames.length }} 张</a-button>
        <a-tag v-if="push.boundCount" color="green">已回填 {{ push.boundCount }} 单</a-tag>
        <a-tag v-if="push.failedCount" color="red">失败待重试 {{ push.failedCount }} 单</a-tag>
        <a-tag v-if="push.gaveUpCount">失败已放弃 {{ push.gaveUpCount }} 单（需人工处理）</a-tag>
        <span class="hint">出图后自动上传图库并绑到同 SKC 的「待整理」订单生产图；同 SKC 复用产物的新订单每分钟补一次；同一单只绑一次。<b>「只回填勾选的」按表格勾选范围生效，不影响上面的自动回填开关</b></span>
      </a-space>
      <div v-if="push.lastError || push.lastSummary || push.running" class="hint" style="margin-top: 6px">
        <template v-if="push.running">正在回填…</template>
        <template v-else-if="push.lastError">上次回填问题：{{ push.lastError }}</template>
        <template v-else>上次回填 {{ (push.lastAt || '').slice(0, 19).replace('T', ' ') }}：{{ push.lastSummary }}</template>
      </div>
    </a-card>

    <!-- 控制条：四态计数 + 立即检查 + 手动触发 -->
    <a-card size="small" class="mb">
      <a-space wrap size="middle">
        <a-tag>待处理 {{ counts.pending }}</a-tag>
        <a-tag color="blue">处理中 {{ counts.processing }}</a-tag>
        <a-tag color="green">已完成 {{ counts.done }}</a-tag>
        <a-tag color="red">失败 {{ counts.failed }}</a-tag>
        <a-divider type="vertical" />
        <span>提示词：Codex 反推即用<span class="hint">（原样发豆包，不套模板）</span></span>
        <a-divider type="vertical" />
        <a-button size="small" @click="openCatModal">
          品类反推提示词<span v-if="categories.length" class="hint">（{{ categories.length }}）</span>
        </a-button>
        <a-button size="small" :loading="loading" @click="poll">立即检查</a-button>
        <a-button size="small" type="primary" :loading="starting" :disabled="!hasWork" @click="runAll">
          开始抠图（豆包自动出图）
        </a-button>
        <span v-if="lastChecked" class="hint">上次检查 {{ lastChecked }}</span>
      </a-space>
    </a-card>

    <!-- 任务进度（有抠图任务在跑/刚跑完时显示） -->
    <!-- 豆包弹出验证码：需要人手动处理，单独用醒目的警告条，别淹没在小字步骤里 -->
    <a-alert
      v-if="captchaPending"
      class="mb captcha-alert"
      type="warning"
      show-icon
      message="豆包弹出了图片验证码，需要你手动完成"
      description="请切到对应的豆包窗口完成验证。验证期间不计入超时；超过 10 分钟没处理会放弃这一张。完成后会自动继续。"
    />
    <a-alert v-if="task" class="mb task-alert" :type="task.running ? (task.pauseRequested ? 'warning' : 'info') : 'success'" show-icon>
      <template #message>
        <a-space size="small" wrap>
          <span>
            抠图任务：{{ task.running ? (task.pauseRequested ? '已暂停' : '运行中') : task.status }}｜{{ task.dryRun ? '演练' : '出图' }}｜
            <b class="pct">{{ taskPercent }}%</b>（{{ task.done }}/{{ task.total }}）
          </span>
          <!-- 当前正在处理哪一张：后端 state.current 有值时才有内容，
               暂停且手上没在跑的项时它会被清空，此时显示「已暂停」而不是「运行中」 -->
          <span v-if="task.running && task.current" class="cur">当前：<b>{{ task.current }}</b></span>
          <span v-else-if="task.running && task.pauseRequested" class="cur muted">当前无进行中的图（已暂停）</span>
          <!-- 暂停是「当前这一张跑完就停」，不打断豆包/Codex 中途；失败项可直接插队，不必等整批 -->
          <a-button v-if="task.running" size="small" :loading="pausing" @click="togglePause">
            {{ task.pauseRequested ? '继续' : '暂停' }}
          </a-button>
        </a-space>
      </template>
      <template #description>
        <a-progress :percent="taskPercent" :status="taskProgressStatus" :stroke-width="8" />
        <div class="task-line hint">
          <span>成功 {{ task.ok }} / 跳过 {{ task.skipped }} / 失败 {{ task.failed }}</span>
          <span v-if="elapsedText">｜{{ elapsedText }}</span>
        </div>
        <!-- 单张图时百分比只会是 0% 或 100%，真正的信息是「现在卡在哪一步」。
             current = 正在处理哪张图；note = 引擎透出的实时步骤（Codex 正在看图 / 豆包：xxx / 重试中）。 -->
        <div v-if="task.current || task.note" class="task-now">
          <a-spin v-if="task.running" size="small" />
          <span v-if="task.current" class="mono">{{ task.current }}</span>
          <span v-if="task.note" class="task-note">{{ task.note }}</span>
        </div>
      </template>
    </a-alert>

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
          <a-tooltip :title="batchRedoTip">
            <a-button
              size="small"
              :loading="starting"
              :disabled="!redoScope.length"
              @click="runBatchRedo"
            >批量重抠<span v-if="redoScope.length" class="hint">（{{ redoScope.length }}）</span></a-button>
          </a-tooltip>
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
            <span class="hint">把要抠的商品原图放进「{{ dirs.inputDir }}」，再点「立即检查」刷新列表</span>
          </a-empty>
        </template>
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'">
            <div>{{ record.name }}</div>
            <div class="hint">{{ humanBytes(record.bytes) }}<template v-if="record.source?.size"> · {{ record.source.size }}</template></div>
            <!-- 出图比例：**行内下拉**，选完即存（下次重抠生效）。
                 默认跟随全局 3:2；收纳箱这类单独的图在这里单独改，不用开弹窗。
                 原图自然比例一并显示作参考 —— 两者不一致就说明这张被改过或原图本就特殊。 -->
            <div class="ratio-line">
              <a-select
                :value="record.ratio"
                size="small"
                class="ratio-select"
                :class="record.ratioOverridden ? 'ratio-overridden' : ''"
                :dropdown-match-select-width="false"
                @change="(v) => changeRowRatio(record, v)"
              >
                <a-select-option v-for="r in ratioOptions" :key="r" :value="r">{{ r }}</a-select-option>
              </a-select>
              <span v-if="record.srcRatio" class="hint">原图 {{ record.srcRatio }}</span>
              <span v-else class="hint">原图比例未知</span>
            </div>
            <!-- 加宽 2cm：带边框的地垫工厂要求四边各扩 2cm。逐张勾，勾上立刻对已有产物生效，之后重抠也自动加 -->
            <div class="bleed-line">
              <a-tooltip :title="record.bleed?.dims
                ? `四边各往外扩 ${record.bleed.cm}cm（按 ${record.bleed.dims.long}×${record.bleed.dims.short}cm 换算像素，用边缘颜色补）`
                : `订单规格里读不出长宽（如 40cmX60cm），没法换算 ${record.bleed?.cm ?? 2}cm 是多少像素`">
                <a-checkbox
                  :checked="!!record.bleed?.on"
                  :disabled="!record.bleed?.dims || bleedBusy.has(record.name)"
                  @change="(e) => toggleBleed(record, e.target.checked)"
                >加宽 {{ record.bleed?.cm ?? 2 }}cm</a-checkbox>
              </a-tooltip>
              <!-- 补边方式：默认纯色（带边框图案不会多出一道框），满版纹理图可改镜像。
                   为什么还得留选项：满版纹理（草地、渐变）用纯色会在边缘出现一条硬分界。 -->
              <a-tooltip v-if="record.bleed?.on && record.bleed?.dims"
                :title="(record.bleed?.mode ?? record.bleed?.defaultMode) === 'mirror'
                  ? '镜像补边：把最外一圈翻出去铺，纹理连续（适合满版纹理的图；带边框的图会多出一道框）'
                  : '纯色补边（默认）：外圈填边缘的中位色，不复制图案（带边框/角花的图不会多出一道框）'">
                <a-select
                  size="small"
                  class="bleed-mode"
                  :value="record.bleed?.mode ?? record.bleed?.defaultMode ?? 'solid'"
                  :disabled="bleedBusy.has(record.name)"
                  @change="(m) => changeBleedMode(record, m)"
                >
                  <a-select-option value="solid">纯色</a-select-option>
                  <a-select-option value="mirror">镜像</a-select-option>
                </a-select>
              </a-tooltip>
              <span v-if="record.bleed?.applied" class="hint bleed-on">已加宽</span>
              <span v-else-if="record.bleed?.on && !record.result" class="hint">抠完自动加</span>
            </div>
            <!-- 自定义参考图（额外角度）：补几张其它角度，Codex 反推与豆包出图都会一起看，
                 被遮挡的结构才补得回来。挂在首图主干名上，重抠自动带上，不用每次重传。 -->
            <div class="ref-line">
              <span class="hint">参考图 {{ 1 + (record.refs?.length || 0) }} 张</span>
              <span v-for="r in record.refs" :key="r.file" class="ref-chip" :title="r.file">
                <img v-if="refThumbs[r.url]" :src="refThumbs[r.url]" alt="" />
                <span v-else class="ref-ph">图</span>
                <a class="ref-del" title="移除这张参考图" @click.prevent="dropRef(record, r)">×</a>
              </span>
              <template v-if="(record.refs?.length || 0) < (record.maxRefs ?? 4)">
                <a class="ref-add" :class="{ 'ref-add-active': pasteTarget?.name === record.name }" @click.prevent="beginPaste(record)">
                  粘贴<span v-if="pasteTarget?.name === record.name" class="ref-add-on">（Ctrl+V）</span>
                </a>
                <label class="ref-add">
                  文件
                  <input type="file" accept="image/*" multiple @change="(e) => addRefs(record, e)" />
                </label>
              </template>
              <span v-else class="hint">已达 {{ record.maxRefs ?? 4 }} 张上限</span>
            </div>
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
              style="object-fit: contain; background: #fafafa; cursor: zoom-in"
              :preview="false"
              @click="openPreview(record.name, 'in')"
            />
            <a-spin v-else-if="srcInflight.has(record.name)" size="small" />
            <a-button v-else size="small" type="link" @click="openPreview(record.name, 'in')">看原图</a-button>
          </template>
          <!-- 提示词：每个商品一份（按 SKC/stem 对应）。品类标签 + 两行预览，全文走弹窗
               （原来在 240px 窄列里行内展开，行高被撑爆，也看不全） -->
          <template v-else-if="column.key === 'prompt'">
            <div class="prompt-cell">
              <a-space size="small" wrap>
                <!-- 反推提示词（品类）行内下拉：默认跟随自动识别，认不出/认错时人工指定。
                     改过的行（与自动识别结果不同）橙框标出。 -->
                <a-select
                  :value="record.category?.name ?? '自动'"
                  size="small"
                  class="cat-select"
                  :class="record.categoryOverridden ? 'cat-overridden' : ''"
                  :dropdown-match-select-width="false"
                  @change="(v) => changeRowCategory(record, v)"
                >
                  <a-select-option value="自动">
                    <span>自动识别</span>
                    <span class="hint">（{{ record.categoryAuto?.name ?? '未分类' }}）</span>
                  </a-select-option>
                  <a-select-option v-for="c in categories" :key="c.name" :value="c.name">
                    {{ c.name }}
                  </a-select-option>
                </a-select>
                <a-tooltip v-if="!record.category" title="订单规格和商品名都没匹配到品类关键词，反推用通用指令">
                  <a-tag size="small">未分类</a-tag>
                </a-tooltip>
                <span v-if="record.prompt" class="hint">{{ record.prompt.chars }} 字</span>
              </a-space>
              <div v-if="record.prompt" class="prompt-preview">{{ record.prompt.text }}</div>
              <span v-else class="hint">尚无（还没抠过）</span>
              <a-button v-if="record.prompt" size="small" type="link" @click="openPrompt(record)">全文</a-button>
              <a-button size="small" type="link" @click="openManualPrompt(record)">
                {{ record.manualPrompt ? '改手填' : '填提示词' }}
              </a-button>
              <a-tooltip v-if="record.manualPrompt" title="这一行存了手填提示词：出图直接用它，不调 Codex 反推（清空保存即恢复反推）">
                <a-tag size="small" color="orange">手填 {{ record.manualPrompt.chars }} 字</a-tag>
              </a-tooltip>
            </div>
          </template>
          <template v-else-if="column.key === 'status'">
            <!-- 后端 items.status 不随任务推进变化，靠 task.current 认出「现在正在跑哪张」 -->
            <a-tag v-if="isRunningRow(record)" color="processing">处理中</a-tag>
            <a-tag v-else :color="statusColor(record.status)">{{ statusLabel(record.status) }}</a-tag>
            <a-tooltip v-if="record.audit && !record.audit.ok" :title="auditText(record)">
              <a-tag color="red" style="margin-top: 4px">自检不合格</a-tag>
            </a-tooltip>
            <a-tag v-if="record.failMessage && failKind(record.failMessage)" :color="failKind(record.failMessage).color" style="margin-top: 4px">{{ failKind(record.failMessage).label }}</a-tag>
            <div v-if="record.failMessage" class="hint fail">{{ record.failMessage }}</div>
          </template>
          <template v-else-if="column.key === 'preview'">
            <div class="prev-box">
              <a-tooltip v-if="thumbs[record.name]" title="点开看大图 / 下载 / 复制">
                <img :src="thumbs[record.name]" alt="产物预览" @click="openPreview(record.name, 'out')" />
              </a-tooltip>
              <a-spin v-else-if="inflight.has(record.name)" size="small" />
              <span v-else-if="record.result" class="prev-empty">加载中…</span>
              <span v-else class="prev-empty">尚无产物</span>
            </div>
          </template>
          <!-- 时间列：提示词就绪 / 图片出来。没记过（改动前的历史产物）显示「—」，重抠一次才会有 -->
          <template v-else-if="column.key === 'promptAt'">
            <template v-if="record.timing?.promptAt">
              <div class="mono">{{ fmtTime(record.timing.promptAt) }}</div>
              <div class="hint">{{ record.timing.promptSource === 'manual' ? '手填' : 'Codex 反推' }}</div>
            </template>
            <span v-else class="hint">—</span>
          </template>
          <template v-else-if="column.key === 'imageAt'">
            <template v-if="record.timing?.imageAt">
              <div class="mono">{{ fmtTime(record.timing.imageAt) }}</div>
              <div class="hint">
                <template v-if="record.timing.genMs">耗时 {{ Math.round(record.timing.genMs / 1000) }}s</template>
                <template v-if="record.timing.account"> · {{ record.timing.account }}</template>
              </div>
            </template>
            <template v-else-if="record.timing?.genStartedAt">
              <div class="mono">{{ fmtTime(record.timing.genStartedAt) }}</div>
              <div class="hint">开始出图，尚未出</div>
            </template>
            <span v-else class="hint">—</span>
          </template>
          <template v-else-if="column.key === 'action'">
            <a-space size="small">
              <a-button
                v-if="record.status !== 'processing'"
                size="small"
                type="link"
                @click="runOne(record)"
              >{{ record.status === 'failed' ? '重试' : '重抠' }}</a-button>
              <a-tooltip :title="record.result ? '原图 vs 产物 并排看大图' : '还没有产物，先抠一张'">
                <a-button
                  size="small"
                  type="link"
                  :disabled="!record.result"
                  @click="openCompare(record.name)"
                >对比</a-button>
              </a-tooltip>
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
          没匹配到品类的图，仍用原来的通用反推指令。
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

    <!-- 图片预览：点缩略图或「预览 / 看原图」都开这个。
         为什么必须有：缩略图上的 <img> 原来没有点击事件，「预览」按钮又因为"已加载就 early return"
         而点着没反应 —— 结果是既看不了大图，也拿不到文件。这里补上「看 + 下载 + 复制」三条。 -->
    <a-modal
      v-model:open="previewOpen"
      :title="`${previewKind === 'out' ? '产物预览' : '原图'} · ${previewName}`"
      width="900px"
      :footer="null"
    >
      <a-image :src="previewUrl" style="width: 100%" />
      <a-space style="margin-top: 12px">
        <a-button type="primary" @click="downloadPreview">下载{{ previewKind === 'out' ? '产物' : '原图' }}</a-button>
        <a-button @click="copyPreview">复制图片</a-button>
        <a-button @click="openFolder('out')">打开产物目录</a-button>
      </a-space>
      <div class="hint" style="margin-top: 8px">
        下载走浏览器下载（blob → a[download]），不经过服务端；复制依赖剪贴板 API，浏览器不支持时会提示改用下载。
      </div>
    </a-modal>

    <!-- 抠图配置：目录 + 反推并发数。服务端为准（data/cutout/settings.json），
         改完对所有入口生效（列表/拉取/缩略图/加宽/自检/抠图任务）。 -->
    <a-drawer v-model:open="settingsOpen" title="抠图配置" :width="520" placement="right">
      <a-form layout="vertical" size="small">
        <a-alert
          type="info"
          show-icon
          style="margin-bottom: 12px"
          message="改目录不会自动搬数据"
          description="旧目录里已有的原件/产物/提示词不会自动移到新目录。换目录后旧文件仍在原处，需要的话自己把文件移过去。"
        />
        <a-form-item label="收件目录（待抠的原图放这里）">
          <a-input v-model:value="settingsForm.inputDir" placeholder="data/cutout/in" />
        </a-form-item>
        <a-form-item label="产物目录（抠好的成品图）">
          <a-input v-model:value="settingsForm.outDir" placeholder="data/cutout/out" />
        </a-form-item>
        <a-form-item label="提示词留档目录（每个商品一份）">
          <a-input v-model:value="settingsForm.promptDir" placeholder="data/cutout/prompts" />
        </a-form-item>
        <a-form-item>
          <template #label>
            反推并发数
            <span class="hint">（1~{{ settingsLimits.askConcurrencyMax }}，默认 {{ settingsDefaults.askConcurrency }}）</span>
          </template>
          <a-input-number
            v-model:value="settingsForm.askConcurrency"
            :min="settingsLimits.askConcurrencyMin"
            :max="settingsLimits.askConcurrencyMax"
            style="width: 140px"
          />
          <div class="hint" style="margin-top: 4px">
            Codex 一次反推 40~90 秒，是整条链路最慢的一段。开并发后整批反推一次跑完，之后再一张张出图。
            开太大可能加剧上游 503 或吃内存。
          </div>
        </a-form-item>
        <a-form-item v-if="settingsMoved.length">
          <a-alert
            type="warning"
            show-icon
            :message="`已改变 ${settingsMoved.length} 个目录`"
            :description="settingsMoved.map((m) => `${m.key}: ${m.from} → ${m.to}`).join('；')"
          />
        </a-form-item>
      </a-form>
      <template #footer>
        <a-space>
          <a-button @click="settingsOpen = false">取消</a-button>
          <a-button @click="resetSettingsForm">恢复默认</a-button>
          <a-button type="primary" :loading="settingsSaving" @click="saveSettings">保存</a-button>
        </a-space>
      </template>
    </a-drawer>

    <!-- 原图 vs 产物 对比：并排放大两张，用同一高度对齐（各自 object-fit: contain）。
         为什么不做「滑块叠图」对比：原图是场景实拍、产物是校正后的满版平面图，
         两者构图与尺度本来就不对齐，叠在一起只会互相干扰，看不出谁对谁错。
         并排 + 等高才是能真对比的摆法。
         数据不新拉：两张的 blob 缩略列表里已经加载过（thumbs / srcThumbs），直接复用。

         为什么全屏：这张图是要拿去看「抠得对不对」的，任何边框/留白都在抢注意力，
         而两张并排本来就需要尽量大的画布。用 wrapClassName + CSS 把模态框铺满视口
         （antd 的 Modal 没有内置 fullscreen，Drawer 才有，但这里要的是居中模态的语义）。 -->
    <a-modal
      v-model:open="compareOpen"
      :title="`原图 vs 产物 · ${compareName}`"
      width="100vw"
      wrap-class-name="compare-fullscreen"
      :footer="null"
      :z-index="1200"
    >
      <div v-if="compareMissing" class="hint" style="margin-bottom: 8px">
        {{ compareMissing }}（点「刷新」再试）
      </div>
      <div class="compare-grid">
        <figure class="compare-cell">
          <figcaption>
            <span class="compare-tag tag-src">参考图</span>
            <span class="hint">{{ compareLeftHint }}</span>
          </figcaption>
          <!-- 左侧可切换：首图 + 这张图补的自定义参考图。被遮的结构往往只在补的那几张里看得见，
               抠完想核对「这里该长什么样」，不用退出去翻小缩略图。 -->
          <div v-if="compareLeftOptions.length > 1" class="compare-switch">
            <a-radio-group
              :value="compareLeftIndex"
              size="small"
              button-style="solid"
              @change="(e) => (compareLeftIndex = Number(e.target.value))"
            >
              <a-radio-button v-for="(o, i) in compareLeftOptions" :key="o.key" :value="i">
                {{ o.label }}
              </a-radio-button>
            </a-radio-group>
          </div>
          <div class="compare-stage">
            <a-image v-if="compareLeftUrl" :src="compareLeftUrl" :alt="compareLeftHint" />
            <a-spin v-else size="large" />
          </div>
        </figure>
        <figure class="compare-cell">
          <figcaption>
            <span class="compare-tag tag-out">产物（抠后）</span>
            <span class="hint">满版印刷平面图</span>
          </figcaption>
          <div class="compare-stage">
            <a-image v-if="compareOutUrl" :src="compareOutUrl" alt="产物" />
            <a-spin v-else size="large" />
          </div>
        </figure>
      </div>
      <div class="hint compare-foot">
        两张都按同一高度对齐、各自居中不变形，所以宽高比差异（首图常是 1:1、产物按设定比例）不会影响判断。
        左侧可以切换「首图 / 参考 1 / 参考 2…」——补的参考图常能看清首图被遮挡的部分，用它核对产物更准。
        要单张看大图或下载，点缩略图或「看原图」。
      </div>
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

    <!-- 手填提示词：存了就用它出图，Codex 反推一步不跑（调口径/测效果的快路） -->
    <a-modal
      v-model:open="manualModalOpen"
      :title="`手填提示词 · ${manualRow?.name ?? ''}`"
      width="820"
      :footer="null"
    >
      <template v-if="manualRow">
        <a-alert
          type="info"
          show-icon
          style="margin-bottom: 10px"
          message="存了这段就直接拿它出图：不调 Codex 反推（不花额度、不用等）。清空保存 = 恢复反推。"
        />
        <a-textarea v-model:value="manualText" :rows="12" placeholder="把提示词粘进来（会原样发给豆包，末尾自动补出图比例）" />
        <div class="hint" style="margin-top: 6px">{{ manualText.length }} 字</div>
        <a-space style="margin-top: 12px">
          <a-button type="primary" :loading="manualSaving" @click="saveManualOnly">保存</a-button>
          <a-button :loading="manualSaving" @click="saveManualAndRun">保存并出图</a-button>
          <a-popconfirm title="清除这张的手填提示词？（之后回到 Codex 反推）" @confirm="clearManual">
            <a-button danger :disabled="!manualRow.manualPrompt">清除</a-button>
          </a-popconfirm>
          <a-button @click="manualModalOpen = false">关闭</a-button>
        </a-space>
      </template>
    </a-modal>
  </div>
</template>

<script setup>
import { computed, h as hNode, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { Modal, message } from 'ant-design-vue';
import {
  fetchCutoutState, fetchCutoutThumb, fetchCutoutSource, startTask, fetchDoubaoStatus, fetchDoubaoAccounts, openDoubaoWindow,
  runCutoutPull, saveCutoutPullSettings, openTaojinLogin, fetchCutoutPullStatus,
  saveCutoutPushSettings, runCutoutPush,
  removeCutoutItem, openCutoutFolder, fetchCutoutCategories, saveCutoutCategories, saveCutoutRatio, saveCutoutBleed, saveCutoutBleedMode,
  fetchCutoutSettings, saveCutoutSettings,
  saveCutoutCategory, uploadCutoutRef, removeCutoutRef, fetchCutoutRef,
  saveCutoutManualPrompt,
  pauseTask, continueTask, requeueTask,
} from '@/api/temu';

/** 表格一页 20 行（模板分页与「原图列按页预拉」共用同一个口径） */
const PAGE_SIZE = 20;
/* ── 图片预览：看大图 + 下载 + 复制 ───────────────── */
/**
 * object URL 只能喂给 <img> 看，下载和复制要的是 Blob 本身，所以两份都留着。
 * （曾经只有 object URL，于是"能显示"但"拿不走"—— 用户点了没反应正是这个。）
 */
const thumbBlobs = new Map();   // 产物：name → Blob
const srcBlobs = new Map();     // 原图：name → Blob
const previewOpen = ref(false);
const previewName = ref('');
const previewKind = ref('out');  // 'out' = 产物 / 'in' = 原图
const previewUrl = computed(() => (previewKind.value === 'out' ? thumbs[previewName.value] : srcThumbs[previewName.value]));

/* ── 原图 vs 产物 对比 ─────────────────────────────── */
const compareOpen = ref(false);
const compareName = ref('');
const compareMissing = ref('');
// 用 computed 而不是在 openCompare 里快照：模态框打开期间如果有人点了「刷新」/「重抠」，
// 两边会跟着换成新数据，不会出现「弹窗里还挂着旧图」这种 silently stale 的情况。
const compareSrcUrl = computed(() => srcThumbs[compareName.value] ?? '');
const compareOutUrl = computed(() => thumbs[compareName.value] ?? '');
// 左侧当前看的是哪一张：0 = 首图，1..n = 这张图补的第 n 张参考图
const compareLeftIndex = ref(0);
const compareRecord = computed(() => items.value.find((i) => i.name === compareName.value) ?? null);
/** 左侧可选项：首图打头，后面跟自定义参考图（缩略图还没拉到的先占位，拉回来会自己刷新） */
const compareLeftOptions = computed(() => {
  const opts = [{ key: '__src__', label: '首图', hint: '商品实拍', url: compareSrcUrl.value }];
  (compareRecord.value?.refs ?? []).forEach((r, i) => {
    opts.push({ key: r.file, label: '参考 ' + (i + 1), hint: r.file, url: refThumbs[r.url] ?? '' });
  });
  return opts;
});
const compareLeftUrl = computed(() => compareLeftOptions.value[compareLeftIndex.value]?.url ?? '');
const compareLeftHint = computed(() => compareLeftOptions.value[compareLeftIndex.value]?.hint ?? '');

/**
 * 打开对比弹窗。先把两张都确保加载完再开 —— 否则会弹出一个半边转圈的框，
 * 而这两张的 blob 列表里很可能已经拉过了（原图列按页预拉、产物列自动预拉），
 * 绝大多数情况是瞬间就开。
 */
async function openCompare(name) {
  compareName.value = name;
  compareMissing.value = '';
  compareLeftIndex.value = 0;   // 每次打开都从首图看起，别沿用上一张的档位
  const rec = items.value.find((i) => i.name === name) ?? null;
  await Promise.all([
    loadSrcThumb(name),
    loadThumb(name),
    // 参考图一起拉：否则切过去是一片空白，还要等一次网络
    ...(rec?.refs ?? []).map((r) => loadRefThumb(rec.stem, r)),
  ]);
  const miss = [];
  if (!compareSrcUrl.value) miss.push('原图');
  if (!compareOutUrl.value) miss.push('产物');
  if (miss.length) {
    compareMissing.value = `没加载出来：${miss.join(' / ')}`;
    return;   // 不弹空框 —— 缺东西时说清楚缺什么，比开一个半空的模态框好
  }
  compareOpen.value = true;
}

/* ── 逐张出图比例 ───────────────── */
/** 豆包只认固定 8 档，所以比例是下拉而不是自由输入 */
// 与服务端 SUPPORTED_RATIOS 同序：后者多一个 1:2（选择器没有这档 → 走「自动 + 提示词末尾补比例」）
const ratioOptions = ['自动', '1:1', '9:16', '2:3', '3:4', '4:3', '3:2', '16:9', '1:2'];

/**
 * 行内下拉改比例：选完即存，不用开弹窗。
 * 写路径与弹窗时代相同（ratios.json），只是入口从弹窗变成行内下拉。
 * 就地更新这一行，不 load() —— 否则分页/勾选会被重置。
 */
async function changeRowRatio(record, v) {
  const next = String(v ?? '').trim();
  if (!next || next === record.ratio) return;
  try {
    await saveCutoutRatio(record.name, next);
    const i = items.value.findIndex((x) => x.name === record.name);
    if (i >= 0) {
      items.value[i] = {
        ...items.value[i],
        ratio: next,
        ratioOverridden: next !== '3:2',
      };
    }
    message.success(`${record.name} 出图比例 → ${next}（下次重抠生效）`);
  } catch (e) {
    message.error('保存失败：' + e.message);
  }
}

/**
 * 行内下拉改反推品类：选完即存，下次抠图生效。
 * 「自动识别」= 清除覆盖，回到按订单规格+商品名的自动识别。
 * 就地更新这一行，不 load() —— 否则分页/勾选会被重置。
 */
async function changeRowCategory(record, v) {
  const next = v === '自动' || v == null || v === '' ? null : String(v);
  try {
    await saveCutoutCategory(record.name, next);
    const i = items.value.findIndex((x) => x.name === record.name);
    if (i >= 0) {
      items.value[i] = {
        ...items.value[i],
        category: next ? { name: next } : record.categoryAuto,
        categoryOverridden: !!next,
      };
    }
    message.success(next
      ? `${record.name} 反推提示词 → ${next}（下次抠图生效）`
      : `${record.name} 反推提示词 → 自动识别`);
  } catch (e) {
    message.error('保存失败：' + e.message);
  }
}

/**
 * 打开预览：**先确保图已加载**，再开模态框。
 * 旧的「预览」按钮直接调 loadThumb，而 loadThumb 对已加载的名字是 early return ——
 * 于是点第一次能加载、之后再点什么都没发生，看起来就像按钮坏了。
 */
async function openPreview(name, kind) {
  previewName.value = name;
  previewKind.value = kind;
  if (kind === 'out') await loadThumb(name);
  else await loadSrcThumb(name);
  if (!previewUrl.value) { message.error('图片还没加载出来，点「刷新」再试'); return; }
  previewOpen.value = true;
}

/** 当前预览这张图的 Blob（产物/原图各一份） */
function previewBlob() {
  return previewKind.value === 'out' ? thumbBlobs.get(previewName.value) : srcBlobs.get(previewName.value);
}

/** 下载：blob → a[download]。revoke 延后一拍，否则部分浏览器会取消下载 */
function downloadPreview() {
  const blob = previewBlob();
  if (!blob) { message.error('拿不到图片数据，点「刷新」再试'); return; }
  const stem = previewName.value.replace(/\.[^.]+$/, '');
  // 产物现在默认是 JPG（老免费 PNG 也还在）：扩展名按实际图片类型定，别把 JPG 存成 .png
  const outExt = String(blob.type).includes('png') ? '.png' : '.jpg';
  const filename = previewKind.value === 'out' ? `${stem}${outExt}` : previewName.value;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  message.success(`已开始下载：${filename}`);
}

/** 剪贴板只收 image/png：JPG 产物先在画布上转成 PNG 再写 */
async function toPngBlob(blob) {
  if (String(blob.type).includes('png')) return blob;
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  return await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('转 PNG 失败'))), 'image/png'));
}

/** 复制到剪贴板。localhost 算安全上下文，Chrome 支持 image/png 的 ClipboardItem */
async function copyPreview() {
  const blob = previewBlob();
  if (!blob) { message.error('拿不到图片数据，点「刷新」再试'); return; }
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await toPngBlob(blob) })]);
    message.success('图片已复制到剪贴板');
  } catch (e) {
    message.error(`复制失败：${e.message}（可改用「下载」）`, 6);
  }
}

/**
 * 提示词口径：只有一种 —— Codex 反推即提示词。
 *
 * Codex 按「反推指令 + 品类段」看图产出，返回值**原样**发给豆包，不套模板。
 * 这是使用者手工流程的复刻（他给 Codex 的那段话里已写全要求：铺满/只要正面/不要分段）。
 *
 * 曾经有 codex / panel / direct 等好几个口径做下拉选择，2026-11-22 全部删掉：
 *   · 除 direct 外的每一种都会把 Codex 的描述再套一层模板，而模板里写死的
 *     「商品居中 / 四边留白 / 纯白背景」与指令里要求的「铺满 / 全铺满」直接矛盾
 *     —— 实测同一张收纳箱：套模板出白底商品图，不套出满版印刷图
 *   · panel 建好后从没真用过（data/cutout/prompts 里零份 panel 留档）
 *   · 选错口径不报错，只是安静地给出另一张图，所以做成下拉本身就是个坑
 * 想自己写要求 → 任务配置里的「给 GPT 的反推指令」；按品类另写的走品类反推提示词。
 */
/** 原图列预拉并发上限：一页同时开太多连接会把本地服务连接占满 */
const SRC_PRELOAD_CONCURRENCY = 4;
/** 后端 start 会等整批跑完才返回：给足超时，否则默认 60s 会把「仍在正常跑」误报成失败 */
const START_TIMEOUT_MS = 30 * 60 * 1000;

const loading = ref(false);
const starting = ref(false);
const lastChecked = ref('');
/** 目录与反推并发数：**服务端为真相源**（data/cutout/settings.json）。这里只是缓存，
 *  每次 poll 用状态接口回的 dirs 覆盖；改配置走「⚙ 配置」抽屉 → POST /api/cutout/settings。 */
const dirs = reactive({ inputDir: 'data/cutout/in', outDir: 'data/cutout/out', promptDir: 'data/cutout/prompts', askConcurrency: 8 });
const counts = reactive({ total: 0, pending: 0, processing: 0, done: 0, failed: 0 });
const items = ref([]);
/** 表格多选：只存 name（row-key），批量删除靠它 */
const selectedNames = ref([]);
/** 表格当前页码：原图缩略只预拉当前页，靠 @change 回填 */
/** 抠图配置抽屉：表单缓存 + 服务端下发的默认值与上下限 */
const settingsOpen = ref(false);
const settingsSaving = ref(false);
const settingsForm = reactive({ inputDir: '', outDir: '', promptDir: '', askConcurrency: 8 });
const settingsDefaults = reactive({ inputDir: '', outDir: '', promptDir: '', askConcurrency: 8 });
const settingsLimits = reactive({ askConcurrencyMin: 1, askConcurrencyMax: 32 });
const settingsMoved = ref([]);

function fillSettingsForm(s) {
  settingsForm.inputDir = s?.inputDir ?? '';
  settingsForm.outDir = s?.outDir ?? '';
  settingsForm.promptDir = s?.promptDir ?? '';
  settingsForm.askConcurrency = s?.askConcurrency ?? settingsDefaults.askConcurrency;
}

/** 打开抽屉：现拉一次配置（不依赖轮询留下的旧值），保证看到的就是服务端当前生效值 */
async function openSettings() {
  settingsOpen.value = true;
  settingsMoved.value = [];
  try {
    const r = await fetchCutoutSettings();
    Object.assign(settingsDefaults, r.defaults ?? {});
    Object.assign(settingsLimits, r.limits ?? {});
    fillSettingsForm(r.settings ?? dirs);
  } catch (e) {
    message.error('读取配置失败：' + (e?.message ?? e));
    fillSettingsForm(dirs);   // 拉不到就用页面上现有的值，至少能编辑
  }
}

function resetSettingsForm() {
  fillSettingsForm(settingsDefaults);
  settingsMoved.value = [];
}

/** 保存配置：只提交本表单里四个字段；目录变了要明确告诉人「旧数据不会自动搬」 */
async function saveSettings() {
  settingsSaving.value = true;
  try {
    const r = await saveCutoutSettings({
      inputDir: settingsForm.inputDir,
      outDir: settingsForm.outDir,
      promptDir: settingsForm.promptDir,
      askConcurrency: settingsForm.askConcurrency,
    });
    const s = r.settings ?? {};
    fillSettingsForm(s);
    Object.assign(dirs, s);          // 顶部展示立即跟着变
    settingsMoved.value = r.moved ?? [];
    if (settingsMoved.value.length) {
      message.warning(`已保存，但 ${settingsMoved.value.length} 个目录变了 —— 旧目录里的文件不会自动搬`);
    } else {
      message.success('配置已保存');
      settingsOpen.value = false;
    }
    await poll({ silent: true });   // 列表按新目录重扫
  } catch (e) {
    message.error('保存失败：' + (e?.message ?? e));
  } finally {
    settingsSaving.value = false;
  }
}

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
/** 豆包多账号列表（每个账号自己的窗口/登录态）。doubao.loggedIn = 任一账号已登录，
 *  用来决定「能不能开始抠图」——当前任务都跑在第一个账号上。 */
const doubaoAccounts = ref([]);
const doubaoLoading = ref(false);
/** 图源（淘金出海「待整理」）状态：登录态 / 自动拉取开关与间隔 / 上次结果 */
const taojin = reactive({ open: false, loggedIn: false, hint: null });
const taojinLoading = ref(false);
const openingAllLogins = ref(false);
/** 回填淘金出海：开关 / 已回填单数 / 上次结果（随 poll 刷新） */
const push = reactive({ enabled: false, corrupt: false, running: false, boundCount: 0, failedCount: 0, gaveUpCount: 0, lastAt: null, lastSummary: null, lastError: null });
const pushing = ref(false);
const pulling = ref(false);
const pull = reactive({ enabled: true, intervalMinutes: 15, intervals: [5, 15, 30, 60], running: false, progress: null, lastAt: null, lastResult: null, lastError: null });
const pullStatus = ref(0);
/** 品类反推指令库：按订单规格识品类 → 把品类要求拼进 Codex 反推指令
 *  （见 server/cutout-categories.mjs） */
const categories = ref([]);
const catModalOpen = ref(false);
const catSaving = ref(false);
/** 编辑器里的可改副本：keywordsText 是原始字符串（避免一边输入一边被规范化打断光标），
 *  保存时再按「逗号/分号/空格」拆成关键词数组交给后端 */
const catDraft = ref([]);
/** 「全文」弹窗：正在看的那一行（最终提示词 + 拼进反推指令的品类要求） */
const promptModalOpen = ref(false);
const promptRow = ref(null);

const hasWork = computed(() => counts.pending > 0 || counts.failed > 0);

const loginItems = computed(() => [
  ...doubaoAccounts.value.map((a) => ({ id: a.id, label: a.label, loggedIn: !!a.loggedIn, open: !!a.open })),
  { id: 'taojin', label: '淘金出海', loggedIn: !!taojin.loggedIn, open: !!taojin.open },
]);
const loginSummary = computed(() => {
  const total = loginItems.value.length;
  const done = loginItems.value.filter((x) => x.loggedIn).length;
  return `${done}/${total} 已登录`;
});
const loginColor = computed(() => {
  const items = loginItems.value;
  if (!items.length) return 'default';
  return items.every((x) => x.loggedIn) ? 'green' : (items.some((x) => x.open) ? 'orange' : 'default');
});
const loginTooltip = computed(() => loginItems.value
  .map((x) => `${x.label}：${x.loggedIn ? '已登录' : (x.open ? '窗口已开、未登录' : '未登录')}`)
  .join('\n'));

/**
 * 任务进度百分比。
 * 两个坑：① total=0（刚启动、候选还没算完）不能除零 —— 按 0 显示，分母一就位立刻跳真实值；
 *         ② done 由引擎**逐项** +1（成功/失败/跳过都算处理过，见 task-runner 的 finally），
 *            所以这个比例是真的，不是估的。
 */
const taskPercent = computed(() => {
  if (!task.value?.total) return 0;
  return Math.round((task.value.done / task.value.total) * 100);
});
/** 进度条颜色：跑着=蓝（动画）；跑完干净=绿；有失败=红 */
const taskProgressStatus = computed(() => {
  const t = task.value;
  if (!t) return 'normal';
  if (t.running) return 'active';
  return t.failed ? 'exception' : 'success';
});

/**
 * 已用秒数。单张图也要跑 30-90 秒，只给一个 0% 的话，使用者分不清「在跑」和「卡死了」。
 * 秒表只在任务真在跑的时候走字 —— 停下来还跳就是骗人。
 */
const nowTick = ref(Date.now());
let tickTimer = null;
let stateTimer = null;
const elapsedText = computed(() => {
  const t = task.value;
  if (!t?.startedAt) return '';
  const end = t.finishedAt ? Date.parse(t.finishedAt) : nowTick.value;
  const s = Math.max(0, Math.round((end - Date.parse(t.startedAt)) / 1000));
  return s < 60 ? `已用 ${s} 秒` : `已用 ${Math.floor(s / 60)} 分 ${s % 60} 秒`;
});
watch(() => task.value?.running, (running, was) => {
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  if (running) tickTimer = setInterval(() => { nowTick.value = Date.now(); }, 1000);

  // 任务跑起来就自动刷新列表：每抠完一张，产物缩略图和状态自动出现，
  // 不用手点「立即检查」。8 秒一次 —— 单张 30~90 秒，再密只是空转。
  if (stateTimer) { clearInterval(stateTimer); stateTimer = null; }
  if (running) {
    stateTimer = setInterval(() => { poll({ silent: true }); }, 8000);
  } else if (was === true) {
    // 只在「跑完」这一刻补一次，把最后一张的产物刷出来；
    // 首次渲染（was === undefined）不重复拉，onMounted 已经拉过了
    poll({ silent: true });
  }
}, { immediate: true });
const columns = [
  { title: '原图', key: 'src', width: 90 },
  { title: '图片', key: 'name', width: 230 },
  { title: '店铺 / 订单', key: 'shop', width: 180 },
  { title: 'SKU / SKC / 规格', key: 'sku', width: 200 },
  { title: '提示词', key: 'prompt', width: 240 },
  { title: '状态', key: 'status', width: 120 },
  { title: '提示词时间', key: 'promptAt', width: 120 },
  { title: '出图时间', key: 'imageAt', width: 130 },
  { title: '产物预览', key: 'preview', width: 120 },
  { title: '操作', key: 'action', width: 200 },
];

const humanBytes = (n) => {
  if (n === null || n === undefined) return '尺寸未知';
  if (n < 1024) return `${n}B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)}KB`;
  return `${(n / 1048576).toFixed(1)}MB`;
};
const statusLabel = (s) => ({ pending: '待处理', processing: '处理中', done: '已完成', failed: '失败' }[s] ?? s);

/** ISO 时间 → 本地「MM-DD HH:mm:ss」；非法值原样不显示 */
function fmtTime(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 失败原因归类：把一长串报错压成一个标签，一眼分清该「重试」还是该「处理账号」 */
function failKind(msg) {
  const s = String(msg ?? '');
  if (/验证码/.test(s)) return { label: '验证码未处理', color: 'orange' };
  if (/过完验证码|卡住/.test(s)) return { label: '验证后卡住', color: 'orange' };
  if (/额度/.test(s)) return { label: '额度用尽', color: 'red' };
  if (/只回了文字/.test(s)) return { label: '豆包只回文字', color: 'gold' };
  if (/超时/.test(s)) return { label: '超时', color: 'volcano' };
  return null;
}

/**
 * 豆包正在等人处理验证码：note 里带「验证码」且还没出现「已通过」。
 * 后端 doubao-web 的步骤文案：「豆包弹出验证码…手动完成」→「验证码已通过…」。
 */
const captchaPending = computed(() => {
  const t = task.value;
  if (!t?.running) return false;
  const n = String(t.note ?? '');
  return /验证码/.test(n) && /手动完成/.test(n) && !/已通过/.test(n);
});
const ORIGIN_TITLE = typeof document !== 'undefined' ? document.title : '';
let captchaNotified = false;
watch(captchaPending, (on) => {
  if (typeof document === 'undefined') return;
  if (!on) { document.title = ORIGIN_TITLE; captchaNotified = false; return; }
  document.title = '⚠ 豆包要验证码 · ' + ORIGIN_TITLE;
  if (captchaNotified) return;
  captchaNotified = true;
  message.warning('豆包弹出了验证码，请到豆包窗口手动完成', 8);
  // 人不在页面前时靠系统通知兜底；没授权就静默跳过，不弹授权框打扰
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification('豆包需要验证码', { body: '请切到豆包窗口手动完成验证，完成后自动继续' });
    }
  } catch { /* 通知失败不影响主流程 */ }
});

/**
 * 这一行是不是任务当前正在处理的那张。
 * 后端把「当前项」放在 task.current（item.label ?? item.key），
 * 而列表行的 name 是文件名，两者可能带/不带扩展名，所以比主干。
 */
function isRunningRow(row) {
  const cur = task.value?.current;
  if (!task.value?.running || !cur) return false;
  const stem = (v) => String(v ?? '').replace(/\.[^.]+$/, '');
  return String(row.name) === String(cur) || stem(row.name) === stem(cur);
}
const statusColor = (s) => ({ pending: 'default', processing: 'blue', done: 'green', failed: 'red' }[s] ?? 'default');

/* ── 结果缩略图：按需加载 + in-flight 去重 + 孤儿回收
   （产物 PNG 是 MB 级，不能对全量清单预加载，也不能只增不减） */
const thumbs = reactive({});
const inflight = new Set();
/** 产物版本戳：name → `${file}|${bytes}|${mtimeMs}`。产物被**原地覆盖**时文件名不变，
 *  光看 name 永远看不出「图换了」，所以要靠服务端给的字节数/mtime 判断重新拉。 */
const thumbStamps = reactive({});
// 原图缩略：<img> 带不了 X-API-Token，所以照样走 blob 拉
const srcThumbs = reactive({});
const srcInflight = reactive(new Set());
// 自定义参考图缩略：key = 参考图的接口 url（stem+file 唯一）
const refThumbs = reactive({});
const refInflight = new Set();

/**
 * 取产物缩略图。
 *
 * silent 给预拉用：一页 20 张同时失败会刷出 20 条错误提示（与原图列同一个理由）。
 * ⚠ `?thumb=` 返回的是**完整产物**（JPG95 或历史 PNG，2K 图约 1~6MB），不是真缩略图 ——
 *    所以预拉按页走、并发受限，别一次性把整目录都拉进来。
 */
async function loadThumb(name, silent = false) {
  if (thumbs[name] || inflight.has(name)) return;
  inflight.add(name);
  try {
    const blob = await fetchCutoutThumb(name);
    if (!blob) return;
    if (thumbs[name]) URL.revokeObjectURL(thumbs[name]);
    thumbs[name] = URL.createObjectURL(blob);
    thumbBlobs.set(name, blob);
  } catch (e) {
    if (!silent) message.error('加载产物图失败：' + e.message);
  } finally {
    inflight.delete(name);
  }
}
/* ── 逐张「加宽 2cm」────────────────── */
const bleedBusy = reactive(new Set());
async function toggleBleed(record, on) {
  bleedBusy.add(record.name);
  try {
    const r = await saveCutoutBleed(record.name, on);
    const i = items.value.findIndex((x) => x.name === record.name);
    if (i >= 0) {
      const applied = on ? (r?.applied ?? false) : false;
      items.value[i] = { ...items.value[i], bleed: { ...items.value[i].bleed, on, applied, mode: on ? (r?.mode ?? items.value[i].bleed?.mode) : items.value[i].bleed?.mode } };
    }
    // 产物文件变了：丢掉旧缩略，重新拉（对比/预览才是新图）
    if (record.result) { dropThumb(record.name); loadThumb(record.name, true); }
    if (on && !r?.applied && record.result) message.warning(`${record.name}：${r?.message ?? '没加宽'}`, 6);
    else message.success(`${record.name}：${r?.message ?? (on ? '已勾选加宽' : '已取消加宽')}`);
  } catch (e) {
    message.error('加宽设置失败：' + e.message);
  } finally {
    bleedBusy.delete(record.name);
  }
}

/** 换补边方式：服务端会立刻按新方式重算已有产物（不用先取消再勾选） */
async function changeBleedMode(record, mode) {
  bleedBusy.add(record.name);
  try {
    const r = await saveCutoutBleedMode(record.name, mode);
    const i = items.value.findIndex((x) => x.name === record.name);
    if (i >= 0) items.value[i] = { ...items.value[i], bleed: { ...items.value[i].bleed, mode, applied: r?.applied ?? items.value[i].bleed?.applied } };
    if (record.result) { dropThumb(record.name); loadThumb(record.name, true); }
    if (r?.applied || !record.result) message.success(`${record.name}：${r?.message ?? '已切换补边方式'}`);
    else message.warning(`${record.name}：${r?.message ?? '没重算'}`, 6);
  } catch (e) {
    message.error('切换补边方式失败：' + e.message);
  } finally {
    bleedBusy.delete(record.name);
  }
}

function dropThumb(name) {
  if (!thumbs[name]) return;
  URL.revokeObjectURL(thumbs[name]);
  delete thumbs[name];
  thumbBlobs.delete(name);
}

/* ── 自定义参考图（额外角度）─────────────────────────────────────
 * 为什么需要：首图常常只拍到一面，被遮挡的结构（背面/侧面/提手接口）Codex 反推不出来、
 * 豆包只能猜，于是出图要重抠。补 1~2 张同商品其它角度后，两张模型都能看全。
 * 参考图挂在该首图的「主干名」上（服务端 data/cutout/refs/<stem>/），重抠时自动带上。 */
async function loadRefThumb(stem, ref) {
  const key = ref?.url;
  if (!key || refThumbs[key] || refInflight.has(key)) return;
  refInflight.add(key);
  try {
    const blob = await fetchCutoutRef(stem, ref.file);
    if (blob) refThumbs[key] = URL.createObjectURL(blob);
  } catch { /* 缩略图失败不打断主流程：行内仍显示文件名 */ } finally { refInflight.delete(key); }
}

function syncRefThumbs() {
  for (const it of items.value) for (const r of it.refs ?? []) loadRefThumb(it.stem, r);
}

/** 当前要接收粘贴的行。点「粘贴」后置上，粘贴成功即清空 —— 不设全局热键，
 *  免得用户别处 Ctrl+V 文本时被截走。 */
const pasteTarget = ref(null);

function beginPaste(record) {
  pasteTarget.value = record;
  message.info(`已选中「${record.name}」：直接 Ctrl+V 粘贴图片（可连续粘贴多张），或点「文件」选本地图`);
}

/** 剪贴板里的图没有有意义的名字（image.png / blob），按类型补扩展名，避免服务端按扩展名判格式时被拒 */
function clipboardFile(blob, index) {
  const type = String(blob.type || 'image/png');
  const ext = type.includes('jpeg') ? '.jpg' : type.includes('webp') ? '.webp' : type.includes('bmp') ? '.bmp' : '.png';
  return new File([blob], `paste-${Date.now()}-${index + 1}${ext}`, { type });
}

/** 全局 paste：只有「已选中某行」且剪贴板里真有图片时才处理；否则不拦（用户可能只是在输入框粘文本） */
function onWindowPaste(e) {
  const rec = pasteTarget.value;
  if (!rec) return;
  const items = Array.from(e.clipboardData?.items ?? []);
  const blobs = items.filter((it) => it.kind === 'file' && String(it.type).startsWith('image/'))
    .map((it) => it.getAsFile()).filter(Boolean);
  if (!blobs.length) return;
  e.preventDefault();
  uploadRefFiles(rec, blobs.map((b, i) => clipboardFile(b, i)));
}

/** 给某张首图补参考图（可多选，超上限的部分直接不传并说明） */
async function addRefs(record, ev) {
  const files = Array.from(ev?.target?.files ?? []);
  if (ev?.target) ev.target.value = '';            // 允许重复选同一张
  if (files.length) await uploadRefFiles(record, files);
}

/** 真正的上传收口（文件选择与粘贴共用）：可多张，超上限的部分不传并说明 */
async function uploadRefFiles(record, files) {
  if (!files.length) return;
  // 用列表里的最新记录：轮询会整体替换 items，粘贴目标可能还指着上一版（refs 数会算少）
  const fresh = items.value.find((i) => i.name === record.name) ?? record;
  const max = fresh.maxRefs ?? 4;
  const room = max - (fresh.refs?.length ?? 0);
  if (room <= 0) return message.warning(`这张首图已经有 ${max} 张参考图了（上限）`);
  const take = files.slice(0, room);
  if (files.length > room) message.warning(`每张首图最多再补 ${max} 张，本次只传前 ${room} 张`);
  let ok = 0;
  for (const file of take) {
    try {
      await uploadCutoutRef(fresh.stem, file);
      ok += 1;
    } catch (e) {
      message.error(`${file.name} 上传失败：${e?.message ?? e}`);
    }
  }
  if (ok) {
    message.success(`已添加 ${ok} 张参考图（重抠时 Codex 与豆包都会一起看）`);
    if (pasteTarget.value?.name === record.name) pasteTarget.value = null;
    await poll();
  }
}

async function dropRef(record, ref) {
  try {
    await removeCutoutRef(record.stem, ref.file);
    if (refThumbs[ref.url]) { URL.revokeObjectURL(refThumbs[ref.url]); delete refThumbs[ref.url]; }
    await poll();
  } catch (e) {
    message.error('删除参考图失败：' + (e?.message ?? e));
  }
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

/**
 * 产物缩略图**自动**预拉（与原图列同一套机制：只拉当前页、并发受限）。
 *
 * 为什么必须有：原来产物图要手点「预览」才加载，而使用者的最终流程是「去文件夹找图 →
 * 上传淘金出海 → 点推送」，列表里能直接看到缩小图就够了 —— 再为「看一眼」多点一次按钮
 * 属于画蛇添足。现在列表一就位就把当前页的产物图显示出来。
 *
 * 只拉**已有产物**的行（`record.result` 非空）：没抠完的没有图可拉。
 */
function preloadProductThumbs() {
  const start = (page.value - 1) * PAGE_SIZE;
  const queue = items.value
    .slice(start, start + PAGE_SIZE)
    .filter((i) => i.result && i.status !== 'processing')
    .map((i) => i.name)
    .filter((n) => !thumbs[n] && !inflight.has(n));
  let running = 0;
  let idx = 0;
  const pump = () => {
    while (running < SRC_PRELOAD_CONCURRENCY && idx < queue.length) {
      const name = queue[idx++];
      running++;
      loadThumb(name, true).finally(() => { running--; pump(); });
    }
  };
  pump();
}

/** 翻页/筛选后按新的可见页补拉缩略（页码以表格自己的为准，回填给预加载用） */
function onTableChange(pag) {
  page.value = pag?.current ?? 1;
  preloadSrcThumbs();
  preloadProductThumbs();
}
function dropSrcThumb(name) {
  if (!srcThumbs[name]) return;
  URL.revokeObjectURL(srcThumbs[name]);
  delete srcThumbs[name];
  srcBlobs.delete(name);
}
function revokeAllThumbs() {
  for (const k of Object.keys(thumbs)) dropThumb(k);
  for (const k of Object.keys(srcThumbs)) dropSrcThumb(k);
  thumbBlobs.clear();
  srcBlobs.clear();
}
/** 列表里已经消失的图（被删/改名）要把对象 URL 回收掉 */
function syncThumbs() {
  const alive = new Set(items.value.map((i) => i.name));
  for (const k of Object.keys(thumbs)) if (!alive.has(k)) dropThumb(k);
  for (const k of Object.keys(srcThumbs)) if (!alive.has(k)) dropSrcThumb(k);
  syncRefThumbs();
}

/**
 * 产物换版了就把旧缩略图丢掉，让本轮 preload 重新拉。
 *
 * 为什么必须做：重抠/加宽/复查都是**原地覆盖同名产物**（`<stem>.png` 不变），
 * 而缩略图是按 name 缓存的 blob —— 只在「开始重抠」时 drop 过一次，紧接着的
 * 轮询会把**磁盘上还没被覆盖的旧图**重新拉回来，等新产物落盘时没有第二次 drop，
 * 于是预览永远停在上一版，看起来就像「豆包出图了但平台没更新」。
 */
function syncProductThumbs() {
  const alive = new Set(items.value.map((i) => i.name));
  for (const k of Object.keys(thumbStamps)) if (!alive.has(k)) delete thumbStamps[k];
  for (const it of items.value) {
    const r = it.result;
    if (!r) { delete thumbStamps[it.name]; continue; }
    const stamp = `${r.file}|${r.bytes ?? ''}|${r.mtimeMs ?? ''}`;
    const prev = thumbStamps[it.name];
    thumbStamps[it.name] = stamp;
    // 首见只记戳（此时可能正在加载）；戳变了才作废重拉
    if (prev !== undefined && prev !== stamp) dropThumb(it.name);
  }
}

/** 列表刷新后清掉失效选中项：行没了或变成处理中，残留在 selectedRowKeys 里会让批量删除报错 */
function syncSelection() {
  if (!selectedNames.value.length) return;
  const removable = new Set(items.value.filter((i) => i.status !== 'processing').map((i) => i.name));
  const kept = selectedNames.value.filter((n) => removable.has(n));
  if (kept.length !== selectedNames.value.length) selectedNames.value = kept;
}

/* ── 检查：「立即检查」手动触发（无定时轮询） ───────────────── */
/** 已**成功提交处理**的文件名。故意不用「见过」：没处理成功的名字下一轮仍要被当新图 */
const processedNames = new Set();

const laterTimers = new Set();
function laterPoll(ms = 1500) {
  const id = setTimeout(() => { laterTimers.delete(id); poll(); }, ms);
  laterTimers.add(id);
}

/**
 * 拉一次状态。
 * @param {{silent?:boolean}} [opts] silent=true 用于任务运行中的自动刷新：
 *   不点亮表格 loading（否则每 8 秒闪一次），失败也不弹错误（下一轮会重试）。
 */
async function poll(opts = {}) {
  const silent = opts.silent === true;
  if (!silent) loading.value = true;
  try {
    const st = await fetchCutoutState();
    items.value = st.items ?? [];
    for (const k of Object.keys(counts)) counts[k] = 0;   // 先清零：后端少回一键时不留旧值
    Object.assign(counts, st.counts ?? {});
    Object.assign(dirs, st.dirs ?? {});
    if (st.pull) {
      Object.assign(pull, st.pull);
      pullStatus.value = st.pull.orderStatus ?? pullStatus.value;
      pulling.value = !!st.pull.running;
    }
    if (st.push) Object.assign(push, st.push);
    task.value = st.task ?? null;
    lastChecked.value = new Date().toLocaleTimeString();
    syncThumbs();
    syncProductThumbs();   // 产物换版 → 先作废旧缩略图，再让下面的预拉重新取
    syncSelection();
    preloadSrcThumbs();
    preloadProductThumbs();

    const fresh = items.value.filter((i) => i.status === 'pending' && !processedNames.has(i.name));
    // **始终手动**：发现新图只提示，绝不自动起任务（Codex 反推 + 豆包出图都要额度，
    // 轮询一进来就自动跟 = 没人看着也在烧 token）。
    // 首轮和后续巡检行为一致：只登记 + 提示，等用户点「开始抠图」。
    if (fresh.length) {
      for (const i of fresh) processedNames.add(i.name);
      message.info(`发现 ${fresh.length} 张待处理（${fresh.slice(0, 2).map((i) => i.name).join('、')}${fresh.length > 2 ? ' 等' : ''}），点「开始抠图」处理`);
    }
  } catch (e) {
    if (!silent) message.error('检查失败：' + e.message);
  } finally {
    if (!silent) loading.value = false;
  }
}

/** 任务选项：Codex 反推即提示词（看图 → 出图 → 落档，一次做完）
 *  不传 promptMode —— 后端只有这一种来路（见 server/cutout-task.mjs 顶部说明）。
 *  不传 background —— 抠图任务**没有这个参数**：豆包网页版实测给不出 alpha 通道，
 *  且满版图案本无「背景」可去，2026-11-15 就从链路里拔掉了（见 server/cutout-task.mjs 顶部）。
 *  页面也不替它宣称透明底。
 *  比例不走提示词这条链路，由豆包那边的固定档位单独设（见下面 ratio）。 */
function taskOptions() {
  return {
    provider: 'doubao-web',
    inputDir: dirs.inputDir,
    outDir: dirs.outDir,
    promptDir: dirs.promptDir,
    // 反推并发度：跟随配置（默认 8，上限 32）。不传就会回落到后端默认值，
    // 那样页面配置对它就不生效了 —— 所以必须显式带上。
    askConcurrency: dirs.askConcurrency,
    skipExisting: 'skip',
  };
}

/** 手动触发：直接出图（看图反推提示词 → 出图 → 提示词留档，一次做完）
 *  以前是「演练出提示词 → 真执行复用留档」两步，但真执行里本来就是先反推再出图，
 *  多跑一遍只是把同一件事做两次；且默认就是手动点，不需要预演。 */
async function runAll() {
  // 点击是用户手势，此时请求通知权限不会被浏览器拦；已决定过就不会重复弹
  try { if (typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission(); } catch { /* 无所谓 */ }
  const targets = items.value.filter((i) => i.status !== 'done');
  if (!targets.length) { message.info('没有待处理的图片'); return; }
  if (!doubao.loggedIn) { message.warning('豆包未登录，请先点「打开豆包窗口登录一次」'); return; }
  starting.value = true;
  try {
    const payload = targets.map((i) => ({
      key: i.name,
      label: i.name,
      // 逐张比例：单独改过的按它的来，没改的走全局默认（大部分 3:2）
      payload: { file: i.name, ratio: i.ratio },
    }));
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

/** 暂停中（按钮 loading）：暂停不是立刻断，当前这一张跑完才真正停 */
const pausing = ref(false);

/** 暂停 / 继续：只对运行中的批次有效；暂停不会打断正在跑的那一张 */
async function togglePause() {
  const paused = task.value?.pauseRequested === true;
  pausing.value = true;
  try {
    const r = paused ? await continueTask() : await pauseTask();
    if (r?.paused === false) message.success(r.note ?? '已继续');
    else if (r?.paused === true) message.info(r.note ?? '已暂停');
    else message.warning(r?.reason ?? '操作未生效');
    await poll();
  } catch (e) {
    message.error(`${paused ? '继续' : '暂停'}失败：` + e.message);
  } finally {
    pausing.value = false;
  }
}

/** 单张重抠：必须用 redo，否则会被 skipExisting 直接跳过（按钮语义落空） */
async function runOne(record) {
  if (!doubao.loggedIn) { message.warning('豆包未登录，请先点「打开豆包窗口登录一次」'); return; }
  starting.value = true;
  try {
    const one = {
      key: record.name,
      label: record.name,
      payload: { file: record.name, ratio: record.ratio },   // 逐张比例：这一行改过的那个
    };
    const options = { ...taskOptions(), skipExisting: 'redo' };
    // 批次还在跑 → 插队到下一张（引擎返回 queued:true），不必等整批跑完也不报「已有任务在跑」
    const q = await requeueTask({ items: [one], options }).catch(() => null);
    if (q?.queued) {
      dropThumb(record.name);
      message.success(`已插队：${record.name}（当前这一张跑完就轮到它）`);
      laterPoll();
      return;
    }
    await startTask('cutout', { items: [one], options, dryRun: false }, { timeout: START_TIMEOUT_MS });
    dropThumb(record.name);                  // 旧产物预览作废：重抠后要重新加载
    message.success(`已开始重抠：${record.name}`);
    laterPoll();
  } catch (e) {
    message.error('启动失败：' + e.message);
  } finally {
    starting.value = false;
  }
}

/**
 * 批量重抠的作用范围：**勾了行就只抠勾中的，没勾就抠当前列表全部**。
 * 处理中的行排除掉 —— 后端还在写那个产物，这时候重起会打架。
 */
const redoScope = computed(() => {
  const picked = selectedNames.value.length
    ? items.value.filter((i) => selectedNames.value.includes(i.name))
    : items.value;
  return picked.filter((i) => i.status !== 'processing');
});

const batchRedoTip = computed(() => selectedNames.value.length
  ? `重抠勾中的 ${redoScope.value.length} 张（一张一张顺序跑，不并发）`
  : `没勾行 = 重抠当前列表全部 ${redoScope.value.length} 张（一张一张顺序跑，不并发）`);

/**
 * 批量重抠。与「开始抠图」只差一个参数：`skipExisting` 从 'skip' 变 'redo'。
 *   · 「开始抠图」= 首次抠图的语义，**故意跳过**已有产物的行
 *   · 「批量重抠」= 无视已有产物重跑，所以能救「对结果不满意」的那批
 *
 * 串行是引擎的默认（concurrency=1，严格一项项来）—— 豆包那边一张张出图，
 * 并发只会互相踩（同一个窗口、同一个对话流），也不会更快。
 *
 * 为什么要确认：它会**覆盖已有产物**，且每张都要再跑一次 Codex 反推 + 豆包出图
 * （约 1-2 分钟/张）。N 张就是 N 分钟起步，不是点了就完的。
 */
/** 把自检问题拼成 tooltip 文案（状态列的「自检不合格」红标签用它） */
function auditText(record) {
  const list = record.audit?.issues ?? [];
  return list.length ? list.map((x) => '· ' + x.message).join('；') : '';
}

async function runBatchRedo() {
  const targets = redoScope.value;
  if (!targets.length) { message.info('没有可重抠的图片'); return; }
  if (!doubao.loggedIn) { message.warning('豆包未登录，请先点「打开豆包窗口登录一次」'); return; }
  const scopeLabel = selectedNames.value.length
    ? `选中的 ${targets.length} 张`
    : `当前列表全部 ${targets.length} 张`;
  Modal.confirm({
    title: `确认批量重抠 ${targets.length} 张？`,
    content: `范围：${scopeLabel}。会覆盖已有产物，每张都要再跑一次 Codex 反推 + 豆包出图`
      + `（约 1-2 分钟/张，**一张一张顺序跑，不并发**）—— 总共约 ${Math.ceil(targets.length * 1.5)} 分钟起。`,
    okText: '开始重抠',
    cancelText: '取消',
    onOk: async () => {
      starting.value = true;
      try {
        const payload = targets.map((i) => ({
          key: i.name,
          label: i.name,
          // 逐张比例：单独改过的按它的来，没改的走全局默认（大部分 3:2）
          payload: { file: i.name, ratio: i.ratio },
        }));
        const options = { ...taskOptions(), skipExisting: 'redo' };
        // 批次还在跑 → 整批插队到下一张，不等整批结束；引擎会把已完成计数回退，进度不会爆表
        const q = await requeueTask({ items: payload, options }).catch(() => null);
        if (q?.queued) {
          for (const i of targets) {
            processedNames.add(i.name);
            dropThumb(i.name);
          }
          message.success(`已插队重抠 ${payload.length} 张（当前这一张跑完就轮到它们）`);
          laterPoll();
          return;
        }
        const res = await startTask('cutout', {
          items: payload,
          options,
          dryRun: false,
        }, { timeout: START_TIMEOUT_MS });
        if (res?.started === false) { message.warning('没启动：' + (res.reason ?? '已有任务在跑，等它跑完')); return; }
        for (const i of targets) {
          processedNames.add(i.name);
          dropThumb(i.name);          // 旧产物预览作废：重抠后要重新加载
        }
        message.success(`已开始批量重抠 ${payload.length} 张（一张一张顺序跑）`);
        laterPoll();
      } catch (e) {
        message.error('启动失败：' + e.message);
      } finally {
        starting.value = false;
      }
    },
  });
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

/* ── 豆包状态 ────────────────────────────────── */
async function loadDoubaoStatus() {
  doubaoLoading.value = true;
  try {
    const r = await fetchDoubaoAccounts();
    doubaoAccounts.value = r?.accounts ?? [];
    // 「至少一个账号已登录」= 可以开始抠图（任务目前都跑在第一个账号上）
    doubao.loggedIn = doubaoAccounts.value.some((a) => a.loggedIn);
    doubao.open = doubaoAccounts.value.some((a) => a.open);
  } catch (e) {
    message.error('读豆包状态失败：' + e.message);
  } finally {
    doubaoLoading.value = false;
  }
}

/** 打开（或切到前台）某个账号的窗口，并把结果只回填到那个账号 */
async function openDoubaoAccount(a, { silent = false } = {}) {
  if (!a?.id) return false;
  doubaoLoading.value = true;
  try {
    const r = await openDoubaoWindow({ account: a.id });
    const i = doubaoAccounts.value.findIndex((x) => x.id === a.id);
    if (i >= 0) doubaoAccounts.value[i] = { ...doubaoAccounts.value[i], ...(r ?? {}), id: a.id };
    doubao.loggedIn = doubaoAccounts.value.some((x) => x.loggedIn);
    doubao.open = doubaoAccounts.value.some((x) => x.open);
    if (!silent) {
      if (r?.loggedIn) message.success(`${a.label} 已登录，可以直接抠图了`);
      else message.info(`已打开 ${a.label} 窗口，请在里面登录（扫码或手机号），登完点「刷新状态」`);
    }
    return true;
  } catch (e) {
    if (!silent) message.error(`打开 ${a.label} 窗口失败：` + e.message);
    return false;
  } finally {
    doubaoLoading.value = false;
  }
}
async function openDoubao() {
  return openDoubaoAccount(doubaoAccounts.value[0]);
}

/* ── 图源：淘金出海「待整理」拉取 ─────────────────── */
async function loadPullStatus() {
  try {
    const r = await fetchCutoutPullStatus();
    Object.assign(pull, r ?? {});
    Object.assign(taojin, r?.taojin ?? {});
    pulling.value = !!r?.running;
  } catch { /* 淘金窗口没开也不该打断页面（后端已回「未登录」态） */ }
}

async function openTaojin({ silent = false } = {}) {
  taojinLoading.value = true;
  try {
    Object.assign(taojin, (await openTaojinLogin()) ?? {});
    if (!silent) {
      if (taojin.loggedIn) message.success('淘金出海已登录，可以拉取待整理图片了');
      else message.info('窗口已打开，请在订单页登录一次，登完点「立即拉取待整理图片」');
    }
    return true;
  } catch (e) {
    if (!silent) message.error('打开淘金出海窗口失败：' + e.message);
    return false;
  } finally {
    taojinLoading.value = false;
  }
}

async function refreshLoginStatus() {
  await Promise.all([loadDoubaoStatus(), loadPullStatus()]);
}

async function openAllLogins() {
  if (openingAllLogins.value) return;
  openingAllLogins.value = true;
  let ok = 0;
  let failed = 0;
  try {
    if (!doubaoAccounts.value.length) await loadDoubaoStatus();
    if (!doubaoAccounts.value.length) throw new Error('没有读取到豆包账号');
    for (const a of doubaoAccounts.value) {
      if (await openDoubaoAccount(a, { silent: true })) ok += 1;
      else failed += 1;
    }
    if (await openTaojin({ silent: true })) ok += 1;
    else failed += 1;
    await refreshLoginStatus();
    if (!failed) message.success('已打开全部登录窗口');
    else message.warning(`已打开 ${ok} 个，${failed} 个失败`);
  } catch (e) {
    message.error('打开登录窗口失败：' + e.message);
  } finally {
    openingAllLogins.value = false;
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

async function onPullStatusChange(v) {
  try {
    await saveCutoutPullSettings({ orderStatus: v });
    message.success('拉取状态已改为「' + ((pull.statusOptions || []).find((o) => o.value === v)?.label ?? v) + '」');
  } catch (e) {
    message.error('保存设置失败：' + e.message);
  }
}

/* ── 回填淘金出海生产图 ─────────────────────────── */
async function onPushEnabledChange(v) {
  if (v) {
    const ok = await new Promise((resolve) => Modal.confirm({
      title: '开启自动回填？',
      content: '开启后，每出一张图就会上传到淘金图库，并绑到同一 SKC 的「待整理」订单生产图（会写线上数据；同一单只绑一次）。',
      okText: '开启',
      cancelText: '取消',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    }));
    if (!ok) return;
  }
  try {
    const r = await saveCutoutPushSettings({ enabled: v });
    Object.assign(push, r?.state ?? { enabled: v });
    message.success(v ? '已开启自动回填淘金（已有产物的待整理订单会在一分钟内补上）' : '已关闭自动回填淘金');
  } catch (e) {
    message.error('保存设置失败：' + e.message);
  }
}

/**
 * 补回填。传 names（表格勾选的产物文件名）时只回填那几张图；不传 = 全部待整理。
 * 文件名→SKC 的归一**只在后端做**（skcFromOutFile），前端不重复实现，避免两处口径跑偏。
 * 手动按钮本来就不看「自动回填」开关，所以勾选回填也不会动到那个开关。
 */
async function runPush(names) {
  pushing.value = true;
  const picked = Array.isArray(names) && names.length > 0;
  try {
    const dry = { dryRun: true };
    if (picked) dry.skcs = names;
    const plan = await runCutoutPush(dry);
    if (!plan?.orders) {
      message.info(picked ? '勾选的图没有待回填的订单（都已绑过，或不在「待整理」）' : '没有需要回填的订单（产物已有的待整理订单都绑过了）');
      return;
    }
    const ok = await new Promise((resolve) => Modal.confirm({
      title: `回填 ${plan.orders} 单？`,
      content: hNode(
        'div',
        { style: 'white-space: pre-line; max-height: 50vh; overflow: auto' },
        (plan.plan || []).map((p) => `SKC ${p.skc}：${p.orders.join('、')}`).join('\n'),
      ),
      okText: '回填',
      cancelText: '取消',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    }));
    if (!ok) return;
    // 只绑确认框里列出的这几单：确认期间新拉到/新出图的单不会被顺带绑上
    const only = (plan.plan || []).flatMap((p) => p.keys || []);
    const real = { dryRun: false, only };
    // 勾选回填：再把 SKC 范围带上，双保险，绝不让范围外的单被顺带绑上
    if (picked) real.skcs = names;
    const r = await runCutoutPush(real);
    if (r?.state) Object.assign(push, r.state);
    if (r?.ok) message.success(r.summary || '回填完成');
    else message.warning('回填未全部成功：' + (r?.error ?? '未知原因'));
  } catch (e) {
    message.error('回填失败：' + e.message);
  } finally {
    pushing.value = false;
  }
}

/** 只回填表格里勾选的那几张图（同 SKC 的「待整理」订单） */
async function runPushSelected() {
  if (!selectedNames.value.length) { message.info('先在下面的表格里勾选要回填的图'); return; }
  await runPush([...selectedNames.value]);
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
    message.success(`已保存 ${categories.value.length} 个品类（下次抠图生效）`);
    await poll();   // 品类标签要按新库重新识别一遍
  } catch (e) {
    message.error('保存失败：' + e.message);
  } finally {
    catSaving.value = false;
  }
}
/** 命中词预览用：与后端 normalizeKeywords 同一套分隔符，避免「看到的」和「生效的」不一致 */
const splitKeywords = (t) => String(t ?? '').split(/[,，;；\s]+/).map((s) => s.trim()).filter(Boolean);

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

/* ── 手填提示词（逐张覆盖，跳过 Codex 反推）────────────────────
 * 为什么要它：调提示词口径时，Codex 反推一张要 40~90s 还花额度；
 * 「把图放进收件箱 → 这行填自己的话 → 直接出图」才是能快速试的路径。
 * 存到后端的 data/cutout/manual-prompts.json，runItem 优先读它。
 * 空串 = 清除，回到 Codex 反推。 */
const manualModalOpen = ref(false);
const manualRow = ref(null);
const manualText = ref('');
const manualSaving = ref(false);

function openManualPrompt(record) {
  manualRow.value = record;
  // 初值：已有手填就用它；否则拿当前留档的提示词当底稿（没抠过就是空）
  manualText.value = record.manualPrompt?.text ?? record.prompt?.text ?? '';
  manualModalOpen.value = true;
}

/** 存/清；返回是否成功。就地更新这一行，不重新拉列表（否则分页/勾选会被重置） */
async function persistManualPrompt(text) {
  const rec = manualRow.value;
  if (!rec) return false;
  manualSaving.value = true;
  try {
    await saveCutoutManualPrompt(rec.name, text);
    const t = String(text ?? '').trim();
    const i = items.value.findIndex((x) => x.name === rec.name);
    if (i >= 0) {
      items.value[i] = {
        ...items.value[i],
        manualPrompt: t ? { chars: t.length, text: t.length > 4000 ? `${t.slice(0, 4000)}…` : t } : null,
      };
    }
    rec.manualPrompt = t ? { chars: t.length, text: t } : null;
    return true;
  } catch (e) {
    message.error('保存失败：' + e.message);
    return false;
  } finally {
    manualSaving.value = false;
  }
}

async function saveManualOnly() {
  if (!(await persistManualPrompt(manualText.value))) return;
  message.success(manualText.value.trim()
    ? '已保存手填提示词：出图直接用它，不调 Codex'
    : '已清除手填提示词：回到 Codex 反推');
  manualModalOpen.value = false;
}

/** 保存 + 立刻用这张出图（runOne 内部是 redo 语义，不会被 skipExisting 跳过） */
async function saveManualAndRun() {
  const text = String(manualText.value ?? '').trim();
  if (!text) { message.warning('提示词是空的：要么填内容，要么点「清除」'); return; }
  if (!(await persistManualPrompt(text))) return;
  manualModalOpen.value = false;
  await runOne(manualRow.value);
}

async function clearManual() {
  manualText.value = '';
  if (!(await persistManualPrompt(''))) return;
  message.success('已清除手填提示词：回到 Codex 反推');
  manualModalOpen.value = false;
}

onMounted(async () => {
  window.addEventListener('paste', onWindowPaste);
  await Promise.all([loadDoubaoStatus(), loadPullStatus(), loadCategories()]);
  await poll();
});

onBeforeUnmount(() => {
  window.removeEventListener('paste', onWindowPaste);
  for (const id of laterTimers) clearTimeout(id);
  laterTimers.clear();
  if (tickTimer) clearInterval(tickTimer);
  if (stateTimer) { clearInterval(stateTimer); stateTimer = null; }
  revokeAllThumbs();
});
</script>

<style scoped>
.cutout-page :deep(.hint) { font-size: 12px; color: #8c8c8c; }
.cutout-page :deep(.fail) { color: #cf1322; }
.ratio-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 2px; }
.bleed-line { display: flex; align-items: center; gap: 6px; margin-top: 2px; font-size: 12px; }
.bleed-line :deep(.ant-checkbox-wrapper) { font-size: 12px; }
.bleed-mode { width: 76px; }
.bleed-mode :deep(.ant-select-selector) { font-size: 12px; }
.bleed-on { color: #389e0d; }
/* 自定义参考图：行内小方片 + 「+ 添加」（label 包隐藏 input，点一下就能选文件） */
.ref-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 4px; }
.compare-switch { margin: 0 0 8px; }
.ref-chip { position: relative; width: 30px; height: 30px; border-radius: 4px; overflow: hidden; border: 1px solid #e5e5e5; background: #fafafa; }
.ref-chip img { width: 100%; height: 100%; object-fit: cover; display: block; }
.ref-ph { display: flex; width: 100%; height: 100%; align-items: center; justify-content: center; color: #bbb; font-size: 11px; }
.ref-del { position: absolute; top: -1px; right: -1px; width: 13px; height: 13px; line-height: 11px; text-align: center; border-radius: 50%; background: rgba(0, 0, 0, 0.55); color: #fff; font-size: 11px; }
.ref-add { cursor: pointer; font-size: 12px; color: #1677ff; border: 1px dashed #91caff; border-radius: 4px; padding: 2px 6px; }
.ref-add input { display: none; }
.ref-add-active { border-color: #1677ff; background: #e6f4ff; }
.ref-add-on { font-size: 11px; color: #1677ff; }
/* 行内比例下拉：窄、紧凑；改过的（非默认 3:2）用橙色边框标出来 */
.ratio-select { width: 76px; }
.ratio-select :deep(.ant-select-selector) { font-family: monospace; font-size: 12px; }
.ratio-overridden :deep(.ant-select-selector) { border-color: #fa8c16; }

/* 行内反推品类下拉：比比例宽一点（要放「自动识别（地垫）」这种文字）；改过的橙框 */
.cat-select { width: 130px; }
.cat-overridden :deep(.ant-select-selector) { border-color: #fa8c16; }
.ratio-tag { cursor: pointer; font-family: monospace; }
/* 任务进度条：单张图时百分比只会 0%↔100%，所以把「正在处理哪张图 / 卡在哪一步」
   放在进度条下面一行，那是这段时间里唯一有信息量的东西。 */
.task-alert :deep(.ant-alert-description) { line-height: 1.8; }
.task-alert .pct { font-size: 15px; }
.task-line { display: flex; gap: 8px; flex-wrap: wrap; }
.task-now { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 2px; }
.task-note { color: #1677ff; font-size: 12px; }
.time-line { margin-top: 2px; font-variant-numeric: tabular-nums; }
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
.prev-box img { max-width: 100%; max-height: 100%; object-fit: contain; cursor: zoom-in; }
.prev-empty { color: #bbb; font-size: 12px; }

/* 原图 vs 产物 对比：并排等高。
   等高是为了让「同一物理尺寸」可判 —— 两张各自 object-fit: contain 居中，
   宽高比不同（原图 1:1 / 产物 3:2）时窄的那张两侧留白，不会拉伸变形。 */
.compare-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  align-items: stretch;
  flex: 1;            /* 撑满模态框正文剩余高度 */
  min-height: 0;      /* grid 子项要被压缩，否则会溢出正文把脚注顶出去 */
}
.compare-cell {
  margin: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.compare-cell figcaption {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  flex: none;
}
.compare-tag {
  display: inline-block;
  padding: 1px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 600;
  color: #fff;
}
.tag-src { background: #8c8c8c; }
.tag-out { background: #1677ff; }
.compare-stage {
  flex: 1;            /* 接管 figcaption 之外的全部高度 */
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #fafafa;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  overflow: hidden;
}
/* a-image 默认会给自己套一层 inline-block 的壳，这里让它撑满舞台再由内部 img 收尾 */
.compare-stage :deep(.ant-image) { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
.compare-stage :deep(.ant-image img) { max-width: 100%; max-height: 100%; object-fit: contain; }
.compare-foot { margin-top: 10px; flex: none; }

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

<!-- 全屏覆盖规则**必须**放在这个非 scoped 的 style 块里。

     为什么：antd Modal 用 Teleport 把 .ant-modal-wrap / .ant-modal / .ant-modal-content
     渲染到 document.body，这些元素不在本组件的 scoped 作用域里，拿不到 [data-v-xxx] 属性。
     写在上面那个 scoped 块里会编译成 `.compare-fullscreen .ant-modal[data-v-xxx]`，
     永远匹配不上 —— 而且**不报错**，只是静默不生效，表现成「模态框还是原来那么大」；
     若同时把 width="1280px" 去掉，antd 默认 width:auto，反而会缩成内容宽度，比改之前更小。
     2026-11-22 实测踩过：第一版全屏写在 scoped 块里，结果比原来还小一圈。

     类名 .compare-fullscreen 只被这个弹窗用，不会污染别的模态框。 -->
<style>
/* 定位：居中 → 贴边。top / margin / padding-bottom 三处要一起，少一个就留白或出滚动条 */
.compare-fullscreen .ant-modal {
  margin: 0;
  top: 0;
  padding-bottom: 0;
}
/* 尺寸 + flex 列布局：content 撑满视口高度，body 接管剩余空间 */
.compare-fullscreen .ant-modal-content {
  display: flex;
  flex-direction: column;
  height: 100vh;
  border-radius: 0;
}
.compare-fullscreen .ant-modal-header {
  flex: none;
  margin-bottom: 0;
}
/* min-height:0 不能省：flex 子项默认不会收缩，长图会把 body 撑出滚动条 */
.compare-fullscreen .ant-modal-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
/* 关按钮在 100vh 的 content 里会被 flex 挤到角落，单独钉右上角 */
.compare-fullscreen .ant-modal-close {
  top: 12px;
  inset-inline-end: 16px;
}

.task-alert .cur { color: #0958d9; font-size: 12px; }
.task-alert .cur.muted { color: #8c8c8c; }
</style>

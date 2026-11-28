<template>
  <div class="crud-page">
    <div class="ele-body ele-body-card">
      <!-- ══ ① 搜索表单：对齐竞品「两行八项」（ID / 商品名称 / 来源ID / 货号 /
             本地分组 / 子账号 / 侵权状态 / 采集时间）+ 查询 / 重置
             ※ 子账号：本工具没有「子账号 / 代理中心」概念 → 该项**不显示**（不编数据）
             ※ 布局：竞品是**横向**表单（label 在左、右对齐、占 25%）—— 本页也改成横向，
               label-col 6 / wrapper-col 18 恰好给出「label ~2 : 输入框 ~6」的比例，
               与竞品那一眼的观感一致（之前是 label 在上的竖向表单）。══ -->
      <a-card :bordered="false" class="filter-card">
        <a-form layout="horizontal" :label-col="{ span: 6 }" :wrapper-col="{ span: 18 }">
          <a-row :gutter="16">
            <a-col :xs="24" :sm="12" :md="6">
              <a-form-item label="ID">
                <a-input
                  v-model:value="filters.goodsId"
                  placeholder="ID"
                  allow-clear
                  @press-enter="handleSearch"
                />
              </a-form-item>
            </a-col>
            <a-col :xs="24" :sm="12" :md="6">
              <a-form-item label="商品名称">
                <a-input
                  v-model:value="filters.q"
                  placeholder="商品名称（标题模糊）"
                  allow-clear
                  @press-enter="handleSearch"
                />
              </a-form-item>
            </a-col>
            <a-col :xs="24" :sm="12" :md="6">
              <a-form-item label="来源ID">
                <a-input
                  v-model:value="filters.sourceId"
                  placeholder="来源ID"
                  allow-clear
                  @press-enter="handleSearch"
                />
              </a-form-item>
            </a-col>
            <a-col :xs="24" :sm="12" :md="6">
              <a-form-item label="货号">
                <a-input
                  v-model:value="filters.extcode"
                  placeholder="货号"
                  allow-clear
                  @press-enter="handleSearch"
                />
              </a-form-item>
            </a-col>

            <a-col :xs="24" :sm="12" :md="6">
              <a-form-item label="本地分组">
                <a-select
                  v-model:value="filters.groupId"
                  style="width: 100%"
                  allow-clear
                  :options="groupOptions"
                  :placeholder="groupOptions.length ? '全部' : '暂无分组（collect_groups 0 行）'"
                />
              </a-form-item>
            </a-col>
            <!-- 子账号：无此概念，占位空缺（见回复中的偏离说明） -->
            <a-col :xs="24" :sm="12" :md="6">
              <a-form-item label="侵权状态">
                <a-select
                  v-model:value="filters.infringement"
                  style="width: 100%"
                  allow-clear
                  placeholder="侵权状态"
                  :options="infringementOptions"
                />
              </a-form-item>
            </a-col>
            <a-col :xs="24" :sm="12" :md="6">
              <a-form-item label="采集时间">
                <a-range-picker
                  v-model:value="filters.firstSeen"
                  style="width: 100%"
                  value-format="YYYY-MM-DD"
                  :placeholder="['开始日期', '结束日期']"
                />
              </a-form-item>
            </a-col>
            <a-col :xs="24" :sm="12" :md="6">
              <a-form-item label=" " :colon="false">
                <a-space>
                  <a-button type="primary" :loading="loading" @click="handleSearch">查询</a-button>
                  <a-button @click="handleReset">重置</a-button>
                </a-space>
              </a-form-item>
            </a-col>
          </a-row>

          <div class="hint">
            注：本库「ID」与「来源ID」同源（用户裁定：ID 直接用 <code>goods_id</code>）→ 两格都筛
            <code>goods_id</code>；两格同时填写时以「ID」为准并给出提示。
          </div>

          <!-- 本工具既有筛选（竞品主表单之外，折叠收纳，不丢能力）
               放在 a-form 内部：里面的 a-form-item 才能同样吃到横向 label 布局，
               否则一页里两种 label 方向。 -->
          <a-collapse ghost style="margin-top: 8px">
            <a-collapse-panel key="more" header="更多筛选（本工具既有：价格 / 销量 / 关键词 / 排序）">
              <a-row :gutter="16">
                <a-col :xs="24" :sm="12" :md="6">
                  <a-form-item label="关键词">
                    <a-select
                      v-model:value="filters.keyword"
                      style="width: 100%"
                      allow-clear
                      placeholder="全部"
                      :options="keywordOptions"
                    />
                  </a-form-item>
                </a-col>
                <a-col :xs="24" :sm="12" :md="6">
                  <a-form-item label="价格（分）">
                    <a-space>
                      <a-input-number v-model:value="filters.minPrice" placeholder="最低" style="width: 90px" />
                      <span>~</span>
                      <a-input-number v-model:value="filters.maxPrice" placeholder="最高" style="width: 90px" />
                    </a-space>
                  </a-form-item>
                </a-col>
                <a-col :xs="24" :sm="12" :md="6">
                  <a-form-item label="最低销量">
                    <a-input-number v-model:value="filters.minSales" style="width: 100%" />
                  </a-form-item>
                </a-col>
                <a-col :xs="24" :sm="12" :md="6">
                  <a-form-item label="排序">
                    <a-select v-model:value="filters.sort" style="width: 100%" :options="sortOptions" />
                  </a-form-item>
                </a-col>
              </a-row>
            </a-collapse-panel>
          </a-collapse>
        </a-form>
      </a-card>

      <!-- 诚实版「保留期」横幅（位置对齐竞品：筛选卡与页签之间）：竞品写的是
           「采集记录保留 180 天，清理后仍保留去重标识」—— 本库**没有任何清理/过期逻辑**
           （全仓只有按 goodsId 的删除与全库清空），照抄那句就是假陈述；只写真实情况。 -->
      <a-alert
        class="retention-banner"
        type="info"
        show-icon
        banner
        message="采集记录只存在本机 data/temu.db，不会自动清理；同一商品（同一 goods_id）重复采集不会新增 —— 已在箱里就直接跳过。"
      />

      <!-- ══ ② 状态页签 + 工具栏 + 表格 ══ -->
      <a-card :bordered="false">
        <a-tabs v-model:activeKey="activeTab" @change="onTabChange">
          <!-- 页签区右侧：对齐竞品的「共 N 条 … 采集插件」。
               竞品那句是「缓存 5 分钟，数量可能延迟」—— 本页**没有**缓存（每次按当前筛选实拉），
               所以只写真实情况；不照抄那句。--> 
          <template #rightExtra>
            <div class="tabs-extra">
              <span>共 <b>{{ total }}</b> 条</span>
              <a-divider type="vertical" />
              <span>实时值（本页不缓存数字）</span>
              <a-divider type="vertical" />
              <a @click="pluginOpen = true">采集插件</a>
            </div>
          </template>
          <a-tab-pane v-for="t in STATUS_TABS" :key="t.key">
            <template #tab>
              <a-tooltip :title="t.tip">{{ tabLabel(t) }}</a-tooltip>
            </template>
          </a-tab-pane>
        </a-tabs>

        <!-- 合并态口径（诚实版）：状态**不**在前端重算，只消费后端读出口；页签在本地分类是为了分页 -->
        <div class="hint" v-if="activeTab !== 'all'" style="margin-bottom: 8px">
          发布状态页签取<b>后端合并态</b>（<code>GET /api/collect/publish-states</code>，优先级
          <code>{{ MERGE_PRIORITY_TEXT }}</code>）：本页先取「当前筛选条件下全部 goodsId」（<code>GET /api/collect/export</code> 首列），
          再按后端给的合并态分类后分页 —— 前端不自造优先级。
          <span v-if="statusIndexLoading" class="warn">正在读取合并态…</span>
          <span v-else-if="statusIndexError" class="warn">合并态读出口失败：{{ statusIndexError }}（本页不展示任何编造数据）</span>
          <span v-else-if="activeTab === 'pending' && pendingTruncated" class="warn">
            待发布共 {{ statusIndex?.counts?.pending ?? 0 }} 条，本页只载入前 {{ PENDING_FETCH_MAX }} 条（按采集时间倒序）。
          </span>
        </div>

        <!-- 工具栏：对齐竞品按钮集；安全控制（演练|真执行）与「批量发布」并排。
             竞品这一行没有文字标签，故去掉「批量操作」前缀；右侧图标组只放真的能用的（刷新）。 -->
        <div class="toolbar">
          <a-space wrap>
            <a-button :disabled="!selectedIds.length" @click="openTplModal(selectedRows)">引用模板</a-button>
            <a-button :disabled="!selectedIds.length" @click="openMallModal(selectedRows)">选择店铺</a-button>
            <a-button :disabled="!selectedIds.length" @click="openBatchEditModal">批量编辑</a-button>
            <a-button :disabled="!selectedIds.length" @click="openGroupModal(selectedRows)">设置分组</a-button>
            <a-button @click="handleInfringementDetect">侵权检测</a-button>
            <a-button type="primary" :disabled="!selectedIds.length" @click="openPublishModal(selectedRows)">
              批量发布{{ selectedIds.length ? `（${selectedIds.length}）` : '' }}
            </a-button>
            <span class="toolbar-mode">
              <span class="hint">执行方式</span>
              <a-radio-group v-model:value="publishDryRun" button-style="solid" size="small">
                <a-radio-button :value="true">演练</a-radio-button>
                <a-radio-button :value="false">真执行</a-radio-button>
              </a-radio-group>
            </span>
            <a-button danger :disabled="!selectedIds.length" :loading="deleting" @click="handleBatchDelete">
              批量删除
            </a-button>
            <a-button type="primary" ghost @click="openTemplateManage">商品模板管理</a-button>
          </a-space>
          <span class="toolbar-icons">
            <a-tooltip title="刷新列表与发布状态">
              <a-button type="text" @click="handleRefresh"><ReloadOutlined /></a-button>
            </a-tooltip>
            <a-popover placement="bottomRight" trigger="click" :overlay-style="{ width: '240px' }">
              <template #content>
                <div class="colset">
                  <div class="colset-title">显示哪些列</div>
                  <a-checkbox-group
                    :value="checkedColKeys"
                    :options="COLUMN_TOGGLES.map((c) => ({ label: c.label, value: c.key }))"
                    @change="(v) => setHiddenCols(COLUMN_TOGGLES.map((c) => c.key).filter((k) => !v.includes(k)))"
                  />
                  <div class="hint colset-hint">
                    「商品信息」「操作」固定显示（关掉表格就没法看了）。设置存<b>浏览器本地</b>（localStorage key
                    <code>{{ COLUMN_TOGGLE_KEY }}</code>）：不写后端、不随账号同步。
                  </div>
                </div>
              </template>
              <a-tooltip title="列设置">
                <a-button type="text"><SettingOutlined /></a-button>
              </a-tooltip>
            </a-popover>
          </span>
        </div>

        <!-- 表格：列集对齐竞品（复选框 / ID / 商品信息 / 侵权状态 / 销量 /
             预发布店铺 / 商品模板 / 采集时间 / 操作） -->
        <a-table
          :columns="visibleColumns"
          :data-source="items"
          :loading="loading"
          :pagination="false"
          :row-selection="rowSelection"
          :scroll="{ x: 1440 }"
          row-key="goodsId"
          size="middle"
        >
          <!-- 诚实空态：无数据一律明说（含当前页签的合并态计数），不编造占位数据 -->
          <template #emptyText>
            <a-empty :description="emptyText" />
          </template>
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'goods'">
              <div class="goods-cell">
                <!-- 首图可点 → 打开「轮播图」查看抽屉（只读）。列表里只有首图，
                     轮播图存在 detail_json 里，得现拉 —— 所以只给入口，不在列里塞张数。 -->
                <img
                  v-if="record.image"
                  :src="record.image"
                  class="goods-img goods-img-clickable"
                  loading="lazy"
                  title="查看轮播图"
                  @click="openBanners(record)"
                />
                <div v-else class="goods-img goods-img-empty">无图</div>
                <div class="goods-info">
                  <div class="goods-title" :title="record.title || ''">{{ record.title || '（无标题）' }}</div>
                  <div class="goods-meta">
                    <a-tag
                      :color="record.groupId != null ? 'blue' : 'default'"
                      style="cursor: pointer"
                      @click="openGroupModal([record])"
                    >{{ groupName(record) }}</a-tag>
                    <span>来源ID {{ record.goodsId }}</span>
                  </div>
                  <div class="goods-extra">
                    价格 {{ fmtPrice(record.price) }} · 关键词 {{ record.keyword || '-' }} · 发布状态
                    <a-tooltip :title="publishStateTip(record)" placement="topLeft">
                      <a-tag :color="publishTagColor(publishStateKey(record))">
                        {{ publishTagText(publishStateKey(record)) }}
                      </a-tag>
                    </a-tooltip>
                  </div>
                </div>
              </div>
            </template>

            <template v-else-if="column.key === 'infringement'">
              <a-tooltip :title="infringementTip(record)">
                <a-tag v-if="record.infringementStatus == null">未检测</a-tag>
                <a-tag v-else-if="Number(record.infringementStatus) === 0">未检测</a-tag>
                <a-tag v-else color="orange">状态 {{ record.infringementStatus }}</a-tag>
              </a-tooltip>
            </template>

            <template v-else-if="column.key === 'sales'">
              <a-tag :color="record.sales > 500 ? 'red' : record.sales > 100 ? 'orange' : 'default'">
                {{ record.sales ?? 0 }}
              </a-tag>
            </template>

            <template v-else-if="column.key === 'mall'">
              <template v-if="record.mallId">
                <div>{{ mallName(record.mallId) }}</div>
                <div class="goods-extra"><a @click="openMallModal([record])">改绑</a></div>
              </template>
              <a v-else @click="openMallModal([record])">+ 选择店铺</a>
            </template>

            <template v-else-if="column.key === 'template'">
              <span v-if="record.refTemplateName">{{ record.refTemplateName }}</span>
              <span v-else-if="record.refTemplateId" class="muted" :title="record.refTemplateId">{{ record.refTemplateId }}</span>
              <span v-else class="muted">-</span>
              <div><a @click="openTplModal([record])">{{ record.refTemplateId ? '改绑' : '绑定' }}</a></div>
            </template>

            <template v-else-if="column.key === 'firstSeen'">
              {{ fmtTime(record.firstSeen) }}
            </template>

            <template v-else-if="column.key === 'action'">
              <div class="action-lines">
                <a-space>
                  <a @click="openEditModal(record)">编辑</a>
                  <a-divider type="vertical" />
                  <a @click="openBanners(record)">轮播图</a>
                  <a-divider type="vertical" />
                  <a class="danger-link" @click="handleDeleteOne(record)">删除</a>
                  <a-divider type="vertical" />
                  <a @click="openPublishModal([record])">发布</a>
                </a-space>
                <!-- 人工确认「已发布」（W2 写入口）：未发布的行才给「标记」；已发布的行按 canUnconfirm 决定能否撤销 -->
                <a-space>
                  <a v-if="!isPublished(record)" class="ok-link" @click="openMarkPublishedModal(record)">标记已发布</a>
                  <template v-else>
                    <a v-if="canUnconfirmRow(record)" @click="openUnconfirmPublished(record)">撤销已发布</a>
                    <a-tooltip
                      v-else
                      placement="topLeft"
                      title="该行是 W3 从竞品「已发布」页签导入的种子（source=imported），没有人工确认记录可撤销"
                    >
                      <span class="muted">撤销已发布（无人工确认记录）</span>
                    </a-tooltip>
                  </template>
                </a-space>
              </div>
            </template>
          </template>
        </a-table>

        <div class="pagination-wrapper">
          <a-pagination
            v-model:current="pagination.page"
            v-model:page-size="pagination.size"
            :total="total"
            :show-size-changer="true"
            :page-size-options="['20', '50', '100']"
            :show-total="(t) => `共 ${t} 条`"
            size="middle"
            @change="loadData"
            @show-size-change="loadData"
          />
        </div>
      </a-card>

      <!-- 采集/导入/发布状态三行区已按用户裁定整体移除：采集走浏览器扩展、发布状态改由页签表达；
           演练/真执行、令牌、二次确认、单次上限 5 等安全控制已迁至工具栏，不在此处。 -->
    </div>

    <!-- ── 弹窗：行内编辑（T2 白名单接口）────────────────── -->
    <a-modal
      v-model:open="editOpen"
      :title="editTarget ? `编辑 ${editTarget.goodsId}` : '编辑'"
      :confirm-loading="saving"
      ok-text="保存"
      cancel-text="取消"
      @ok="submitEdit"
    >
      <div class="hint" style="margin-bottom: 8px">
        只允许编辑白名单字段（title / en_title / price / sales / tags / keyword）；
        goods_id 与采集时间不可改，店铺 / 分组 / 模板 / 侵权状态各有专用入口。
      </div>
      <a-form layout="vertical">
        <a-form-item label="标题">
          <a-input v-model:value="editForm.title" />
        </a-form-item>
        <a-form-item label="英文标题">
          <a-input v-model:value="editForm.enTitle" />
        </a-form-item>
        <a-form-item label="价格（元）">
          <a-input-number v-model:value="editForm.priceYuan" :min="0" :step="0.01" style="width: 100%" />
        </a-form-item>
        <a-form-item label="销量">
          <a-input-number v-model:value="editForm.sales" :min="0" style="width: 100%" />
        </a-form-item>
        <a-form-item label="标签（逗号分隔）">
          <a-input v-model:value="editForm.tags" />
        </a-form-item>
        <a-form-item label="关键词">
          <a-input v-model:value="editForm.keyword" />
        </a-form-item>
      </a-form>
    </a-modal>

    <!-- ── 弹窗：轮播图（只读查看；结构对齐商品页的「全量轮播图」）━━━━━━
         数据源：GET /api/collect/goods/:goodsId/detail → detail.carousel.bannerList。
         纯只读，不产生任何写入；没有图片时给出原因（详情未采到 / 本来就没有），不编造。 -->
    <a-modal v-model:open="galleryOpen" :title="galleryTitle" width="900" :footer="null">
      <a-spin :spinning="galleryLoading">
        <div v-if="galleryImages.length" class="gallery-tip">
          共 {{ galleryImages.length }} 张轮播图 · 点图可放大与左右翻页<template
            v-if="galleryMeta.detailBytes"
          > · 详情 {{ Math.round(galleryMeta.detailBytes / 1024) }} KB</template>
          <a class="gallery-copy" @click="copyAllGallery">复制全部 URL</a>
        </div>
        <a-image-preview-group>
          <div class="gallery-grid">
            <div v-for="(url, i) in galleryImages" :key="url" class="gallery-item">
              <a-image :src="url" :width="152" :height="152" style="object-fit: cover; border-radius: 4px" />
              <div class="gallery-idx">{{ i + 1 }}</div>
              <a :href="url" target="_blank" rel="noreferrer" class="gallery-orig">原图</a>
            </div>
          </div>
        </a-image-preview-group>
        <a-empty
          v-if="!galleryLoading && !galleryImages.length"
          :description="galleryMeta.fetchStatus && galleryMeta.fetchStatus !== 'ok'
            ? `这条的详情状态是 ${galleryMeta.fetchStatus}，没有轮播图可看`
            : '这条没有采到轮播图'"
        />
      </a-spin>
    </a-modal>

    <!-- ── 弹窗：采集插件（安装引导；对齐竞品页签区右侧的「采集插件」入口）──
         内容全部取自 extension/collect-assistant/README.md。**不写扩展 ID**：那个值在
         api-server.mjs 里已有一份（CORS 白名单用），这里再写一份必然漂。 -->
    <a-modal v-model:open="pluginOpen" title="采集插件（自有采集箱）" :footer="null" width="640">
      <p>
        采集走本机浏览器扩展 <code>extension/collect-assistant</code>（MV3）：在 Temu 商品页读页面已加载的
        <code>window.rawData</code>，把详情发到<b>本机后端</b>（<code>127.0.0.1:8787</code>）—— 不经过任何第三方服务器。
      </p>
      <a-steps direction="vertical" size="small">
        <a-step
          title="打开扩展管理页"
          description="Chrome：地址栏输入 chrome://extensions（Edge 是 edge://extensions）"
        />
        <a-step title="打开右上角「开发者模式」" />
        <a-step
          title="点「加载已解压的扩展程序」"
          description="选本工具目录下的 extension/collect-assistant（整个文件夹，里面直接就有 manifest.json，别只选到它的子目录）"
        />
        <a-step
          title="打开一个 Temu 商品页"
          description="页面右上角出现可拖拽面板，标题即扩展名，点「采集」即可"
        />
      </a-steps>
      <a-alert
        type="info"
        show-icon
        style="margin-top: 8px"
        message="平台侧限流"
        description="最小间隔 3 分钟 / 每小时 6 次 / 每天 30 次。重复采同一条会提示「已在采集箱（重复采集，已跳过）」（本地预检，不消耗次数）—— 提示样式按竞品口径为红色、需手动关闭。"
      />
      <div class="hint" style="margin-top: 8px">
        面板没出现时：回 <code>chrome://extensions</code> 点该扩展的「刷新」—— 改了扩展代码必须刷新才生效。
      </div>
    </a-modal>

    <!-- ── 弹窗：批量编辑（W7 重做）──────────────────────────────
         结构对齐竞品：① 左侧类目导航 ②「商品标题」= 参数设置 + 逐行 before/after 预览表
         ③「价格・销量・标签・关键词」= 旧的扁平批量写（降级保留，不丢能力）。
         未接入项（主货号 / SKU货号 / 轮播图 / 预览图 / 标题英译 / AI生成标题）只给提示、
         不切换页签、不产生任何数据；预览表无数据时留空态，不用假数据填充。
         注：这里列的是**改图**（上传/替换）—— 轮播图/预览图的**查看**已在列表页单独接入
         （点首图或操作列「轮播图」→ 只读弹窗），不在这里。 -->
    <a-modal
      v-model:open="batchEditOpen"
      title="批量编辑"
      :confirm-loading="saving"
      width="1100px"
      @cancel="closeBatchEditModal"
    >
      <div class="hint be-selected">
        已选 <b>{{ selectedIds.length }}</b> 行；底部「确定」= 逐行调用
        <code>POST /api/collect/goods/:goodsId/edit</code>（行级白名单），失败按行列出、不打断其它行。
      </div>

      <a-alert
        v-if="overPreviewLimit"
        type="error"
        show-icon
        style="margin: 8px 0"
        :message="`已选 ${selectedIds.length} 行，超过预览表上限 ${BATCH_EDIT_PREVIEW_MAX_ROWS} 行`"
        description="为避免浏览器被大表拖死：本轮单次最多处理 50 行，超限时「预览」「确定」均不可用（绝不静默丢弃某几行）。请关闭弹窗后分批勾选。"
      />

      <div class="be-body">
        <!-- ① 左侧类目导航 -->
        <div class="be-nav">
          <template v-for="(c, i) in BATCH_EDIT_CATEGORIES" :key="c.key || 'g' + i">
            <div v-if="c.group" class="be-nav-group">{{ c.group }}</div>
            <!-- 待接入：可点，但点后只出提示（不切页签、不写任何数据）——不装成可用 -->
            <div
              v-else-if="!c.enabled"
              class="be-nav-item be-nav-pending"
              :title="c.reason"
              @click="notifyPending(c)"
            >
              <span>{{ c.label }}</span>
              <a-tag class="be-tag">待接入</a-tag>
            </div>
            <div
              v-else
              class="be-nav-item"
              :class="{ 'be-nav-active': batchEditCategory === c.key }"
              @click="switchBatchEditCategory(c.key)"
            >
              {{ c.label }}
            </div>
          </template>
        </div>

        <div class="be-main">
          <!-- ②「商品标题」页签：中文参数 → title；英文参数 → en_title（都是本地文本运算） -->
          <template v-if="batchEditCategory === 'title'">
            <div class="be-section-title">
              参数设置
              <span class="hint">运算顺序固定：① 删除屏蔽词 → ② 替换 → ③ 加前缀 → ④ 加后缀 → ⑤ 超长截断</span>
            </div>
            <a-tabs v-model:activeKey="titleParamTab" size="small">
              <a-tab-pane key="zh" tab="中文参数（作用 title）" />
              <a-tab-pane key="en" tab="英文参数（作用 en_title）" />
            </a-tabs>
            <a-form layout="vertical" class="be-params">
              <a-row :gutter="12">
                <a-col :span="12">
                  <a-form-item label="① 删除标题中（多个屏蔽词用英文逗号分隔）">
                    <a-input v-model:value="activeTitleParams.blockedWords" placeholder="例：包邮,现货,一件代发" />
                  </a-form-item>
                </a-col>
                <a-col :span="12">
                  <a-form-item label="② 将标题中的 X 替换为 Y（全部出现，按字面不做正则）">
                    <a-space>
                      <a-input v-model:value="activeTitleParams.findText" placeholder="X" style="width: 140px" />
                      <span>→</span>
                      <a-input v-model:value="activeTitleParams.replaceText" placeholder="Y" style="width: 140px" />
                    </a-space>
                  </a-form-item>
                </a-col>
                <a-col :span="12">
                  <a-form-item label="③ 增加前缀">
                    <a-input v-model:value="activeTitleParams.prefix" />
                  </a-form-item>
                </a-col>
                <a-col :span="12">
                  <a-form-item label="④ 增加后缀">
                    <a-input v-model:value="activeTitleParams.suffix" />
                  </a-form-item>
                </a-col>
                <a-col :span="24">
                  <a-form-item label="⑤ 超长截断">
                    <a-space wrap>
                      <a-checkbox v-model:checked="activeTitleParams.truncate">
                        超过最大字符
                      </a-checkbox>
                      <a-input-number
                        v-model:value="activeTitleParams.maxLen"
                        :min="1"
                        :max="BATCH_EDIT_MAX_LENGTH"
                        :step="10"
                        size="small"
                        style="width: 100px"
                        :disabled="!activeTitleParams.truncate"
                      />
                      <span class="hint">字限制，自动截断（硬上限 {{ BATCH_EDIT_MAX_LENGTH }} = 后端白名单 max，只可改小）</span>
                      <a-radio-group
                        v-model:value="activeTitleParams.keepSide"
                        size="small"
                        :disabled="!activeTitleParams.truncate"
                      >
                        <a-radio-button value="head">保留最前面的字符</a-radio-button>
                        <a-radio-button value="tail">保留最后面的字符</a-radio-button>
                      </a-radio-group>
                    </a-space>
                  </a-form-item>
                </a-col>
              </a-row>
            </a-form>

            <div class="be-actions">
              <a-space wrap>
                <a-button
                  size="small"
                  title="本地运算：把参与行的 en_title 结果整体置空；点「确定」后才写入。点「预览」会按英文参数重算并覆盖此清空。"
                  @click="clearEnTitleResult"
                >清空英文标题</a-button>
                <a-button size="small" @click="notifyPending({ label: '标题英译', reason: AI_PENDING_REASON })">
                  标题英译（待接入）
                </a-button>
                <a-button size="small" @click="notifyPending({ label: 'AI生成标题', reason: AI_PENDING_REASON })">
                  AI生成标题（待接入）
                </a-button>
                <a-input
                  v-model:value="titleTplName"
                  size="small"
                  placeholder="参数模板名称"
                  style="width: 150px"
                  @press-enter="saveTitleTemplate"
                />
                <a-button size="small" @click="saveTitleTemplate">保存参数模板</a-button>
                <a-select
                  v-model:value="titleTplSelected"
                  size="small"
                  style="width: 210px"
                  allow-clear
                  :options="titleTplOptions"
                  placeholder="已存模板（浏览器本地）"
                  :not-found-content="titleTplList.length ? undefined : '暂无本地模板'"
                />
                <a-button size="small" :disabled="!titleTplSelected" @click="applyTitleTemplate">应用</a-button>
                <a-button size="small" danger :disabled="!titleTplSelected" @click="deleteTitleTemplate">删除</a-button>
              </a-space>
            </div>
            <div class="hint" style="margin-top: 6px">
              参数模板保存在<b>浏览器本地</b>（localStorage key <code>{{ TITLE_TPL_KEY }}</code>）：只有这台电脑的当前浏览器能看到，
              不写后端、不随账号同步，换设备 / 清缓存 / 无痕模式会丢失。模板内容 = 中文参数 + 英文参数（一起存、一起应用）。
            </div>

            <div class="be-section-title" style="margin-top: 12px">
              逐行预览（字段：{{ titleParamTab === 'zh' ? 'title（中文参数）' : 'en_title（英文参数）' }}）
              <span class="hint">
                勾选框 = 该行是否参与本次应用（默认全选）；「编辑后」可手改，手改行不会再被参数覆盖（点「预览」= 按参数重算并覆盖手改，未提交任何写入）。
              </span>
            </div>
            <div v-if="paramsDirty" class="hint warn" style="margin-bottom: 6px">
              参数已改动但未点「预览」：「确定」会按当前参数重算（手改行除外），预览表里的数字可能尚未反映最新参数。
            </div>
            <a-table
              :columns="previewColumns"
              :data-source="previewRows"
              :row-selection="previewRowSelection"
              :pagination="false"
              :scroll="{ y: 260 }"
              row-key="goodsId"
              size="small"
            >
              <template #emptyText>
                <a-empty description="预览表为空：请在列表里勾选商品后重新打开本弹窗" />
              </template>
              <template #bodyCell="{ column, record }">
                <template v-if="column.key === 'goods'">
                  <div class="goods-cell">
                    <img v-if="record.image" :src="record.image" class="goods-img" loading="lazy" />
                    <div v-else class="goods-img goods-img-empty">无图</div>
                    <div class="goods-info">
                      <div class="goods-meta">来源ID {{ record.goodsId }}</div>
                    </div>
                  </div>
                </template>
                <template v-else-if="column.key === 'before'">
                  <div class="be-text">{{ record[activeTitleField].before || '（空）' }}</div>
                </template>
                <template v-else-if="column.key === 'after'">
                  <!-- 注意：本单元的子节点结构必须**恒定**（提示用 v-show 而非 v-if）——
                       否则首字符输入时结构变化会让 antd 重建 input，光标丢失（实测过）。 -->
                  <div class="be-after-cell">
                    <a-input
                      v-model:value="record[activeTitleField].after"
                      :maxlength="BATCH_EDIT_MAX_LENGTH"
                      show-count
                      size="small"
                      @input="markManual(record, activeTitleField)"
                    />
                    <div
                      v-show="record[activeTitleField].after.length > BATCH_EDIT_MAX_LENGTH"
                      class="warn be-after-note"
                    >
                      超出 {{ BATCH_EDIT_MAX_LENGTH }}：后端会整行拒绝（不静默截断，除非勾选⑤截断）
                    </div>
                    <div
                      v-show="record[activeTitleField].manual && record[activeTitleField].after.length <= BATCH_EDIT_MAX_LENGTH"
                      class="hint be-after-note"
                    >
                      已手改（不再被参数覆盖）
                    </div>
                  </div>
                </template>
              </template>
            </a-table>

            <div v-if="applyResults.length" class="be-results">
              <div class="be-results-title">
                逐行结果：成功 {{ applySummary.ok }} · 失败 {{ applySummary.fail }} · 跳过（无变化）{{ applySummary.skipped }}
                · 未勾选 {{ applySummary.excluded }}
              </div>
              <div
                v-for="r in applyResults"
                :key="r.goodsId"
                class="be-result-row"
                :class="r.ok ? (r.skipped ? 'muted-row' : 'ok-row') : 'fail-row'"
              >
                <span class="be-result-id">{{ r.goodsId }}</span>
                <span>{{ r.ok ? (r.skipped ? '跳过：' + r.note : '成功：' + r.note) : '失败：' + r.note }}</span>
              </div>
            </div>
          </template>

          <!-- ② 轮播图：每个选中行一块（标题 + N/上限 + 缩略图行）──────
               与竞品那张截图的差别只有一处：竞品只对着一行做，所以「添加/替换图片」只有一个；
               我们批量编辑可能勾了多行，于是把它放进每一块里（只勾 1 行时与竞品完全一致）。
               编辑在本地草稿里做，**点「确定」才真上传 + 写回** —— 中途取消不留孤儿文件。 -->
          <template v-else-if="batchEditCategory === 'carousel'">
            <input
              ref="carouselFileInput"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              style="display: none"
              @change="onCarouselFilesPicked"
            />
            <a-alert
              v-if="carouselError"
              type="warning"
              show-icon
              style="margin-bottom: 8px"
              :message="carouselError"
            />
            <a-empty v-if="!carouselLoading && !carouselRows.length && !carouselError" description="没有可编辑的行" />
            <a-spin :spinning="carouselLoading">
              <div v-for="row in carouselRows" :key="row.goodsId" class="car-block">
                <a-button type="primary" @click="toggleCarouselStaging(row)">添加/替换图片</a-button>

                <!-- 暂存区（对齐竞品：先选图 + 选模式 + 选位置，点「应用」才进下面的列表）──
                     为什么要这层：光有「追加到末尾」不够用 —— 要把新图插到第 1 位
                     （= 平台主图）或者整段换掉，得能说「插到第 N 张 / 从第 N 张开始替换」。 -->
                <div v-if="row.staging.open" class="car-stage">
                  <a-radio-group v-model:value="row.staging.mode" size="small">
                    <a-radio value="insert">插入原图片列表</a-radio>
                    <a-radio value="replace">替换原图片</a-radio>
                  </a-radio-group>
                  <div class="car-stage-row">
                    图片添加到第
                    <a-input-number
                      v-model:value="row.staging.pos"
                      :min="1"
                      :max="Math.max(1, row.items.length)"
                      size="small"
                      style="width: 76px; margin: 0 6px"
                    />
                    张
                  </div>
                  <div class="car-stage-row car-stage-add">
                    <span>添加图片：</span>
                    <div class="car-stage-files">
                      <div v-for="(f, i) in row.staging.files" :key="f.key" class="car-item">
                        <img :src="f.src" class="car-thumb" alt="" />
                        <div class="car-ops">
                          <a-tooltip title="从暂存区移除">
                            <a class="danger-link" @click="removeStagingFile(row, i)"><DeleteOutlined /></a>
                          </a-tooltip>
                        </div>
                      </div>
                      <div class="car-item car-add" title="选择图片" @click="pickStagingFiles(row)">
                        <PlusOutlined />
                        <span class="car-add-text">上传图片</span>
                      </div>
                    </div>
                  </div>
                  <div class="hint car-stage-hint">{{ stagingHint(row) }}</div>
                  <div class="car-stage-actions">
                    <a-button size="small" @click="cancelCarouselStaging(row)">取消</a-button>
                    <a-button size="small" type="primary" @click="applyCarouselStaging(row)">应用</a-button>
                  </div>
                </div>

                <div class="car-bar">轮播图（可拖动图片调整顺序）</div>
                <div class="car-body">
                  <div class="car-head">
                    <span class="car-title">{{ row.title || '（无标题）' }}</span>
                    <span class="car-count" :class="{ 'car-count-full': row.items.length >= row.limit }">
                      {{ row.items.length }}/{{ row.limit }}
                    </span>
                  </div>
                  <div v-if="!row.items.length" class="hint warn">
                    这一行现在没有轮播图：至少加 1 张才能写回（第一张会当平台主图）。
                  </div>
                  <div class="car-gallery">
                    <div
                      v-for="(it, idx) in row.items"
                      :key="it.key"
                      class="car-item"
                      draggable="true"
                      @dragstart="onCarouselDragStart(row, idx)"
                      @dragover.prevent
                      @drop.prevent="onCarouselDrop(row, idx)"
                      @dragend="onCarouselDragEnd"
                    >
                      <img :src="it.src" class="car-thumb" alt="" />
                      <span v-if="idx === 0" class="car-main-tag">主图</span>
                      <div class="car-ops">
                        <a-tooltip title="替换这张">
                          <a @click="pickCarouselFiles(row, idx)"><SwapOutlined /></a>
                        </a-tooltip>
                        <a-tooltip title="删除这张">
                          <a class="danger-link" @click="removeCarouselItem(row, idx)"><DeleteOutlined /></a>
                        </a-tooltip>
                      </div>
                    </div>
                    <div
                      v-if="row.items.length < row.limit"
                      class="car-item car-add"
                      title="添加图片（追加到末尾）"
                      @click="pickCarouselFiles(row)"
                    >
                      <PlusOutlined />
                    </div>
                  </div>
                  <div class="hint car-note">{{ carouselNote(row) }}</div>
                </div>
              </div>
            </a-spin>
          </template>

          <!-- ③ 降级保留：旧的扁平批量写（价格 / 销量 / 标签 / 关键词 / 标题 / 英文标题） -->
          <template v-else>
            <div class="be-section-title">
              价格・销量・标签・关键词（降级保留）
              <span class="hint">
                沿用旧口径：勾选要改的字段 → 输入一个值 → 应用到所有勾选行（逐行调行级编辑接口）。
                文本运算法则请用左侧「商品标题」。
              </span>
            </div>
            <div class="hint" style="margin-bottom: 8px">
              已选 {{ selectedIds.length }} 行。只提交勾选的字段（失败会按行列出）。
            </div>
            <a-checkbox-group v-model:value="batchEditKeys" :options="batchEditOptions" />
            <a-form layout="vertical" style="margin-top: 12px">
              <a-form-item v-if="batchEditKeys.includes('title')" label="标题">
                <a-input v-model:value="editForm.title" />
              </a-form-item>
              <a-form-item v-if="batchEditKeys.includes('en_title')" label="英文标题">
                <a-input v-model:value="editForm.enTitle" />
              </a-form-item>
              <a-form-item v-if="batchEditKeys.includes('price')" label="价格（元）">
                <a-input-number v-model:value="editForm.priceYuan" :min="0" :step="0.01" style="width: 100%" />
              </a-form-item>
              <a-form-item v-if="batchEditKeys.includes('sales')" label="销量">
                <a-input-number v-model:value="editForm.sales" :min="0" style="width: 100%" />
              </a-form-item>
              <a-form-item v-if="batchEditKeys.includes('tags')" label="标签（逗号分隔）">
                <a-input v-model:value="editForm.tags" />
              </a-form-item>
              <a-form-item v-if="batchEditKeys.includes('keyword')" label="关键词">
                <a-input v-model:value="editForm.keyword" />
              </a-form-item>
            </a-form>
          </template>
        </div>
      </div>

      <template #footer>
        <div class="be-footer">
          <div class="hint be-footer-left">
            <span v-if="batchEditCategory === 'title'">
              预览表上限 {{ BATCH_EDIT_PREVIEW_MAX_ROWS }} 行 · 参数模板存浏览器本地（<code>{{ TITLE_TPL_KEY }}</code>）
            </span>
            <span v-else-if="batchEditCategory === 'carousel'">
              轮播图逐行写回：只写你改过的行，失败按行列出、不打断其它行。第 1 张 = 平台主图；
              每行最多 {{ CAROUSEL_MAX_HINT }} 张。上传的图存本机 <code>data/collect-images/</code>，
              发布时再传平台素材 —— 不在这一步碰平台。
            </span>
            <span v-else>降级保留：批量写同一个值（逐行提交，失败按行列出）</span>
          </div>
          <a-space>
            <a-button @click="closeBatchEditModal">取消</a-button>
            <a-button
              v-if="batchEditCategory === 'title'"
              :disabled="overPreviewLimit"
              :loading="saving"
              @click="refreshPreview"
            >预览</a-button>
            <a-button
              type="primary"
              :loading="saving"
              :disabled="batchEditCategory === 'title' && overPreviewLimit"
              @click="confirmBatchEdit"
            >确定</a-button>
          </a-space>
        </div>
      </template>
    </a-modal>

    <!-- ── 弹窗：选择店铺（预发布店铺 = 既有 mall_id 列）────── -->
    <a-modal
      v-model:open="mallOpen"
      title="选择店铺（预发布店铺）"
      :confirm-loading="saving"
      ok-text="绑定"
      cancel-text="取消"
      @ok="submitMall"
    >
      <a-alert v-if="mallError" type="warning" :message="mallError" show-icon style="margin-bottom: 8px" />
      <a-select
        v-model:value="mallValue"
        style="width: 100%"
        allow-clear
        :loading="mallLoading"
        :options="mallOptions"
        placeholder="选择店铺（清空 = 解绑 mall_id）"
      />
      <div class="hint" style="margin-top: 8px">
        写入既有 <code>mall_id</code> 列；将应用到 {{ mallTargets.length }} 行。店铺列表来自
        <code>GET /api/session</code>（未登录时不可用，如实提示、不编造店铺名）。
      </div>
    </a-modal>

    <!-- ── 弹窗：引用模板（写 ref_template_id）─────────────── -->
    <a-modal
      v-model:open="tplOpen"
      title="绑定商品模板"
      :confirm-loading="saving"
      :width="620"
      ok-text="绑定"
      cancel-text="取消"
      @ok="submitTpl"
    >
      <a-alert
        v-if="templatesLoading"
        type="info"
        show-icon
        message="正在读取模板清单…"
        style="margin-bottom: 8px"
      />
      <a-alert
        v-else-if="templatesError"
        type="error"
        show-icon
        :message="`模板清单读取失败：${templatesError}`"
        description="模板存在本地库里，不需要联网。"
        style="margin-bottom: 8px"
      />
      <a-alert
        v-else-if="!templates.length"
        type="warning"
        show-icon
        message="一个模板都没有"
        description="collect_templates 表当前 0 行（可能被删空了）。可关掉本弹窗，在「商品模板管理」里新增。"
        style="margin-bottom: 8px"
      />

      <!-- 表单**不再挂 v-else**：清单读取失败/为空时也渲染，保留手输模板 ID 的兜底。
           早前是 v-else，一旦 GET /api/collect/templates 失败用户就完全无法绑定
           （且那时的错误提示指向一个本弹窗里不存在的「右上角刷新」）。 -->
      <a-form layout="vertical">
        <a-form-item label="选择商品模板" required>
          <a-select
            v-model:value="tplValue"
            show-search
            option-filter-prop="label"
            placeholder="选一个模板（清空 = 解绑）"
            style="width: 100%"
            allow-clear
            :filter-option="false"
            @search="onTplSearch"
          >
            <a-select-option
              v-for="t in templates"
              :key="t.id"
              :value="t.id"
              :label="`${t.name || '(未命名)'}｜${t.catName || '类目未知'}`"
            >
              <div class="tpl-opt">
                <div class="tpl-opt-name">
                  {{ t.name || '(未命名模板)' }}
                  <a-tag v-if="String(t.id) === String(tplValue)" color="blue" size="small">当前</a-tag>
                </div>
                <div class="tpl-opt-meta">
                  {{ t.catName || '类目未知' }} · SKU {{ t.skuCount }} 个
                  <template v-if="t.shopProductId"> · 店铺商品 {{ t.shopProductId }}</template>
                  <template v-else> · 店铺商品未知</template>
                </div>
                <div class="tpl-opt-meta">
                  采集项 {{ t.goodsCount }} 条
                  <template v-if="t.boundCount"> · 已绑 {{ t.boundCount }} 条</template>
                  <template v-else> · 未绑过</template>
                </div>
              </div>
            </a-select-option>
          </a-select>
          <div v-if="templatesError || !templates.length" class="hint">
            清单不可用时可手输模板 ID（ref_template_id 绑的就是它）；
            <a @click="loadTemplates()">重试读取清单</a>。
          </div>
        </a-form-item>

        <a-alert
          v-if="pickedTemplate"
          type="info"
          show-icon
          style="margin-bottom: 0"
        >
          <template #message>
            <div>已选：<b>{{ pickedTemplate.name || '(未命名)' }}</b>（{{ pickedTemplate.catName || '类目未知' }}）</div>
          </template>
          <template #description>
            <div>淘金模板 ID <code>{{ pickedTemplate.id }}</code>（绑定写的是这个）</div>
            <div>店铺商品 ID <code>{{ pickedTemplate.shopProductId ?? '未知' }}</code>（发布时要用它查商品详情，两者不是一回事）</div>
            <div>SKU 规格 {{ pickedTemplate.skuCount }} 个 · 采集项引用 {{ pickedTemplate.goodsCount }} 条 · 已绑 {{ pickedTemplate.boundCount }} 条</div>
          </template>
        </a-alert>
      </a-form>

      <div class="hint" style="margin-top: 8px">将应用到 {{ tplTargets.length }} 行。</div>
    </a-modal>

    <!-- ── 弹窗：商品模板管理（真表：筛选 + 增改删）─────────────── -->
    <a-modal
      v-model:open="tplManageOpen"
      title="采集商品模板管理"
      :width="880"
      :footer="null"
    >
      <a-form layout="inline" :model="tplFilter" style="margin-bottom: 12px">
        <a-form-item label="ID">
          <a-input v-model:value="tplFilter.id" placeholder="ID" allow-clear style="width: 110px" @pressEnter="applyTplFilter" />
        </a-form-item>
        <a-form-item label="模板名称">
          <a-input v-model:value="tplFilter.name" placeholder="请输入模板名称" allow-clear style="width: 160px" @pressEnter="applyTplFilter" />
        </a-form-item>
        <a-form-item label="类目">
          <a-input v-model:value="tplFilter.catName" placeholder="请输入类目名称" allow-clear style="width: 160px" @pressEnter="applyTplFilter" />
        </a-form-item>
        <a-form-item>
          <a-space>
            <a-button type="primary" :loading="templatesLoading" @click="applyTplFilter">查询</a-button>
            <a-button @click="resetTplFilter">重置</a-button>
          </a-space>
        </a-form-item>
      </a-form>

      <div class="tpl-toolbar">
        <a-space>
          <a-button type="primary" size="small" @click="openTplEdit(null)">新增</a-button>
          <a-button size="small" danger :disabled="!tplSelected.length" @click="doBatchDeleteTpl">删除</a-button>
        </a-space>
        <span class="hint">模板是本工具自己库里的表（可增改删）。<a @click="loadTemplates()">刷新</a></span>
      </div>

      <a-table
        size="small"
        :columns="tplManageColumns"
        :data-source="templates"
        :loading="templatesLoading"
        :pagination="false"
        row-key="id"
        :row-selection="{ selectedRowKeys: tplSelected, onChange: (k) => (tplSelected = k) }"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'">
            <div>{{ record.name || '(未命名模板)' }}</div>
            <div class="hint">{{ record.catName || '类目未知' }}</div>
          </template>
          <template v-else-if="column.key === 'refs'">
            <div>{{ record.goodsCount }} 条</div>
            <div class="hint">已绑 {{ record.boundCount }} 条</div>
          </template>
          <template v-else-if="column.key === 'action'">
            <a-space size="small">
              <a @click="openTplEdit(record)">编辑</a>
              <a class="d-fail" @click="doDeleteTpl(record)">删除</a>
            </a-space>
          </template>
        </template>
      </a-table>
    </a-modal>
    <!-- ── 弹窗：创建 / 编辑商品模板（结构对齐竞品「创建商品模板」）── -->
    <a-modal
      v-model:open="tplEditOpen"
      :title="tplEditOriginalId ? `编辑商品模板 #${tplEditOriginalId}` : '创建商品模板'"
      :confirm-loading="tplSaving"
      :width="620"
      ok-text="确定"
      cancel-text="取消"
      @ok="submitTplEdit"
    >
      <a-form layout="vertical">
        <a-form-item label="模板名称" required>
          <a-input v-model:value="tplEditName" placeholder="请输入模板名称" />
          <div v-if="tplEditOriginalId" class="hint">ID #{{ tplEditOriginalId }} 是绑定键（采集行的 ref_template_id 绑的就是它），不可改。</div>
          <div v-else class="hint">ID 由后端自动分配，不用手输。</div>
        </a-form-item>
      </a-form>

      <!-- 引用商品：选店铺 → 选商品（级联；编辑时预填当前值）── -->
      <div class="tpl-section">引用商品</div>
      <a-form layout="vertical">
        <a-form-item label="选择店铺">
          <a-select
            v-model:value="tplEditShopMallId"
            placeholder="请选择店铺"
            allow-clear
            :loading="tplOptionsLoading"
            :options="tplShopOptions"
          />
        </a-form-item>
        <a-form-item label="选择商品">
          <a-select
            v-model:value="tplEditShopPid"
            placeholder="请选择商品"
            allow-clear
            show-search
            option-filter-prop="label"
            :loading="tplOptionsLoading"
            :options="tplProductOptions"
          />
          <!-- 如实说明：这个下拉**不按店铺筛**。采集数据里的模板对象不带店铺字段， -->
          <!-- 所以「选择店铺 → 选择商品」只是记录关系，不是真级联。早前用 disabled + -->
          <!-- 「请先选择店铺」暗示了一个不存在的依赖：选完店铺 A 仍列出全部商品。 -->
          <div class="hint">
            列出采集数据里出现过的全部商品（{{ tplProducts.length }} 个），<b>不按店铺筛选</b>。
            <template v-if="!tplOptionsLoading && !tplProducts.length">当前为空。</template>
          </div>
        </a-form-item>
      </a-form>

      <!-- 商品配置：选中商品后带出；没选就空态（对齐竞品的「暂无数据」）── -->
      <div class="tpl-section">商品配置</div>
      <div v-if="pickedTplProduct" class="tpl-config">
        <a-descriptions size="small" :column="1" bordered>
          <a-descriptions-item label="商品">{{ pickedTplProduct.productName || '(未命名商品)' }}</a-descriptions-item>
          <a-descriptions-item label="类目">{{ pickedTplProduct.catName || '未知' }}</a-descriptions-item>
          <a-descriptions-item label="店铺商品 ID"><code>{{ pickedTplProduct.productId }}</code></a-descriptions-item>
          <a-descriptions-item label="来源模板">#{{ pickedTplProduct.templateId }} {{ pickedTplProduct.templateName }}</a-descriptions-item>
        </a-descriptions>
        <div class="hint" style="margin-top: 8px">
          发布时要用「店铺商品 ID」去查商品详情拿骨架；上面那个模板 ID 是另一回事，别混。
        </div>
      </div>
      <a-empty v-else description="暂无数据" :image="simpleImage" />

      <a-form v-if="tplEditOriginalId" layout="vertical" style="margin-top: 12px">
        <a-form-item label="类目">
          <a-input v-model:value="tplEditCat" placeholder="请输入类目名称" />
        </a-form-item>
        <a-form-item label="SKU 数">
          <a-input-number v-model:value="tplEditSkuCount" :precision="0" :min="0" style="width: 100%" />
        </a-form-item>
      </a-form>
    </a-modal>

    <!-- ── 弹窗：设置分组（collect_groups）────────────────── -->
    <a-modal
      v-model:open="groupOpen"
      title="设置分组"
      :confirm-loading="saving"
      ok-text="设置"
      cancel-text="取消"
      @ok="submitGroup"
    >
      <a-radio-group v-model:value="groupMode" style="margin-bottom: 12px">
        <a-radio value="existing">选择已有分组</a-radio>
        <a-radio value="new">新建分组</a-radio>
      </a-radio-group>
      <div v-if="groupMode === 'existing'">
        <a-select
          v-model:value="groupValue"
          style="width: 100%"
          allow-clear
          :loading="groupLoading"
          :options="groupOptions"
          :placeholder="groupOptions.length ? '选择分组（清空 = 解绑分组）' : '暂无分组（collect_groups 0 行）'"
        />
      </div>
      <div v-else>
        <a-input v-model:value="groupNewName" placeholder="新分组名（≤64 字，重名会报错）" />
      </div>
        <div class="hint" style="margin-top: 8px">
        将应用到 {{ groupTargets.length }} 行；调 <code>POST /api/collect/groups/assign</code>。
        <a style="margin-left: 8px" @click="openGroupManage">管理分组（重命名 / 删除）</a>
      </div>
    </a-modal>

    <!-- ── 弹窗：分组管理（重命名 / 删除；删除会级联解绑）── -->
    <a-modal v-model:open="groupManageOpen" title="分组管理（重命名 / 删除）" :footer="null" width="560">
      <div class="hint">
        删除分组会把仍挂在该组的商品 <code>group_id</code> 置空（同一事务），商品行与其它列不动；
        后端会回「已解绑 N 个商品」，本页如实展示。
      </div>
      <a-empty v-if="!groups.length" description="暂无分组（collect_groups 0 行）" style="margin-top: 12px" />
      <div v-for="g in groups" :key="g.id" class="group-row">
        <a-input v-if="renameId === g.id" v-model:value="renameName" size="small" style="width: 220px" />
        <span v-else>{{ g.name }}（{{ g.goodsCount }} 个商品）</span>
        <a-space>
          <template v-if="renameId === g.id">
            <a @click="submitRename(g)">保存</a>
            <a @click="renameId = null">取消</a>
          </template>
          <template v-else>
            <a @click="startRename(g)">重命名</a>
            <a class="danger-link" @click="submitDeleteGroup(g)">删除</a>
          </template>
        </a-space>
      </div>
    </a-modal>

    <!-- ── 弹窗：人工确认「已发布」（W2 写路由；Temu 商品 ID 与备注均可选）── -->
    <a-modal
      v-model:open="markOpen"
      :title="markTarget ? `标记已发布 ${markTarget.goodsId}` : '标记已发布'"
      :confirm-loading="saving"
      ok-text="标记为已发布"
      cancel-text="取消"
      @ok="submitMarkPublished"
    >
      <a-descriptions v-if="markTarget" size="small" :column="1" bordered style="margin-bottom: 8px">
        <a-descriptions-item label="商品 goodsId">{{ markTarget.goodsId }}</a-descriptions-item>
        <a-descriptions-item label="当前合并态">
          {{ publishTagText(publishStateKey(markTarget)) }}（来源：{{ publishState(markTarget).origin }}）
        </a-descriptions-item>
      </a-descriptions>
      <a-form layout="vertical">
        <a-form-item label="Temu 商品 ID（可选）">
          <a-input v-model:value="markForm.temuProductId" placeholder="可留空；若填，不允许含空白与控制字符（≤64 字）" />
        </a-form-item>
        <a-form-item label="备注（可选）">
          <a-textarea v-model:value="markForm.note" :rows="2" placeholder="可留空（≤500 字）；例：实发已上架 / 已核对前台" />
        </a-form-item>
      </a-form>
      <div class="hint">
        只写本地一条人工确认记录（<code>collect_publish_state</code>：<code>state=published</code>、<code>source=confirm</code>），
        <b>不会对 Temu 做任何写操作</b>（draft-only 口径：真发布只有人在平台上做）；采集库 <code>collected_goods</code> 一个字节不动。
        提交前还会再弹一次二次确认。
      </div>
    </a-modal>

    <!-- ── 弹窗：批量发布（发布方式：只存草稿 / 正式发布；保留演练 / 令牌 / 二次确认 / ≤5）── -->
    <a-modal
      v-model:open="publishOpen"
      :title="publishMode === 'publish' ? '批量发布（正式上架）' : '发布到草稿（draft-only）'"
      :confirm-loading="publishing"
      ok-text="开始"
      cancel-text="取消"
      @ok="confirmPublish"
    >
      <div class="hint" style="margin-bottom: 8px">
        模板取自**各行绑定的商品模板**（<code>ref_template_id</code>：工具栏「引用模板」或行内「商品模板」列绑定）；
        执行方式当前为「{{ publishDryRun ? '演练' : '真执行' }}」，在工具栏「批量发布」旁切换。
      </div>
      <a-descriptions size="small" :column="1" bordered style="margin-bottom: 8px">
        <a-descriptions-item label="将发布">{{ publishTargets.length }} 项</a-descriptions-item>
        <a-descriptions-item label="按模板分组">{{ publishSummary }}</a-descriptions-item>
        <a-descriptions-item v-if="publishMissing.length" label="未绑定有效模板（将跳过）">
          <span class="warn">{{ publishMissing.join('、') }}</span>
        </a-descriptions-item>
      </a-descriptions>
      <a-form layout="vertical">
        <a-form-item label="发布方式">
          <a-radio-group v-model:value="publishMode" button-style="solid" size="small">
            <a-radio-button value="draft">只存草稿</a-radio-button>
            <a-radio-button value="publish">正式发布（存草稿后上架）</a-radio-button>
          </a-radio-group>
        </a-form-item>
        <a-form-item label="确认令牌（真执行必填）">
          <a-input v-if="!publishDryRun" v-model:value="publishConfirm" placeholder="PUBLISH_FROM_COLLECT" />
          <span v-else class="hint">演练不需要令牌</span>
        </a-form-item>
      </a-form>
      <div class="hint">
        <template v-if="publishMode === 'publish'">
          <span class="warn">正式发布：真执行时先存草稿，再直接在平台上架（不可逆）；上架失败时草稿会保留。</span>
        </template>
        <template v-else>真执行只建草稿（不真发布）。</template>
        需令牌 + 二次确认，单次上限 5 项。
      </div>
    </a-modal>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { message, Modal } from 'ant-design-vue';
import { ReloadOutlined, SettingOutlined, SwapOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons-vue';
import { h } from 'vue';
import { Empty } from 'ant-design-vue';
const simpleImage = Empty.PRESENTED_IMAGE_SIMPLE;
import { createLatestGuard } from '@/utils/latest';
import {
  fetchCollectedGoods,
  fetchCollectStats,
  deleteCollected,
  startTask,
  importCollectedRaw,
  fetchSession,
  fetchCollectGroups,
  createCollectGroup,
  renameCollectGroup,
  deleteCollectGroup,
  assignCollectGroup,
  bindCollectedMall,
  bindCollectedRefTemplate,
  setCollectedGroup,
  editCollectedFields,
  fetchCollectPublishStates,
  fetchCollectDetail,
  fetchCollectedCarousel,
  saveCollectedCarousel,
  uploadCollectedCarouselImage,
  fetchCollectedCarouselImage,
  confirmCollectedPublished,
  unconfirmCollectedPublished,
  fetchCollectTemplates,
  createCollectTemplate,
  updateCollectTemplate,
  deleteCollectTemplates,
  fetchCollectTemplateOptions,
  fetchExport,
} from '@/api/temu';

const loading = ref(false);
const items = ref([]);
const total = ref(0);
const keywordList = ref([]);

const deleting = ref(false);
const saving = ref(false);
const importing = ref(false);

const filters = reactive({
  goodsId: '',
  sourceId: '',
  q: '',
  extcode: '',
  groupId: undefined,
  infringement: undefined,
  firstSeen: [],
  keyword: undefined,
  minPrice: null,
  maxPrice: null,
  minSales: null,
  sort: 'newest',
});

const pagination = reactive({ page: 1, size: 20 });

const sortOptions = [
  { label: '最新采集', value: 'newest' },
  { label: '价格升序', value: 'price_asc' },
  { label: '价格降序', value: 'price_desc' },
  { label: '销量最高', value: 'sales_desc' },
];

const keywordOptions = computed(() =>
  keywordList.value.map((k) => ({ label: `${k.keyword} (${k.n})`, value: k.keyword })),
);

/* ── 筛选参数（列表 / 导出共用一份口径）──────────────────────────────
 * 后端契约见 src/api/temu.js#fetchCollectedGoods：
 *   goodsId（ID 与「来源ID」两格共用）/ q（商品名称）/ extcode（货号）/ groupId（本地分组）/
 *   infringementStatus（整数或 'unset'）/ firstSeenStart|End（采集时间范围，纯日期含当天）
 */
function buildParams(extra = {}) {
  const id = String(filters.goodsId ?? '').trim();
  const src = String(filters.sourceId ?? '').trim();
  const goodsId = id || src;
  const [start, end] = Array.isArray(filters.firstSeen) ? filters.firstSeen : [];
  return {
    q: filters.q ? String(filters.q).trim() : undefined,
    keyword: filters.keyword || undefined,
    minPrice: filters.minPrice ?? undefined,
    maxPrice: filters.maxPrice ?? undefined,
    minSales: filters.minSales ?? undefined,
    sort: filters.sort,
    goodsId: goodsId || undefined,
    goodsIdMode: 'both',
    extcode: filters.extcode ? String(filters.extcode).trim() : undefined,
    groupId: filters.groupId ?? undefined,
    infringementStatus: filters.infringement ?? undefined,
    firstSeenStart: start || undefined,
    firstSeenEnd: end || undefined,
    ...extra,
  };
}

/* ── 侵权状态：无值 / 0 一律显示「未检测」；其余显示采集侧原值（不编语义）
 *   筛选沿用后端契约：'unset' = 该列为 NULL；整数 = 等值（当前库里只有 0） */
const infringementOptions = [
  { label: '未检测（空值行）', value: 'unset' },
  { label: '未检测（采集侧状态值 0）', value: '0' },
];
function infringementTip(record) {
  if (record.infringementStatus == null) return '该行无侵权状态数据（infringement_status 为 NULL）→ 未检测';
  if (Number(record.infringementStatus) === 0) return '采集侧原始状态值 0（= 未检测）';
  return '采集侧原始状态值 ' + record.infringementStatus + '（语义未接入，显示原值；本工具不做检测）';
}

/* ── 本地分组（collect_groups）────────────────────────────── */
const groups = ref([]);
const groupLoading = ref(false);
const groupOptions = computed(() =>
  groups.value.map((g) => ({ label: `${g.name}（${g.goodsCount}）`, value: g.id })),
);
const groupById = computed(() => {
  const m = {};
  for (const g of groups.value) m[g.id] = g.name;
  return m;
});
function groupName(record) {
  if (record.groupId == null) return '未分组';
  return groupById.value[record.groupId] ?? `分组 #${record.groupId}`;
}
async function loadGroups() {
  groupLoading.value = true;
  try {
    const r = await fetchCollectGroups();
    groups.value = r?.groups ?? [];
  } catch (e) {
    groups.value = [];
    message.error('分组加载失败：' + e.message);
  } finally {
    groupLoading.value = false;
  }
}

/* ── 店铺（预发布店铺 = 既有 mall_id 列；名字来自 /api/session）──── */
const malls = ref([]);
const mallLoading = ref(false);
const mallError = ref('');
const mallOptions = computed(() =>
  malls.value.map((m) => ({ label: `${m.mallName || '(未命名店铺)'} · ${m.mallId}`, value: m.mallId })),
);
const mallById = computed(() => {
  const m = {};
  for (const x of malls.value) m[x.mallId] = x.mallName || '';
  return m;
});
function mallName(mallId) {
  const n = mallById.value[mallId];
  return n ? `${n}（${mallId}）` : String(mallId);
}
async function loadMalls() {
  if (malls.value.length) return;
  mallLoading.value = true;
  try {
    const s = await fetchSession();
    malls.value = (s?.malls ?? []).map((m) => ({ mallId: m.mallId, mallName: m.mallName }));
    mallError.value = malls.value.length ? '' : '店铺列表为空（会话未返回任何店铺）';
  } catch (e) {
    malls.value = [];
    mallError.value = '店铺列表不可用（未登录 / 会话失效；后端 500 响应不带 CORS 头时浏览器只能看到 Network Error）：' + e.message;
  } finally {
    mallLoading.value = false;
  }
}

/* ── 多选 ─────────────────────────────────────────────────── */
const selectedIds = ref([]);
const selectedRows = computed(() => items.value.filter((x) => selectedIds.value.includes(x.goodsId)));
const rowSelection = computed(() => ({
  selectedRowKeys: selectedIds.value,
  onChange: (keys) => { selectedIds.value = keys; },
}));

const columns = [
  {
    title: '序号',
    dataIndex: 'seq',
    key: 'seq',
    width: 90,
    // 本机行号，不是 Temu 的东西 —— 表头 hover 说明，免得被当成平台 ID
    customHeaderCell: () => ({ title: '本机库内行号（rowid）：只在这台机器上有意义，与 Temu 无关' }),
  },
  { title: 'ID', dataIndex: 'goodsId', key: 'goodsId', width: 150 },
  { title: '商品信息', key: 'goods', width: 380 },
  { title: '侵权状态', key: 'infringement', width: 110 },
  { title: '销量', dataIndex: 'sales', key: 'sales', width: 90 },
  { title: '预发布店铺', key: 'mall', width: 200 },
  { title: '商品模板', key: 'template', width: 110 },
  { title: '采集时间', dataIndex: 'firstSeen', key: 'firstSeen', width: 150 },
  { title: '操作', key: 'action', width: 250, fixed: 'right' },
];

/* ── 列设置（工具栏右侧 ⚙）：真做列显隐 + 存浏览器本地 ─────────────────
 * 竞品工具栏右侧是一组图标（↻ T ⚙ ⛶），其中只有这个是真有用的功能 ——
 * 按列勾选显示/隐藏。持久化口径照「标题参数模板」那一套（localStorage，浏览器
 * 本地，不写后端、不随账号同步，UI 里写明），不新造机制。
 * 「商品信息」「操作」不给关：关掉表格就没法看了/没地方点操作。
 */
const COLUMN_TOGGLE_KEY = 'temu.collect.hiddenColumns.v1';
/** 可切换的列（key 与上面 columns 一一对应；没列进这里的（商品信息/操作）就是锁定的）*/
const COLUMN_TOGGLES = [
  { key: 'seq', label: '序号' },
  { key: 'goodsId', label: 'ID' },
  { key: 'infringement', label: '侵权状态' },
  { key: 'sales', label: '销量' },
  { key: 'mall', label: '预发布店铺' },
  { key: 'template', label: '商品模板' },
  { key: 'firstSeen', label: '采集时间' },
];

/** 读本地配置：坏数据 / 无痕模式 / JSON 不合法 → 一律当「全显示」，不抛、不阻断页面 */
function loadHiddenCols() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLUMN_TOGGLE_KEY) ?? '[]');
    // 白名单过滤：只认当前存在的列 key（列改名/删列后，旧配置不会导致某列永久消失）
    return Array.isArray(raw) ? raw.filter((k) => COLUMN_TOGGLES.some((c) => c.key === k)) : [];
  } catch {
    return [];
  }
}

const hiddenCols = ref(loadHiddenCols());

function setHiddenCols(keys) {
  hiddenCols.value = keys;
  try {
    localStorage.setItem(COLUMN_TOGGLE_KEY, JSON.stringify(keys));
  } catch {
    // 存不进去（无痕 / 配额满）就只影响本次会话：不报错、不丢页面
  }
}

/** 当前打勾的列（= 可切换列 减 被关掉的）*/
const checkedColKeys = computed(() => COLUMN_TOGGLES.map((c) => c.key).filter((k) => !hiddenCols.value.includes(k)));

/** 实际渲染的列 */
const visibleColumns = computed(() => columns.filter((c) => !hiddenCols.value.includes(c.key)));

/* ── 发布状态（**合并态**：唯一优先级实现在后端 W2；本页只消费，绝不重算）──────
 * 三种取数出口（全部只读、全在既有 X-API-Token + 127.0.0.1 + CORS 白名单 链内）：
 *   ① `GET /api/collect`             —— 每行多带一个 W2 新增字段 `publishState`（**已合并**的单行态）
 *   ② `GET /api/collect/publish-states` —— 批量读合并态（states/counts/priority）；页签分类的唯一依据
 *   ③ `GET /api/collect/export`      —— 只借它拿「当前筛选条件下全部 goodsId」（CSV 首列）
 * 页签为什么在前端分类：后端 `/api/collect` 无发布状态筛选参数，而页签计数必须是
 *   精确的；所以本页先取「筛选后的 id 全集」，再用后端给的合并态分类后**本地分页** ——
 *   分类用的 state 字字来自后端，前端只有一条「id → state」的映射，没有第二套优先级。
 */

/** 与后端白名单一致：采集商品发布任务 id */
const PUBLISH_TASK_TYPE = 'publishFromCollect';

/** 合并态映射：goodsId → 后端合并后的条目（state/origin/confirmed/canUnconfirm/…） */
const publishStates = ref({});
/** 后端返回的优先级字面量（回显用；证明前端没有自造优先级） */
const publishPriority = ref([]);
/** 后端全量合并态计数（**未叠加**当前搜索条件，仅作参照；页签计数用本地索引的精确值） */
const publishCounts = ref(null);

const publishing = ref(false);
const publishDryRun = ref(true);
const publishConfirm = ref('');
/** 发布方式：'draft' 只存草稿（默认）/ 'publish' 存草稿后正式上架。每次打开弹窗都重置回 draft，避免误上架 */
const publishMode = ref('draft');
const publishOpen = ref(false);
/** 发布目标行（整行：goodsId + 该行 ref_template_id，后者作逐项模板） */
const publishTargets = ref([]);
/** 发布计划：逐项模板取自各行 ref_template_id（不再有全局「模板商品 SPU」输入框） */
const publishPlan = computed(() => buildPublishPlan(publishTargets.value));
const publishMissing = computed(() => publishPlan.value.missing);
const publishSummary = computed(() => publishPlan.value.summary);

/** 合并态标签文案（published ＝ 人工确认/导入种子；drafted ＝ 草稿已建，非真发布） */
const PUBLISH_TAG = {
  published: { color: 'green', text: '已发布' },
  failed: { color: 'red', text: '发布失败' },
  drafted: { color: 'green', text: '已建草稿（draft，待人类授权真发布）' },
  dry_run: { color: 'blue', text: '已演练' },
  skipped: { color: 'orange', text: '已跳过' },
  pending: { color: 'default', text: '待发布' },
};

/** 合并优先级文案（后端给了就用后端的，没拿到就显示已知顺序，不留空） */
const MERGE_PRIORITY_TEXT = computed(() =>
  (publishPriority.value.length ? publishPriority.value : ['confirm', 'task_log', 'imported', 'pending']).join(' → '),
);

/** 单行合并态：优先后端随 `/api/collect` 返回的 `publishState`（W2），其次批量读出口，最后「待发布」 */
function publishState(record) {
  return record?.publishState
    ?? publishStates.value[String(record?.goodsId)]
    ?? { state: 'pending', origin: 'none' };
}
function publishStateKey(record) {
  return publishState(record).state ?? 'pending';
}
function publishTagColor(state) {
  return (PUBLISH_TAG[state] ?? PUBLISH_TAG.pending).color;
}
function publishTagText(state) {
  return (PUBLISH_TAG[state] ?? PUBLISH_TAG.pending).text;
}
function isPublished(record) {
  return publishStateKey(record) === 'published';
}
function canUnconfirmRow(record) {
  return !!publishState(record).canUnconfirm;
}

/** 行内状态标签的 tooltip：逐项说明「这个态从哪来」，避免读到合并结果却不知依据 */
const PUBLISH_ORIGIN_TEXT = {
  confirm: '人工确认态（source=confirm：人在平台真发布后回工具确认）',
  task_log: 'task_log 派生态（自动路径的逐条事实）',
  imported: '导入种子态（W3 从竞品「已发布 / 发布失败」页签迁移，source=imported）',
  none: '无任何记录 → 待发布',
};
function publishStateTip(record) {
  const e = publishState(record);
  const lines = [`合并态：${publishTagText(e.state)}（优先级层：${PUBLISH_ORIGIN_TEXT[e.origin] ?? e.origin}）`];
  if (e.confirmed) lines.push('已人工确认：不会被 task_log 派生态覆盖，只能由人显式「撤销已发布」');
  if (e.logState && e.origin !== 'task_log') {
    lines.push(`同 id 的 task_log 派生态：${e.logState}${e.dryRun ? '（演练）' : ''}${e.ok ? '' : '（失败）'}`);
  }
  if (e.message) lines.push(`日志原文：${e.message}`);
  if (e.temuProductId) lines.push(`Temu 商品 ID：${e.temuProductId}`);
  if (e.mallId) lines.push(`店铺：${e.mallId}`);
  if (e.note) lines.push(`备注：${e.note}`);
  if (e.at) lines.push(`时间：${fmtTime(e.at)}`);
  return lines.join('\n');
}

/** 批量读合并态（写操作后 / 页签切换 / 任务启动后重拉）。
 *  · 变了 ⇒ 「筛选条件下的 id → 合并态」索引失效，需要重新分类（否则页签归属会漂） */
async function loadPublishStates() {
  try {
    const r = await fetchCollectPublishStates({});
    const next = r?.states ?? {};
    const sig = statesSignature(next);
    if (publishStatesSig && sig !== publishStatesSig) invalidateStatusIndex();
    publishStates.value = next;
    publishStatesSig = sig;
    publishPriority.value = r?.priority ?? [];
    publishCounts.value = r?.counts ?? null;
    return r;
  } catch (e) {
    message.error('合并态加载失败：' + e.message, 8);
    return null;
  }
}
/** 状态集签名（只比态字符串与条数，用于「是否需重建索引」；不用于展示） */
let publishStatesSig = '';
/** 列表加载的竞态守卫（见 src/utils/latest.js）*/
const loadGuard = createLatestGuard();
/** 发布后延迟刷新的定时器句柄（卸载时要清，否则会在已卸载组件上回写状态）*/
let statusRefreshTimer = null;
function statesSignature(map) {
  const ids = Object.keys(map).sort();
  return ids.length + '|' + ids.map((id) => map[id]?.state ?? '').join('').length + '|'
    + ids.filter((id) => map[id]?.state !== 'published').length;
}

/** 发布任务落地后刷新：合并态变了就重建索引（否则页签归属/计数会停在旧值） */
async function refreshStatusAfterTask() {
  await loadPublishStates();
  invalidateStatusIndex();
  await loadData();
}

/* ── 状态页签（竞品形态：全部 / 待发布 / <成功态> / 发布失败）────────────────
 * 口径（诚实版 + 修订后的 D3）：
 *   · 「已发布」＝合并态 `published`：**人工确认**（source=confirm）或 W3 从竞品「已发布」页签迁移的
 *     导入种子（source=imported）。自动路径（任务引擎 / 采集 / 发布任务）写不出这个态。
 *   · 「已建草稿」保持 draft-only 原义（draft 已建 ≠ 平台真发布），文案一字不改。
 *   · 「待发布」＝合并态 pending（三者皆无）。「已演练 / 已跳过」仍归入待发布（都没写平台）。
 * 页签顺序：全部 / 待发布 / 已发布 / 已建草稿 / 发布失败
 *   —— 竞品把「待发布 / 已发布 / 发布失败」三态并列，本工具保留既有的「已建草稿」，
 *   把「已发布」插在「待发布」之后（真发布态与待发布态相邻，便于对比「草稿 ≠ 已发布」）。
 */
const STATUS_TABS = [
  { key: 'all', label: '全部', tip: '全部采集商品（服务端分页，走「排序」项）' },
  {
    key: 'pending',
    label: '待发布',
    tip: '合并态 = pending：无人工确认、无 task_log 记录、无导入种子（含「已演练」「已跳过」——它们都没写平台）',
  },
  {
    key: 'published',
    label: '已发布',
    tip: '合并态 = published：人工确认（source=confirm，人在平台真发布后回工具标记）或 W3 从竞品「已发布」页签迁移的导入种子（source=imported）',
  },
  {
    key: 'drafted',
    label: '已建草稿',
    tip: '本工具只到草稿（draft-only）：此页签 = 已建草稿，不等于平台真发布（真发布需人类授权）',
  },
  { key: 'failed', label: '发布失败', tip: '合并态 = failed（task_log 显式失败，或 W3 迁移的失败种子）' },
];
/* 默认页签：用户裁定 = 「待发布」——进页面/刷新直接看待处理的那一批。 */
const activeTab = ref('pending');

/** 页签标签（带当前筛选条件下的精确合并态计数；未取到时只显示名字，不编数字） */
function tabLabel(t) {
  const n = statusIndex.value?.counts?.[t.key];
  return n == null ? t.label : `${t.label}（${n}）`;
}

/** 表格空态文案（诚实：区分「全部」与状态页签，带当前页签的合并态计数） */
const emptyText = computed(() => {
  if (activeTab.value === 'all') return '没有匹配的采集商品（当前筛选条件下 0 条）';
  const t = STATUS_TABS.find((x) => x.key === activeTab.value);
  const n = statusIndex.value?.counts?.[activeTab.value];
  return `「${t?.label ?? activeTab.value}」当前无数据（合并态计数 ${n == null ? '未取到' : n}）`;
});

/** 采集插件安装引导弹窗（页签区右侧入口）*/
const pluginOpen = ref(false);

/** 表格右上「刷新」：与切页签同一条路径（合并态先刷，再按合并态取数），但不重置页码 */
function handleRefresh() {
  loadPublishStates().finally(loadData);
}

function onTabChange(key) {
  activeTab.value = key;
  pagination.page = 1;
  // 合并态先刷新（写操作 / 任务可能已改），再按合并态取数
  loadPublishStates().finally(loadData);
}

/* ── 发布状态索引（筛选后的 id 全集 × 后端合并态 → 每个页签的 id 列表与精确计数）──
 * 为什么需要它：后端列表路由没有发布状态筛选参数，而「已发布」页签一上线就有 24131 条
 *   （W3 导入种子）—— 原来那套「先拉齐当前筛选条件全部结果再本地过滤」的做法有 2000 条上限，
 *   会把页签显示成近乎空（且计数错误）。这里改为：只取 id 全集（导出首列）+ 后端合并态，
 *   分类后的 id 列表本地分页、按 id 取行（`goodsIds` 白名单单次 ≤100 行，实测毫秒级）。
 */
const statusIndex = ref(null);      // {key, idsByTab, counts, filteredTotal}
const statusIndexLoading = ref(false);
const statusIndexError = ref('');
/** 待发布行的载入上限（待发布是「补集」，必须取行才能按采集时间排序；真实库 312 条） */
const PENDING_FETCH_MAX = 1000;
const pendingRows = ref(null);
const pendingTruncated = computed(() =>
  (statusIndex.value?.counts?.pending ?? 0) > (pendingRows.value?.length ?? 0) && pendingRows.value != null,
);

function invalidateStatusIndex() {
  statusIndex.value = null;
  pendingRows.value = null;
  statusIndexError.value = '';
}

/** 只取导出 CSV 的第 1 列（goodsId）：列序固定且首列为纯数字（公式注入前缀不会命中它） */
function parseExportIds(csv) {
  const out = [];
  const lines = String(csv ?? '').split('\n');
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const comma = line.indexOf(',');
    const id = (comma < 0 ? line : line.slice(0, comma)).trim();
    if (id) out.push(id);
  }
  return out;
}

/** 建索引：① 取筛选后的 id 全集 → ② 按**后端**合并态分类 → ③ 算每个页签的精确计数 */
async function buildStatusIndex() {
  const key = JSON.stringify(buildParams());
  if (statusIndex.value?.key === key) return statusIndex.value;
  statusIndexLoading.value = true;
  statusIndexError.value = '';
  try {
    // 导出走的是服务端同一份筛选解析（collectFiltersFromQuery）；sort 固定 sales_desc
    //   —— 这里只需要 id 集合，排序无关；sales_desc 有 idx_sales 撑，实测 1.4s（newest 要 84s）。
    const exp = await fetchExport({ ...buildParams(), sort: 'sales_desc' });
    const filteredIds = parseExportIds(exp?.csv ?? '');
    const allowed = new Set(filteredIds);
    const idsByTab = { pending: [], published: [], failed: [], drafted: [], dry_run: [], skipped: [] };
    // 分类顺序：按合并态时间倒序（新确认的排最前），与后端记录序一致；`??=` 只兜底未知态
    const ordered = Object.entries(publishStates.value)
      .filter(([id]) => allowed.has(id))
      .sort((a, b) => String(b[1]?.at ?? '').localeCompare(String(a[1]?.at ?? ''))
        || String(b[0]).localeCompare(String(a[0])));
    const covered = new Set();
    for (const [id, e] of ordered) {
      const s = e?.state ?? 'pending';
      (idsByTab[s] ??= []).push(id);
      covered.add(id);
    }
    // 待发布 = 筛选后 id 全集 ∖ 有任何合并态记录的 id（与后端优先级第 4 层同义）
    idsByTab.pending = filteredIds.filter((id) => !covered.has(id));
    const counts = {};
    for (const k of Object.keys(idsByTab)) counts[k] = idsByTab[k].length;
    counts.all = filteredIds.length;
    const idx = { key, idsByTab, counts, filteredTotal: filteredIds.length };
    statusIndex.value = idx;
    return idx;
  } catch (e) {
    statusIndexError.value = e.message;
    throw e;
  } finally {
    statusIndexLoading.value = false;
  }
}

/** 单行合并态变化后就地改索引（免一次全量导出）；分成两半：移除 + 插入 */
function reindexGoodsId(goodsId) {
  const idx = statusIndex.value;
  if (!idx) return;
  const id = String(goodsId);
  const next = publishStates.value[id]?.state ?? 'pending';
  let removed = false;
  for (const k of Object.keys(idx.idsByTab)) {
    const i = idx.idsByTab[k].indexOf(id);
    if (i >= 0) { idx.idsByTab[k].splice(i, 1); removed = true; }
  }
  if (!removed) return; // 该行不在当前筛选结果里（不该发生；宁可不改也不编）
  (idx.idsByTab[next] ??= []).unshift(id);
  for (const k of Object.keys(idx.idsByTab)) idx.counts[k] = idx.idsByTab[k].length;
  pendingRows.value = null; // 待发布行集变了，下次按新 id 列表重取
}

/** 按 id 列表取整行（`goodsIds` 白名单）；行序按传入 id 序对齐（服务端序可能不同） */
async function fetchRowsByIds(ids) {
  if (!ids.length) return [];
  const r = await fetchCollectedGoods({ ...buildParams(), goodsIds: ids.join(','), page: 1, size: 100 });
  const byId = new Map((r.items ?? []).map((it) => [String(it.goodsId), it]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

/** 待发布行（补集：无合并态记录 → 拿不到「记录时间」排序键，改按采集时间倒序）；带上限，不静默截断 */
async function loadPendingRows(idx) {
  if (pendingRows.value) return pendingRows.value;
  const ids = (idx.idsByTab.pending ?? []).slice(0, PENDING_FETCH_MAX);
  const rows = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    for (let page = 1; page <= 20; page++) {
      const r = await fetchCollectedGoods({ ...buildParams(), goodsIds: chunk.join(','), page, size: 100 });
      const batch = r.items ?? [];
      rows.push(...batch);
      if (batch.length < 100) break;
    }
  }
  rows.sort((a, b) => String(b.firstSeen ?? '').localeCompare(String(a.firstSeen ?? ''))
    || String(b.goodsId).localeCompare(String(a.goodsId)));
  pendingRows.value = rows;
  return rows;
}

async function loadData() {
  // 竞态守卫：连续切页签 / 刷新 + 翻页时，**旧响应不许覆盖新选择**（否则会出现
  // 「页签显示 A、表格内容是 B」，而且先完成者会把 loading 提前解除）。
  const seq = loadGuard.begin();
  loading.value = true;
  try {
    if (activeTab.value === 'all') {
      const r = await fetchCollectedGoods(buildParams({ page: pagination.page, size: pagination.size }));
      if (!loadGuard.isLatest(seq)) return;
      items.value = r.items ?? [];
      total.value = r.total ?? 0;
    } else {
      const idx = await buildStatusIndex();
      if (!loadGuard.isLatest(seq)) return;
      const start = (pagination.page - 1) * pagination.size;
      if (activeTab.value === 'pending') {
        const rows = await loadPendingRows(idx);
        if (!loadGuard.isLatest(seq)) return;
        items.value = rows.slice(start, start + pagination.size);
        // 行数 = 实际载入数（上限截断时页签计数仍是合并态真值，见页头上限提示），分页与行集一致
        total.value = rows.length;
      } else {
        const ids = idx.idsByTab[activeTab.value] ?? [];
        total.value = ids.length;
        const rows = await fetchRowsByIds(ids.slice(start, start + pagination.size));
        if (!loadGuard.isLatest(seq)) return;
        items.value = rows;
      }
    }
    selectedIds.value = [];
  } catch (e) {
    if (!loadGuard.isLatest(seq)) return; // 旧的失败也不许盖掉新请求的结果
    message.error('加载失败: ' + e.message, 8);
    items.value = [];
    total.value = 0;
  } finally {
    if (loadGuard.isLatest(seq)) loading.value = false;
  }
}

function handleSearch() {
  if (filters.goodsId && filters.sourceId) {
    message.warning('ID 与来源ID 在本库同源（都是 goods_id），两格同时填写时以「ID」为准');
  }
  pagination.page = 1;
  invalidateAllRows();
  loadData();
}

function handleReset() {
  filters.goodsId = '';
  filters.sourceId = '';
  filters.q = '';
  filters.extcode = '';
  filters.groupId = undefined;
  filters.infringement = undefined;
  filters.firstSeen = [];
  filters.keyword = undefined;
  filters.minPrice = null;
  filters.maxPrice = null;
  filters.minSales = null;
  filters.sort = 'newest';
  pagination.page = 1;
  invalidateAllRows();
  loadData();
}

/* ── 时间 / 价格格式化 ───────────────────────────────────── */
function fmtTime(v) {
  if (!v) return '-';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** 价格格式：Temu 存的是分 */
function fmtPrice(v) {
  if (v == null || v === '') return '-';
  const n = Number(v);
  if (Number.isNaN(n)) return '-';
  return '$' + (n / 100).toFixed(2);
}

/* ── 行内写操作成功后：用接口回的整行就地替换（不二次拉列表）── */
function patchRow(row) {
  if (!row) return;
  const i = items.value.findIndex((x) => x.goodsId === row.goodsId);
  if (i >= 0) items.value[i] = { ...items.value[i], ...row };
  // 待发布页签的行集是预先取回的，同步替换，避免翻页后看到旧值（它不参与页签分类，故不必重分类）
  const pr = pendingRows.value;
  if (Array.isArray(pr)) {
    const j = pr.findIndex((x) => x.goodsId === row.goodsId);
    if (j >= 0) pr[j] = { ...pr[j], ...row };
  }
}
/** 行集合变了（删除 / 导入 / 批量改分组）→ 丢掉状态索引与待发布行集，下次重拉 */
function invalidateAllRows() {
  invalidateStatusIndex();
}
/** 逐行调用同一个行级接口，按「成功 n / 失败 m」如实回报（失败附首条原因） */
async function runPerRow(ids, fn) {
  let ok = 0;
  const errs = [];
  for (const id of ids) {
    try {
      const r = await fn(id);
      patchRow(r?.row);
      ok++;
    } catch (e) {
      errs.push(`${id}: ${e.message}`);
    }
  }
  return { ok, errors: errs };
}
function reportPerRow(label, r, total) {
  if (!r.errors.length) {
    message.success(`${label}成功 ${r.ok}/${total} 行`);
  } else if (r.ok === 0) {
    message.error(`${label}全部失败（${total} 行）：${r.errors[0]}`, 8);
  } else {
    message.warning(`${label}成功 ${r.ok}/${total} 行，失败 ${r.errors.length} 行：${r.errors[0]}`, 8);
  }
}

/* ── 弹窗：行内编辑 ─────────────────────────────────────── */
const editOpen = ref(false);
const batchEditOpen = ref(false);
const batchEditCategory = ref('title'); // 类目导航当前页签：'title'（商品标题）| 'legacy'（降级保留）
const editTarget = ref(null);
const editForm = reactive({ title: '', enTitle: '', priceYuan: null, sales: null, tags: '', keyword: '' });
const editOrig = ref(null);
const batchEditKeys = ref([]);
const batchEditOptions = [
  { label: '标题', value: 'title' },
  { label: '英文标题', value: 'en_title' },
  { label: '价格', value: 'price' },
  { label: '销量', value: 'sales' },
  { label: '标签', value: 'tags' },
  { label: '关键词', value: 'keyword' },
];

function loadEditForm(record) {
  editForm.title = record.title ?? '';
  editForm.enTitle = record.enTitle ?? '';
  editForm.priceYuan = record.price == null ? null : Number(record.price) / 100;
  editForm.sales = record.sales ?? null;
  editForm.tags = (record.tags ?? []).join(', ');
  editForm.keyword = record.keyword ?? '';
}

function openEditModal(record) {
  editTarget.value = record;
  editOrig.value = record;
  loadEditForm(record);
  editOpen.value = true;
}

/** 由表单 + 字段清单拼白名单 body（price 元 → 分） */
function pickEditFields(keys) {
  const out = {};
  if (keys.includes('title')) out.title = editForm.title ?? '';
  if (keys.includes('en_title')) out.en_title = editForm.enTitle ?? '';
  if (keys.includes('price')) {
    out.price = editForm.priceYuan == null || editForm.priceYuan === ''
      ? null
      : Math.round(Number(editForm.priceYuan) * 100);
  }
  if (keys.includes('sales')) {
    out.sales = editForm.sales == null || editForm.sales === '' ? null : Number(editForm.sales);
  }
  if (keys.includes('tags')) {
    out.tags = String(editForm.tags ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (keys.includes('keyword')) out.keyword = editForm.keyword ?? '';
  return out;
}

async function submitEdit() {
  const rec = editTarget.value;
  if (!rec) return;
  const fields = {};
  const orig = editOrig.value ?? {};
  const next = pickEditFields(['title', 'en_title', 'price', 'sales', 'tags', 'keyword']);
  if (next.title !== (orig.title ?? '')) fields.title = next.title;
  if (next.en_title !== (orig.enTitle ?? '')) fields.en_title = next.en_title;
  const origPrice = orig.price == null ? null : Number(orig.price);
  if (next.price !== origPrice) fields.price = next.price;
  if (next.sales !== (orig.sales ?? null)) fields.sales = next.sales;
  const origTags = JSON.stringify(orig.tags ?? []);
  if (JSON.stringify(next.tags) !== origTags) fields.tags = next.tags;
  if (next.keyword !== (orig.keyword ?? '')) fields.keyword = next.keyword;
  if (!Object.keys(fields).length) {
    message.info('没有修改');
    editOpen.value = false;
    return;
  }
  saving.value = true;
  try {
    const r = await editCollectedFields(rec.goodsId, fields);
    patchRow(r?.row);
    message.success(`已保存 ${Object.keys(fields).join(' / ')}`);
    editOpen.value = false;
  } catch (e) {
    message.error('保存失败：' + e.message, 8);
  } finally {
    saving.value = false;
  }
}

/* ══ 弹窗：批量编辑（W7 重做）═════════════════════════════════════════════
 * 用户裁定：对齐竞品「类目导航 + 标题文本运算 + 逐行 before/after 预览」，
 *   首版**不做 AI**（标题英译 / AI生成标题 → 标「待接入」并给原因），先把「商品标题」做透。
 *
 * 运算顺序（固定且唯一实现 = applyTitleParams；顺序一变，删词/替换/前后缀/截断的结果就会变形）：
 *   ① 删除屏蔽词 → ② 替换 X→Y → ③ 加前缀 → ④ 加后缀 → ⑤ 超长截断
 *
 * 截断语义（keepSide，仅在勾选⑤时生效）：
 *   · head「保留最前面的字符」= out.slice(0, 500)：从左边保留前 500，丢掉尾部（超长时后缀会被丢掉）
 *   · tail「保留最后面的字符」= out.slice(-500)：从右边保留后 500，丢掉头部（超长时前缀会被丢掉）
 *   长度单位与后端一致：JS String.length（UTF-16 码元），后端同样用 `raw.length > max`；
 *   不勾选⑤且结果超长时不偷偷改：预览表红字提示 + 写入会被后端整条拒绝（按行列错，非静默）。
 *
 * 写入：逐行 `POST /api/collect/goods/:goodsId/edit`（白名单 title / en_title，max 500），
 *   只提交**有变化**的行；失败按行列在弹窗内清单里，不打断其它行。不新增后端路由。
 *
 * 保存参数模板：存浏览器 localStorage（key = TITLE_TPL_KEY），UI 已写明其限制（不动后端）。
 * ═══════════════════════════════════════════════════════════════════════ */
const BATCH_EDIT_MAX_LENGTH = 500; // = 后端 EDITABLE_GOODS_FIELDS.title/en_title 的 max
const BATCH_EDIT_PREVIEW_MAX_ROWS = 50; // 预览表 / 单次应用的行数上限（防大表拖死浏览器）
const TITLE_TPL_KEY = 'temu.collect.batchEditTitleTemplates.v1';
const AI_PENDING_REASON =
  '待接入 —— 用户裁定首版不做 AI：本弹窗没有接入任何模型通道（server/ai-judge.mjs 存在但未接入此处），'
  + '不英译、不生成标题，也不伪造结果；本轮只做本地文本运算。';

/** 左侧类目导航。enabled=false 的项**只提示不做**（点后弹提示，不切页签、不产生任何数据）。 */
const BATCH_EDIT_CATEGORIES = [
  { group: '基础信息' },
  { key: 'title', label: '商品标题', enabled: true },
  {
    key: 'extcode',
    label: '主货号',
    enabled: false,
    reason: '主货号在采集详情 JSON（detail_json）里，不在行级编辑白名单（title / en_title / price / sales / tags / keyword），'
      + '本工具也没有「货号列」写入口；本轮不新增后端路由 → 待接入。',
  },
  {
    key: 'sku',
    label: 'SKU货号',
    enabled: false,
    reason: 'SKU 货号同样只在 detail_json（SKU 规格）里，不在行级编辑白名单，且本工具不解析 SKU 行；本轮不新增后端路由 → 待接入。',
  },
  { group: '产品图片' },
  {
    key: 'carousel',
    label: '轮播图',
    enabled: true,
  },
  {
    key: 'preview',
    label: '预览图',
    enabled: false,
    reason: '同上：**看**走列表页的只读轮播图弹窗（列里只显示首图 collected_goods.image）；'
      + '**换成别的图**待接入 —— 无上传/素材化入口，image 也不在可编辑白名单。',
  },
  { group: '白名单字段（降级保留）' },
  { key: 'legacy', label: '价格・销量・标签・关键词', enabled: true },
];

function notifyPending(item) {
  message.info(`${item.label}：${item.reason}`, 8);
}

/** 标题参数（中文参数 → title；英文参数 → en_title，两组结构相同） */
function emptyTitleParams() {
  return {
    blockedWords: '', // ① 删除屏蔽词（英文/中文逗号分隔）
    findText: '', // ② 替换 X
    replaceText: '', // ② 替换为 Y
    prefix: '', // ③ 加前缀
    suffix: '', // ④ 加后缀
    truncate: true, // ⑤ 超长截断（默认勾选）
    maxLen: BATCH_EDIT_MAX_LENGTH, // ⑤ 最大字符数（可改小；硬上限 500 = 后端白名单 max，不允许放大）
    keepSide: 'head', // ⑤ 保留最前面的字符 | 保留最后面的字符
  };
}
const zhTitleParams = reactive(emptyTitleParams());
const enTitleParams = reactive(emptyTitleParams());
const titleParamTab = ref('zh'); // 中文参数 / 英文参数
const activeTitleParams = computed(() => (titleParamTab.value === 'zh' ? zhTitleParams : enTitleParams));
const activeTitleField = computed(() => (titleParamTab.value === 'zh' ? 'title' : 'enTitle'));

function splitBlockedWords(raw) {
  return String(raw ?? '')
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** ⑤ 允许的最大字符数：用户可改小，但**硬上限 500**（= 后端白名单 max，不允许放大导致必然被拒） */
function effectiveMaxLen(params) {
  const n = Number(params.maxLen);
  if (!Number.isFinite(n) || n <= 0) return BATCH_EDIT_MAX_LENGTH;
  return Math.min(Math.floor(n), BATCH_EDIT_MAX_LENGTH);
}

/**
 * 参数设置 → 文本结果（顺序固定，见文件头注释）。
 * @param {string} source 原始文本（title 或 en_title）
 * @param {ReturnType<typeof emptyTitleParams>} params
 * @returns {string}
 */
function applyTitleParams(source, params) {
  let out = String(source ?? '');
  // ① 删除屏蔽词：每个词的全部出现都删掉
  for (const w of splitBlockedWords(params.blockedWords)) out = out.split(w).join('');
  // ② 替换：按字面全部替换（不走正则，X 里的 . * [ 等字符按字面处理）
  if (params.findText) out = out.split(params.findText).join(params.replaceText ?? '');
  // ③ 加前缀
  if (params.prefix) out = params.prefix + out;
  // ④ 加后缀
  if (params.suffix) out = out + params.suffix;
  // ⑤ 超长截断（按 effectiveMaxLen：用户可改小，硬上限 500 = 后端 max）
  const limit = effectiveMaxLen(params);
  if (params.truncate && out.length > limit) {
    out = params.keepSide === 'tail' ? out.slice(-limit) : out.slice(0, limit);
  }
  return out;
}

/* ── 轮播图查看（只读）───────────────────────────────────────
 * 商品页早有「全量轮播图」，采集页此前**没有入口** —— 列表列里只有**首图**
 * （`collected_goods.image`），而轮播图存在 `detail_json.carousel.bannerList` 里，
 * 得现拉详情才拿得到；因此这里只给「点开看」，不在列里塞张数（那得把 25k 行 detail_json 全解析一遍）。
 * **纯只读**：不碰 image 列的后端白名单 —— 改图仍是待接入，跟「看图」是两件事。
 * 结构 / 类名与 `views/temu/products.vue` 的轮播图弹窗一致。
 */
const galleryOpen = ref(false);
const galleryLoading = ref(false);
const galleryImages = ref([]);
const galleryTitle = ref('');
const galleryMeta = reactive({ goodsId: '', fetchStatus: '', detailBytes: 0 });

async function openBanners(record) {
  galleryOpen.value = true;
  galleryLoading.value = true;
  galleryTitle.value = `采集商品轮播图 · ${record.goodsId}`;
  galleryImages.value = [];
  galleryMeta.goodsId = record.goodsId;
  galleryMeta.fetchStatus = '';
  galleryMeta.detailBytes = 0;
  try {
    const d = await fetchCollectDetail(record.goodsId);
    // ⚠ 轮播图在**第二层** detail 里（外层只有 goodsId / fetchStatus / detailBytes）
    const banners = d?.detail?.carousel?.bannerList ?? [];
    galleryImages.value = [...new Set(banners.map((b) => b.url).filter(Boolean))];
    galleryMeta.fetchStatus = d?.fetchStatus ?? '';
    galleryMeta.detailBytes = d?.detailBytes ?? 0;
  } catch (e) {
    message.error('轮播图加载失败：' + e.message);
  } finally {
    galleryLoading.value = false;
  }
}

async function copyAllGallery() {
  try {
    await navigator.clipboard.writeText(galleryImages.value.join('\n'));
    message.success(`${galleryImages.value.length} 条 URL 已复制`);
  } catch {
    message.error('复制失败（浏览器未授予剪贴板权限）');
  }
}

/* ── 预览表状态 ─────────────────────────────────────────── */
const previewRows = ref([]); // [{ goodsId, image, title:{before,after,manual}, enTitle:{before,after,manual} }]
const previewIncluded = ref([]); // 参与本次应用的行（= 预览表勾选框）
const paramsDirty = ref(false); // 参数改过但没点「预览」
const applyResults = ref([]); // 逐行结果（成功/失败/跳过），失败时弹窗不关、清单可见
const overPreviewLimit = computed(() => selectedIds.value.length > BATCH_EDIT_PREVIEW_MAX_ROWS);
const previewColumns = [
  { title: '商品信息', key: 'goods', width: 160 },
  { title: '编辑前（只读）', key: 'before', width: 300 },
  { title: '编辑后（可手改，0/500）', key: 'after' },
];
const previewRowSelection = computed(() => ({
  selectedRowKeys: previewIncluded.value,
  onChange: (keys) => {
    previewIncluded.value = keys;
  },
}));
const applySummary = computed(() => ({
  ok: applyResults.value.filter((r) => r.ok && !r.skipped).length,
  fail: applyResults.value.filter((r) => !r.ok).length,
  skipped: applyResults.value.filter((r) => r.ok && r.skipped).length,
  excluded: applyResults.value.filter((r) => r.ok && r.excluded).length,
}));

// 参数一改就标「未预览」（不自动重算：预览表只在「预览 / 确定」时刷新，界面已写明）
watch([zhTitleParams, enTitleParams], () => {
  if (batchEditOpen.value) paramsDirty.value = true;
}, { deep: true });

const titleTplName = ref('');
const titleTplSelected = ref(undefined);
const titleTplList = ref([]);
const titleTplOptions = computed(() =>
  titleTplList.value.map((t) => ({ label: `${t.name}（${fmtTplTime(t.savedAt)}）`, value: t.id })),
);
function fmtTplTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '时间未知';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** 读本地模板（损坏就如实提示并当空表，不静默忽略 */
function readTitleTemplates() {
  try {
    const arr = JSON.parse(localStorage.getItem(TITLE_TPL_KEY) ?? '[]');
    if (!Array.isArray(arr)) return [];
    return arr.filter((t) => t && typeof t.id === 'string' && typeof t.name === 'string' && t.zh && t.en);
  } catch (e) {
    message.warning('浏览器本地参数模板读取失败（数据损坏，已当作空表）：' + e.message, 8);
    return [];
  }
}
function persistTitleTemplates(list) {
  try {
    localStorage.setItem(TITLE_TPL_KEY, JSON.stringify(list));
    return true;
  } catch (e) {
    message.error('参数模板保存失败（浏览器本地存储不可用，如无痕模式 / 已满）：' + e.message, 8);
    return false;
  }
}
function loadTitleTemplates() {
  titleTplList.value = readTitleTemplates();
}
function saveTitleTemplate() {
  const name = String(titleTplName.value ?? '').trim();
  if (!name) {
    message.warning('请先给参数模板起个名字');
    return;
  }
  if (name.length > 40) {
    message.warning('模板名太长（≤40 字）');
    return;
  }
  const snapshot = {
    name,
    zh: { ...zhTitleParams },
    en: { ...enTitleParams },
    savedAt: new Date().toISOString(),
  };
  const list = readTitleTemplates();
  const i = list.findIndex((t) => t.name === name);
  let id;
  if (i >= 0) {
    id = list[i].id;
    list[i] = { ...list[i], ...snapshot };
  } else {
    id = 'tpl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    list.push({ id, ...snapshot });
  }
  if (!persistTitleTemplates(list)) return;
  titleTplList.value = list;
  titleTplSelected.value = id;
  message.success(i >= 0 ? `已覆盖同名参数模板「${name}」（浏览器本地）` : `参数模板「${name}」已存到浏览器本地`);
}
function applyTitleTemplate() {
  const t = titleTplList.value.find((x) => x.id === titleTplSelected.value);
  if (!t) {
    message.warning('请先选择要应用的参数模板');
    return;
  }
  Object.assign(zhTitleParams, emptyTitleParams(), t.zh);
  Object.assign(enTitleParams, emptyTitleParams(), t.en);
  paramsDirty.value = true;
  message.success(`已应用参数模板「${t.name}」：点「预览」看逐行结果（未提交任何写入）`);
}
function deleteTitleTemplate() {
  const t = titleTplList.value.find((x) => x.id === titleTplSelected.value);
  if (!t) return;
  const list = readTitleTemplates().filter((x) => x.id !== t.id);
  if (!persistTitleTemplates(list)) return;
  titleTplList.value = list;
  titleTplSelected.value = undefined;
  message.success(`已删除浏览器本地参数模板「${t.name}」`);
}

/** 打开弹窗：按**当前参数**预填逐行结果（after = 参数结果；未点「预览」也能看到初始值） */
function openBatchEditModal() {
  if (!selectedIds.value.length) return;
  releaseCarouselUrls(); // 上一次如果停在轮播图页签，先把 objectURL 收干净
  batchEditKeys.value = [];
  loadEditForm({
    title: '', enTitle: '', price: null, sales: null, tags: [], keyword: '',
  });
  batchEditCategory.value = 'title';
  titleParamTab.value = 'zh';
  applyResults.value = [];
  buildPreviewRows();
  loadTitleTemplates();
  batchEditOpen.value = true;
  if (overPreviewLimit.value) {
    message.warning(`已选 ${selectedIds.value.length} 行，超过预览上限 ${BATCH_EDIT_PREVIEW_MAX_ROWS} 行：请分批处理（不会静默只处理前 50 行）`, 8);
  }
}

function closeBatchEditModal() {
  batchEditOpen.value = false;
  previewRows.value = [];
  previewIncluded.value = [];
  applyResults.value = [];
  batchEditKeys.value = [];
  paramsDirty.value = false;
  releaseCarouselUrls();
}

/** 用**当前勾选的列表行**快照建预览表（before 取自行数据，之后不再回读列表，避免写入后 before 被改写） */
function buildPreviewRows() {
  previewRows.value = [...selectedIds.value]
    .slice(0, BATCH_EDIT_PREVIEW_MAX_ROWS)
    .map((id) => {
      const rec = items.value.find((x) => x.goodsId === id) ?? {};
      const t = rec.title ?? '';
      const e = rec.enTitle ?? '';
      return {
        goodsId: id,
        image: rec.image ?? '',
        title: { before: t, after: applyTitleParams(t, zhTitleParams), manual: false },
        enTitle: { before: e, after: applyTitleParams(e, enTitleParams), manual: false },
      };
    });
  previewIncluded.value = previewRows.value.map((r) => r.goodsId);
  paramsDirty.value = false;
}

/** 「预览」= 只算不提交：按当前参数重算全部行（覆盖手改，界面已写明） */
function refreshPreview() {
  if (overPreviewLimit.value) {
    message.warning(`超过预览上限 ${BATCH_EDIT_PREVIEW_MAX_ROWS} 行，请分批处理`, 8);
    return;
  }
  let zhChanged = 0;
  let enChanged = 0;
  for (const r of previewRows.value) {
    r.title.after = applyTitleParams(r.title.before, zhTitleParams);
    r.title.manual = false;
    r.enTitle.after = applyTitleParams(r.enTitle.before, enTitleParams);
    r.enTitle.manual = false;
    if (r.title.after !== r.title.before) zhChanged++;
    if (r.enTitle.after !== r.enTitle.before) enChanged++;
  }
  paramsDirty.value = false;
  message.success(`预览已按固定顺序重算（未提交任何写入）：title 有变化 ${zhChanged} 行，en_title 有变化 ${enChanged} 行`);
}

/** 「确定」前先把未被手改的行按当前参数重算（手改行优先，不被覆盖） */
function recomputeUnmanual() {
  for (const r of previewRows.value) {
    if (!r.title.manual) r.title.after = applyTitleParams(r.title.before, zhTitleParams);
    if (!r.enTitle.manual) r.enTitle.after = applyTitleParams(r.enTitle.before, enTitleParams);
  }
}

function markManual(row, field) {
  row[field].manual = true;
}

/** 清空英文标题：**本地运算** —— 把参与行的 en_title 结果整体置空（不调模型），点「确定」才写入。
 *  与「手改」同一语义：点「预览」会按英文参数重算并覆盖它（按钮 title 里已写明）。 */
function clearEnTitleResult() {
  if (!previewRows.value.length) {
    message.warning('预览表为空：请先在列表里勾选商品再打开本弹窗');
    return;
  }
  let n = 0;
  for (const r of previewRows.value) {
    if (!previewIncluded.value.includes(r.goodsId)) continue;
    r.enTitle.after = '';
    r.enTitle.manual = true;
    n++;
  }
  titleParamTab.value = 'en'; // 让用户当场看到“英文标题已置空”的结果
  message.info(`清空英文标题：已把 ${n} 行的 en_title 结果置空（本地运算，不调模型）；点「确定」后才真正写入。`, 8);
}

/** 组装每一行要提交的字段（只提交与 before 不同的字段；无变化 ⇒ 不发请求、不白写） */
function fieldsForRow(r) {
  const fields = {};
  if (r.title.after !== r.title.before) fields.title = r.title.after;
  if (r.enTitle.after !== r.enTitle.before) fields.en_title = r.enTitle.after;
  return fields;
}

/** 逐行失败的展示文案：axios 在「跨域错误响应未带 CORS 头」时只能给「Network Error」，
 *  这里如实说明「没拿到响应体」（后端原文可用 curl 核实，例如 404「采集库没有该商品」），不假装知道原因。 */
function rowErrorNote(e) {
  const msg = e?.message ?? String(e);
  if (msg === 'Network Error') {
    return 'Network Error（浏览器未拿到响应体：后端错误响应未带 CORS 头时原文会被隐藏；也可能网络/后端不可达）';
  }
  return msg;
}

/** 「确定」：二次确认后逐行写入；失败按行列，不中断其它行 */
function submitTitleBatchEdit() {
  if (overPreviewLimit.value) {
    message.warning(`超过预览上限 ${BATCH_EDIT_PREVIEW_MAX_ROWS} 行，请分批处理`, 8);
    return;
  }
  if (!previewRows.value.length) {
    message.warning('没有可应用的行：请先在列表里勾选商品');
    return;
  }
  recomputeUnmanual();
  const planned = [];
  let excluded = 0;
  let noChange = 0;
  for (const r of previewRows.value) {
    if (!previewIncluded.value.includes(r.goodsId)) {
      excluded++;
      continue;
    }
    const fields = fieldsForRow(r);
    if (!Object.keys(fields).length) {
      noChange++;
      continue;
    }
    planned.push({ goodsId: r.goodsId, fields });
  }
  if (!planned.length) {
    message.info(`没有需要写入的行（未勾选 ${excluded} 行，无变化 ${noChange} 行）`);
    return;
  }
  Modal.confirm({
    title: `确认写入 ${planned.length} 行？`,
    content: `逐行调用行级编辑接口，只写有变化的字段（title / en_title，白名单 max 500）。`
      + `跳过无变化 ${noChange} 行、未勾选 ${excluded} 行。该操作不可撤销。`,
    okText: '写入',
    okType: 'danger',
    onOk: () => runTitleApply(),
  });
}

async function runTitleApply() {
  saving.value = true;
  const results = [];
  try {
    for (const r of previewRows.value) {
      if (!previewIncluded.value.includes(r.goodsId)) {
        results.push({ goodsId: r.goodsId, ok: true, skipped: true, excluded: true, note: '未勾选，不参与本次应用' });
        continue;
      }
      const fields = fieldsForRow(r);
      const keys = Object.keys(fields);
      if (!keys.length) {
        results.push({ goodsId: r.goodsId, ok: true, skipped: true, excluded: false, note: '无变化' });
        continue;
      }
      try {
        const res = await editCollectedFields(r.goodsId, fields);
        patchRow(res?.row);
        results.push({ goodsId: r.goodsId, ok: true, skipped: false, excluded: false, note: keys.join(' / ') });
      } catch (e) {
        // 单行失败不中断：如实把该行与原因放进清单
        results.push({ goodsId: r.goodsId, ok: false, skipped: false, excluded: false, note: rowErrorNote(e) });
      }
    }
    applyResults.value = results;
    const fail = results.filter((x) => !x.ok).length;
    const ok = results.filter((x) => x.ok && !x.skipped).length;
    if (fail) {
      message.warning(`批量编辑：成功 ${ok} / 失败 ${fail}（失败行见弹窗内清单，其它行不受影响）`, 8);
    } else {
      message.success(`批量编辑成功 ${ok} 行（跳过 ${results.filter((x) => x.skipped && !x.excluded).length} 行）`);
      closeBatchEditModal();
    }
  } finally {
    saving.value = false;
  }
}

/** 降级保留：旧扁平批量写（勾选字段 → 一个值写全部选中行），口径与旧版一致 */
/* ── 批量编辑：轮播图（每个选中行一块）───────────────────────────────
 * 数据源：GET /api/collect/goods/:goodsId/carousel。
 * 编辑在本地草稿里做，**点「确定」才真上传 + 写回** —— 中途取消不会在
 * data/collect-images/ 里留孤儿文件（新选的图先用 createObjectURL 预览）。
 * 上限 / 留底 / 校验全在 server/collect-carousel.mjs，前端只负责交互与提示。
 */
const CAROUSEL_MAX_HINT = 10; // 仅用于底部文案；真上限由后端回（row.limit）
const carouselFileInput = ref(null);
const carouselLoading = ref(false);
const carouselError = ref('');
/** [{ goodsId, title, limit, editedAt, collectedCount, dirty, items: [{ ...原条目, key, src, file? }] }] */
const carouselRows = ref([]);
/** 本机图的 blob objectURL 缓存（键 = 落盘名）—— 关弹窗时统一释放 */
const carouselPreview = ref({});
let carouselDrag = null;
let carouselFileSeq = 0;

/** 本工具自产的本机图 URL → 落盘名（外链返回 null：它们允许直连，不用走 blob） */
function localImageName(url) {
  const m = /^https?:\/\/127\.0\.0\.1:\d+\/api\/collect\/carousel-image\?name=([^&]+)/.exec(String(url ?? ''));
  return m ? decodeURIComponent(m[1]) : null;
}

/** 一个可显示的 src：外链直接用；本机图带 token 取 blob 转 objectURL（带缓存） */
async function previewSrcOf(url) {
  const name = localImageName(url);
  if (!name) return url;
  if (carouselPreview.value[name]) return carouselPreview.value[name];
  const objUrl = URL.createObjectURL(await fetchCollectedCarouselImage(name));
  carouselPreview.value[name] = objUrl;
  return objUrl;
}

/** 关弹窗/重新加载前释放本模块造出来的 objectURL（不释放会一整会话地占着） */
function releaseCarouselUrls() {
  for (const u of Object.values(carouselPreview.value)) URL.revokeObjectURL(u);
  carouselPreview.value = {};
  for (const row of carouselRows.value) {
    for (const it of row.items) if (it.file && it.src) URL.revokeObjectURL(it.src);
    for (const f of row.staging?.files ?? []) if (f.src) URL.revokeObjectURL(f.src);
  }
  carouselRows.value = [];
  carouselDrag = null;
}

/** 底部那行说明（含留底信息 —— 让人知道原图还能找回来） */
function carouselNote(row) {
  const base = '第 1 张 = 平台主图（发布到草稿时用它当主图）。上传的图存本机 data/collect-images/，点「确定」才真上传。';
  if (!row.editedAt) return base;
  const t = String(row.editedAt).slice(0, 16).replace('T', ' ');
  const kept = row.collectedCount == null ? '' : `，原始 ${row.collectedCount} 张已留底`;
  return `${base} 已人工编辑过（${t}）${kept}。`;
}

/** 切批量编辑页签；轮播图是「切到才拉数据」（不拖慢其它页签） */
function switchBatchEditCategory(key) {
  batchEditCategory.value = key;
  if (key === 'carousel') loadCarouselPanel();
}

/** 打开面板时加载（切到该页签才拉，不拖慢其它页签） */
async function loadCarouselPanel() {
  releaseCarouselUrls();
  carouselError.value = '';
  const ids = [...selectedIds.value];
  if (!ids.length) return;
  carouselLoading.value = true;
  try {
    const list = await Promise.all(ids.map((id) => fetchCollectedCarousel(id)));
    const rows = [];
    for (const d of list) {
      const items = [];
      for (const b of d.bannerList ?? []) {
        items.push({ ...b, key: 'u' + items.length + '-' + b.url, src: await previewSrcOf(b.url) });
      }
      rows.push({
        goodsId: d.goodsId,
        title: d.title,
        limit: d.limit ?? CAROUSEL_MAX_HINT,
        editedAt: d.editedAt ?? null,
        collectedCount: d.collectedCount ?? null,
        dirty: false,
        items,
        // 暂存区（对齐竞品）：open=是否展开；mode=插入/替换；pos=第几张；files=待应用的图
        staging: { open: false, mode: 'insert', pos: 1, files: [] },
      });
    }
    carouselRows.value = rows;
  } catch (e) {
    carouselError.value = '读取轮播图失败：' + e.message;
  } finally {
    carouselLoading.value = false;
  }
}

/** 打开文件选择：kind = 'slot'（替换某一格）/ 'append'（追加到末尾）/ 'stage'（先进暂存区） */
function pickCarouselFiles(row, idx = null) {
  openFilePicker({ kind: idx == null ? 'append' : 'slot', row, idx });
}

function pickStagingFiles(row) {
  openFilePicker({ kind: 'stage', row });
}

function openFilePicker(target) {
  carouselPick.value = target;
  const el = carouselFileInput.value;
  if (!el) return;
  el.value = ''; // 同一个文件连选两次也要能触发 change
  el.click();
}
const carouselPick = ref(null);

function onCarouselFilesPicked(e) {
  const files = Array.from(e.target.files ?? []);
  const t = carouselPick.value;
  carouselPick.value = null;
  e.target.value = '';
  if (!t || !files.length) return;
  if (t.kind === 'slot') replaceCarouselFile(t.row, t.idx, files[0]);
  else if (t.kind === 'stage') addStagingFiles(t.row, files);
  else addCarouselFiles(t.row, files);
}

/* ── 暂存区（对齐竞品：先选图 + 选模式 + 选位置，点「应用」才进列表）──
 * 为什么要有这层：光能「追加到末尾」不够用 —— 要把新图插到第 1 位（= 平台主图），
 * 或者从中间整段换掉，得能说清「插到第 N 张」/「从第 N 张开始替换」。
 * 暂存区里的图**还没进列表**：不点「应用」就点底部「确定」，不会写任何东西（有拦截提示）。
 */
function toggleCarouselStaging(row) {
  if (row.staging.open) cancelCarouselStaging(row);
  else {
    row.staging.open = true;
    row.staging.pos = 1;
  }
}

function addStagingFiles(row, files) {
  const room = row.limit - row.staging.files.length;
  if (room <= 0) {
    message.warning(`暂存区至多 ${row.limit} 张`);
    return;
  }
  for (const f of files.slice(0, room)) {
    row.staging.files.push({ file: f, key: 's' + (++carouselFileSeq), src: URL.createObjectURL(f) });
  }
  if (files.length > room) message.warning(`暂存区上限 ${row.limit} 张：只收下前 ${room} 张`);
}

function removeStagingFile(row, i) {
  const f = row.staging.files[i];
  if (f?.src) URL.revokeObjectURL(f.src);
  row.staging.files.splice(i, 1);
}

function cancelCarouselStaging(row) {
  for (const f of row.staging.files) if (f.src) URL.revokeObjectURL(f.src);
  row.staging.files = [];
  row.staging.open = false;
  row.staging.pos = 1;
}

/** 把「点了应用会发生什么」写在界面上 —— 两种模式的语义不让人猜 */
function stagingHint(row) {
  const n = row.staging.files.length;
  const pos = Math.max(1, Math.min(row.staging.pos || 1, Math.max(1, row.items.length)));
  if (!n) return '先在左边选图（可多选），再点「应用」。';
  if (row.staging.mode === 'replace') {
    return `应用后：从第 ${pos} 张开始用这 ${n} 张逐张覆盖现有图；现有位置放不下的新图追加到末尾（总数不得超 ${row.limit}）。`;
  }
  return `应用后：这 ${n} 张插到第 ${pos} 张之前，原有图往后顺延（总数不得超 ${row.limit}）。`;
}

/** 应用暂存区：插入 / 替换。进列表后才算「改动」，仍要等底部「确定」才写回后端 */
function applyCarouselStaging(row) {
  const staged = row.staging.files;
  if (!staged.length) {
    message.warning('还没选图');
    return;
  }
  const pos = Math.max(1, Math.min(row.staging.pos || 1, Math.max(1, row.items.length)));
  const at = pos - 1;
  const replaceMode = row.staging.mode === 'replace';

  // 先算应用后的总数：插入 = 原有 + 新增；替换 = max(原有, 起位 + 新增)
  const total = replaceMode
    ? Math.max(row.items.length, at + staged.length)
    : row.items.length + staged.length;
  if (total > row.limit) {
    message.error(`应用后会有 ${total} 张，超过上限 ${row.limit} 张：请先删掉几张再加`); // 显式拒绝，不静默截断
    return;
  }

  // objectURL 的所有权从暂存区转给列表项（下面清 staging 时**不能** revoke）
  const made = staged.map((f) => ({ url: '', type: 1, file: f.file, key: 'f' + (++carouselFileSeq), src: f.src }));
  if (replaceMode) {
    const head = row.items.slice(0, at);
    const rest = row.items.slice(at + made.length);
    const overwritten = Math.max(0, Math.min(made.length, row.items.length - at));
    row.items = [...head, ...made, ...rest];
    message.success(`已替换 ${overwritten} 张${made.length > overwritten ? `、追加 ${made.length - overwritten} 张` : ''}`);
  } else {
    row.items.splice(at, 0, ...made);
    message.success(`已插入 ${made.length} 张到第 ${pos} 位`);
  }
  row.staging.files = [];
  row.staging.open = false;
  row.dirty = true;
}

function addCarouselFiles(row, files) {
  const room = row.limit - row.items.length;
  if (room <= 0) {
    message.warning(`这一行已经有 ${row.limit} 张（上限），要加新图请先删掉一张`);
    return;
  }
  const take = files.slice(0, room);
  for (const f of take) {
    row.items.push({ url: '', type: 1, file: f, key: 'f' + (++carouselFileSeq), src: URL.createObjectURL(f) });
  }
  if (files.length > take.length) {
    message.warning(`上限 ${row.limit} 张：这次只加了 ${take.length} 张，多出的 ${files.length - take.length} 张没加`);
  }
  row.dirty = true;
}

function replaceCarouselFile(row, idx, file) {
  if (!file) return;
  const old = row.items[idx];
  if (old?.file && old.src) URL.revokeObjectURL(old.src);
  row.items[idx] = { ...old, url: '', file, key: 'f' + (++carouselFileSeq), src: URL.createObjectURL(file) };
  row.dirty = true;
}

function removeCarouselItem(row, idx) {
  const it = row.items[idx];
  if (it?.file && it.src) URL.revokeObjectURL(it.src);
  row.items.splice(idx, 1);
  row.dirty = true;
}

/* 拖拽排序：用原生 HTML5 DnD（本仓没装拖拽库）；只在同一块内重排 */
function onCarouselDragStart(row, idx) {
  carouselDrag = { goodsId: row.goodsId, idx };
}

function onCarouselDrop(row, idx) {
  const d = carouselDrag;
  carouselDrag = null;
  if (!d || d.goodsId !== row.goodsId || d.idx === idx) return;
  const [moved] = row.items.splice(d.idx, 1);
  row.items.splice(idx, 0, moved);
  row.dirty = true;
}

function onCarouselDragEnd() {
  carouselDrag = null;
}

/** 底部「确定」的三路分发（把三元表达式从模板里挪出来） */
function confirmBatchEdit() {
  if (batchEditCategory.value === 'carousel') return submitCarouselBatchEdit();
  return batchEditCategory.value === 'title' ? submitTitleBatchEdit() : submitLegacyBatchEdit();
}

/** 提交轮播图：逐行上传新图 + 写回；失败按行列出，不打断其它行 */
async function submitCarouselBatchEdit() {
  const dirty = carouselRows.value.filter((r) => r.dirty);
  // 暂存区里没点「应用」的图不会写回 —— 拦一下，免得用户以为已经加上了
  const staged = carouselRows.value.filter((r) => r.staging?.files?.length);
  if (staged.length) {
    message.warning(`暂存区还有未应用的图（${staged.length} 行）：请先点「应用」或「取消」`);
    return;
  }
  if (!dirty.length) {
    message.info('没有改动，未提交任何写入');
    return;
  }
  const empty = dirty.filter((r) => !r.items.length);
  if (empty.length) {
    message.warning(`有 ${empty.length} 行轮播图为空（至少留 1 张），请先补图再提交`);
    return;
  }
  saving.value = true;
  const failed = [];
  let done = 0;
  try {
    for (const row of dirty) {
      try {
        const bannerList = [];
        for (const it of row.items) {
          // 只回传平台要的字段：file/src/key 是本地界面状态，不进库
          const { file, src, key, ...rest } = it;
          if (file) {
            const up = await uploadCollectedCarouselImage(file);
            bannerList.push({ ...rest, url: up.url });
          } else {
            bannerList.push(rest);
          }
        }
        await saveCollectedCarousel(row.goodsId, bannerList);
        done++;
      } catch (e) {
        failed.push(`${row.goodsId}：${e.message}`);
      }
    }
  } finally {
    saving.value = false;
  }
  if (failed.length) {
    Modal.error({
      title: `轮播图：成功 ${done} 行、失败 ${failed.length} 行`,
      content: h('div', failed.map((t) => h('div', t))),
      width: 560,
    });
  } else {
    message.success(`轮播图已写回 ${done} 行`);
    closeBatchEditModal();
  }
}

async function submitLegacyBatchEdit() {
  if (!batchEditKeys.value.length) {
    message.warning('请先勾选要批量修改的字段');
    return;
  }
  const fields = pickEditFields(batchEditKeys.value);
  const ids = [...selectedIds.value];
  const run = async () => {
    saving.value = true;
    try {
      const r = await runPerRow(ids, (id) => editCollectedFields(id, fields));
      reportPerRow('批量编辑', r, ids.length);
      batchEditOpen.value = false;
    } finally {
      saving.value = false;
    }
  };
  Modal.confirm({
    title: `确认批量修改 ${ids.length} 行？`,
    content: `将覆盖字段：${batchEditKeys.value.join(' / ')}。该操作不可撤销。`,
    okText: '应用',
    okType: 'danger',
    onOk: run,
  });
}

/* ── 弹窗：选择店铺 / 引用模板 / 设置分组 ──────────────────── */
const mallOpen = ref(false);
const mallTargets = ref([]);
const mallValue = ref(undefined);
function openMallModal(rows) {
  const ids = (rows ?? []).map((r) => r.goodsId);
  if (!ids.length) return;
  mallTargets.value = ids;
  // 单行且已有店铺 → 预填当前值；多行则不预填（避免误覆盖成同一家）
  mallValue.value = ids.length === 1 ? (rows[0].mallId ?? undefined) : undefined;
  mallOpen.value = true;
  loadMalls();
}
async function submitMall() {
  const ids = [...mallTargets.value];
  const value = mallValue.value ?? null;
  saving.value = true;
  try {
    const r = await runPerRow(ids, (id) => bindCollectedMall(id, value));
    reportPerRow(value == null ? '解绑店铺' : '绑定店铺', r, ids.length);
    mallOpen.value = false;
  } finally {
    saving.value = false;
  }
}

const tplOpen = ref(false);
const tplTargets = ref([]);
const tplValue = ref('');
/**
 * 绑定弹窗里手输模板 ID 的兜底。
 *
 * 为什么需要 @search 而不是直接让 a-select 自由输入：`show-search` 只做过滤、
 * 不产生新 value，手打的字会被直接丢弃，看着像「选了但没选上」。
 * 这里把原始输入接过来：是纯数字就当 tplValue（写 ref_template_id 的路径），
 * 否则忽略（留着让用户继续选）。
 */
function onTplSearch(v) {
  const s = String(v ?? '').trim();
  if (s && /^\d+$/.test(s)) tplValue.value = s;
}

function openTplModal(rows) {
  const ids = (rows ?? []).map((r) => r.goodsId);
  if (!ids.length) return;
  tplTargets.value = ids;
  tplValue.value = ids.length === 1 ? (rows[0].refTemplateId ?? '') : '';
  // 筛选条件清零：templates 与 tplFilter 是模块级共享的，不清就会继承「商品模板管理」
  // 弹窗上一次的筛选结果 —— 绑定下拉里只看到被筛中的那几个，用户会误判模板不存在。
  tplFilter.id = '';
  tplFilter.name = '';
  tplFilter.catName = '';
  tplOpen.value = true;
  // 无条件重拉：列表可能为空、也可能是别的筛选条件留下的子集
  loadTemplates();
}
async function submitTpl() {
  const ids = [...tplTargets.value];
  const value = String(tplValue.value ?? '').trim() || null;
  saving.value = true;
  try {
    const r = await runPerRow(ids, (id) => bindCollectedRefTemplate(id, value));
    reportPerRow(value == null ? '解绑模板' : '绑定模板', r, ids.length);
    tplOpen.value = false;
  } finally {
    saving.value = false;
  }
}

const groupOpen = ref(false);
const groupTargets = ref([]);
const groupValue = ref(undefined);
const groupMode = ref('existing');
const groupNewName = ref('');
function openGroupModal(rows) {
  const ids = (rows ?? []).map((r) => r.goodsId);
  if (!ids.length) return;
  groupTargets.value = ids;
  groupMode.value = 'existing';
  groupNewName.value = '';
  groupValue.value = ids.length === 1 ? (rows[0].groupId ?? undefined) : undefined;
  groupOpen.value = true;
  loadGroups();
}
async function submitGroup() {
  const ids = [...groupTargets.value];
  let groupId = groupValue.value ?? null;
  saving.value = true;
  try {
    if (groupMode.value === 'new') {
      const name = String(groupNewName.value ?? '').trim();
      if (!name) {
        message.warning('请填新分组名');
        return;
      }
      const r = await createCollectGroup(name);
      groupId = r?.group?.id ?? null;
      if (groupId == null) throw new Error('新建分组未返回 id');
      await loadGroups();
    }
    if (ids.length === 1) {
      // 单行：走行级专用路由 POST /api/collect/goods/:goodsId/group（回整行，可就地替换）
      const r = await setCollectedGroup(ids[0], groupId);
      message.success(`已设置分组（${r?.row?.goodsId ?? ids[0]}）`);
    } else {
      const r = await assignCollectGroup(ids, groupId);
      message.success(`已设置分组 ${r?.updated ?? 0}/${ids.length} 行${r?.missing ? `（${r.missing} 行不存在）` : ''}`);
    }
    groupOpen.value = false;
    invalidateAllRows();
    // 分组名要在行上显示 → 重拉当前页
    await loadData();
  } catch (e) {
    message.error('设置分组失败：' + e.message, 8);
  } finally {
    saving.value = false;
  }
}

/* ── 分组管理（重命名 / 删除；消费 T3 的 rename/delete 封装，避免“建了删不掉”）── */
const groupManageOpen = ref(false);
const renameId = ref(null);
const renameName = ref('');
function openGroupManage() {
  groupManageOpen.value = true;
  renameId.value = null;
  loadGroups();
}
function startRename(g) {
  renameId.value = g.id;
  renameName.value = g.name;
}
async function submitRename(g) {
  const name = String(renameName.value ?? '').trim();
  if (!name) {
    message.warning('分组名不能为空');
    return;
  }
  try {
    await renameCollectGroup(g.id, name);
    message.success('已重命名');
    renameId.value = null;
    await loadGroups();
  } catch (e) {
    message.error('重命名失败：' + e.message, 8);
  }
}
function submitDeleteGroup(g) {
  Modal.confirm({
    title: `删除分组「${g.name}」？`,
    content: `该组下有 ${g.goodsCount} 个商品：删除会把它们的 group_id 置空（级联解绑，同一事务），商品行与其它列不动。`,
    okText: '删除',
    okType: 'danger',
    async onOk() {
      try {
        const r = await deleteCollectGroup(g.id);
        message.success(`已删除分组（解绑 ${r?.unbound ?? 0} 个商品）`);
        await loadGroups();
        invalidateAllRows();
        await loadData();
      } catch (e) {
        message.error('删除分组失败：' + e.message, 8);
      }
    },
  });
}

/* ── 工具栏：侵权检测（未接入，如实空态）/ 商品模板管理（已接入：真表 + 增改删）── */
function handleInfringementDetect() {
  Modal.info({
    title: '侵权检测：待接入',
    width: 620,
    content: h('div', [
      h('p', '本工具没有侵权检测服务：按钮可以摆，但不会、也不能假装检测或伪造状态。'),
      h('ul', { style: 'padding-left: 18px' }, [
        h('li', '「侵权状态」列显示的是采集侧原始值：无值或 0 → 显示「未检测」；其它值原样显示（语义未接入）。'),
        h('li', '当前库内只有 172/312 行有状态值（均为 0），其余为空 → 一律诚实空态「未检测」。'),
        h('li', '后端未接入检测任务；人工登记可走 POST /api/collect/goods/:goodsId/infringement（前端未接入 UI）。'),
      ]),
    ]),
  });
}

/* ── 商品模板（真表 collect_templates：筛选 + 增改删，对齐竞品弹窗）── */
const templates = ref([]);
const templatesLoading = ref(false);
const templatesError = ref('');
const tplManageOpen = ref(false);
/** 筛选（对齐竞品那一行：ID / 模板名称 / 类目） */
const tplFilter = reactive({ id: '', name: '', catName: '' });
/** 模板管理弹窗里的勾选（批量删除用） */
const tplSelected = ref([]);
const tplManageColumns = [
  { title: 'ID', dataIndex: 'id', key: 'id', width: 90 },
  { title: '模板名称', key: 'name', width: 200 },
  { title: '类目', dataIndex: 'catName', key: 'catName', width: 180 },
  { title: '创建时间', dataIndex: 'createTime', key: 'createTime', width: 180 },
  { title: '采集项引用 / 已绑', key: 'refs', width: 150 },
  { title: '操作', key: 'action', width: 100 },
];

/** 模板清单加载的竞态守卫（与采集列表同一个工具；必须在 loadTemplates 之前声明） */
const tplLoadGuard = createLatestGuard();

/**
 * 拉模板清单（带当前筛选）。
 * 失败**不静默**：错误文案进 templatesError，弹窗里显式报出来。早期这里是个
 * 「待接入」的假按钮，要能用的第一件事就是别把失败藏起来。
 */
async function loadTemplates() {
  // 在途保护：单次要 1s+，连点两次「查询」几乎必然「后发先至/先发后至」，
  // 列表可能停在旧筛选结果上，用户以为筛选没生效。与采集列表同用 createLatestGuard。
  const seq = tplLoadGuard.begin();
  templatesLoading.value = true;
  templatesError.value = '';
  try {
    const r = await fetchCollectTemplates({
      id: tplFilter.id.trim() || undefined,
      name: tplFilter.name.trim() || undefined,
      catName: tplFilter.catName.trim() || undefined,
    });
    if (!tplLoadGuard.isLatest(seq)) return;
    templates.value = r?.templates ?? [];
  } catch (e) {
    if (!tplLoadGuard.isLatest(seq)) return;
    templates.value = [];
    templatesError.value = e?.message ?? String(e);
  } finally {
    if (tplLoadGuard.isLatest(seq)) templatesLoading.value = false;
  }
}

function applyTplFilter() { loadTemplates(); }
function resetTplFilter() {
  tplFilter.id = '';
  tplFilter.name = '';
  tplFilter.catName = '';
  loadTemplates();
}

function openTemplateManage() {
  tplManageOpen.value = true;
  tplSelected.value = [];
  loadTemplates();
}

/** 当前在绑定弹窗里选中的那个模板（用于下方详情回显） */
const pickedTemplate = computed(
  () => templates.value.find((t) => String(t.id) === String(tplValue.value)) ?? null,
);

/* ── 新增 / 编辑 / 删除模板 ───────────────── */
const tplEditOpen = ref(false);
const tplEditOriginalId = ref(null);   // null = 新增；有值 = 编辑（ID 锁定）
const tplEditName = ref('');
const tplEditCat = ref('');
const tplEditShopMallId = ref(undefined);   // 引用商品：店铺
const tplEditShopPid = ref('');             // 引用商品：商品（= 店铺商品 ID）
const tplEditSkuCount = ref(0);
const tplSaving = ref(false);
/** 抑制一次级联清空：openTplEdit 预选店铺时会改变 tplEditShopMallId，但那不是用户主动换店铺 */
const suppressShopCascade = ref(false);

/* 「选择店铺 / 选择商品」的下拉数据源（本地库，不联网） */
const tplShops = ref([]);
const tplProducts = ref([]);
const tplOptionsLoading = ref(false);
const tplShopOptions = computed(() => tplShops.value.map((s) => ({
  value: s.mallId,
  label: s.mallName ? `${s.mallName}（${s.mallId}）` : String(s.mallId),
})));
const tplProductOptions = computed(() => tplProducts.value.map((p) => ({
  value: p.productId,
  label: `${String(p.productName).slice(0, 40) || '(未命名商品)'}｜${p.catName || '类目未知'}`,
})));
/** 「商品配置」区回显：当前选中的那个商品 */
const pickedTplProduct = computed(
  () => tplProducts.value.find((p) => String(p.productId) === String(tplEditShopPid.value)) ?? null,
);

async function loadTplOptions() {
  tplOptionsLoading.value = true;
  try {
    const r = await fetchCollectTemplateOptions();
    tplShops.value = r?.shops ?? [];
    tplProducts.value = r?.products ?? [];
  } catch (e) {
    tplShops.value = [];
    tplProducts.value = [];
    message.error('店铺/商品列表读取失败：' + e.message);
  } finally {
    tplOptionsLoading.value = false;
  }
}

function openTplEdit(record) {
  templatesError.value = '';
  if (record) {
    tplEditOriginalId.value = record.id;
    tplEditName.value = record.name ?? '';
    tplEditCat.value = record.catName ?? '';
    tplEditShopPid.value = record.shopProductId ?? '';
    // 只有一个店铺时直接预选，少一次点击；多个店铺时不猜
    tplEditShopMallId.value = tplShops.value.length === 1 ? tplShops.value[0].mallId : undefined;
    tplEditSkuCount.value = record.skuCount ?? 0;
  } else {
    tplEditOriginalId.value = null;
    tplEditName.value = '';
    tplEditCat.value = '';
    tplEditShopPid.value = '';
    tplEditShopMallId.value = tplShops.value.length === 1 ? tplShops.value[0].mallId : undefined;
    tplEditSkuCount.value = 0;
  }
  // 上面的预选会触发 watch 级联清空 → 先置抑制标志，让本次赋值不抹掉已存的 shopProductId。
  // 不这么办的话：编辑一个已存模板时只改名字保存，shopProductId 会被静默写成 NULL。
  suppressShopCascade.value = true;
  tplEditOpen.value = true;
  if (!tplShops.value.length) loadTplOptions();
}

// 店铺变了 → 清掉已选商品（竞品是级联的：换店铺后原来的商品选择不该留着）。
// 但 openTplEdit 里的「预选」也会改变这个值 —— 那时不能清，否则编辑即丢数据。
watch(tplEditShopMallId, () => {
  if (suppressShopCascade.value) { suppressShopCascade.value = false; return; }
  tplEditShopPid.value = '';
});

async function submitTplEdit() {
  const name = String(tplEditName.value ?? '').trim();
  if (!name) { message.warning('模板名称必填'); return; }
  tplSaving.value = true;
  try {
    if (tplEditOriginalId.value != null) {
      await updateCollectTemplate(tplEditOriginalId.value, {
        name, catName: tplEditCat.value, shopProductId: tplEditShopPid.value, skuCount: tplEditSkuCount.value,
      });
      message.success(`已保存模板 #${tplEditOriginalId.value}`);
    } else {
      const created = await createCollectTemplate({
        name, catName: tplEditCat.value,
        shopMallId: tplEditShopMallId.value,
        shopProductId: tplEditShopPid.value,
      });
      message.success(`已新增模板 #${created?.template?.id}`);
    }
    tplEditOpen.value = false;
    await loadTemplates();
  } catch (e) {
    message.error(e.message);
  } finally {
    tplSaving.value = false;
  }
}

function doDeleteTpl(record) {
  Modal.confirm({
    title: `删除商品模板 #${record.id}？`,
    content: `「${record.name || '(未命名)'}」会被删掉；仍引用它的采集项会解绑（ref_template_id 置空）。`
      + `当前已绑 ${record.boundCount ?? 0} 条。`, 
    okText: '删除',
    okType: 'danger',
    onOk: async () => {
      try {
        const r = await deleteCollectTemplates([record.id]);
        message.success(`已删除模板 #${record.id}${r?.unbound ? `，解绑 ${r.unbound} 条采集项` : ''}`);
        await loadTemplates();
      } catch (e) {
        message.error(e.message);
      }
    },
  });
}

function doBatchDeleteTpl() {
  const ids = [...tplSelected.value];
  if (!ids.length) return;
  Modal.confirm({
    title: `删除选中的 ${ids.length} 个商品模板？`,
    content: '仍引用它们的采集项会解绑（ref_template_id 置空）。',
    okText: '删除',
    okType: 'danger',
    onOk: async () => {
      try {
        const r = await deleteCollectTemplates(ids);
        message.success(`已删除 ${r?.deleted ?? 0} 个模板${r?.unbound ? `，解绑 ${r.unbound} 条采集项` : ''}`);
        tplSelected.value = [];
        await loadTemplates();
      } catch (e) {
        message.error(e.message);
      }
    },
  });
}


/* ── 行内：人工确认「已发布」/ 撤销（W2 写路由；两次确认 + 只写本地记录）──────
 * 语义（严格对齐 W2）：
 *   · `POST /api/collect/goods/:goodsId/confirm-published`，body 白名单 `{temuProductId, mallId, note}`（全可选）；
 *     state/source 由服务端固定为 published/confirm，本页绝不传 —— 传了会被 400 拒绝。
 *   · `POST /api/collect/goods/:goodsId/unconfirm-published` 只删 source='confirm' 一条，
 *     W3 导入的种子（source=imported）不受影响；无可撤销记录时后端 404，本页原样透出。
 *   · 两条路由都不碰 Temu、不碰 collected_goods；返回体带合并后的 publishState，本页直接采用。
 */
const markOpen = ref(false);
const markTarget = ref(null);
const markForm = reactive({ temuProductId: '', note: '' });

function openMarkPublishedModal(record) {
  markTarget.value = record;
  markForm.temuProductId = '';
  markForm.note = '';
  markOpen.value = true;
}

/** 合并态写回：更新批量读出口的映射 + 当前行 + 索引里的页签归属（免一次全量导出） */
function applyPublishState(goodsId, entry) {
  const id = String(goodsId);
  if (!entry) return;
  publishStates.value = { ...publishStates.value, [id]: entry };
  patchRow({ goodsId: id, publishState: entry });
  reindexGoodsId(id);
}

async function submitMarkPublished() {
  const rec = markTarget.value;
  if (!rec) return;
  const goodsId = String(rec.goodsId);
  const body = {};
  const tid = String(markForm.temuProductId ?? '').trim();
  const note = String(markForm.note ?? '').trim();
  if (tid) body.temuProductId = tid;
  if (note) body.note = note;
  // 二次确认（防误点）：弹窗只是录入，真正提交前再过一道
  const ok = await new Promise((resolve) => {
    Modal.confirm({
      title: `确认把 ${goodsId} 标记为「已发布」？`,
      content: '只写本地一条人工确认记录（collect_publish_state：state=published / source=confirm）；'
        + '不会对 Temu 做任何写操作，也不改 collected_goods。',
      okText: '确认标记',
      cancelText: '取消',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
  if (!ok) return;
  saving.value = true;
  try {
    const r = await confirmCollectedPublished(goodsId, body);
    applyPublishState(goodsId, r?.publishState);
    message.success(`已标记「已发布」：${goodsId}`);
    markOpen.value = false;
    await loadData();
  } catch (e) {
    message.error('标记失败：' + e.message, 8);
  } finally {
    saving.value = false;
  }
}

function openUnconfirmPublished(record) {
  const goodsId = String(record.goodsId);
  Modal.confirm({
    title: `撤销「已发布」：${goodsId}？`,
    content: '只删除人工确认记录（source=confirm）；W3 从竞品迁移的导入种子（source=imported）不受影响。'
      + '撤销后该行回落到 task_log 派生态 / 导入种子 / 待发布。',
    okText: '撤销',
    okType: 'danger',
    cancelText: '取消',
    async onOk() {
      try {
        const r = await unconfirmCollectedPublished(goodsId);
        applyPublishState(goodsId, r?.publishState);
        message.success(`已撤销人工确认：${goodsId}`);
        await loadData();
      } catch (e) {
        message.error('撤销失败：' + e.message, 8);
      }
    },
  });
}

/* ── 删除（单行 / 批量；只删本地采集库，不动 Temu）────────────────── */
function handleDeleteOne(record) {
  Modal.confirm({
    title: `删除 ${record.goodsId}？`,
    content: '只从本地采集库移除，不会影响 Temu 上的商品。',
    okText: '删除',
    okType: 'danger',
    async onOk() {
      deleting.value = true;
      try {
        const r = await deleteCollected([record.goodsId]);
        message.success(`已删除 ${r.deleted} 条`);
        invalidateAllRows();
        await loadData();
        await loadKeywords();
      } catch (e) {
        message.error('删除失败: ' + e.message);
      } finally {
        deleting.value = false;
      }
    },
  });
}

function handleBatchDelete() {
  const ids = [...selectedIds.value];
  if (!ids.length) return;
  Modal.confirm({
    title: `删除选中的 ${ids.length} 个商品？`,
    content: '只从本地采集库移除，不会影响 Temu 上的商品，也不会动店铺商品库。',
    okText: '删除',
    okType: 'danger',
    cancelText: '取消',
    async onOk() {
      deleting.value = true;
      try {
        const r = await deleteCollected(ids);
        message.success(`已删除 ${r.deleted} 条`);
        selectedIds.value = [];
        invalidateAllRows();
        await loadData();
        await loadKeywords();
      } catch (e) {
        message.error('删除失败: ' + e.message);
      } finally {
        deleting.value = false;
      }
    },
  });
}

/* ── 发布到草稿（draft-only：模板 SPU + 演练/真执行 + 令牌 + 二次确认 + ≤5）── */

/** 逐项模板解析：模板取自该行 ref_template_id（只绑不建模板表；无值/非正整数 ⇒ 跳过并显式报出） */
function buildPublishPlan(rows) {
  const items = [];
  const missing = [];
  const byTemplate = new Map();
  for (const r of rows ?? []) {
    const goodsId = String(r.goodsId);
    const tpl = Number(r.refTemplateId);
    if (!Number.isFinite(tpl) || tpl <= 0) {
      missing.push(goodsId);
      continue;
    }
    items.push({
      key: goodsId,
      label: goodsId,
      payload: { collectGoodsId: goodsId, templateProductId: tpl },
    });
    byTemplate.set(tpl, (byTemplate.get(tpl) ?? 0) + 1);
  }
  const summary = byTemplate.size
    ? [...byTemplate.entries()].map(([t, n]) => `模板 ${t} × ${n}`).join('；')
    : '（无：请先为选中行绑定商品模板）';
  return { items, missing, summary };
}

/** 发布前校验：只需确认令牌（真执行）；模板逐项取自各行，不再有全局 SPU 校验 */
function checkPublishInputs() {
  if (!publishDryRun.value && !publishConfirm.value.trim()) {
    message.warning('真执行必须填写确认令牌');
    return false;
  }
  return true;
}

/** 启动发布任务（复用既有 startTask + confirmToken 语义；真执行前二次确认）
 *  · 模板：逐项 item.payload.templateProductId = 该行 ref_template_id
 *    （server/publish-from-collect-task.mjs 取 item.payload.templateProductId ?? options.templateProductId）
 *  · 未绑定有效模板的行：不静默丢弃，先显式提示跳过了哪几行 */
async function startPublish(rows) {
  const plan = buildPublishPlan(rows);
  if (plan.missing.length) {
    message.warning(
      `${plan.missing.length} 行未绑定有效商品模板（ref_template_id），将跳过：`
      + plan.missing.slice(0, 5).join('、') + (plan.missing.length > 5 ? ' …' : ''),
      8,
    );
  }
  if (!plan.items.length) {
    message.warning('没有可发布的项：请先用工具栏「引用模板」或行内「商品模板」列为这些行绑定模板');
    return false;
  }
  if (!checkPublishInputs()) return false;
  const dryRun = publishDryRun.value;
  const live = publishMode.value === 'publish';
  const items = plan.items;
  if (!dryRun && items.length > 5) {
    message.warning('真执行单次最多 5 项，请分批');
    return false;
  }
  const run = async () => {
    publishing.value = true;
    try {
      const res = await startTask(PUBLISH_TASK_TYPE, {
        items,
        dryRun,
        confirm: dryRun ? undefined : publishConfirm.value.trim(),
        options: { publishMode: live ? 'publish' : 'draft' },
      });
      message.success(`发布任务已启动（${dryRun ? '演练' : '真执行'}·${live ? '正式发布' : '只存草稿'}，${res?.total ?? items.length} 项）`);
      // 任务异步跑；5 秒后刷新一次合并态并重建索引（合并态变了 → 页签归属/计数会变）
      // 句柄要登记并随组件卸载清掉：此前裸 setTimeout 无句柄，5 秒内离开采集页仍会在
      // 已卸载的组件上回写 items/total/loading。
      if (statusRefreshTimer) clearTimeout(statusRefreshTimer);
      statusRefreshTimer = setTimeout(refreshStatusAfterTask, 5000);
      return true;
    } catch (e) {
      message.error('发布启动失败: ' + e.message);
      return false;
    } finally {
      publishing.value = false;
    }
  };
  if (dryRun) return await run();
  return await new Promise((resolve) => {
    Modal.confirm({
      title: live ? `确认正式发布（${items.length} 项）？` : `确认真执行发布（${items.length} 项）？`,
      content: live
        ? '会先调用 draft/add + draft/save 存草稿，再在平台正式上架；上架不可逆，请确认模板和价格无误。'
        : '真执行会调用 draft/add + draft/save 在平台建草稿（不真发布）；需令牌，且不可撤销。',
      okText: live ? '正式发布' : '建草稿',
      okType: 'danger',
      onOk: async () => { resolve(await run()); },
      onCancel: () => resolve(false),
    });
  });
}

/** 打开发布弹窗（工具栏「批量发布」/ 行内「发布」共用） */
function openPublishModal(rows) {
  const picked = (rows ?? []).map((r) => ({
    goodsId: String(r.goodsId),
    refTemplateId: r.refTemplateId ?? null,
  }));
  if (!picked.length) {
    message.warning('请先勾选要发布的采集商品');
    return;
  }
  publishTargets.value = picked;
  // 每次打开都回到「只存草稿」，正式发布必须当次手动选（防误上架）
  publishMode.value = 'draft';
  publishOpen.value = true;
}

async function confirmPublish() {
  const ok = await startPublish([...publishTargets.value]);
  if (ok) publishOpen.value = false;
}

/* ── 加载 ─────────────────────────────────────────────────── */
async function loadKeywords() {
  try {
    const r = await fetchCollectStats();
    keywordList.value = r.keywords ?? [];
  } catch (e) {
    message.error('关键词加载失败: ' + e.message);
  }
}

/* 说明：原「采集」入口（连同其弹窗文案）已随「采集/导入/发布状态」整块移除 ——
 *   采集走浏览器扩展 extension/collect-assistant（商品详情页一键采集，直连 POST /api/collect/import-raw）。
 *   页面没有任何指向已停用路径（POST /api/collect/import / Pi 会话手工执行）的文案。
 *   下方扩展桥保留：扩展回退路径（没有采集箱标签时后台新建本页并 postMessage 投递）仍可用，
 *   本页只作「持令牌的规范化导入端」，不需要任何网页入口。 */
/* ── 扩展桥：接收本机 content script 转交的原始页面数据 → 服务端规范化路由 ─────
 * 扩展不持令牌、不直连后端；它把 Temu 商品页的原始 store 经 window.postMessage 递给本页，
 * 由本页（已持有令牌）调 POST /api/collect/import-raw。
 * 只接受 event.origin === location.origin 且 data.source === 'temu-collect' 的消息，
 * 避免任意第三方页面往本页 postMessage 注入采集数据。 */
function onCollectMessage(event) {
  if (event.origin !== location.origin) return;
  const data = event.data;
  if (!data || data.source !== 'temu-collect') return;
  const payload = data.payload;
  if (!payload) return;
  handleRawImport([payload]);
}

/** 把导入的真实结果回传给本机扩展桥（content-localhost.js 转发给后台 → 发起采集的 Temu 标签），
 * 让用户**在原商品页**看到成功/失败，而不是被跳转/抢焦点。 */
function postCollectResult(ok, count, error) {
  try {
    window.postMessage(
      { source: 'temu-collect-result', ok: !!ok, count: Number(count) || 0, error: error || '' },
      location.origin,
    );
  } catch {
    /* postMessage 失败不影响本地导入本身 */
  }
}

/** 把原始页面数据（单个或多个）经 import-raw 导入；成功/失败都要给明确提示。 */
async function handleRawImport(payloads) {
  const list = (Array.isArray(payloads) ? payloads : [payloads])
    .filter(Boolean)
    .map((p) => ({
      goodsId: String(p.goodsId ?? ''),
      store: p.store ?? null,
      rawStore: p.rawStore ?? null,
      readFrom: p.readFrom ?? 'initial_props_store',
      waitedMs: p.waitedMs,
      url: p.url ?? null,
    }))
    .filter((x) => x.goodsId);
  if (!list.length) {
    message.warning('没有可导入的数据（缺 goodsId）');
    return;
  }
  importing.value = true;
  try {
    const r = await importCollectedRaw(list);
    message.success(`已导入 ${r?.detailWritten ?? 0} 条详情（收到 ${r?.received ?? list.length} 条）`);
    postCollectResult(true, r?.detailWritten ?? 0, '');
    await loadData();
    await loadKeywords();
  } catch (e) {
    // 门禁拒绝会带 fetchStatus=<值> 的明确 message，原样透出，不静默
    message.error('导入失败：' + e.message, 8);
    postCollectResult(false, 0, e.message);
  } finally {
    importing.value = false;
  }
}

onMounted(async () => {
  window.addEventListener('message', onCollectMessage);
  // 参数模板只在浏览器本地（localStorage）：读取失败会显式提示，不静默
  loadTitleTemplates();
  await loadKeywords();
  await loadGroups();
  // 合并态必须先就绪：默认页签是「待发布」，而页签分类靠的就是后端合并态
  await loadPublishStates();
  await loadData();
});

onUnmounted(() => {
  window.removeEventListener('message', onCollectMessage);
  if (statusRefreshTimer) {
    clearTimeout(statusRefreshTimer);
    statusRefreshTimer = null;
  }
});
</script>

<style scoped>
.filter-card {
  margin-bottom: 16px;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

/* 按钮集靠左，图标组靠右（对齐竞品：工具栏右侧那组小图标）*/
.toolbar > .ant-space { flex: 1; min-width: 0; }

.toolbar-icons {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.colset-title {
  margin-bottom: 6px;
  font-weight: 600;
  color: #262626;
}

.colset-hint {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid #f0f0f0;
  font-size: 12px;
}

/* 页签行右侧：共 N 条 · 实时值 · 采集插件 */
.tabs-extra {
  padding-right: 4px;
  font-size: 13px;
  color: #595959;
}

.toolbar-mode {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.goods-cell {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.goods-img {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: 6px;
  flex-shrink: 0;
  background: #f5f5f5;
}

.goods-img-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #bfbfbf;
  font-size: 12px;
}

/* 首图可点 → 打开轮播图弹窗（只读）*/
.goods-img-clickable { cursor: pointer; }
.goods-img-clickable:hover { border: 1px solid #1677ff; }

/* 轮播图弹窗（与商品页保持同一套观感）*/
.gallery-tip { margin-bottom: 12px; font-size: 13px; color: #595959; }

.gallery-copy {
  margin-left: 8px;
  font-size: 13px;
}

.gallery-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.gallery-item { position: relative; }

.gallery-idx {
  position: absolute;
  top: 4px;
  left: 4px;
  min-width: 20px;
  padding: 0 5px;
  font-size: 12px;
  line-height: 18px;
  color: #fff;
  text-align: center;
  background: rgba(0, 0, 0, 0.45);
  border-radius: 10px;
}

.gallery-orig {
  position: absolute;
  right: 4px;
  bottom: 4px;
  padding: 0 6px;
  font-size: 12px;
  line-height: 18px;
  color: #fff;
  background: rgba(0, 0, 0, 0.45);
  border-radius: 10px;
}

.goods-info {
  min-width: 0;
}

.goods-title {
  font-size: 13px;
  font-weight: 500;
  color: #262626;
  line-height: 1.5;
  /* 单行省略（对齐竞品）：行高主要由这一格决定，截 2 行会让每行都高出一截。
     完整标题仍可 hover 看到（上面的 :title）。 */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.goods-meta {
  margin-top: 4px;
  font-size: 12px;
  color: #8c8c8c;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.goods-extra {
  margin-top: 2px;
  font-size: 12px;
  color: #8c8c8c;
  line-height: 1.6;
}

.danger-link {
  color: #ff4d4f;
}

.ok-link {
  color: #389e0d;
}

.action-lines {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 13px;
}

.muted {
  color: #8c8c8c;
}

/* 商品模板下拉项：一行名字、一行类目/SKU/店铺ID、一行引用计数 */
.tpl-opt { line-height: 1.5; padding: 2px 0; }
.tpl-opt-name { font-weight: 500; }
.tpl-opt-meta { font-size: 12px; color: #8c8c8c; }

/* 模板管理弹窗工具栏：左按钮右提示 */
.tpl-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}

/* 创建/编辑模板弹窗的分区标题（对齐竞品「引用商品」「商品配置」） */
.tpl-section {
  font-weight: 600;
  padding: 6px 0;
  margin: 4px 0 8px;
  border-top: 1px solid #f0f0f0;
}
.tpl-config { margin-bottom: 4px; }

.group-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 0;
  border-bottom: 1px solid #f0f0f0;
}

.hint {
  color: #8c8c8c;
  font-size: 12px;
}

.warn {
  color: #d46b08;
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

/* ── 批量编辑弹窗（W7）：左侧类目导航 + 右侧内容 ─────────────── */
.be-selected {
  margin-bottom: 4px;
}

.be-body {
  display: flex;
  gap: 12px;
  align-items: stretch;
  min-height: 420px;
}

.be-nav {
  width: 210px;
  flex-shrink: 0;
  border-right: 1px solid #f0f0f0;
  padding-right: 8px;
  overflow-y: auto;
  max-height: 62vh;
}

.be-nav-group {
  font-size: 12px;
  color: #8c8c8c;
  padding: 8px 8px 4px;
  font-weight: 600;
}

.be-nav-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  font-size: 13px;
  cursor: pointer;
  color: #262626;
  line-height: 1.5;
}

.be-nav-item:hover {
  background: #f5f5f5;
}

.be-nav-active {
  background: #e6f4ff;
  color: #1677ff;
  font-weight: 600;
}

.be-nav-pending {
  color: #8c8c8c;
  cursor: help;
}

.be-nav-pending:hover {
  background: #fafafa;
}

.be-tag {
  font-size: 11px;
  line-height: 16px;
  padding: 0 4px;
  margin: 0;
}

.be-main {
  flex: 1;
  min-width: 0;
  max-height: 62vh;
  overflow-y: auto;
  padding-right: 4px;
}

.be-section-title {
  font-size: 13px;
  font-weight: 600;
  color: #262626;
  margin-bottom: 8px;
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.be-params {
  margin-bottom: 4px;
}

.be-actions {
  margin: 4px 0 2px;
}

.be-text {
  font-size: 12px;
  color: #262626;
  word-break: break-all;
  white-space: pre-wrap;
}

.be-after-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.be-after-note {
  font-size: 12px;
  line-height: 1.5;
}

.be-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.be-footer-left {
  text-align: left;
}

.be-results {
  margin-top: 10px;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  padding: 8px;
  max-height: 180px;
  overflow-y: auto;
}

.be-results-title {
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 6px;
}

.be-result-row {
  display: flex;
  gap: 8px;
  font-size: 12px;
  line-height: 1.7;
  word-break: break-all;
}

.be-result-id {
  width: 120px;
  flex-shrink: 0;
  color: #595959;
}

/* ── 批量编辑 → 轮播图（结构照竞品截图：主按钮 → 灰条 → 白框内的标题 + N/上限 + 缩略图行）── */
.car-block {
  margin-bottom: 16px;
}

.car-bar {
  margin-top: 8px;
  padding: 6px 10px;
  font-size: 13px;
  color: #595959;
  background: #fafafa;
  border: 1px solid #f0f0f0;
  border-bottom: none;
}

.car-body {
  padding: 10px;
  border: 1px solid #f0f0f0;
  border-radius: 0 0 4px 4px;
}

.car-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

.car-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  color: #262626;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.car-count {
  flex-shrink: 0;
  padding: 0 8px;
  font-size: 12px;
  line-height: 20px;
  color: #595959;
  background: #f5f5f5;
  border-radius: 10px;
}

.car-count-full {
  color: #d4380d;
  background: #fff2e8;
}

.car-gallery {
  display: flex;
  /* 对齐竞品：单行横向滚动，不换行 */
  flex-wrap: nowrap;
  gap: 10px;
  align-items: stretch;
  padding-bottom: 4px;
  overflow-x: auto;
}

.car-item {
  position: relative;
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  width: 96px;
  padding: 3px;
  background: #fff;
  border: 1px solid #f0f0f0;
  border-radius: 4px;
  cursor: grab;
}

.car-item:active {
  cursor: grabbing;
}

.car-thumb {
  display: block;
  width: 100%;
  height: 88px;
  object-fit: cover;
  background: #f5f5f5;
  border-radius: 2px;
}

.car-main-tag {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 0 5px;
  font-size: 11px;
  line-height: 16px;
  color: #fff;
  background: rgba(22, 119, 255, 0.85);
  border-radius: 8px;
}

.car-ops {
  display: flex;
  justify-content: space-around;
  padding-top: 3px;
  font-size: 14px;
}

.car-add {
  align-items: center;
  justify-content: center;
  color: #bfbfbf;
  border-style: dashed;
}

.car-add:hover {
  color: #1677ff;
  border-color: #1677ff;
}

.car-note {
  margin-top: 8px;
}

/* 暂存区（对齐竞品：蓝按钮下方那块带边框的）*/
.car-stage {
  margin-top: 8px;
  padding: 12px;
  border: 1px solid #f0f0f0;
  border-radius: 4px;
}

.car-stage-row {
  display: flex;
  align-items: center;
  margin-top: 12px;
  font-size: 13px;
  color: #595959;
}

.car-stage-add {
  align-items: flex-start;
  gap: 8px;
}

.car-stage-files {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: stretch;
}

.car-add-text {
  margin-top: 4px;
  font-size: 12px;
}

.car-stage-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}

.ok-row {
  color: #389e0d;
}

.fail-row {
  color: #cf1322;
}

.muted-row {
  color: #8c8c8c;
}
</style>

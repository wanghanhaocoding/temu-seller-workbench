<template>
  <div class="crud-page">
    <div class="ele-body ele-body-card">
      <!-- ══ ① 搜索表单：对齐竞品「两行八项」（ID / 商品名称 / 来源ID / 货号 /
             本地分组 / 子账号 / 侵权状态 / 采集时间）+ 查询 / 重置
             ※ 子账号：本工具没有「子账号 / 代理中心」概念 → 该项**不显示**（不编数据）══ -->
      <a-card :bordered="false" class="filter-card">
        <a-form layout="vertical">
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
        </a-form>

        <div class="hint">
          注：本库「ID」与「来源ID」同源（用户裁定：ID 直接用 <code>goods_id</code>）→ 两格都筛
          <code>goods_id</code>；两格同时填写时以「ID」为准并给出提示。
        </div>

        <!-- 本工具既有筛选（竞品主表单之外，折叠收纳，不丢能力） -->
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
      </a-card>

      <!-- ══ ② 状态页签 + 工具栏 + 表格 ══ -->
      <a-card :bordered="false">
        <a-tabs v-model:activeKey="activeTab" @change="onTabChange">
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

        <!-- 工具栏：对齐竞品 8 个按钮；安全控制（演练|真执行）与「批量发布」并排 -->
        <div class="toolbar">
          <span class="toolbar-label">批量操作</span>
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
        </div>

        <!-- 表格：列集对齐竞品（复选框 / ID / 商品信息 / 侵权状态 / 销量 /
             预发布店铺 / 商品模板 / 采集时间 / 操作） -->
        <a-table
          :columns="columns"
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
                <img v-if="record.image" :src="record.image" class="goods-img" loading="lazy" />
                <div v-else class="goods-img goods-img-empty">无图</div>
                <div class="goods-info">
                  <div class="goods-title">{{ record.title || '（无标题）' }}</div>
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
              <span v-if="record.refTemplateId">{{ record.refTemplateId }}</span>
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

    <!-- ── 弹窗：批量编辑（同一套白名单，只提交勾选的字段）──── -->
    <a-modal
      v-model:open="batchEditOpen"
      title="批量编辑（仅白名单字段）"
      :confirm-loading="saving"
      ok-text="应用到选中行"
      cancel-text="取消"
      @ok="submitBatchEdit"
    >
      <div class="hint" style="margin-bottom: 8px">
        已选 {{ selectedIds.length }} 行。只提交勾选的字段（逐行调用行级编辑接口，失败会按行列出）。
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
      title="引用模板（商品模板）"
      :confirm-loading="saving"
      ok-text="绑定"
      cancel-text="取消"
      @ok="submitTpl"
    >
      <a-alert
        type="warning"
        show-icon
        message="商品模板管理模块尚未接入：只能手动输入模板 ID（写 ref_template_id，不做存在性校验）"
        style="margin-bottom: 8px"
      />
      <a-input v-model:value="tplValue" placeholder="模板 ID（清空 = 解绑 ref_template_id）" />
      <div class="hint" style="margin-top: 8px">将应用到 {{ tplTargets.length }} 行。</div>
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

    <!-- ── 弹窗：发布到草稿（保留演练 / 令牌 / 二次确认 / ≤5）── -->
    <a-modal
      v-model:open="publishOpen"
      title="发布到草稿（draft-only）"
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
        <a-form-item label="确认令牌（真执行必填）">
          <a-input v-if="!publishDryRun" v-model:value="publishConfirm" placeholder="PUBLISH_FROM_COLLECT" />
          <span v-else class="hint">演练不需要令牌</span>
        </a-form-item>
      </a-form>
      <div class="hint">
        真执行只建草稿（不真发布）；需令牌 + 二次确认，单次上限 5 项。
      </div>
    </a-modal>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { message, Modal } from 'ant-design-vue';
import { h } from 'vue';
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
  confirmCollectedPublished,
  unconfirmCollectedPublished,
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
  { title: 'ID', dataIndex: 'goodsId', key: 'goodsId', width: 150 },
  { title: '商品信息', key: 'goods', width: 380 },
  { title: '侵权状态', key: 'infringement', width: 110 },
  { title: '销量', dataIndex: 'sales', key: 'sales', width: 90 },
  { title: '预发布店铺', key: 'mall', width: 200 },
  { title: '商品模板', key: 'template', width: 110 },
  { title: '采集时间', dataIndex: 'firstSeen', key: 'firstSeen', width: 150 },
  { title: '操作', key: 'action', width: 250, fixed: 'right' },
];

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
  loading.value = true;
  try {
    if (activeTab.value === 'all') {
      const r = await fetchCollectedGoods(buildParams({ page: pagination.page, size: pagination.size }));
      items.value = r.items ?? [];
      total.value = r.total ?? 0;
    } else {
      const idx = await buildStatusIndex();
      const start = (pagination.page - 1) * pagination.size;
      if (activeTab.value === 'pending') {
        const rows = await loadPendingRows(idx);
        items.value = rows.slice(start, start + pagination.size);
        // 行数 = 实际载入数（上限截断时页签计数仍是合并态真值，见页头上限提示），分页与行集一致
        total.value = rows.length;
      } else {
        const ids = idx.idsByTab[activeTab.value] ?? [];
        total.value = ids.length;
        items.value = await fetchRowsByIds(ids.slice(start, start + pagination.size));
      }
    }
    selectedIds.value = [];
  } catch (e) {
    message.error('加载失败: ' + e.message, 8);
    items.value = [];
    total.value = 0;
  } finally {
    loading.value = false;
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

/* ── 弹窗：批量编辑 ─────────────────────────────────────── */
function openBatchEditModal() {
  if (!selectedIds.value.length) return;
  batchEditKeys.value = [];
  loadEditForm({
    title: '', enTitle: '', price: null, sales: null, tags: [], keyword: '',
  });
  batchEditOpen.value = true;
}

async function submitBatchEdit() {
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
function openTplModal(rows) {
  const ids = (rows ?? []).map((r) => r.goodsId);
  if (!ids.length) return;
  tplTargets.value = ids;
  tplValue.value = ids.length === 1 ? (rows[0].refTemplateId ?? '') : '';
  tplOpen.value = true;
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

/* ── 工具栏：侵权检测 / 商品模板管理（未接入 → 一律「待接入」，绝不假装）── */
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

function openTemplateManage() {
  Modal.info({
    title: '商品模板管理：待接入',
    width: 620,
    content: h('div', [
      h('p', '本工具没有「商品模板管理」模块：不编造模板列表、不伪造模板数据。'),
      h('ul', { style: 'padding-left: 18px' }, [
        h('li', '「商品模板」列直接显示库列 ref_template_id；当前全库为空 → 一律显示「-」。'),
        h('li', '绑定入口可用：工具栏「引用模板」或行内「绑定」→ 手动输入模板 ID → POST /api/collect/goods/:goodsId/ref-template。'),
      ]),
    ]),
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
  const items = plan.items;
  if (!dryRun && items.length > 5) {
    message.warning('真执行单次最多 5 项（draft-only 上限），请分批');
    return false;
  }
  const run = async () => {
    publishing.value = true;
    try {
      const res = await startTask(PUBLISH_TASK_TYPE, {
        items,
        dryRun,
        confirm: dryRun ? undefined : publishConfirm.value.trim(),
      });
      message.success(`发布任务已启动（${dryRun ? '演练' : '真执行'}，${res?.total ?? items.length} 项）`);
      // 任务异步跑；5 秒后刷新一次合并态并重建索引（合并态变了 → 页签归属/计数会变）
      setTimeout(refreshStatusAfterTask, 5000);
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
      title: `确认真执行发布（${items.length} 项）？`,
      content: '真执行会调用 draft/add + draft/save 在平台建草稿（不真发布）；需令牌，且不可撤销。',
      okText: '建草稿',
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
  await loadKeywords();
  await loadGroups();
  // 合并态必须先就绪：默认页签是「待发布」，而页签分类靠的就是后端合并态
  await loadPublishStates();
  await loadData();
});

onUnmounted(() => {
  window.removeEventListener('message', onCollectMessage);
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

.toolbar-label {
  font-weight: 600;
  color: #262626;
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

.goods-info {
  min-width: 0;
}

.goods-title {
  font-size: 13px;
  font-weight: 500;
  color: #262626;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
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
</style>

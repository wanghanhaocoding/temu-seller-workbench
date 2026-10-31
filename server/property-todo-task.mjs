/**
 * 「属性待办」任务（竞品 tab: propertyTodo）
 *
 * 全部逻辑来自反混淆（scripts/deobfuscate.mjs 可复现）：
 *   · api：public__electron__api__temu__propertyTodo.js#L78-L98
 *       pageQuery(params)  → 属性调整待办分页查询（只读；默认 body {page:1,pageSize:10,...params}）
 *       editProperty(body) → 属性编辑提交（本任务固定 editScene:1，区别于 propertyConfirm 的 editScene:3）
 *   · task：public__electron__service__temu__task__propertyTodo.js#L35-L162（doTask/doPropertyTodo）
 *       ① product().info(模板商品) 查模板存在性；为空 → throw「商品模板已被删除」（#L65-L66）
 *       ② pageQuery({page:1,pageSize:20,productIds:[模板商品],propAdjustTypes:[1]}) 自检；
 *          有结果 → throw「模板商品属性不完善」（#L67-L71）
 *       ③ 主循环 page 从 1 起（#L76-L160）：pageQuery({page,pageSize:20,catIds:[模板类目],propAdjustTypes:[1]})
 *          → 逐条待办：product().info(待办商品)（查不到 → 跳过，不写子任务）
 *          → 用**模板商品**的 productPropertyList 按 refPid 建值表，把模板里能补上的属性追加到
 *            **待办商品**的 productPropertyList 之后 → editProperty({productId,productProperties,editScene:1})
 *
 * 契约要点（docs/contracts/task-services.md §2.16；api-modules.md §3.16/§3.10；endpoints.md#A；
 * obfuscated-modules.md §4）：
 *   · 硬上限：`page>=1000` 才 break（**不是** productConfirm/productPriceAdjust 的 `page>50`，不得套用）
 *   · 限流：`TemRequestFrequentError`（40002 族）→ sleep **60s** 后重试（#L156）
 *   · 异常：连续 3 次异常 → throw「重试多次失败：…」（#L157-L158）；成功一页即归零
 *   · 队列语义（task-services.md §3 propertyTodo 行）：无并发（严格串行）、固定 sleep 5000ms、无 reportData
 *
 * 4 种跳过条件（都不写请求，契约 §2.16 的 #L92-L95 / #L97 / #L117-L124 / #L125-L131）：
 *   ① 待办商品在 product().info 里查不到
 *   ② 待办行 requiredNotFilledInProperties 为空
 *   ③ 有必填属性在模板里找不到对应 refPid 的值（missingRefPids 非空 → 整条跳过）
 *   ④ 没有可从模板补齐的属性（属性列表长度没有变化）
 *
 * 本店没有 L2 下发的 `templateProducts[]`（R-02），因此模板商品改由操作者在 tab 里逐行指定：
 * `item.keys = ['productId','catId']`（第二列对应契约里的 `template.product.catId`；字段名不改成 catIds——
 * 自检查询用 `productIds`、主循环用 `catIds`，两者不能混）。
 *
 * ⚠属性影响上架，默认演练；真执行需确认令牌。
 */

import { registerTask } from './task-runner.mjs';

export const PROPERTY_TODO_TASK_ID = 'propertyTodo';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'PROPERTY_TODO';
/** 真执行单次上限（演练不限） */
export const REAL_MAX = 200;

/** 模板查不到时的精确文案（契约 §2.16 第 1 步） */
export const TEMPLATE_MISSING_MSG = '商品模板已被删除';
/** 模板属性不完善时的精确文案（契约 §2.16 第 2 步） */
export const TEMPLATE_INCOMPLETE_MSG = '模板商品属性不完善';

/** 自检与主循环的每页条数（契约 §2.16 固定 pageSize:20） */
export const PAGE_SIZE = 20;
/** 主循环硬上限：page>=1000 才 break（契约 §2.16 #L160） */
export const MAX_PAGE = 1000;
/** TemRequestFrequentError（40002 族）的等待时长（契约 §2.16 #L156） */
export const FREQUENT_SLEEP_MS = 60000;
/** 连续异常阈值：>=3 抛「重试多次失败：…」（契约 §2.16 #L157-L158） */
export const MAX_CONSECUTIVE_ERRORS = 3;
/**
 * 限流重试的安全上限：契约里限流不增异常计数（只 sleep 后重试），
 * 这里仅防御「永久限流 → 死循环」；正常路径（含 40002 偶发）不会触及。
 */
const MAX_FREQUENT_RETRIES = 5;

/**
 * 限流/请求频繁（40002 族）：契约 api-modules.md#87 的 errorCode 集合
 * `{40002, 4000004, 2000000, 4000000}` —— 后三个分别对应文案
 * "Too many visitors" / "Operation too frequent" / "Network Timeout"。
 */
export const FREQUENT_ERROR_CODES = Object.freeze([40002, 4000004, 2000000, 4000000]);
/** 账号登录态失效：契约 api-modules.md#86 的 `errorCode === 40001`（`TemuAccountExpireError` 的抛出条件） */
export const ACCOUNT_EXPIRE_ERROR_CODE = 40001;
/** 账号失效文案腿（与 server/api-server.mjs:103 的判据同口径） */
const ACCOUNT_EXPIRE_RE = /Invalid Login State|40001|登录已失效|账号cookie已过期/i;
/** 限流文案腿（与引擎 server/task-runner.mjs:341 `isThrottle` / :344 `isRetryable` 同口径） */
const FREQUENT_RE = /40002|4000004|2000000|4000000|Network Timeout|Try Again Later|Too many visitors|Operation too frequent|频繁|频率|frequent/i;

/**
 * 「账号登录态失效」判据助手（step 4-review CORR-3）：**name ∥ code（40001）∥ message 文案** 三条腿，
 * 任一命中即成立。
 *
 * 为什么不能只认 `name`：生产抛出点 server/temu-client.mjs:141-145 是 `new Error(...)`，只挂 `.code`，
 * `name` 恒为 `'Error'` —— 全仓 `TemuAccountExpireError` 仅 3 处命中、**0 处抛出**，只比 `name`
 * 的判据是死代码（实测：桩 client 抛 `{code:40001,message:'… Invalid Login State'}` 时会被吞成 skipped，
 * 于是 task-runner.mjs:520 的引擎级 fatal 永远不生效）。
 * name 腿必须保留：契约类名（api-modules.md#86/#408）与既有离线桩用的就是 `name`。
 */
export function isAccountExpireError(e) {
  if (!e) return false;
  if (e.name === 'TemuAccountExpireError') return true;
  const code = Number(e.code ?? e.errorCode);
  if (Number.isFinite(code) && code === ACCOUNT_EXPIRE_ERROR_CODE) return true;
  return ACCOUNT_EXPIRE_RE.test(String(e.message ?? ''));
}

/**
 * 「请求频繁/限流」判据助手（step 4-review CORR-3）：与 {@link isAccountExpireError} 同为三条腿。
 * 契约 §2.16 #L156 的 `TemRequestFrequentError` → sleep 60s 后重试，用的是这条判据。
 */
export function isRequestFrequentError(e) {
  if (!e) return false;
  if (e.name === 'TemRequestFrequentError') return true;
  const code = Number(e.code ?? e.errorCode);
  if (Number.isFinite(code) && FREQUENT_ERROR_CODES.includes(code)) return true;
  return FREQUENT_RE.test(String(e.message ?? ''));
}

const PATH_PAGE_QUERY = '/visage-agent-seller/product/prop/adjust/task/pageQuery';
const PATH_EDIT_PROPERTY = '/visage-agent-seller/product/property/edit';
const PATH_PRODUCT_QUERY = '/visage-agent-seller/product/query';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 取商品的属性列表：竞品（反混淆）字段名是 `productPropertyList`；
 * 契约文档写作 `productProperties`；探针样本里模板侧还有一个 `templateProperties` 别名。
 * 三个都认，顺序即优先级（productPropertyList 最权威）。
 */
export function propsOf(info) {
  if (!info) return [];
  const list = info.productPropertyList ?? info.productProperties ?? info.templateProperties;
  return Array.isArray(list) ? list : [];
}

/**
 * 商品信息是否「空」：null/undefined，或没有任何字段的对象。
 * product().info 查不到模板商品时 result 为空对象（契约 §2.16 第 1 步：为空 → 「商品模板已被删除」）。
 */
export function isEmptyProductInfo(info) {
  if (!info) return true;
  if (typeof info !== 'object' || Array.isArray(info)) return false;
  return Object.keys(info).length === 0;
}

/** options.propAdjustTypes → 数字数组（'1,2' / [1,2] / 1 → [1,2]/[1,2]/[1]；缺省 [1]） */
export function normalizePropAdjustTypes(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  const out = [];
  for (const v of list) {
    const n = Number(String(v).trim());
    if (Number.isFinite(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out.length ? out : [1];
}

/**
 * pageQuery 的唯一入口（只读）。
 * body 键序固定为「page,pageSize[,productIds][,catIds][,propAdjustTypes]」——自检用 productIds、
 * 主循环用 catIds；两者互斥，不能混用（契约 §2.16）。
 */
export async function loadPropertyTodos({ client, page = 1, pageSize = PAGE_SIZE, productIds, catIds, propAdjustTypes } = {}) {
  const body = { page, pageSize };
  if (Array.isArray(productIds) && productIds.length) body.productIds = productIds;
  if (Array.isArray(catIds) && catIds.length) body.catIds = catIds;
  if (Array.isArray(propAdjustTypes) && propAdjustTypes.length) body.propAdjustTypes = propAdjustTypes;
  return client.globalReq(PATH_PAGE_QUERY, body, { method: 'POST' });
}

/**
 * 复刻竞品「模板能不能补上」的判定（契约 §2.16 #L117-L131）：
 *   · 模板属性表 = templateInfo 的属性列表，按 refPid 建值表（一对多）
 *   · 待办商品属性 = todoInfo 的属性列表（原样保留）
 *   · 对待办行的 requiredNotFilledInProperties（按 refPid 去重）：
 *       模板里有值 → 追加模板属性副本；模板里没有 → 记入 missingRefPids
 * 注意：只要有**任意一个**必填属性在模板里找不到值 → 整条跳过（竞品 `if (missingRefPids.length > 0) continue`）。
 */
export function collectTemplateFillPlan({ templateInfo, todoInfo } = {}) {
  const byRefPid = new Map();
  for (const p of propsOf(templateInfo)) {
    if (p?.refPid == null) continue;
    const key = Number(p.refPid);
    if (!byRefPid.has(key)) byRefPid.set(key, []);
    byRefPid.get(key).push(p);
  }

  const todoProps = propsOf(todoInfo);
  const required = Array.isArray(todoInfo?.requiredNotFilledInProperties)
    ? todoInfo.requiredNotFilledInProperties
    : [];
  const productProperties = todoProps.map((p) => ({ ...p }));
  const filledRefPids = [];
  const missingRefPids = [];
  const seen = new Set();

  for (const need of required) {
    const refPid = need?.refPid;
    if (refPid == null) continue;
    const key = Number(refPid);
    if (seen.has(key)) continue;
    seen.add(key);
    const tplProps = byRefPid.get(key);
    if (Array.isArray(tplProps) && tplProps.length) {
      for (const p of tplProps) productProperties.push({ ...p });
      filledRefPids.push(refPid);
    } else {
      missingRefPids.push(refPid);
    }
  }

  return {
    productId: todoInfo?.productId,
    templateProps: propsOf(templateInfo),
    todoProps,
    required,
    productProperties,
    filledRefPids,
    missingRefPids,
  };
}

/**
 * 组装 `property/edit` 的提交体（契约 §2.16 #L132-L134）：
 * `{productId, productProperties, editScene:1}` —— productId 取待办行，productProperties = 待办商品原属性 + 模板补齐项。
 */
export function buildEditableProperties({ templateInfo, todoInfo } = {}) {
  const plan = collectTemplateFillPlan({ templateInfo, todoInfo });
  return {
    productId: plan.productId,
    productProperties: plan.productProperties,
    editScene: 1,
  };
}

registerTask({
  id: PROPERTY_TODO_TASK_ID,
  label: '属性待办',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md §3 propertyTodo 行）：无并发 → 严格串行；
  // 固定 sleep 5000ms；契约无 reportData（也**不得**新增自增调用）。
  concurrency: 1,
  sleepMs: 5000,
  note: '按「模板商品」补齐属性待办：先查模板存在性（查不到即报「商品模板已被删除」）→ pageQuery 自检（有结果即报「模板商品属性不完善」）→ 按模板类目翻页拉属性调整待办（page>=1000 才停）→ 只补模板里能补上的 refPid → 提交属性编辑（editScene:1）。连续 3 次异常抛错；40002 限流等待 60s 后重试。⚠影响上架属性，默认演练。',
  fields: [
    { name: 'propAdjustTypes', label: '属性调整类型（逗号分隔）', type: 'text', default: '1', required: true },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: {
    keys: ['productId', 'catId'],
    label: '模板商品 SPU + 类目ID',
    hint: '每行两个值：模板商品 SPU 与类目ID（如「601099001 12345」）；自检查询用 productIds、主循环用 catIds',
  },
  candidatesLabel: '载入属性待办',
  /** 批次级只读预处理：属性调整类型归一化一次，供整批 item 复用（避免每项重复解析） */
  async beforeRun({ options }) {
    return { propAdjustTypes: normalizePropAdjustTypes(options?.propAdjustTypes) };
  },
  /** 只读：拉当前属性调整待办作为候选（不发任何写请求） */
  async listCandidates({ client, limit = REAL_MAX } = {}) {
    const r = await loadPropertyTodos({ client, page: 1, pageSize: 100, propAdjustTypes: [1] });
    const out = [];
    for (const row of r?.pageItems ?? []) {
      const productId = Number(row?.productId);
      if (!Number.isFinite(productId) || productId <= 0) continue;
      const catIdText = String(row?.catId ?? row?.categoryId ?? '');
      out.push({
        key: String(productId),
        label: `SPU ${productId}`,
        line: `${productId} ${catIdText}`,
      });
      if (out.length >= limit) break;
    }
    return out;
  },
  async runItem({ client, item, options, dryRun, preloaded, engine }) {
    const payload = item?.payload ?? {};
    const productId = Number(payload.productId ?? item?.key);
    if (!Number.isFinite(productId) || productId <= 0) {
      return { skipped: true, message: '模板商品 productId 非法' };
    }
    // 第二列：契约里是 template.product.catId（R-02：本店由操作者逐行给出）
    const catId = payload.catId ?? payload.template?.product?.catId;
    const propAdjustTypes = Array.isArray(preloaded?.propAdjustTypes) && preloaded.propAdjustTypes.length
      ? preloaded.propAdjustTypes
      : normalizePropAdjustTypes(options?.propAdjustTypes);

    const rawFrequentSleep = Number(options?.__frequentSleepMs);
    const frequentSleepMs = Number.isFinite(rawFrequentSleep) && rawFrequentSleep >= 0
      ? rawFrequentSleep
      : FREQUENT_SLEEP_MS;
    const isRunning = () => (typeof engine?.isRunning === 'function' ? engine.isRunning() !== false : true);

    /** 单次请求：TemRequestFrequentError（40002 族）在调用点 sleep 60s 后重试（契约 §2.16 #L156） */
    async function req(fn) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await fn();
        } catch (e) {
          // 三条腿判据（name ∥ 40002 族 code ∥ 文案）：只认 name 的写法在真实抛出点上是死代码
          if (!isRequestFrequentError(e)) throw e;
          if (attempt >= MAX_FREQUENT_RETRIES) throw new Error('重试多次失败：' + e.message);
          engine?.note?.(`账号请求频繁，等待 ${Math.round(frequentSleepMs / 1000)} 秒后重试`);
          await sleep(frequentSleepMs);
        }
      }
    }

    // 第 1 步：模板存在性（必须排在自检之前 —— 决定「商品模板已被删除」优先于「模板商品属性不完善」）
    const templateInfo = await req(() => client.globalReq(PATH_PRODUCT_QUERY, { productId }, { method: 'POST' }));
    if (isEmptyProductInfo(templateInfo)) throw new Error(TEMPLATE_MISSING_MSG);

    // 第 2 步：模板自检（固定 propAdjustTypes:[1]，与契约 §2.16 #L67 一致）
    const check = await req(() => loadPropertyTodos({
      client, page: 1, pageSize: PAGE_SIZE, productIds: [productId], propAdjustTypes: [1],
    }));
    if ((check?.pageItems ?? []).length > 0) throw new Error(TEMPLATE_INCOMPLETE_MSG);

    // 第 3 步：主循环（page>=1000 才 break；同页失败重试，连续 3 次异常即抛）
    let page = 1;
    let consecutiveErrors = 0;
    let submitted = 0;
    let lastProductId = null;
    let lastSkipMessage = '没有可从模板补齐的属性待办';
    let lastDryRunMessage = '';
    const failedMessages = [];

    for (;;) {
      if (!isRunning()) break;
      try {
        const r = await req(() => loadPropertyTodos({
          client,
          page,
          pageSize: PAGE_SIZE,
          catIds: catId == null ? undefined : [catId],
          propAdjustTypes,
        }));
        const pageItems = r?.pageItems ?? [];
        engine?.note?.(`属性待办第 ${page} 页：${pageItems.length} 条`);
        if (pageItems.length === 0) break;

        for (const row of pageItems) {
          if (!isRunning()) break;
          const todoProductId = Number(row?.productId);
          if (!Number.isFinite(todoProductId) || todoProductId <= 0) continue;

          // 跳过条件①：待办商品查不到（契约 §2.16 #L92-L95：`product().info` 为空 → 跳过、不写子任务）
          // ⚠ 只有「查不到」才跳过：**其余任何查询异常一律转失败**。旧写法把 catch 里的一切异常
          //   （ECONNRESET / timeout / 40002 / 40001 族）都转成 skipped，而引擎的 handledItems
          //   把 skipped 并入 doneOk（task-runner.mjs:327-338，判据在 :333）→ 一次瞬时错误就把该商品
          //   永久当成「已处理」，`resume(mode=failed)` 与 `resume(mode=remaining)` 都救不回。
          // 账号失效必须 throw，才能让 task-runner.mjs:520 的引擎级 fatal（整个任务中止）生效。
          let todoProduct = null;
          try {
            todoProduct = await req(() => client.globalReq(PATH_PRODUCT_QUERY, { productId: todoProductId }, { method: 'POST' }));
          } catch (e) {
            if (isAccountExpireError(e)) throw e;
            failedMessages.push(`${todoProductId}: 查询商品失败：${e.message}`);
            continue;
          }
          if (!todoProduct || isEmptyProductInfo(todoProduct)) {
            lastSkipMessage = `待办商品 ${todoProductId} 查不到，跳过`;
            continue;
          }

          // 跳过条件②：requiredNotFilledInProperties 为空
          const required = Array.isArray(row?.requiredNotFilledInProperties) ? row.requiredNotFilledInProperties : [];
          if (required.length === 0) {
            lastSkipMessage = `待办商品 ${todoProductId} 无需补齐属性，跳过`;
            continue;
          }

          const todoProps = propsOf(todoProduct);
          const todoInfo = { ...todoProduct, ...row };
          if (todoProps.length) todoInfo.productPropertyList = todoProps;

          const plan = collectTemplateFillPlan({ templateInfo, todoInfo });
          // 跳过条件③：有必填属性在模板里找不到值 → 整条跳过
          if (plan.missingRefPids.length > 0) {
            lastSkipMessage = `属性 ${plan.missingRefPids.join(',')} 在模板中未找到对应值，跳过 ${todoProductId}`;
            continue;
          }
          // 跳过条件④：没有可从模板补齐的属性
          if (plan.productProperties.length === plan.todoProps.length) {
            lastSkipMessage = `待办商品 ${todoProductId} 没有可从模板补齐的属性`;
            continue;
          }

          const body = buildEditableProperties({ templateInfo, todoInfo });
          try {
            if (dryRun) {
              lastDryRunMessage = `演练：将 POST ${PATH_EDIT_PROPERTY} ${JSON.stringify(body)}`;
              engine?.note?.(`演练：SPU ${body.productId} 可补 ${plan.filledRefPids.length} 个属性`);
            } else {
              await req(() => client.globalReq(PATH_EDIT_PROPERTY, body, { method: 'POST' }));
            }
          } catch (e) {
            if (isAccountExpireError(e)) throw e;
            failedMessages.push(`${todoProductId}: ${e.message}`);
            continue;
          }
          submitted++;
          lastProductId = body.productId;
        }

        page++;
        consecutiveErrors = 0;
      } catch (e) {
        if (isAccountExpireError(e)) throw e;
        consecutiveErrors++;
        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          throw new Error('重试多次失败：' + e.message);
        }
      }
      if (page >= MAX_PAGE) break;
    }

    if (failedMessages.length) {
      return { ok: false, message: `处理失败：${failedMessages.slice(0, 3).join('；')}` };
    }
    if (submitted === 0) return { skipped: true, message: lastSkipMessage };
    if (dryRun) return { ok: true, message: lastDryRunMessage };
    return { ok: true, message: `提交成功 ${lastProductId}${submitted > 1 ? `（共 ${submitted} 条待办）` : ''}` };
  },
});

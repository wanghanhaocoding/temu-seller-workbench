/**
 * 任务目录 —— 把任务中心要展示的任务类型都注册进来
 *
 * interfaceStatus 含义（照竞品 tab bar 对齐）：
 *   ready         已接入，可直接用
 *   todo          接口已知（在 docs/research 的反混淆源码里能抄到），只差写 runItem
 *   needs-capture 接口未提取到，需要本地解码 harness 挖或后台抓包
 */
import { registerPlaceholder } from './task-runner.mjs';

// offline（下架商品）在 offline-task.mjs 里已 registerTask 注册为 ready，这里不重复注册。

const CATALOG = [
  // closeJit（关闭Jit）已由 close-jit-task.mjs 注册为 ready，这里不重复注册。
  // openJit（开通JIT任务）已由 open-jit-task.mjs 注册为 ready，这里不重复注册。
  // editExpectDelivery（修改期望到货）已由 edit-delivery-task.mjs 注册为 ready，这里不重复注册。
  // activityLogout（批量取消报活动）已由 activity-logout-task.mjs 注册为 ready，这里不重复注册。
  // activityEnroll（批量报活动）已由 activity-enroll-task.mjs 注册为 ready，这里不重复注册。
  // compliance（合规任务）已由 compliance-task.mjs 注册为 ready，这里不重复注册。
  // propertyConfirm（批量清关属性）已由 property-confirm-task.mjs 注册为 ready，这里不重复注册。
  // productConfirm（商品确认任务）已由 product-confirm-task.mjs 注册为 ready，这里不重复注册。
  // publish（商品发布任务）已由 publish-clone-task.mjs 注册为 ready（克隆发布，2026-10-30）：
  //   源商品详情 → publish-builder → publish-align 对齐权威 schema → draft/add → product/add。
  //   注意：本文件在 tasks-all.mjs 中**最后**加载，而 registerPlaceholder 会覆盖同名 id，
  //   故这里**必须不能**再留 publish 占位（留了就会把它打回 todo）。
  //
  // 2026-10-30：adsCreate（批量推广）与 taotu（套图任务）两个占位已**下线**，CATALOG 现为空。
  //   原因：它们会在任务中心渲染成可点的 tab，但点进去只报「尚未接入」—— 属于「界面上有、实际不可用」的
  //   无效功能面（用户裁定下线）。这两个入口属契约里的不可闭环项（stuck-items.md#S-1 / #S-3），
  //   下线后其「不得进 ready 集合」的负向登记转入 scripts/verify-contract-alignment.mjs 的 NEVER_REGISTERED。
  //   若将来要恢复这个 tab，把条目加回本数组即可（registerPlaceholder 会重新注册为 todo）。
  // nuclearPrice（核价任务）与 productPriceAdjust（拒绝调价任务）已由 price-tasks.mjs 注册为 ready，这里不重复注册。
  // appealProductRemoved（违规下架申诉）已由 appeal-task.mjs 注册为 ready，这里不重复注册。
];

// CATALOG 当前为空：所有任务类型均由各自的 *-task.mjs 模块 registerTask 注册为 ready。
// 保留 registerPlaceholder 导入与此循环，便于将来重新加入占位条目（见上方注释）。
for (const t of CATALOG) registerPlaceholder(t);
